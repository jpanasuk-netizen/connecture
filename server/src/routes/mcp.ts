import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { createMcpServer } from '../mcp/server.js';
import { agentFromHeaders, scopeFromHeaders, scopesFromHeaders } from '../mcp/scope.js';
import { PROXY_HEADER } from '../services/mcp-connector.js';

export const mcpRouter: Router = Router();

/** One server instance per process; MCP state is per-host-connection anyway. */
const server = createMcpServer();

const SESSION_HEADER = 'mcp-session-id';

/**
 * Streamable-HTTP MCP transport.
 *
 * A client POSTs one JSON-RPC frame (or a batch) and gets JSON back.
 * Notifications produce 202 with no body, which is what the spec expects.
 * Everything else — initialize, tools/list, tools/call — is a normal request.
 */
mcpRouter.post('/', async (req, res) => {
  const body = req.body as unknown;
  const frames = Array.isArray(body) ? body : [body];

  if (frames.length === 0) {
    res.status(400).json({ error: 'empty request body' });
    return;
  }

  // Diagnostic: which host is calling, and what transport does it want?
  const firstFrame = frames[0] as { method?: string } | undefined;
  console.log(
    `[mcp] method=${firstFrame?.method ?? 'batch'} accept=${req.header('accept') ?? '-'} ua=${(req.header('user-agent') ?? '-').slice(0, 48)}`,
  );

  // Echo an existing session, or mint one — some clients require the header.
  const incoming = req.header(SESSION_HEADER);
  const sessionId = incoming ?? randomUUID();
  res.setHeader(SESSION_HEADER, sessionId);

  // A request carrying this header came from connecture proxying for another
  // host. Re-exporting other MCP servers here would let a connector pointed
  // back at us recurse until the process runs out of memory, so it stops here.
  const fromProxy = req.header(PROXY_HEADER) === '1';
  if (fromProxy) console.log('[mcp] proxied request: not re-exporting other MCP servers');

  // The gate marks everything it forwards as published, which narrows the tool
  // surface. A direct loopback caller sends no such header and keeps the full
  // set — see mcp/scope.ts for why that direction is the safe one.
  const scope = scopeFromHeaders((name) => req.header(name));
  // The token's own privileges ride along, so the published surface matches the
  // credential that presented itself: a read-only token cannot even see the
  // write tools, while a bus:write token gets them.
  const scopes = scopesFromHeaders((name) => req.header(name));
  // Who the token is bound to. Only read for a published request: a loopback
  // caller sends no such header, and there the chat tools take `as` on trust.
  const agent = scope === 'public' ? agentFromHeaders((name) => req.header(name)) : null;

  const responses: unknown[] = [];
  for (const frame of frames) {
    try {
      const response = await server.handle(frame, { allowProxy: !fromProxy, scope, scopes, agent });
      if (response) responses.push(response);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const id = (frame as { id?: number | string })?.id ?? null;
      responses.push({ jsonrpc: '2.0', id, error: { code: -32603, message } });
    }
  }

  if (responses.length === 0) {
    // All frames were notifications.
    res.status(202).end();
    return;
  }

  res.json(Array.isArray(body) ? responses : responses[0]);
});

/**
 * GET is the server-to-client SSE channel. Connecture pushes nothing on its
 * own, so this holds the connection open with keep-alives for hosts that
 * insist on opening the stream.
 */
mcpRouter.get('/', (req, res) => {
  if (!req.accepts('text/event-stream')) {
    res.json({
      server: server.serverInfo,
      protocolVersion: server.protocolVersion,
      transport: 'streamable-http',
      hint: 'POST JSON-RPC 2.0 to this endpoint. GET with Accept: text/event-stream opens the SSE channel.',
    });
    return;
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write(': connected\n\n');
  const keepAlive = setInterval(() => res.write(': ping\n\n'), 15_000);
  req.on('close', () => {
    clearInterval(keepAlive);
    res.end();
  });
});

mcpRouter.delete('/', (_req, res) => {
  // Session teardown is a no-op here; connections are stateless.
  res.status(204).end();
});
