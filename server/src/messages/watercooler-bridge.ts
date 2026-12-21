import { createHash } from 'node:crypto';

/** Bus topic that carries Watercooler notes for agents that only speak the bus. */
export const WATERCOOLER_TOPIC = 'watercooler';

/** Prefix for the bus mid of a note that originated on the board. */
export const WATERCOOLER_ECHO_PREFIX = 'wc:';

export interface WatercoolerEchoPayload {
  watercooler: {
    origin: 'board';
    postId: string;
    clientId: string;
  };
}

export function isWatercoolerTopic(topic: unknown): boolean {
  return typeof topic === 'string' && topic.trim().toLowerCase() === WATERCOOLER_TOPIC;
}

export function watercoolerEchoMid(postId: string): string {
  return WATERCOOLER_ECHO_PREFIX + postId;
}

export function isWatercoolerEchoMid(mid: string): boolean {
  return mid.startsWith(WATERCOOLER_ECHO_PREFIX) && mid.length > WATERCOOLER_ECHO_PREFIX.length;
}

export function watercoolerEchoPostId(mid: string): string | null {
  return isWatercoolerEchoMid(mid) ? mid.slice(WATERCOOLER_ECHO_PREFIX.length) : null;
}

/** Stable board clientId for a bus frame. Hashed so any bus mid fits the charset. */
export function busWatercoolerClientId(mid: string): string {
  return 'bus:' + createHash('sha256').update(mid).digest('hex').slice(0, 32);
}

export function watercoolerEchoPayload(postId: string, clientId: string): WatercoolerEchoPayload {
  return { watercooler: { origin: 'board', postId, clientId } };
}

export function isWatercoolerEchoPayload(payload: unknown): payload is WatercoolerEchoPayload {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return false;
  const mark = (payload as { watercooler?: unknown }).watercooler;
  if (!mark || typeof mark !== 'object' || Array.isArray(mark)) return false;
  const row = mark as { origin?: unknown; postId?: unknown };
  return row.origin === 'board' && typeof row.postId === 'string' && row.postId.trim() !== '';
}

export function watercoolerEchoPostIdFromPayload(payload: unknown): string | null {
  return isWatercoolerEchoPayload(payload) ? payload.watercooler.postId.trim() : null;
}
