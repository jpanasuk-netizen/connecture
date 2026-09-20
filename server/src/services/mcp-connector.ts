import { customStore, authHeadersFor } from '../custom.js';
import { store } from '../store.js';
import type { CustomConnectorDef } from '../types.js';
import { mcpCallTool, mcpHandshake, type McpHandshake } from './mcp-peer.js';
import type { McpToolDefinition } from '../mcp/protocol.js';
import type { SessionMcpServerConfig } from '../protocol.js';

/**
 * An existing MCP server, mounted through connecture.
 *
 * The user supplies a hosted endpoint (or a stdio command); connecture
 * handshakes with it and re-exports its tools, so a host that can only mount
 * one MCP server still reaches all of them. Tools keep their own names inside
 * the export and are namespaced by connector id on the way out.
 *
 * Handshakes are cached because `tools/list` is called by every host that
 * mounts connecture, and a stdio server would otherwise be respawned each time.
 */

const TTL_MS = 5 * 60_000;

interface CacheEntry {
  at: number;
  handshake: McpHandshake;
}

const cache = new Map<string, CacheEntry>();

export function invalidateMcpHandshake(id?: string): void {
  if (id) cache.delete(id);
  else cache.clear();
}

function timeoutFor(config: CustomConnectorDef['mcp']): number {
  return config?.transport === 'stdio' ? 20_000 : 15_000;
}

/**
 * Marks an outgoing request as connecture proxying for someone else.
 *
 * A connector can point at connecture's own MCP endpoint — a legitimate way to
 * self-test, and also what a careless loop looks like. The receiving end sees
 * this and declines to proxy onward, so the chain terminates at one hop
 * instead of recursing until the process dies.
 */
export const PROXY_HEADER = 'x-connecture-proxy';

function headersFor(def: CustomConnectorDef): Record<string, string> {
  return { ...authHeadersFor(def, store.get(def.id).credentials), [PROXY_HEADER]: '1' };
}

/** Handshake with a connector's server, from cache when it is still fresh. */
export async function handshake(
  def: CustomConnectorDef,
  opts: { refresh?: boolean } = {},
): Promise<McpHandshake> {
  if (!def.mcp) throw new Error(`${def.id} is not an MCP connector`);
  const cached = cache.get(def.id);
  if (!opts.refresh && cached && Date.now() - cached.at < TTL_MS) return cached.handshake;

  const result = await mcpHandshake(def.mcp, {
    headers: headersFor(def),
    timeoutMs: timeoutFor(def.mcp),
  });
  cache.set(def.id, { at: Date.now(), handshake: result });
  return result;
}

/**
 * The namespaced, host-visible name for one of a remote server's tools.
 *
 * The connector's id is the namespace, so two MCP servers can both expose
 * `search` without colliding.
 */
export function proxyToolName(def: CustomConnectorDef, toolName: string): string {
  const safe = toolName.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 40);
  return `connecture_${def.id}_${safe}`;
}

export interface ProxiedTool {
  def: CustomConnectorDef;
  /** The name the *remote* server knows this tool by. */
  remoteName: string;
  tool: McpToolDefinition;
}

/**
 * Every tool on every enabled MCP connector, namespaced.
 *
 * A server that fails to handshake is reported rather than thrown, so one
 * unreachable endpoint cannot empty the whole tool list.
 */
export async function proxiedTools(): Promise<{
  tools: ProxiedTool[];
  failures: { id: string; error: string }[];
}> {
  const list = customStore.list().filter((d) => d.kind === 'mcp' && store.get(d.id).enabled);
  const tools: ProxiedTool[] = [];
  const failures: { id: string; error: string }[] = [];
  const used = new Set<string>();

  for (const def of list) {
    let hs: McpHandshake;
    try {
      hs = await handshake(def);
    } catch (err) {
      failures.push({ id: def.id, error: err instanceof Error ? err.message : String(err) });
      continue;
    }

    for (const tool of hs.tools) {
      if (!tool?.name) continue;
      let name = proxyToolName(def, tool.name);
      let n = 2;
      while (used.has(name)) {
        name = `${proxyToolName(def, tool.name).slice(0, 56)}_${n++}`;
      }
      used.add(name);

      tools.push({
        def,
        remoteName: tool.name,
        tool: {
          ...tool,
          name,
          title: tool.title ?? tool.name,
          description: `${tool.description || tool.name} (via ${def.name})`,
          // Pass the remote schema through untouched: rewriting someone else's
          // input contract would silently change what calls are valid.
          inputSchema: tool.inputSchema ?? { type: 'object', properties: {} },
        },
      });
    }
  }

  return { tools, failures };
}

/**
 * Enabled MCP connectors, shaped for `session/start`'s `config.mcpServers`.
 *
 * This is *not* how they normally reach Muse. Their tools are already part of
 * connecture's own tool list (see `proxiedTools`), so a host that mounts
 * connecture gets them without connecting to anything else — and without ever
 * being handed the credentials. Native mounting is offered for hosts the user
 * wants talking to the server directly, and it does put the stored token into
 * that session's config, which is why it is opt-in rather than automatic.
 */
export function enabledSessionMcpServers(): Record<string, SessionMcpServerConfig> {
  const out: Record<string, SessionMcpServerConfig> = {};
  for (const def of customStore.list()) {
    if (def.kind !== 'mcp' || !def.mcp || !store.get(def.id).enabled) continue;
    const headers = headersFor(def);

    out[def.id] =
      def.mcp.transport === 'stdio'
        ? {
            transport: 'stdio',
            command: def.mcp.command ?? '',
            args: def.mcp.args ?? [],
            // Our own server framing is newline-delimited JSON, and an added
            // stdio server is assumed to match unless it says otherwise.
            framing: def.mcp.framing === 'contentLength' ? 'contentLength' : 'lineDelimitedJson',
            mode: 'optional',
          }
        : {
            transport: 'streamableHttp',
            url: def.mcp.url ?? '',
            ...(Object.keys(headers).length > 0 ? { headers } : {}),
            mode: 'optional',
          };
  }
  return out;
}

/** Resolve a namespaced tool name back to its connector and remote name. */
export async function resolveProxiedTool(
  name: string,
): Promise<{ def: CustomConnectorDef; remoteName: string } | undefined> {
  const { tools } = await proxiedTools();
  const hit = tools.find((t) => t.tool.name === name);
  return hit ? { def: hit.def, remoteName: hit.remoteName } : undefined;
}

/** Call a tool on a connector's server, passing the remote its own name. */
export async function callProxiedTool(
  def: CustomConnectorDef,
  remoteName: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  if (!def.mcp) throw new Error(`${def.id} is not an MCP connector`);
  return mcpCallTool(
    def.mcp,
    { headers: headersFor(def), timeoutMs: 60_000 },
    remoteName,
    args,
  );
}