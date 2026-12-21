import { randomUUID } from 'node:crypto';
import { Router, type Request } from 'express';
import { busNoticeFrame, chatNoticeFrame, createMcpServer } from '../mcp/server.js';
import { watchChat } from '../messages/notifications.js';
import { activeAgent, ingestFrame, messages } from '../messages/runtime.js';
import { agentFromHeaders, isToolAllowed, scopeFromHeaders, scopesFromHeaders } from '../mcp/scope.js';
import { busNotifications } from '../services/bus-notifications.js';
import { PROXY_HEADER } from '../services/mcp-connector.js';
import { gateMuseAgent, listTokens, museAgent } from '../services/tokens.js';

export const mcpRouter: Router = Router();

/** One server instance per process; MCP state is per-host-connection anyway. */
const server = createMcpServer();

const SESSION_HEADER = 'mcp-session-id';

// A local mount can select a seat in its URL. The gate alone supplies the
// recipient for a published connection, including when the URL names someone else.
function recipient(req: Request) {
  const header = (name: string) => req.header(name);
  if (scopeFromHeaders(header) === 'full') {
    const agent = typeof req.query.agent === 'string' ? req.query.agent.trim() : '';
    return agent ? { agent, bus: true, chat: true, active: () => true } : null;
  }
  const agent = agentFromHeaders(header);
  const scopes = scopesFromHeaders(header);
  const id = header('x-connecture-token-id');
  if (!agent || !id || !scopes?.includes('mcp')) return null;
  const bus = scopes.includes('bus:read') && isToolAllowed('connecture_bus_read', 'public', scopes);
  const chat = scopes.includes('chat') && isToolAllowed('connecture_chat_inbox', 'public', scopes);
  if (!bus && !chat) return null;
  // An SSE connection can outlive the token that opened it.
  const active = () => listTokens().some((token) =>
    token.id === id && !token.revokedAt && token.agent === agent &&
    token.scopes.includes('mcp') && (!bus || token.scopes.includes('bus:read')) && (!chat || token.scopes.includes('chat')));
  return { agent, bus, chat, active };
}

// A client controls its own logging level, even when two mounts share a token.
const quiet = new Set<string>();
function sessionKey(req: Request, session: string): string {
  return JSON.stringify([req.header('x-connecture-token-id') ?? null, session]);
}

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
  const agent = scope === 'public' ? agentFromHeaders((name) => req.header(name))
    : typeof req.query.agent === 'string' ? req.query.agent.trim() : null;
  const binding = () => activeAgent(scope === 'public'
    ? gateMuseAgent(req.header('x-connecture-token-id'), agent, req.header('x-connecture-muse-proof'))
    : museAgent(/^Bearer\s+(\S+)$/i.exec(req.header('authorization') ?? '')?.[1]));
  const setNotices = recipient(req) ? (enabled: boolean) => {
    const key = sessionKey(req, sessionId);
    if (enabled) quiet.delete(key);
    else {
      quiet.add(key);
      if (quiet.size > 1_000) quiet.delete(quiet.values().next().value!);
    }
  } : undefined;

  const responses: unknown[] = [];
  for (const frame of frames) {
    try {
      const response = await server.handle(frame, { allowProxy: !fromProxy, scope, scopes, agent, setNotices, museAgent: binding });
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
 * GET is the server-to-client SSE channel. A bound recipient gets a standard
 * MCP log notification for each direct post or chat item. Other hosts keep their ping stream.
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
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write(': connected\n\n');
  const target = recipient(req);
  const key = sessionKey(req, req.header(SESSION_HEADER) ?? '');
  const send = (frame: unknown) => {
    if (res.writableEnded || res.destroyed) return;
    if (!target?.active()) return res.end();
    if (quiet.has(key)) return;
    res.write(`event: message\ndata: ${JSON.stringify(frame)}\n\n`);
  };
  const stopBus = target?.bus ? busNotifications.watch(target.agent, (notice, frame) => {
    if (target.chat) ingestFrame(frame);
    send(busNoticeFrame(notice));
  }) : null;
  const stopChat = target?.chat
    ? watchChat(messages(), target.agent, target.bus, (notice) => send(chatNoticeFrame(notice))) : null;
  const keepAlive = setInterval(() => {
    if (res.writableEnded || res.destroyed) return;
    if (target && !target.active()) return res.end();
    res.write(': ping\n\n');
  }, 15_000);
  res.on('close', () => {
    clearInterval(keepAlive);
    stopBus?.();
    stopChat?.();
  });
});

mcpRouter.delete('/', (req, res) => {
  quiet.delete(sessionKey(req, req.header(SESSION_HEADER) ?? ''));
  res.status(204).end();
});
