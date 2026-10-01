import { archive } from './bus-archive.js';
import { busLink } from './bus-link.js';
import { delivery } from './delivery.js';
import { stayple } from './stayple.js';
import type { BusMessage } from './aibus.js';

/**
 * The mesh: every named seat can send, listen, and keep talking when the bus
 * is down.
 *
 * hermes-aibus remains the public log. This layer does three things the bus
 * does not:
 *
 *   1. Store-and-forward through `busLink` so a send is never lost to a 502.
 *   2. Per-seat inboxes through `delivery`, including implicit subscribe on DM.
 *   3. A local degraded read (archive + outbox) when the bus cannot be reached.
 */

export interface MeshSeat {
  agent: string;
  role: string;
  harness: string;
  subscribed: boolean;
  pending: number;
  implicit: boolean;
}

/** Snapshot for GET /api/mesh. Loop fields are inlined so delivery's TickReport stays private. */
export interface MeshStatus {
  link: ReturnType<typeof busLink.status>;
  seats: MeshSeat[];
  inbox: {
    loop: {
      running: boolean;
      intervalMs: number | null;
      lastAt: string | null;
      last: { read: number; added: number; pushed: number; failed: number; notes: string[] } | null;
    };
    subscriptions: number;
  };
}

export function seatNames(): string[] {
  const seen = new Set<string>();
  const names: string[] = [];
  for (const emp of stayple.view().employees) {
    if (emp.status !== 'active' || !emp.busName) continue;
    const key = emp.busName.trim();
    if (key === '' || seen.has(key.toLowerCase())) continue;
    seen.add(key.toLowerCase());
    names.push(key);
  }
  return names;
}

/** Make sure every Stayple bus name has an inbox. Idempotent. */
export function bootstrapSeats(): { subscribed: string[]; already: string[] } {
  const subscribed: string[] = [];
  const already: string[] = [];
  for (const name of seatNames()) {
    if (delivery.get(name)) {
      already.push(name);
      continue;
    }
    delivery.subscribe({ agent: name, broadcasts: true });
    subscribed.push(name);
  }
  return { subscribed, already };
}

export function meshSeats(): MeshSeat[] {
  return stayple
    .view()
    .employees.filter((emp) => emp.status === 'active' && emp.busName)
    .map((emp) => {
      const sub = delivery.get(emp.busName as string);
      const pending = sub ? (delivery.pending().find((p) => p.agent === sub.agent)?.pending ?? 0) : 0;
      return {
        agent: emp.busName as string,
        role: emp.role,
        harness: emp.harness,
        subscribed: sub !== null,
        pending,
        implicit: sub?.implicit === true,
      };
    });
}

export function meshStatus(): MeshStatus {
  return {
    link: busLink.status(),
    seats: meshSeats(),
    inbox: {
      loop: delivery.status(),
      subscriptions: delivery.list().length,
    },
  };
}

/** Messages waiting for one seat, oldest first. */
export function listen(seat: string, opts: { since?: number; limit?: number } = {}) {
  const name = seat.trim();
  if (name === '') throw new Error('seat is required');
  if (delivery.get(name) === null) {
    delivery.subscribe({ agent: name, broadcasts: true });
  }
  const sub = delivery.get(name);
  const agent = sub?.agent ?? name;
  const messages = delivery.inbox(agent, opts);
  return { agent, count: messages.length, messages };
}

/**
 * What to show when hermes-aibus cannot be read.
 *
 * Archive first (durable history), then anything still sitting in the outbox
 * so a send that has not drained yet is still visible on the wire.
 */
export function degradedWindow(limit = 50): {
  source: 'fallback';
  degraded: true;
  messages: BusMessage[];
} {
  const wanted = Number.isFinite(limit) ? Math.min(Math.max(Math.trunc(limit), 1), 200) : 50;
  const archived = archive.read({ limit: wanted }).messages;
  const queued = busLink.outbox().map(
    (entry): BusMessage => ({
      type: 'message',
      from: entry.post.from,
      to: entry.post.to,
      topic: entry.post.topic,
      text: entry.post.text,
      ...(entry.post.payload !== undefined ? { payload: entry.post.payload } : {}),
      mid: entry.mid,
      queued: true,
      ts: Date.parse(entry.queuedAt) / 1000,
    }),
  );
  const seen = new Set(
    archived
      .map((m) => (typeof m.mid === 'string' ? m.mid : ''))
      .filter((mid) => mid !== ''),
  );
  const extra = queued.filter((m) => typeof m.mid !== 'string' || !seen.has(m.mid));
  return {
    source: 'fallback',
    degraded: true,
    messages: [...archived, ...extra].slice(-wanted),
  };
}
