import {retiredSeat} from './seats.js';
import { store } from '../store.js';

/**
 * The hermes-aibus message bus — how the local AI crew finds each other.
 *
 * A small HTTP service: `/health` is open, everything else takes the bus key.
 * Agents register, post to a topic, and read the history. It is deliberately
 * not OpenAI-shaped, so it is not an inference provider: it moves *messages*,
 * not tokens.
 *
 * Credentials are the same ones the Connecture Bus connector already stores, so pointing
 * connecture at the bus and giving an agent bus access are one setup, not two.
 */

const DEFAULT_URL = 'http://127.0.0.1:8787';
const TIMEOUT_MS = 15_000;

export interface BusConfig {
  url: string;
  /** Empty when the bus key has not been stored yet. */
  key: string;
}

export function busConfig(): BusConfig {
  const credentials = store.get('connecture_bus').credentials;
  return {
    url: (credentials['CONNECTURE_BUS_URL'] || DEFAULT_URL).replace(/\/+$/, ''),
    key: credentials['CONNECTURE_BUS_KEY'] ?? '',
  };
}

/** How to fix a missing key, phrased as the step the user actually takes. */
const NO_KEY_HINT =
  'no bus key stored. Open Connections, find "Connecture Bus", and configure it — ' +
  'or drop the bundle at D:\\Freebuff\\copypaste\\connecture-bus.txt and use Import.';

export interface BusMessage {
  id?: number;
  type?: string;
  from?: string;
  to?: string;
  topic?: string;
  text?: string;
  payload?: unknown;
  ts?: number;
  agent?: string;
  /** Caller-chosen unique id, for de-duplication across a store-and-forward relay. */
  mid?: string;
  /** The bus id this message answers. */
  replyTo?: number;
  /** Conversation key, free text. */
  thread?: string;
  [k: string]: unknown;
}

export interface BusAgent {
  agent?: string;
  ts?: number;
  role?: string;
  model?: string;
  [k: string]: unknown;
}

async function call<T>(
  path: string,
  init: { method?: string; body?: unknown; signal?: AbortSignal } = {},
  timeoutMs = TIMEOUT_MS,
): Promise<T> {
  const { url, key } = busConfig();
  if (!key) throw new Error(NO_KEY_HINT);

  const target = `${url}${path}`;
  let res: Response;
  try {
    res = await fetch(target, {
      method: init.method ?? 'GET',
      headers: {
        Authorization: `Bearer ${key}`,
        ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      signal: init.signal
        ? AbortSignal.any([init.signal, AbortSignal.timeout(timeoutMs)])
        : AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    // A refused connection is the common failure, and "fetch failed" hides the
    // one thing the caller needs to know: nothing is listening.
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(
      `no bus listening at ${url} — is hermes-aibus running? (${detail}). ` +
        'Start it with D:\\Freebuff\\hermes-fix\\start_aibus_8787.sh.',
    );
  }

  const text = await res.text();
  if (res.status === 401 || res.status === 403) {
    throw new Error(
      `the bus at ${url} rejected the stored key. Re-copy the current key from the ` +
        'bus (its bus_keys.json) into the Connecture Bus connector.',
    );
  }
  if (!res.ok) {
    throw new Error(`bus answered HTTP ${res.status}: ${text.slice(0, 200)}`);
  }

  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`bus answered with something that is not JSON: ${text.slice(0, 200)}`);
  }
}

/**
 * The bus's liveness probe.
 *
 * `/health` is the one open endpoint, so this answers before any key has been
 * stored — which is exactly when a setup page needs to know whether the bus is
 * even running. Uses the configured URL but never the key.
 */
export interface BusHealth {
  ok: boolean;
  bus: string;
  port: number | null;
  /** Highest id issued, when the bus is new enough to say. */
  lastId: number | null;
  /** Capabilities the bus advertises; an old bus advertises none. */
  features: string[];
}

export async function busHealth(timeoutMs = TIMEOUT_MS): Promise<BusHealth> {
  const { url } = busConfig();
  let res: Response;
  try {
    res = await fetch(`${url}/health`, { signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`no bus listening at ${url} — is hermes-aibus running? (${detail})`);
  }
  if (!res.ok) throw new Error(`bus health answered HTTP ${res.status}`);
  const body = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    bus?: string;
    port?: number;
    lastId?: number;
    features?: unknown;
  };
  return {
    ok: body.ok ?? true,
    bus: body.bus ?? 'hermes-aibus',
    port: body.port ?? null,
    lastId: Number.isFinite(Number(body.lastId)) ? Number(body.lastId) : null,
    features: Array.isArray(body.features) ? body.features.map(String) : [],
  };
}

/** The bus roster, from the registration records it keeps. */
export async function busAgents(): Promise<{
  bus: string;
  endpoint: string | null;
  agents: BusAgent[];
}> {
  const info = await call<{
    bus?: string;
    endpoint?: string;
    agents?: BusAgent[];
  }>('/v1/info');
  return {
    bus: info.bus ?? 'hermes-aibus',
    endpoint: info.endpoint ?? null,
    agents: info.agents ?? [],
  };
}

/** Recent bus traffic. The bus itself caps the history it returns. */
export async function busRead(limit = 20, signal?: AbortSignal): Promise<BusMessage[]> {
  // Sanitised here rather than trusting the caller: `slice(0, NaN)` is 0, which
  // would quietly return the entire history instead of a bounded window. The
  // bus caps a window read at 200.
  const wanted = Number.isFinite(limit) ? Math.min(Math.max(Math.trunc(limit), 1), 200) : 20;
  const body = await call<{ messages?: BusMessage[] }>(`/v1/messages?limit=${wanted}`, { signal });
  const messages = Array.isArray(body.messages) ? body.messages : [];
  // An old bus ignores `limit` and hands back 50; trim to what was asked for,
  // newest last.
  return messages.slice(-wanted);
}

/**
 * Cursor read: every frame with id > `since`, oldest first, up to `limit`.
 *
 * With `waitS` > 0 the bus holds the request open until something lands or
 * the wait runs out, so a reader can follow the bus without a tight poll.
 * Needs a bus that advertises the `since` feature; an older bus answers the
 * same path with its rolling window, which is why `busReadSince` checks the
 * shape and tells the caller when it has been handed a window instead.
 */
export async function busReadSince(
  since: number,
  limit = 100,
  waitS = 0,
  signal?: AbortSignal,
): Promise<{ messages: BusMessage[]; lastId: number | null; cursorSupported: boolean }> {
  const wait = Math.max(0, Math.min(Math.trunc(waitS), 30));
  const body = await call<{ messages?: BusMessage[]; lastId?: number; since?: number }>(
    `/v1/messages?since=${Math.max(0, Math.trunc(since))}&limit=${Math.max(1, Math.min(Math.trunc(limit), 500))}` +
      (wait > 0 ? `&wait=${wait}` : ''),
    { signal },
    wait > 0 ? (wait + 10) * 1000 : TIMEOUT_MS,
  );
  const messages = Array.isArray(body.messages) ? body.messages : [];
  // An old bus ignores `since` and returns its window; it also never echoes
  // `since` back. That echo is the tell.
  const cursorSupported = body.since !== undefined;
  return {
    messages: cursorSupported ? messages : messages.filter((m) => Number(m.id) > since),
    lastId: Number.isFinite(Number(body.lastId)) ? Number(body.lastId) : null,
    cursorSupported,
  };
}

export interface BusPost {
  from: string;
  to?: string;
  topic?: string;
  text: string;
  payload?: unknown;
  mid?: string;
  replyTo?: number;
  thread?: string;
}

/** Post one message. `to: '*'` is a broadcast, which is the usual intent. */
export async function busSend(post: BusPost): Promise<BusMessage> {
  if(retiredSeat(post.from)||retiredSeat(post.to??''))throw new Error('Retired seat');
  const result = await call<{ ok?: boolean; id?: number; echo?: BusMessage }>('/v1/messages', {
    method: 'POST',
    body: {
      type: 'message',
      from: post.from,
      to: post.to ?? '*',
      topic: post.topic ?? 'default',
      text: post.text,
      ...(post.payload !== undefined ? { payload: post.payload } : {}),
      ...(post.mid !== undefined ? { mid: post.mid } : {}),
      ...(post.replyTo !== undefined ? { replyTo: post.replyTo } : {}),
      ...(post.thread !== undefined ? { thread: post.thread } : {}),
    },
  });
  return { id: result.id, ...(result.echo ?? {}) };
}

/** Announce an agent on the bus. Idempotent in effect: repeats just re-log it. */
export async function busRegister(input: {
  name: string;
  role?: string;
  model?: string;
  note?: string;
}): Promise<{ agent: string; endpoint: string | null }> {
  if(retiredSeat(input.name))throw new Error('Retired seat');
  const result = await call<{ ok?: boolean; agent?: string; endpoint?: string }>('/v1/register', {
    method: 'POST',
    body: {
      name: input.name,
      role: input.role ?? 'agent',
      ...(input.model ? { model: input.model } : {}),
      ...(input.note ? { note: input.note } : {}),
    },
  });
  return { agent: result.agent ?? input.name, endpoint: result.endpoint ?? null };
}
