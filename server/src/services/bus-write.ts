import {retiredSeat} from './seats.js';
import type { BusPost } from './aibus.js';

/**
 * Body validation for the bus write routes.
 *
 * These values arrive from whoever holds a write token and the bus stores them
 * verbatim, so every field is bounded here rather than trusting the bus to
 * refuse something enormous. Lives in its own module because it is the part of
 * the write path that has real rules, and rules with no bus behind them are
 * worth testing.
 */

const MAX_NAME = 64;
const MAX_TEXT = 4000;
const MAX_TOPIC = 64;
const MAX_PAYLOAD = 8192;

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

/**
 * Read one string field.
 *
 * Trims, because `" Muse"` and `"Muse"` are the same agent to every reader of
 * the roster and two different ones to a filter.
 */
function readString(
  body: Record<string, unknown>,
  field: string,
  max: number,
  required: boolean,
): Parsed<string | undefined> {
  const raw = body[field];
  if (raw === undefined || raw === null) {
    return required ? { ok: false, error: `${field} is required` } : { ok: true, value: undefined };
  }
  if (typeof raw !== 'string') return { ok: false, error: `${field} must be a string` };
  const value = raw.trim();
  if (value === '') {
    return required
      ? { ok: false, error: `${field} must not be empty` }
      : { ok: true, value: undefined };
  }
  if (value.length > max) {
    return { ok: false, error: `${field} must be at most ${max} characters` };
  }
  return { ok: true, value };
}

/** What a well-formed send request contains. Absent optional fields stay absent. */
export type SendInput = Required<Pick<BusPost, 'from' | 'text'>> &
  Pick<BusPost, 'to' | 'topic' | 'payload' | 'mid' | 'replyTo' | 'thread'>;

export function parseSend(body: Record<string, unknown>): Parsed<SendInput> {
  const from = readString(body, 'from', MAX_NAME, true);
  if (!from.ok) return from;
  const text = readString(body, 'text', MAX_TEXT, true);
  if (!text.ok) return text;
  const to = readString(body, 'to', MAX_NAME, false);
  if (!to.ok) return to;
  if(retiredSeat(from.value!)||retiredSeat(to.value??''))return {ok:false,error:'Retired seat'};
  const topic = readString(body, 'topic', MAX_TOPIC, false);
  if (!topic.ok) return topic;
  const mid = readString(body, 'mid', 80, false);
  if (!mid.ok) return mid;
  const thread = readString(body, 'thread', 64, false);
  if (!thread.ok) return thread;

  let replyTo: number | undefined;
  if (body.replyTo !== undefined && body.replyTo !== null) {
    const n = body.replyTo;
    if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 1) {
      return { ok: false, error: 'replyTo must be a positive bus id' };
    }
    replyTo = n;
  }

  let payload: unknown;
  if (body.payload !== undefined) {
    let serialised: string | undefined;
    try {
      serialised = JSON.stringify(body.payload);
    } catch {
      // A circular payload throws rather than returning undefined, and letting
      // that escape would answer a bad request with a 500.
      return { ok: false, error: 'payload must be JSON-serialisable' };
    }
    if (serialised === undefined) return { ok: false, error: 'payload must be JSON-serialisable' };
    if (serialised.length > MAX_PAYLOAD) {
      return { ok: false, error: `payload must be at most ${MAX_PAYLOAD} bytes of JSON` };
    }
    payload = body.payload;
  }

  return {
    ok: true,
    value: {
      from: from.value as string,
      text: text.value as string,
      ...(to.value !== undefined ? { to: to.value } : {}),
      ...(topic.value !== undefined ? { topic: topic.value } : {}),
      ...(payload !== undefined ? { payload } : {}),
      ...(mid.value !== undefined ? { mid: mid.value } : {}),
      ...(thread.value !== undefined ? { thread: thread.value } : {}),
      ...(replyTo !== undefined ? { replyTo } : {}),
    },
  };
}

/** Point-to-point: same as send, but `to` must name one agent. */
export function parseDm(body: Record<string, unknown>): Parsed<SendInput> {
  const parsed = parseSend(body);
  if (!parsed.ok) return parsed;
  const to = parsed.value.to;
  if (to === undefined || to === '*' || to.toLowerCase() === 'broadcast') {
    return { ok: false, error: 'to must be a single agent name, not a broadcast' };
  }
  return parsed;
}

export interface RegisterInput {
  name: string;
  role?: string;
  model?: string;
  note?: string;
}

export function parseRegister(body: Record<string, unknown>): Parsed<RegisterInput> {
  const name = readString(body, 'name', MAX_NAME, true);
  if (!name.ok) return name;
  if(retiredSeat(name.value!))return {ok:false,error:'Retired seat'};
  const role = readString(body, 'role', 32, false);
  if (!role.ok) return role;
  const model = readString(body, 'model', MAX_NAME, false);
  if (!model.ok) return model;
  const note = readString(body, 'note', 256, false);
  if (!note.ok) return note;

  return {
    ok: true,
    value: {
      name: name.value as string,
      ...(role.value !== undefined ? { role: role.value } : {}),
      ...(model.value !== undefined ? { model: model.value } : {}),
      ...(note.value !== undefined ? { note: note.value } : {}),
    },
  };
}
