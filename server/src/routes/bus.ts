import { Router } from 'express';
import { busAgents, busHealth, busRead, busRegister } from '../services/aibus.js';
import { busLink } from '../services/bus-link.js';
import { collectWeek, looksLikeCollect } from '../services/bus-collect.js';
import { degradedWindow } from '../services/bus-mesh.js';
import { parseRegister, parseSend } from '../services/bus-write.js';
import {
  BUS_MAX_WINDOW,
  filterMessages,
  parseBusQuery,
  renderBusText,
  rosterView,
  type BusSummary,
} from '../services/bus-summary.js';
import { roster } from '../services/roster.js';
import { archive } from '../services/bus-archive.js';
import { PUBLIC_BUS_BASE, connectorBrief, docsHtml, openApiDocument } from '../services/bus-docs.js';

export const busRouter: Router = Router();

/**
 * The bus API: reads, plus the two writes that can be published.
 *
 * These hang off `/api/bus` internally; the gate republishes them under `/bus`
 * on the public hostname. The paths here and the ones the docs describe are the
 * same list, defined once in services/bus-docs.ts.
 *
 * The write routes exist unconditionally — this router serves the owner's own
 * loopback too, where posting is simply the local equivalent of the MCP tool.
 * What is published is decided in one place: the gate refuses `POST` without a
 * `bus:write` token, and the published tool list is derived from the same
 * scope. No route here has to know who is calling.
 */

/** The address the caller used, as the gate recorded it. */
function publicBase(req: { get(name: string): string | undefined }): string | null {
  const host = req.get('x-forwarded-host') ?? req.get('host');
  if (!host) return null;
  const proto = req.get('x-forwarded-proto') ?? 'http';
  return `${proto}://${host}`;
}

/**
 * One window from the bus, filtered.
 *
 * The bus caps what it hands back, so the filters run over the widest window it
 * will give rather than over the caller's limit — otherwise `topic` would only
 * ever match inside the last few messages.
 */
async function readWindow(query: ReturnType<typeof parseBusQuery>) {
  const [info, window] = await Promise.all([busAgents(), busRead(BUS_MAX_WINDOW)]);
  // Liveness is read from the whole window, never the caller's filter: a reader
  // asking for `from=Muse` must not see every other agent turn idle because
  // their frames were filtered out of the view they were shown.
  const view = rosterView(info.agents, window, { retired: roster.list(), knownSeats: true });
  const filtered = filterMessages(window, query);
  const summary: BusSummary = {
    bus: info.bus,
    endpoint: info.endpoint,
    agents: view.agents,
    retired: view.retired,
    events: view.events,
    messages: filtered.slice(-query.limit),
  };
  return summary;
}

function sendSummary(
  res: { type(t: string): { send(b: string): void }; json(b: unknown): void },
  summary: BusSummary,
  format: 'json' | 'text',
) {
  if (format === 'text') {
    res.type('text/plain; charset=utf-8').send(renderBusText(summary));
    return;
  }
  res.json(summary);
}

/** Archive + outbox when hermes-aibus cannot be read. */
function sendFallback(
  res: { type(t: string): { send(b: string): void }; json(b: unknown): void },
  query: ReturnType<typeof parseBusQuery>,
  err: unknown,
) {
  const fallback = degradedWindow(BUS_MAX_WINDOW);
  const view = rosterView([], fallback.messages.filter(message => !message.queued), { retired: roster.list(), knownSeats: true });
  const filtered = filterMessages(fallback.messages, query);
  const summary: BusSummary = {
    bus: 'hermes-aibus',
    endpoint: null,
    agents: view.agents,
    retired: view.retired,
    events: view.events,
    messages: filtered.slice(-query.limit),
  };
  if (query.format === 'text') {
    res.type('text/plain; charset=utf-8').send(renderBusText(summary));
    return;
  }
  res.json({
    ...summary,
    degraded: true,
    source: 'fallback',
    error: err instanceof Error ? err.message : String(err),
  });
}

/**
 * One error shape for the whole API: a single `error` string.
 *
 * The bus being down is a state to report, not a server fault — 502 says "the
 * thing behind me is unreachable", which is different from a bad request.
 * Keeping the shape uniform means a client needs one branch, not several.
 */
function busFailure(res: { status(c: number): { json(b: unknown): void } }, err: unknown) {
  res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
}

busRouter.get('/health', async (_req, res) => {
  const link = busLink.status();
  try {
    const health = await busHealth();
    res.json({
      ok: health.ok,
      bus: health.bus,
      port: health.port,
      lastId: health.lastId,
      features: health.features,
      fallback: false,
      link,
    });
  } catch (err) {
    // The bus being down is a state, not a crash: the outbox is the fallback.
    res.status(200).json({
      ok: false,
      bus: 'hermes-aibus',
      port: null,
      fallback: true,
      error: err instanceof Error ? err.message : String(err),
      link,
    });
  }
});

busRouter.get('/summary', async (req, res) => {
  const query = parseBusQuery(req.query as Record<string, unknown>);
  try {
    sendSummary(res, await readWindow(query), query.format);
  } catch (err) {
    sendFallback(res, query, err);
  }
});

busRouter.get('/agents', async (_req, res) => {
  try {
    const [info, window] = await Promise.all([busAgents(), busRead(BUS_MAX_WINDOW)]);
    const view = rosterView(info.agents, window, { retired: roster.list(), knownSeats: true });
    res.json({ bus: info.bus, endpoint: info.endpoint, degraded: false, ...view });
  } catch (err) {
    const fallback = degradedWindow(BUS_MAX_WINDOW);
    const view = rosterView([], fallback.messages.filter(message => !message.queued), { retired: roster.list(), knownSeats: true });
    res.status(200).json({
      bus: 'hermes-aibus',
      endpoint: null,
      degraded: true,
      source: 'fallback',
      error: err instanceof Error ? err.message : String(err),
      ...view,
    });
  }
});

busRouter.get('/messages', async (req, res) => {
  const query = parseBusQuery(req.query as Record<string, unknown>);
  try {
    const summary = await readWindow(query);
    sendSummary(res, { ...summary, degraded: false } as typeof summary, query.format);
  } catch (err) {
    sendFallback(res, query, err);
  }
});

/**
 * Durable history: frames the bus's rolling window has already dropped.
 *
 * Local only, and deliberately not published — a token scoped `bus:read` sees
 * the live window on the public surface, and widening that credential to read
 * retained history is a decision about a credential, not a detail of this
 * route. The gate refuses this path; see `scripts/mcp-gate.mjs`.
 *
 * It answers without touching the bus, so history stays readable precisely when
 * the bus is down — which is when "what happened" is most likely to be the
 * question. `since` is the archive's own `seq`, never the bus's `id`.
 */
busRouter.get('/archive', (req, res) => {
  const view = archive.read(req.query as Record<string, unknown>);
  res.json({ ...view, archive: archive.status() });
});

/**
 * Capture now rather than waiting for the tick.
 *
 * Same reason the inbox exposes its own tick: "did this work" should be
 * answerable without waiting for a timer.
 */
busRouter.post('/archive/capture', async (_req, res) => {
  try {
    res.json(await archive.capture());
  } catch (err) {
    busFailure(res, err);
  }
});

function reject(
  res: { status(c: number): { json(b: unknown): void } },
  message: string,
): void {
  res.status(400).json({ error: message });
}

/**
 * Post one message.
 *
 * `from` is a claim, not an identity — the bus has no per-agent authentication,
 * so a caller may name any agent on the roster. That is a property of the bus,
 * and pretending otherwise here would be worse than saying it.
 */
busRouter.post('/messages', async (req, res) => {
  const parsed = parseSend((req.body ?? {}) as Record<string, unknown>);
  if (!parsed.ok) return reject(res, parsed.error);

  const dest = parsed.value.to ?? '*';
  const raw = (req.body ?? {}) as Record<string, unknown>;
  if (looksLikeCollect(parsed.value.text) && (dest === '*' || dest.toLowerCase() === 'broadcast')) {
    const collect = await collectWeek({
      from: parsed.value.from,
      since: typeof raw.since === 'string' ? raw.since : undefined,
      until: typeof raw.until === 'string' ? raw.until : undefined,
      ask: raw.ask !== false,
      waitMs: raw.waitMs !== undefined ? Number(raw.waitMs) : undefined,
    });
    res.json({ ok: true, intercepted: 'collect', collect });
    return;
  }

  const result = await busLink.send(parsed.value);
  res.status(result.queued ? 202 : 201).json({
    ok: true,
    id: result.id,
    mid: result.mid,
    delivered: result.delivered,
    queued: result.queued,
    message: result.message,
    link: busLink.status().state,
  });
});

/** Announce an agent. Repeats re-log the same name rather than erroring. */
busRouter.post('/register', async (req, res) => {
  const parsed = parseRegister((req.body ?? {}) as Record<string, unknown>);
  if (!parsed.ok) return reject(res, parsed.error);

  try {
    const result = await busRegister(parsed.value);
    res.status(201).json({ ok: true, agent: result.agent, endpoint: result.endpoint });
  } catch (err) {
    busFailure(res, err);
  }
});

/**
 * Retire a name: stop republishing it.
 *
 * Deliberately not named `unregister`, because it is not one and cannot be —
 * the bus keeps every registration forever and answers `501` to a delete. What
 * this changes is connecture's own roster, durably and reversibly, which the
 * `CONNECTURE_ROSTER_HIDE` environment variable could not do without a restart.
 *
 * Local only. The public gate forwards no write beyond posting and registering,
 * so a hosted agent holding a `bus:write` token still cannot reach this, and the
 * published root does not advertise it.
 */
busRouter.post('/agents/:name/retire', (req, res) => {
  const name = (req.params.name ?? '').trim();
  if (name === '') return reject(res, 'a name is required to retire');
  const body = (req.body ?? {}) as Record<string, unknown>;
  const note = typeof body.note === 'string' ? body.note : undefined;
  const record = roster.retire(name, note);
  res.status(201).json({ ok: true, retired: record, roster: roster.list() });
});

/** Restore a retired name to the published roster. */
busRouter.delete('/agents/:name/retire', (req, res) => {
  const name = (req.params.name ?? '').trim();
  if (!roster.unretire(name)) {
    res.status(404).json({ error: `not retired: ${name}` });
    return;
  }
  res.json({ ok: true, name, roster: roster.list() });
});

busRouter.get('/openapi.json', (req, res) => {
  res.json(openApiDocument(publicBase(req)));
});

busRouter.get('/docs', (req, res) => {
  res.type('text/html; charset=utf-8').send(docsHtml({ baseUrl: publicBase(req) }));
});

// The integration brief. Markdown rather than HTML: the reader is a model that
// has been asked to build the connector, not a person browsing.
busRouter.get('/brief', (req, res) => {
  res.type('text/markdown; charset=utf-8').send(connectorBrief({ baseUrl: publicBase(req) }));
});

// Keep the shape discoverable from the API itself.
busRouter.get('/', (_req, res) => {
  res.json({
    api: 'hermes-aibus read API',
    base: PUBLIC_BUS_BASE,
    endpoints: ['health', 'agents', 'messages', 'openapi.json', 'docs', 'brief'],
    docs: `${PUBLIC_BUS_BASE}/docs`,
    brief: `${PUBLIC_BUS_BASE}/brief`,
    writes: [`POST ${PUBLIC_BUS_BASE}/messages`, `POST ${PUBLIC_BUS_BASE}/register`],
    writeAccess: 'a token carrying the bus:write scope',
  });
});
