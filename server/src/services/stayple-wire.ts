import type { BusMessage } from './aibus.js';
import { archive } from './bus-archive.js';
import { LIVE_WINDOW_MS, rosterView } from './bus-summary.js';
import { seatKey } from './seats.js';
import { delivery } from './delivery.js';

/**
 * Whether a Stayple seat is on the wire right now.
 *
 * Paperclip-style heartbeats are timers a process sets for itself. This is
 * the other design: a seat is live only when the archive (frames the mesh has
 * actually seen) puts them inside the same live window the bus roster uses.
 * A subscribed inbox with no recent frame is silent. Listening is not liveness.
 */

export type SeatPulse = 'live' | 'silent';

export interface SeatWire {
  employeeId: string;
  busName: string | null;
  pulse: SeatPulse;
  lastSeenAt: string | null;
  /** True when delivery has an inbox for this bus name. Not a heartbeat. */
  listening: boolean;
}

export interface WireView {
  source: 'archive';
  liveWindowMs: number;
  seats: SeatWire[];
}

export function classifySeats(
  employees: readonly { id: string; busName: string | null }[],
  frames: readonly BusMessage[],
  opts: { now?: number; listening?: (busName: string) => boolean } = {},
): SeatWire[] {
  const now = opts.now ?? Date.now();
  const named = employees.filter((e) => (e.busName ?? '').trim() !== '');
  const roster = rosterView(
    named.map((e) => ({ agent: seatKey(e.busName ?? '') })),
    frames.map(frame => ({
      ...frame,
      ...(frame.from ? { from: seatKey(frame.from) } : {}),
      ...(frame.agent ? { agent: seatKey(frame.agent) } : {}),
    })),
    { now },
  );
  const byKey = new Map(roster.agents.map((a) => [String(a.agent ?? '').trim().toLowerCase(), a]));
  return employees.map((e) => {
    const busName = e.busName;
    const key = seatKey(busName ?? '');
    const row = key ? byKey.get(key) : undefined;
    return {
      employeeId: e.id,
      busName,
      pulse: row?.activity === 'live' ? 'live' : 'silent',
      lastSeenAt: row?.lastSeenAt ?? null,
      listening: key !== '' && (opts.listening?.(busName as string) ?? false),
    };
  });
}

/** Read the local archive. Does not call the bus. */
export function readSeatWire(employees: readonly { id: string; busName: string | null }[]): WireView {
  let frames: BusMessage[] = [];
  try {
    frames = archive.read({ limit: 500 }).messages;
  } catch {
    frames = [];
  }
  return {
    source: 'archive',
    liveWindowMs: LIVE_WINDOW_MS,
    seats: classifySeats(employees, frames, {
      listening: (name) => delivery.get(name) !== null,
    }),
  };
}
