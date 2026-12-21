import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Router, type Response } from 'express';
import { MspHost } from '../services/msp-client.js';
import { MspSessionState, type SessionViewState } from '../services/msp-state.js';
import { messages } from '../messages/runtime.js';
import { uuidv7 } from '../util/uuid.js';
import {
  CONNECTURE_MCP_NAME,
  connectureMcpServer,
  stdioEntrypoint,
  stdioEntrypointReady,
} from '../mcp/self-config.js';
import { enabledSessionMcpServers } from '../services/mcp-connector.js';
import type {
  ApprovalDecideResult,
  ApprovalMode,
  InitializeResult,
  ModelListResult,
  SessionMcpServerConfig,
  SessionListResult,
  SessionReadResult,
  SessionStartResult,
  TurnStartResult,
  UsageReadResult,
} from '../protocol.js';

export const mspRouter: Router = Router();
const mspState = new MspSessionState(() => messages().store.journal);

const PORT = Number(process.env.PORT ?? 8765);
const APPROVAL_MODES: ApprovalMode[] = ['allowAll', 'promptUnmatched', 'onRequest', 'denyUnmatched'];

/** One host per server process. Started lazily on first use. */
let host: MspHost | null = null;
/**
 * Last restart count seen from the host.
 *
 * Mirrored here because the host object is dropped on `stop()`, and a crash
 * that already happened is still worth reporting after the user shuts down.
 */
let restartsObserved = 0;

// ---------------------------------------------------------------- SSE fanout

/**
 * The host is wired ONCE, not per SSE subscriber.
 *
 * That matters after a crash: the client replaces its child and keeps emitting,
 * so a subscriber that had attached directly to the old host would go silently
 * deaf. Subscribers here are only sinks.
 */
const sseClients = new Set<Response>();

function broadcast(event: string, data: unknown): void {
  if (sseClients.size === 0) return;
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(payload);
    } catch {
      sseClients.delete(res);
    }
  }
}

/**
 * Folded view pushes are coalesced per session.
 *
 * A streaming turn emits `item/delta` many times a second; forwarding every one
 * as a full snapshot would waste the most bandwidth exactly when the transcript
 * is growing fastest. 120ms is below the perceptual threshold and collapses a
 * burst into one frame.
 */
const dirtySessions = new Set<string>();
let flushTimer: NodeJS.Timeout | null = null;

mspState.subscribe((sessionId) => {
  dirtySessions.add(sessionId);
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    const ids = [...dirtySessions];
    dirtySessions.clear();
    for (const id of ids) broadcast('state', serializeView(mspState.get(id)));
  }, 120);
  flushTimer.unref();
});

function serializeView(view: SessionViewState): Record<string, unknown> {
  return {
    sessionId: view.sessionId,
    viewCursor: view.viewCursor,
    items: view.items,
    approvals: view.approvals,
    userInputs: view.userInputs,
    status: view.status,
    attention: view.attention,
    todos: view.todos,
    goal: view.goal,
    model: view.model,
    usage: view.usage,
    context: view.context,
    gaps: view.gaps,
    seeded: view.seeded,
    updatedAt: view.updatedAt,
  };
}

// ------------------------------------------------------------ host plumbing

function wireHost(h: MspHost): void {
  h.on('notification', (frame: { method: string; params?: unknown }) => {
    mspState.apply(frame.method, frame.params);
    broadcast('notification', frame);
  });

  // Server-initiated requests carry the same payloads as their notification
  // twins, so they feed the same fold. The receipt is already sent by the host.
  h.on('serverRequest', (frame: { id: number | string; method: string; params?: unknown }) => {
    mspState.apply(frame.method, frame.params);
    broadcast('serverRequest', frame);
  });

  h.on('stderr', (text: string) => broadcast('stderr', { text }));

  h.on('ready', (info: InitializeResult) =>
    broadcast('host', {
      state: 'ready',
      server: `${info.serverInfo.name} ${info.serverInfo.version}`,
      schemaVersion: info.schema.version,
      schemaFingerprint: info.schema.fingerprint,
    }),
  );
  h.on('exit', (info: { code: number | null; signal: string | null }) =>
    broadcast('host', { state: 'exited', ...info }),
  );
  h.on('restartScheduled', (info: Record<string, unknown>) => {
    restartsObserved = Number(info.attempt ?? restartsObserved);
    broadcast('host', { state: 'restarting', ...info });
  });
  h.on('restarted', () => broadcast('host', { state: 'back' }));
  h.on('restartFailed', (err: unknown) =>
    broadcast('host', {
      state: 'restart-failed',
      error: err instanceof Error ? err.message : String(err),
    }),
  );
}

async function getHost(): Promise<MspHost> {
  if (!host) {
    // Muse updates itself in place, so a host that dies on its own is expected
    // rather than fatal. Restart it and let the view stream refill.
    host = new MspHost({ autoRestart: true });
    wireHost(host);
  }
  await host.start();
  return host;
}

// -------------------------------------------------------------- schema drift

/**
 * Muse auto-updates, which quietly invalidates the exported bundle in
 * `schema/`. Compare the checked-in fingerprint with the running binary's.
 */
function schemaDrift(): { bundled: string | null; live: string | null; drift: boolean } {
  const live = host?.initializeResult?.schema.fingerprint ?? null;
  let bundled: string | null = null;
  try {
    const manifestPath = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'schema', 'manifest.json');
    bundled = (JSON.parse(readFileSync(manifestPath, 'utf8')) as { fingerprint?: string }).fingerprint ?? null;
  } catch {
    bundled = null;
  }
  return { bundled, live, drift: Boolean(live && bundled && live !== bundled) };
}

// -------------------------------------------------------------------- routes

mspRouter.get('/status', (_req, res) => {
  const info: InitializeResult | null = host?.initializeResult ?? null;
  res.json({
    running: host?.isRunning ?? false,
    restartCount: restartsObserved,
    drift: schemaDrift(),
    host: info
      ? {
          name: info.serverInfo.name,
          version: info.serverInfo.version,
          museHome: info.museHome,
          platform: `${info.platformFamily}/${info.platformOs}`,
          durability: info.sessionDurability ?? null,
          schemaFingerprint: info.schema.fingerprint,
          schemaVersion: info.schema.version,
          userAgent: info.userAgent,
          // Without this grant, session/start rejects any mcpServers config.
          capabilitySessionMcp: (info.grantedCapabilities ?? []).includes('sessionMcp'),
          grantedCapabilities: info.grantedCapabilities ?? [],
        }
      : null,
  });
});

mspRouter.post('/start', async (_req, res) => {
  try {
    const h = await getHost();
    res.json({ ok: true, host: h.initializeResult });
  } catch (err) {
    res.status(502).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
});

mspRouter.post('/stop', async (_req, res) => {
  if (host) {
    await host.stop();
    host = null;
  }
  // Folded state belongs to the host that produced it; a stopped host makes it
  // stale, and showing a live transcript for a dead process is worse than none.
  for (const view of mspState.list()) mspState.drop(view.sessionId);
  res.json({ ok: true });
});

/**
 * The connector connecture mounts into its own Muse sessions.
 * Exposed so the GUI can show what will be injected.
 */
mspRouter.get('/self-connector', (_req, res) => {
  res.json({
    name: CONNECTURE_MCP_NAME,
    streamableHttp: connectureMcpServer({ port: PORT, transport: 'streamableHttp' }),
    stdio: connectureMcpServer({ port: PORT, transport: 'stdio' }),
    stdioEntrypoint: stdioEntrypoint(),
    // stdio needs `npm run build` first; streamableHttp needs the API running.
    stdioReady: stdioEntrypointReady(),
    toolPrefix: `mcp__${CONNECTURE_MCP_NAME}__`,
  });
});

/** Pending approvals and input prompts across every session — the badge source. */
mspRouter.get('/pending', (_req, res) => {
  res.json({
    approvals: mspState.allPendingApprovals(),
    userInputs: mspState.allPendingUserInputs(),
  });
});

/**
 * Pull the sessions' parked prompts.
 *
 * The view stream pushes `approval/requested` when a prompt OPENS, so anything
 * already parked before this client connected would otherwise be invisible —
 * exactly the state a GUI is in when it is reopened. `approval/listPending` is
 * the pull dual, and feeding its result through the same fold keeps one
 * representation of a pending approval.
 */
mspRouter.get('/sessions/:id/pending', async (req, res) => {
  try {
    const h = await getHost();
    const result = await h.request<{ approvals?: unknown[]; userInputs?: unknown[] }>(
      'approval/listPending',
      { sessionId: req.params.id },
    );
    for (const approval of result?.approvals ?? []) mspState.apply('approval/request', approval);
    for (const input of result?.userInputs ?? []) mspState.apply('userInput/request', input);
    const view = mspState.get(req.params.id);
    res.json({ approvals: view.approvals, userInputs: view.userInputs });
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

/** Subscription usage window; `usage: false` means the host has observed nothing yet. */
mspRouter.get('/usage', async (_req, res) => {
  try {
    const h = await getHost();
    const result = await h.request<UsageReadResult>('usage/read', {});
    res.json({ usage: result?.usage ?? null });
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

mspRouter.get('/schema', (_req, res) => {
  res.json(schemaDrift());
});

/** The folded view for one session, if we have folded anything for it. */
mspRouter.get('/state/:id', (req, res) => {
  const view = mspState.list().find((v) => v.sessionId === req.params.id);
  res.json({ view: view ? serializeView(view) : null });
});

/**
 * Re-read a session's history and reseed the fold.
 *
 * This is also the gap-recovery path: `view/gap` names a hole in the pushed
 * stream, and a re-read is the sanctioned re-anchor.
 */
mspRouter.post('/state/:id/refresh', async (req, res) => {
  try {
    const h = await getHost();
    const result = await h.request<SessionReadResult>('session/read', {
      sessionId: req.params.id,
      excludeItems: false,
    });
    mspState.seed(req.params.id, result.history?.items, result.viewCursor);
    mspState.seedSession(result.session);
    res.json({ ok: true, view: serializeView(mspState.get(req.params.id)) });
  } catch (err) {
    res.status(502).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
});

/**
 * Start a session with the connecture connector mounted, via the documented
 * wire path (`session/start` -> `config.mcpServers`). Requires the
 * `sessionMcp` capability, which the handshake requests up front.
 */
mspRouter.post('/sessions', async (req, res) => {
  try {
    const h = await getHost();
    if (!h.grantedCapabilities.includes('sessionMcp')) {
      res.status(502).json({
        error:
          'host did not grant the sessionMcp capability; MCP servers cannot be mounted on this host',
        grantedCapabilities: h.grantedCapabilities,
      });
      return;
    }

    const body = (req.body ?? {}) as {
      workspaceRoot?: string;
      transport?: 'streamableHttp' | 'stdio';
      approvalMode?: ApprovalMode;
      modelId?: string;
      mcpServers?: Record<string, SessionMcpServerConfig>;
      mountConnecture?: boolean;
      /**
       * Mount enabled MCP connectors natively as well as through connecture.
       * Off by default: their tools already arrive via the connecture mount,
       * and a native mount hands that session the stored token.
       */
      mountAddedMcp?: boolean;
    };

    const transport = body.transport === 'stdio' ? 'stdio' : 'streamableHttp';
    if (transport === 'stdio' && !stdioEntrypointReady()) {
      res.status(400).json({
        error: `stdio entrypoint not built: ${stdioEntrypoint()}. Run \`npm run build\` in server/.`,
      });
      return;
    }
    if (body.approvalMode && !APPROVAL_MODES.includes(body.approvalMode)) {
      res.status(400).json({ error: `approvalMode must be one of ${APPROVAL_MODES.join(', ')}` });
      return;
    }

    // Caller-supplied servers win; connecture is mounted unless opted out.
    const enabledAdded = enabledSessionMcpServers();
    const added = body.mountAddedMcp ? enabledAdded : {};
    const mcpServers: Record<string, SessionMcpServerConfig> = {
      ...(body.mountConnecture === false
        ? {}
        : { [CONNECTURE_MCP_NAME]: connectureMcpServer({ port: PORT, transport }) }),
      ...added,
      ...(body.mcpServers ?? {}),
    };

    const params: Record<string, unknown> = { commandId: uuidv7() };
    if (body.workspaceRoot) params.workspaceRoot = body.workspaceRoot;
    if (body.modelId) params.modelId = body.modelId;
    if (body.approvalMode) params.approvalMode = body.approvalMode;
    if (Object.keys(mcpServers).length > 0) params.config = { mcpServers };

    const result = await h.request<SessionStartResult>('session/start', params);
    if (result?.session?.sessionId) {
      mspState.seedSession(result.session);
      mspState.seed(result.session.sessionId, null, result.viewCursor);
    }
    res.json({
      ok: true,
      mounted: Object.keys(mcpServers),
      // Their tools are reachable through the connecture mount whether or not
      // they were mounted natively, so say so rather than imply otherwise.
      proxiedThroughConnecture: Object.keys(enabledAdded),
      session: result?.session ?? result,
    });
  } catch (err) {
    res.status(502).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
});

mspRouter.get('/models', async (_req, res) => {
  try {
    const h = await getHost();
    const result = await h.request<ModelListResult>('model/list', {});
    res.json(result);
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

mspRouter.get('/sessions', async (req, res) => {
  try {
    const h = await getHost();
    const limitRaw = Number(req.query.limit ?? 25);
    const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(limitRaw, 1), 200) : 25;
    const params: Record<string, unknown> = { limit };
    if (typeof req.query.workspaceRoot === 'string') params.workspaceRoot = req.query.workspaceRoot;
    const result = await h.request<SessionListResult>('session/list', params);
    for (const session of result.sessions ?? []) mspState.seedSession(session);
    res.json(result);
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

mspRouter.get('/sessions/:id', async (req, res) => {
  try {
    const h = await getHost();
    const result = await h.request<SessionReadResult>('session/read', {
      sessionId: req.params.id,
      excludeItems: false,
    });
    // Reading a session is also the seeding path: the transcript the GUI shows
    // is the same fold the live stream feeds.
    mspState.seed(req.params.id, result.history?.items, result.viewCursor);
    mspState.seedSession(result.session);
    res.json({ ...result, view: serializeView(mspState.get(req.params.id)) });
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

/** Start a turn on a session. */
mspRouter.post('/sessions/:id/turn', async (req, res) => {
  let finish: ((result?: TurnStartResult) => void) | undefined;
  try {
    const body = (req.body ?? {}) as {
      text?: unknown;
      displayText?: unknown;
      ifBusy?: unknown;
      reasoningEffort?: unknown;
    };
    const text = String(body.text ?? '').trim();
    if (!text) {
      res.status(400).json({ error: 'text is required' });
      return;
    }
    const ifBusy = ['queue', 'steer', 'reject'].includes(String(body.ifBusy))
      ? String(body.ifBusy)
      : 'queue';

    const commandId = uuidv7();
    const params: Record<string, unknown> = {
      sessionId: req.params.id,
      commandId,
      input: [{ type: 'text', text }],
      ifBusy,
    };
    // Transcript presentation is separate from what the model receives.
    if (typeof body.displayText === 'string' && body.displayText) params.displayText = body.displayText;
    if (typeof body.reasoningEffort === 'string' && body.reasoningEffort) {
      params.reasoningEffort = body.reasoningEffort;
    }

    finish = messages().store.journal.startTurn(req.params.id, commandId, text, mspState.get(req.params.id).model?.modelId);
    const h = await getHost();
    const result = await h.request<TurnStartResult>('turn/start', params);
    finish(result);
    res.json(result);
  } catch (err) {
    finish?.();
    res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

mspRouter.post('/sessions/:id/approval-mode', async (req, res) => {
  try {
    const h = await getHost();
    const mode = String((req.body as { mode?: unknown })?.mode ?? '');
    if (!APPROVAL_MODES.includes(mode as ApprovalMode)) {
      res.status(400).json({ error: `mode must be one of ${APPROVAL_MODES.join(', ')}` });
      return;
    }
    const result = await h.request('session/setApprovalMode', {
      sessionId: req.params.id,
      commandId: uuidv7(),
      mode,
    });
    res.json(result);
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

/**
 * Decide an approval.
 *
 * `requirementId` is the multi-stage race guard: it must equal the approval's
 * CURRENT one, or the host rejects the decision with -32053. When the caller
 * omits it we supply the one we folded, which is the common case for a GUI that
 * rendered the prompt.
 */
mspRouter.post('/approvals/:approvalId/decide', async (req, res) => {
  try {
    const h = await getHost();
    const body = req.body as {
      sessionId?: string;
      choiceId?: string;
      requirementId?: { approvalId: string; sourceIndex: number };
      feedback?: string;
    };
    if (!body.sessionId || !body.choiceId) {
      res.status(400).json({ error: 'sessionId and choiceId are required' });
      return;
    }

    const requirementId =
      body.requirementId ?? mspState.pendingApproval(body.sessionId, req.params.approvalId)?.currentRequirementId;
    if (!requirementId) {
      res.status(400).json({
        error: 'requirementId is required when the approval is not pending in the folded view',
      });
      return;
    }

    const result = await h.request<ApprovalDecideResult>('approval/decide', {
      sessionId: body.sessionId,
      approvalId: req.params.approvalId,
      choiceId: body.choiceId,
      requirementId,
      commandId: uuidv7(),
      ...(body.feedback ? { feedback: body.feedback } : {}),
    });
    res.json(result);
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

/** Answer a pending input prompt. */
mspRouter.post('/sessions/:id/user-input', async (req, res) => {
  let finish: ((ok: boolean) => void) | undefined;
  try {
    const body = (req.body ?? {}) as {
      userInputId?: string;
      answers?: unknown;
    };
    if (!body.userInputId || !Array.isArray(body.answers)) {
      res.status(400).json({ error: 'userInputId and an answers array are required' });
      return;
    }
    const commandId = uuidv7();
    finish = messages().store.journal.answer(req.params.id, body.userInputId, commandId, body.answers);
    const h = await getHost();
    const result = await h.request('userInput/answer', {
      sessionId: req.params.id,
      userInputId: body.userInputId,
      commandId,
      answers: body.answers,
    });
    finish(true);
    res.json(result);
  } catch (err) {
    finish?.(false);
    res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

/** Decline a pending input prompt; the tool resolves with a cancelled result. */
mspRouter.post('/sessions/:id/user-input/cancel', async (req, res) => {
  let finish: ((ok: boolean) => void) | undefined;
  try {
    const body = (req.body ?? {}) as { userInputId?: string; reason?: string };
    if (!body.userInputId) {
      res.status(400).json({ error: 'userInputId is required' });
      return;
    }
    const commandId = uuidv7();
    finish = messages().store.journal.answer(req.params.id, body.userInputId, commandId, [{ freeText: body.reason }], true);
    const h = await getHost();
    const result = await h.request('userInput/cancel', {
      sessionId: req.params.id,
      userInputId: body.userInputId,
      commandId,
      ...(body.reason ? { reason: body.reason } : {}),
    });
    finish(true);
    res.json(result);
  } catch (err) {
    finish?.(false);
    res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

/**
 * SSE stream of host frames and folded state — the view stream the GUI renders.
 * Kept deliberately generic: unknown methods are forwarded as-is so the client
 * can render them generically, which MSP requires anyway.
 *
 * A reconnect does not need to replay anything: `GET /state/:id` returns the
 * fold, which outlives the connection.
 */
mspRouter.get('/events', async (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write(': connected\n\n');

  try {
    await getHost();
  } catch (err) {
    res.write(
      `event: error\ndata: ${JSON.stringify({ message: err instanceof Error ? err.message : String(err) })}\n\n`,
    );
    res.end();
    return;
  }

  sseClients.add(res);
  // Tell the new subscriber where the host stands right now.
  const info = host?.initializeResult ?? null;
  res.write(
    `event: host\ndata: ${JSON.stringify({
      state: info ? 'ready' : 'down',
      server: info ? `${info.serverInfo.name} ${info.serverInfo.version}` : null,
      schemaVersion: info?.schema.version ?? null,
      schemaFingerprint: info?.schema.fingerprint ?? null,
    })}\n\n`,
  );

  const keepAlive = setInterval(() => res.write(': ping\n\n'), 15_000);
  keepAlive.unref();

  req.on('close', () => {
    clearInterval(keepAlive);
    sseClients.delete(res);
    res.end();
  });
});
