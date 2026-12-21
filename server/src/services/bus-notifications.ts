import { setTimeout as delay } from 'node:timers/promises';
import { busRead, busReadSince, type BusMessage } from './aibus.js';
import { actorOf, CATCH_UP_PAGE, delivery, READ_WINDOW, SEEN_MIDS_CAP } from './delivery.js';
import { busNameKey } from './muse-seats.js';

/** A hint to read the bus. Keep message bodies, payloads and inbox state off notification channels. */
export interface BusNotice {
  busId: number;
  from: string | null;
  to: string;
  topic: string | null;
}

interface Listener {
  agent: string;
  since: number;
  live: boolean;
  /** The original frame is for local inbox filing only. Only the notice goes on the stream. */
  send: (notice: BusNotice, frame: BusMessage) => void;
}

function owner(name: string): string {
  // Resolve on every arrival so subscription edits take effect on open streams.
  return busNameKey(delivery.get(name)?.agent ?? name);
}

export function sameBusRecipient(left: string, right: string): boolean {
  return owner(left) === owner(right);
}

/**
 * One long poll for all connected recipients. Following the bus itself covers
 * direct /v1/messages posts, MCP, the desk and a drained outbox equally. An
 * outbox entry gets a notification only once it has a real bus id.
 */
class BusNotifications {
  private readonly listeners = new Set<Listener>();
  private running?: AbortController;

  watch(agent: string, send: Listener['send']): () => void {
    const listener = { agent, since: Date.now(), live: false, send };
    this.listeners.add(listener);
    if (!this.running) {
      this.running = new AbortController();
      void this.follow(this.running.signal);
    }
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) {
        this.running?.abort();
        this.running = undefined;
      }
    };
  }

  private async follow(signal: AbortSignal): Promise<void> {
    let cursor: number | null = null;
    const seen = new Set<string>();
    while (!signal.aborted) {
      try {
        const initial = cursor === null;
        const page: Awaited<ReturnType<typeof busReadSince>> = cursor === null
          ? { messages: await busRead(READ_WINDOW, signal), cursorSupported: true, lastId: null }
          : await busReadSince(cursor, CATCH_UP_PAGE, 25, signal);
        if (signal.aborted) return;
        if (cursor !== null && page.lastId !== null && page.lastId < cursor) {
          // The operator replaced the bus store.
          cursor = null;
          seen.clear();
          continue;
        }
        cursor ??= 0;
        const before: number = cursor;
        for (const frame of page.messages) {
          const id = Number(frame.id);
          if (!Number.isSafeInteger(id) || id <= cursor) continue;
          cursor = id;
          this.dispatch(frame, id, initial, seen);
        }
        if (page.lastId === null || cursor >= page.lastId) {
          for (const listener of this.listeners) listener.live = true;
        }
        // A legacy bus ignores wait and returns its window immediately.
        if (initial || (page.cursorSupported && cursor > before)) continue;
      } catch {
        // Keep streams connected through outages and retry from the same id.
      }
      await delay(1_000, undefined, { signal, ref: false }).catch(() => undefined);
    }
  }

  private dispatch(frame: BusMessage, busId: number, initial: boolean, seen: Set<string>): void {
    const to = typeof frame.to === 'string' ? frame.to.trim() : '';
    if (!to || to === '*' || to.toLowerCase() === 'broadcast' || frame.type === 'register' || frame.queued) return;
    const from = actorOf(frame);
    const recipient = owner(to);
    if (from && owner(from) === recipient) return;
    const mid = typeof frame.mid === 'string' ? frame.mid.trim() : '';
    if (mid) {
      const key = JSON.stringify([recipient, mid]);
      if (seen.has(key)) return;
      seen.add(key);
      if (seen.size > SEEN_MIDS_CAP) seen.delete(seen.values().next().value!);
    }
    // Filter history on join. Once caught up, the cursor is authoritative
    // even if the bus machine's clock lags behind Connecture's.
    const posted = typeof frame.ts === 'number' ? frame.ts * 1_000 : null;
    const notice = { busId, from, to, topic: typeof frame.topic === 'string' ? frame.topic : null };
    for (const listener of this.listeners) {
      if ((initial || !listener.live) && (posted === null ? initial : posted < listener.since)) continue;
      if (owner(listener.agent) !== recipient) continue;
      try {
        listener.send(notice, frame);
      } catch {
        // One disconnected client must not interrupt delivery to another.
      }
    }
  }
}

export const busNotifications = new BusNotifications();
