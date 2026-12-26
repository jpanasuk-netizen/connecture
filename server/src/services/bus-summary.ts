import {retiredSeat} from './seats.js';
import type { BusAgent, BusMessage } from './aibus.js';
import type { Retirement } from './roster.js';
import { SEATS, seatKey, seatSpec } from './seats.js';

/**
 * A compact view of the bus, for readers that cannot mount MCP.
 *
 * A hosted agent with only a fetch tool can still read the crew if the bus is
 * rendered as something a model reads well. That is the whole point of this
 * module: the formatting lives here, away from the HTTP route, so it can be
 * tested without a bus to talk to.
 */

export interface BusSummary {
  bus: string;
  endpoint: string | null;
  /** Rows may carry `activity` when they come from `rosterView`. */
  agents: BusAgent[];
  messages: BusMessage[];
  /** Names on the bus that connecture declines to republish. */
  retired?: RetiredName[];
  /** Registration events the bus holds, repeats included. */
  events?: number;
}

/**
 * Names to leave out of the roster.
 *
 * The bus has no unregister. Asked directly, it reports its whole surface as
 * `POST /v1/messages`, `GET /v1/messages`, `POST /v1/register` — DELETE answers
 * 501 — so anything that ever registered is in the roster permanently, including
 * a name someone tried and abandoned. The record cannot be deleted; declining to
 * republish it is the only lever available, so this is that lever.
 */
export function hiddenAgents(): string[] {
  return (process.env.CONNECTURE_ROSTER_HIDE ?? '')
    .split(',')
    .map((name) => name.trim().toLowerCase())
    .filter((name) => name !== '');
}

/** Case-insensitive, so a roster does not reorder itself between machines on a different collation. */
function byNameAsc(a: string, b: string): number {
  return a.toLowerCase().localeCompare(b.toLowerCase());
}

/**
 * The newest registration per name, hidden names already removed.
 *
 * The bus records every registration as its own entry, so an agent that
 * restarted appears repeatedly; the roster should read as a roster. Keyed by
 * the exact name, so two casings stay two rows the way the bus wrote them.
 */
function collapseLatest(agents: readonly BusAgent[], hidden: ReadonlySet<string>): Map<string, BusAgent> {
  const byName = new Map<string, BusAgent>();
  for (const agent of agents) {
    const name = typeof agent.agent === 'string' ? agent.agent : '';
    if (!name || retiredSeat(name)) continue;
    if (hidden.has(name.toLowerCase())) continue;
    const previous = byName.get(name);
    // Later registrations win; a missing timestamp loses to a present one.
    const newer = !previous || Number(agent.ts ?? 0) >= Number(previous.ts ?? 0);
    if (newer) byName.set(name, agent);
  }
  return byName;
}

/** Names to hide, normalised the same way whether they came from the caller or the env. */
function hiddenSet(names: readonly string[]): Set<string> {
  // Normalise the caller's list too, not just the one from the environment:
  // `hide: ['HERMES']` silently hiding nothing is the kind of bug that looks
  // like the feature not working.
  return new Set(
    names.map((name) => name.trim().toLowerCase()).filter((name) => name !== ''),
  );
}

/**
 * The latest registration per agent name.
 *
 * The bus records every registration as its own entry, so an agent that
 * restarted appears repeatedly; the roster should read as a roster.
 */
export function latestAgents(
  agents: readonly BusAgent[],
  opts: { hide?: string[] } = {},
): BusAgent[] {
  const hidden = hiddenSet(opts.hide ?? hiddenAgents());
  return [...collapseLatest(agents, hidden).values()].sort((a, b) =>
    byNameAsc(String(a.agent ?? ''), String(b.agent ?? '')),
  );
}

/**
 * Whether a name is still showing up: spoken recently, quiet a while, or long
 * gone but impossible for the bus to forget.
 */
export type Activity = 'live' | 'idle' | 'stale' | 'unseen';

/** Seen this recently: the agent is around. */
export const LIVE_WINDOW_MS = 10 * 60_000;
/** Seen within this: quiet, but not yet stale. Older than this: stale. */
export const STALE_AFTER_MS = 6 * 60 * 60_000;

export interface RosterEntry extends BusAgent {
  activity: Activity;
  /** Configured seats can be listed without pretending they registered. */
  registered?: boolean;
  label?: string;
  /** When the name was last seen, ISO 8601, or null when the bus carried no timestamp. */
  lastSeenAt: string | null;
  /** Highest message id this name was the actor of in the window, or null. */
  lastMessageId: number | null;
}

/** A name the bus still holds that connecture declines to republish. */
export interface RetiredName {
  name: string;
  note: string | null;
  /** When connecture was told to hold it back; null when it came from the environment. */
  retiredAt: string | null;
}

export interface RosterView {
  agents: RosterEntry[];
  /** Suppressed names that are actually on the bus, with the reason if we know one. */
  retired: RetiredName[];
  /** Registration events the bus holds, repeats included. */
  events: number;
}

/**
 * The bus reports `ts` in Unix seconds, as a float. Values far above that range
 * are already milliseconds; accepting both costs nothing here and avoids
 * stamping every agent as last seen in 1970 if the bus ever changes units.
 */
export function timestampToMs(ts: unknown): number | null {
  const value = Number(ts);
  if (!Number.isFinite(value) || value <= 0) return null;
  return value > 1e11 ? value : value * 1000;
}

function activityAt(lastSeenMs: number | null, appearsInWindow: boolean, now: number): Activity {
  // No timestamp on any frame. Presence in the window is then the only evidence
  // there is, and it is real evidence: a frame in the newest window is recent by
  // construction. Absent that, the name is on the bus and nothing more.
  if (lastSeenMs === null) return appearsInWindow ? 'live' : 'stale';
  const age = now - lastSeenMs;
  if (age <= LIVE_WINDOW_MS) return 'live';
  if (age <= STALE_AFTER_MS) return 'idle';
  return 'stale';
}

/**
 * The roster as connecture publishes it: one row per name, each marked with
 * whether that name is still around.
 *
 * Liveness is real, not a guess. The bus stamps every registration and message
 * with `ts` (Unix seconds), so an agent's last-seen time is the newest stamp it
 * carries — from its own traffic or from its registration. Anything seen inside
 * `LIVE_WINDOW_MS` is live, inside `STALE_AFTER_MS` is idle, and older than that
 * is stale: a name the bus cannot forget but which nothing has used in hours.
 *
 * Retired names are reported rather than dropped. A reader told that three names
 * are held back knows the bus knows more agents than the roster shows, which is
 * exactly the thing a silently-filtered list hides.
 */
export function rosterView(
  agents: readonly BusAgent[],
  messages: readonly BusMessage[],
  opts: {
    hide?: readonly string[];
    retired?: readonly Retirement[];
    /** Wall clock in ms, injected so the classification is testable. */
    now?: number;
    /** Publish configured seats as well as observed registrations. */
    knownSeats?: boolean;
  } = {},
): RosterView {
  const now = opts.now ?? Date.now();
  const retiredRecords = opts.retired ?? [];
  // The environment list is the baseline, so a retirement from the store is
  // added to it rather than replacing it — otherwise adding the first retirement
  // would resurrect every name the env var had been hiding.
  const keyFor = (name: string) => opts.knownSeats ? seatKey(name) : name.trim().toLowerCase();
  const hidden = hiddenSet([...(opts.hide ?? hiddenAgents()), ...retiredRecords.map((r) => r.name)].map(keyFor));
  const retiredByKey = new Map(retiredRecords.map((r) => [keyFor(r.name), r]));
  const registrations = opts.knownSeats ? agents.map(agent => {
    const spec = seatSpec(agent.agent ?? '');
    return spec ? { ...agent, agent: spec.seat } : agent;
  }) : agents;
  const rows = collapseLatest(registrations, hidden);
  const registered = new Set([...rows.keys()]);
  if (opts.knownSeats) {
    for (const spec of SEATS) {
      if (!rows.has(spec.seat) && !hidden.has(spec.seat)) rows.set(spec.seat, { agent: spec.seat });
    }
  }

  // Last-seen time and newest message id per name, from both its registrations
  // and its own traffic. Keyed lowercased, so two casings of one name are one
  // observation.
  const seen = new Map<string, { ms: number | null; id: number | null }>();
  const observe = (name: string, ts: unknown, id?: unknown): void => {
    const key = keyFor(name);
    if (key === '') return;
    const ms = timestampToMs(ts);
    const parsedId = Number(id);
    const idValue = Number.isFinite(parsedId) ? parsedId : null;
    const previous = seen.get(key);
    if (!previous) {
      seen.set(key, { ms, id: idValue });
      return;
    }
    const bestMs = ms !== null && (previous.ms === null || ms > previous.ms) ? ms : previous.ms;
    const bestId =
      idValue !== null && (previous.id === null || idValue > previous.id) ? idValue : previous.id;
    seen.set(key, { ms: bestMs, id: bestId });
  };

  for (const agent of agents) {
    if (typeof agent.agent === 'string') observe(agent.agent, agent.ts);
  }
  // Who the newest window itself carries, which is separate from who has been
  // observed: a registration with no timestamp is an observation of a name, not
  // evidence that anybody is around.
  const inWindow = new Set<string>();
  for (const message of messages) {
    const actor = actorOf(message);
    if (actor === null) continue;
    inWindow.add(keyFor(actor));
    observe(actor, message.ts, message.id);
  }

  const rosterRows: RosterEntry[] = [...rows.values()]
    .map((agent) => {
      const name = String(agent.agent ?? '');
      const key = keyFor(name);
      const observed = seen.get(key);
      const lastSeenMs = observed?.ms ?? null;
      return {
        ...agent,
        ...(opts.knownSeats ? { registered: registered.has(name), label: seatSpec(name)?.label ?? name } : {}),
        activity: opts.knownSeats && !registered.has(name) && !observed
          ? 'unseen' as const : activityAt(lastSeenMs, inWindow.has(key), now),
        lastSeenAt: lastSeenMs === null ? null : new Date(lastSeenMs).toISOString(),
        lastMessageId: observed?.id ?? null,
      };
    })
    .sort((a, b) => byNameAsc(String(a.agent ?? ''), String(b.agent ?? '')));

  const retired: RetiredName[] = [];
  const done = new Set<string>();
  for (const agent of [...registrations, ...(opts.knownSeats ? SEATS.map(spec => ({ agent: spec.seat })) : [])]) {
    const name = typeof agent.agent === 'string' ? agent.agent.trim() : '';
    if (!name || retiredSeat(name)) continue;
    const key = keyFor(name);
    if (!hidden.has(key) || done.has(key)) continue;
    done.add(key);
    const record = retiredByKey.get(key);
    retired.push({ name: record?.name ?? name, note: record?.note ?? null, retiredAt: record?.retiredAt ?? null });
  }
  retired.sort((a, b) => byNameAsc(a.name, b.name));

  return { agents: rosterRows, retired, events: agents.length };
}

/** The activity marker on a row, if it carries one. */
function activityOf(agent: BusAgent): Activity | null {
  const value = (agent as { activity?: unknown }).activity;
  return value === 'live' || value === 'idle' || value === 'stale' || value === 'unseen' ? value : null;
}

/** The largest window the bus itself will hand back. */
export const BUS_MAX_WINDOW = 50;

export interface BusQuery {
  /** Messages to return, newest last. */
  limit: number;
  /** Only messages with an id greater than this — the "what is new" cursor. */
  sinceId: number | null;
  topic: string | null;
  from: string | null;
  format: 'json' | 'text';
}

/**
 * Normalise a query string from the public API.
 *
 * Clamped rather than validated-and-rejected: an out-of-range limit is a
 * caller being optimistic, not an error worth a 400, and the bus caps the
 * window anyway.
 */
export function parseBusQuery(
  raw: Record<string, unknown>,
  opts: { maxLimit?: number } = {},
): BusQuery {
  const maxLimit = opts.maxLimit ?? BUS_MAX_WINDOW;
  const asInt = (value: unknown): number | null => {
    if (value === undefined || value === null || value === '') return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? Math.trunc(parsed) : null;
  };
  const asString = (value: unknown): string | null => {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed === '' ? null : trimmed;
  };

  const limit = asInt(raw.limit);
  return {
    limit: limit === null ? 20 : Math.min(Math.max(limit, 1), maxLimit),
    sinceId: asInt(raw.since ?? raw.since_id),
    topic: asString(raw.topic),
    from: asString(raw.from),
    format: asString(raw.format) === 'text' ? 'text' : 'json',
  };
}

/**
 * Apply the query to a window of messages, before the limit is applied.
 *
 * Generic in the element type so a caller filtering richer rows — the archive's
 * frames carry their own `seq` — gets its own type back rather than a widened
 * `BusMessage`, which also keeps the read and archived views on one set of rules.
 */
export function filterMessages<T extends BusMessage>(
  messages: readonly T[],
  query: Pick<BusQuery, 'sinceId' | 'topic' | 'from'>,
): T[] {
  return messages.filter((message) => {
    if (query.sinceId !== null) {
      const id = Number(message.id);
      // A message with no id cannot be proven newer, so it does not pass.
      if (!Number.isFinite(id) || id <= query.sinceId) return false;
    }
    if (query.topic !== null && String(message.topic ?? '') !== query.topic) return false;
    // Matches the same actor rendering uses, so `from=Muse` also finds Muse's
    // own registration rather than only its chat messages.
    if (query.from !== null && (actorOf(message) ?? '').toLowerCase() !== query.from.toLowerCase()) {
      return false;
    }
    return true;
  });
}

/**
 * Who a message is from.
 *
 * A registration has no `from` — the bus records it under `agent` (sometimes
 * inside the payload), so reading only `from` renders the roster's own joins as
 * "from ?". Everything that names the actor goes through here.
 */
export function actorOf(message: BusMessage): string | null {
  const candidates = [message.from, message.agent];
  const payload = message.payload;
  if (payload && typeof payload === 'object') {
    const inner = (payload as Record<string, unknown>).agent;
    if (typeof inner === 'string') candidates.push(inner);
  }
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim() !== '') return candidate.trim();
  }
  return null;
}

/**
 * A registration carries its own role/model rather than a body.
 *
 * They arrive under both the top level and `payload`, depending on which client
 * registered, so both are read.
 */
function registrationBits(message: BusMessage): string[] {
  const inner =
    message.payload && typeof message.payload === 'object'
      ? (message.payload as Record<string, unknown>)
      : {};
  const bits: unknown[] = [message.role, message.model, inner.role, inner.model];
  const seen = new Set<string>();
  for (const bit of bits) {
    if (typeof bit === 'string' && bit !== '') seen.add(bit);
  }
  return [...seen];
}

function oneLine(value: unknown, max = 240): string {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** Plain text, because a fetch tool hands prose to a model better than JSON. */
export function renderBusText(summary: BusSummary): string {
  const lines: string[] = [];
  lines.push(`Bus: ${summary.bus}`);
  if (summary.endpoint) lines.push(`Downstream: ${summary.endpoint}`);
  lines.push('');

  lines.push(`Agents (${summary.agents.length}):`);
  if (summary.agents.length === 0) {
    lines.push('  (none registered)');
  } else {
    for (const agent of summary.agents) {
      const bits = [agent.role, agent.model].filter((v) => typeof v === 'string' && v !== '');
      // Only names that are not live are marked. Live is the expectation, so
      // saying it on every row would be noise; "idle" and especially "stale"
      // are the facts worth knowing, and stale is the one that invites a
      // retirement.
      const activity = activityOf(agent);
      const marker = activity !== null && activity !== 'live' ? ` · ${activity}` : '';
      lines.push(`  - ${agent.agent}${agent.label && agent.label !== agent.agent ? ' — ' + agent.label : ''}${bits.length > 0 ? ` (${bits.join(', ')})` : ''}${marker}`);
    }
  }
  lines.push('');

  // Said out loud rather than filtered away: the bus cannot forget a name, so a
  // roster that silently shortened would misrepresent what the bus holds.
  if (summary.retired && summary.retired.length > 0) {
    lines.push(`Retired (${summary.retired.length}) — on the bus, not republished:`);
    for (const entry of summary.retired) {
      lines.push(`  - ${entry.name}${entry.note ? ` (${entry.note})` : ''}`);
    }
    lines.push('');
  }

  lines.push(`Recent messages (${summary.messages.length}, oldest first):`);
  if (summary.messages.length === 0) {
    lines.push('  (nothing on the bus yet)');
  } else {
    for (const message of summary.messages) {
      const id = message.id ?? '?';
      const actor = actorOf(message) ?? '?';
      if (message.type === 'register') {
        const bits = registrationBits(message);
        lines.push(`  #${id} register ${actor}${bits.length > 0 ? ` (${bits.join(', ')})` : ''}`);
        continue;
      }
      const route =
        message.to && message.to !== '*' ? `to ${message.to}` : 'broadcast';
      const topic = message.topic ? ` [${message.topic}]` : '';
      lines.push(`  #${id} message from ${actor} ${route}${topic}`);
      const body = oneLine(message.text);
      if (body !== '') lines.push(`      ${body}`);
      if (message.payload && typeof message.payload === 'object') {
        lines.push(`      payload: ${oneLine(JSON.stringify(message.payload), 300)}`);
      }
    }
  }
  return `${lines.join('\n')}\n`;
}
