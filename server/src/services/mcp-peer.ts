import { spawn } from 'node:child_process';
import { DEFAULT_PROTOCOL_VERSION, type McpToolDefinition } from '../mcp/protocol.js';
import type { McpServerConfig } from '../types.js';

/**
 * An MCP **client** — the peer side that talks to someone else's MCP server.
 *
 * Not to be confused with `msp-client.ts`, which speaks Muse's *Session*
 * Protocol. MSP is Meta's agent protocol; MCP is the tool protocol everyone
 * else speaks. This file is the MCP side: it lets connecture mount a server the
 * user supplied instead of one compiled into the registry.
 *
 * Both transports are implemented:
 *   - streamableHttp: one JSON-RPC frame per POST, answered either as JSON or
 *     as an SSE stream, with an `Mcp-Session-Id` to echo back.
 *   - stdio: newline-delimited JSON-RPC over a spawned child's pipes.
 */

export interface McpHandshake {
  serverInfo: { name: string; version: string; title?: string };
  protocolVersion: string;
  capabilities: Record<string, unknown>;
  /** Empty when the server exposes no tools (or does not implement tools/list). */
  tools: McpToolDefinition[];
  /** True when tools/list itself failed, as opposed to returning nothing. */
  toolsUnavailable: boolean;
}

const CLIENT_INFO = { name: 'connecture', title: 'Connecture', version: '0.1.0' };

/** Strip a trailing slash so path joins never double up. */
function trimSlash(url: string): string {
  return url.replace(/\/+$/, '');
}

// ------------------------------------------------------------ streamableHttp

interface JsonRpcEnvelope {
  id?: number | string;
  result?: unknown;
  error?: { code?: number; message?: string };
  method?: string;
}

/**
 * Pull the reply with `id` out of a response body.
 *
 * A streamable-HTTP server may answer with plain JSON or with an SSE stream, and
 * an SSE stream may carry notifications (`notifications/tools/list_changed` and
 * friends) before the reply we want. Both are handled rather than assumed.
 */
function extractReply(body: string, contentType: string, id: number | string): unknown {
  const parse = (raw: string): JsonRpcEnvelope | null => {
    try {
      const parsed = JSON.parse(raw) as JsonRpcEnvelope;
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  };

  if (contentType.includes('text/event-stream')) {
    for (const line of body.split(/\r?\n/)) {
      if (!line.startsWith('data:')) continue;
      const frame = parse(line.slice(5).trim());
      if (!frame) continue;
      if (frame.id !== undefined && String(frame.id) === String(id)) {
        if (frame.error) {
          throw new Error(`MCP error ${frame.error.code ?? ''}: ${frame.error.message ?? 'unknown'}`.trim());
        }
        return frame.result;
      }
    }
    throw new Error('MCP SSE response carried no reply for this request');
  }

  const frame = parse(body);
  if (!frame) throw new Error('MCP response was not JSON');
  if (frame.error) {
    throw new Error(`MCP error ${frame.error.code ?? ''}: ${frame.error.message ?? 'unknown'}`.trim());
  }
  return frame.result;
}

class HttpMcpTransport {
  private nextId = 1;
  private sessionId: string | null = null;

  constructor(
    private readonly url: string,
    private readonly headers: Record<string, string>,
    private readonly timeoutMs: number,
  ) {}

  private async post(frame: Record<string, unknown>, expectReply: boolean): Promise<unknown> {
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      // Asking for both is what the streamable-HTTP transport expects; a server
      // picks whichever it prefers.
      accept: 'application/json, text/event-stream',
      ...this.headers,
    };
    if (this.sessionId) headers['mcp-session-id'] = this.sessionId;

    const res = await fetch(trimSlash(this.url), {
      method: 'POST',
      headers,
      body: JSON.stringify(frame),
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    const assigned = res.headers.get('mcp-session-id');
    if (assigned) this.sessionId = assigned;

    if (!expectReply) {
      // Notifications are acknowledged with 202 and no body.
      if (!res.ok && res.status !== 202) {
        throw new Error(`MCP endpoint answered HTTP ${res.status} to a notification`);
      }
      return undefined;
    }

    const body = await res.text();
    if (!res.ok) {
      throw new Error(`MCP endpoint answered HTTP ${res.status}: ${body.slice(0, 200)}`);
    }
    if (!body.trim()) throw new Error('MCP endpoint returned an empty reply');
    return extractReply(body, res.headers.get('content-type') ?? '', frame.id as number);
  }

  request<T>(method: string, params?: Record<string, unknown>): Promise<T> {
    const id = this.nextId++;
    return this.post(
      { jsonrpc: '2.0', id, method, ...(params ? { params } : {}) },
      true,
    ) as Promise<T>;
  }

  notify(method: string, params?: Record<string, unknown>): Promise<unknown> {
    return this.post({ jsonrpc: '2.0', method, ...(params ? { params } : {}) }, false);
  }

  close(): void {
    /* nothing to tear down; each request is its own HTTP call */
  }
}

// -------------------------------------------------------------------- stdio

class StdioMcpTransport {
  private nextId = 1;
  private buf = '';
  private readonly pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private closed = false;

  private constructor(private readonly child: ReturnType<typeof spawn>) {
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => this.onData(chunk));
    child.stderr?.setEncoding('utf8');
    child.on('error', (err) => this.failAll(err));
    child.on('exit', (code) => this.failAll(new Error(`MCP stdio server exited (code=${code})`)));
  }

  static start(command: string, args: string[], timeoutMs: number): StdioMcpTransport {
    const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    const t = new StdioMcpTransport(child);
    // A server that never speaks is the common failure; surface it as a
    // timeout rather than hanging the request that started this.
    setTimeout(() => t.failAll(new Error(`MCP stdio server did not respond within ${timeoutMs}ms`)), timeoutMs);
    return t;
  }

  private onData(chunk: string): void {
    this.buf += chunk;
    let idx: number;
    while ((idx = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, idx).trim();
      this.buf = this.buf.slice(idx + 1);
      if (!line) continue;
      let frame: { id?: number; result?: unknown; error?: { message?: string } };
      try {
        frame = JSON.parse(line);
      } catch {
        continue; // a server is allowed to log noise to stdout; ignore it
      }
      if (frame.id === undefined) continue; // notification
      const waiter = this.pending.get(frame.id);
      if (!waiter) continue;
      this.pending.delete(frame.id);
      if (frame.error) waiter.reject(new Error(`MCP error: ${frame.error.message ?? 'unknown'}`));
      else waiter.resolve(frame.result);
    }
  }

  private failAll(err: Error): void {
    if (this.closed) return;
    for (const [, w] of this.pending) w.reject(err);
    this.pending.clear();
  }

  request<T>(method: string, params?: Record<string, unknown>): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.write({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) });
    });
  }

  notify(method: string, params?: Record<string, unknown>): void {
    this.write({ jsonrpc: '2.0', method, ...(params ? { params } : {}) });
  }

  private write(frame: Record<string, unknown>): void {
    if (!this.child.stdin?.writable) throw new Error('MCP stdio server stdin is not writable');
    this.child.stdin.write(JSON.stringify(frame) + '\n');
  }

  close(): void {
    this.closed = true;
    try {
      this.child.kill('SIGTERM');
    } catch {
      /* already gone */
    }
  }
}

// -------------------------------------------------------------- handshake

interface Transport {
  request<T>(method: string, params?: Record<string, unknown>): Promise<T>;
  notify(method: string, params?: Record<string, unknown>): Promise<unknown> | void;
  close(): void;
}

function buildTransport(
  config: McpServerConfig,
  headers: Record<string, string>,
  timeoutMs: number,
): Transport {
  if (config.transport === 'stdio') {
    if (!config.command) throw new Error('stdio MCP server needs a command');
    if (config.framing === 'contentLength') {
      // MCP's stdio transport is newline-delimited JSON; Content-Length is LSP.
      throw new Error('contentLength framing is not an MCP stdio transport');
    }
    return StdioMcpTransport.start(config.command, config.args ?? [], timeoutMs);
  }
  if (!config.url) throw new Error('streamableHttp MCP server needs a url');
  return new HttpMcpTransport(config.url, headers, timeoutMs);
}

/**
 * Complete an MCP handshake and read the tool list.
 *
 * The order matters and is not optional: `initialize` first, then the
 * `notifications/initialized` acknowledgement, and only then is any other
 * request legal. A server that has not seen the notification answers
 * `tools/list` with an error.
 */
export async function mcpHandshake(
  config: McpServerConfig,
  opts: { headers?: Record<string, string>; timeoutMs?: number } = {},
): Promise<McpHandshake> {
  const timeoutMs = opts.timeoutMs ?? 15_000;
  const transport = buildTransport(config, opts.headers ?? {}, timeoutMs);
  try {
    const init = await transport.request<{
      protocolVersion?: string;
      capabilities?: Record<string, unknown>;
      serverInfo?: { name?: string; version?: string; title?: string };
    }>('initialize', {
      protocolVersion: DEFAULT_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: CLIENT_INFO,
    });

    // Required before anything else is legal.
    await transport.notify('notifications/initialized');

    let tools: McpToolDefinition[] = [];
    let toolsUnavailable = false;
    try {
      const listed = await transport.request<{ tools?: McpToolDefinition[] }>('tools/list');
      tools = listed?.tools ?? [];
    } catch {
      // A server may legitimately expose no tools capability. That is not a
      // broken connector, so it must not fail the handshake.
      toolsUnavailable = true;
    }

    return {
      serverInfo: {
        name: init?.serverInfo?.name ?? 'unknown',
        version: init?.serverInfo?.version ?? '0',
        ...(init?.serverInfo?.title ? { title: init.serverInfo.title } : {}),
      },
      protocolVersion: init?.protocolVersion ?? DEFAULT_PROTOCOL_VERSION,
      capabilities: init?.capabilities ?? {},
      tools,
      toolsUnavailable,
    };
  } finally {
    transport.close();
  }
}

/** Call one tool on a user-supplied MCP server. */
export async function mcpCallTool(
  config: McpServerConfig,
  opts: { headers?: Record<string, string>; timeoutMs?: number },
  name: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  const timeoutMs = opts.timeoutMs ?? 60_000;
  const transport = buildTransport(config, opts.headers ?? {}, timeoutMs);
  try {
    await transport.request('initialize', {
      protocolVersion: DEFAULT_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: CLIENT_INFO,
    });
    await transport.notify('notifications/initialized');
    return await transport.request('tools/call', { name, arguments: args });
  } finally {
    transport.close();
  }
}
