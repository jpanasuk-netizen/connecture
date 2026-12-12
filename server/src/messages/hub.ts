import { EventEmitter } from 'node:events';
import type { Activity, ActivityState, StreamEvent } from './types.js';

/**
 * The live half of Messages: who is typing where, what everyone is doing, and
 * the fan-out of every change to whoever is watching.
 *
 * Nothing here is persisted, on purpose. "Gemini is thinking" is true for a
 * few seconds and wrong forever after; writing it down would only create a
 * way for a crash to leave someone typing for good. Every entry therefore has
 * an expiry, and a reader never sees one past it.
 */

export interface Audience {
  /** Tenant ids allowed to receive this event. */
  tenants: readonly string[];
}

/**
 * What the hub carries. Everything is the wire event as-is, except a changed
 * conversation: its summary holds viewer-specific fields (unread, pinned, the
 * title a direct chat shows), so the hub passes the id and each stream renders
 * the summary for its own viewer.
 */
export type HubEvent =
  | Exclude<StreamEvent, { type: 'conversation' } | { type: 'hello' }>
  | { type: 'conversation-changed'; conversationId: string };

interface TypingEntry {
  state: ActivityState;
  until: number;
}

/** How long a typing signal lasts without a refresh. The client resends every ~3s. */
export const TYPING_TTL_MS = 8_000;
/** How long "thinking" may stand before it is presumed abandoned. Lanes time out well before this. */
export const THINKING_TTL_MS = 90_000;
/** How long a finished activity stays on the board as "last seen doing". */
export const ACTIVITY_TTL_MS = 6 * 60 * 60 * 1000;

export class Hub extends EventEmitter {
  private readonly typing = new Map<string, Map<string, TypingEntry>>();
  private readonly activities = new Map<string, Activity & { until: number }>();
  private readonly watchers = new Map<string, number>();
  private readonly now: () => number;

  constructor(opts: { now?: () => number } = {}) {
    super();
    this.setMaxListeners(200);
    this.now = opts.now ?? (() => Date.now());
  }

  /** Hand an event to every stream whose tenant is in the audience. */
  publish(audience: Audience, event: HubEvent): void {
    this.emit('event', audience, event);
  }

  // --------------------------------------------------------------- watchers

  /** A stream opened for this tenant. Returns the function that closes it. */
  watch(tenantId: string): () => void {
    this.watchers.set(tenantId, (this.watchers.get(tenantId) ?? 0) + 1);
    let open = true;
    return () => {
      if (!open) return;
      open = false;
      const left = (this.watchers.get(tenantId) ?? 1) - 1;
      if (left <= 0) this.watchers.delete(tenantId);
      else this.watchers.set(tenantId, left);
    };
  }

  /** True while someone has this tenant's Messages open. That is what "the owner is here" means. */
  watched(tenantId: string): boolean {
    return (this.watchers.get(tenantId) ?? 0) > 0;
  }

  // ----------------------------------------------------------------- typing

  setTyping(audience: Audience, conversationId: string, member: string, state: ActivityState | null, ttlMs?: number): void {
    let room = this.typing.get(conversationId);
    const held = room?.get(member);
    const had = held !== undefined && held.until > this.now() ? held : undefined;
    if (state === null) {
      room?.delete(member);
      if (had) this.publish(audience, { type: 'typing', conversationId, member, state: 'stopped' });
      return;
    }
    if (!room) {
      room = new Map();
      this.typing.set(conversationId, room);
    }
    const ttl = ttlMs ?? (state === 'typing' ? TYPING_TTL_MS : THINKING_TTL_MS);
    room.set(member, { state, until: this.now() + ttl });
    if (!had || had.state !== state) this.publish(audience, { type: 'typing', conversationId, member, state });
  }

  typingIn(conversationId: string): string[] {
    const room = this.typing.get(conversationId);
    if (!room) return [];
    const now = this.now();
    const out: string[] = [];
    for (const [member, entry] of room) {
      if (entry.until > now) out.push(member);
      else room.delete(member);
    }
    return out;
  }

  typingState(conversationId: string, member: string): ActivityState | null {
    const entry = this.typing.get(conversationId)?.get(member);
    return entry && entry.until > this.now() ? entry.state : null;
  }

  // --------------------------------------------------------------- activity

  setActivity(
    audience: Audience,
    member: string,
    state: ActivityState,
    summary: string,
    conversationId: string | null,
    ttlMs = state === 'idle' ? ACTIVITY_TTL_MS : THINKING_TTL_MS,
  ): Activity {
    const activity: Activity = {
      member,
      state,
      summary: summary.slice(0, 200),
      conversationId,
      since: new Date(this.now()).toISOString(),
    };
    this.activities.set(member, { ...activity, until: this.now() + ttlMs });
    this.publish(audience, { type: 'activity', activity });
    return activity;
  }

  activityOf(member: string): Activity | null {
    const entry = this.activities.get(member);
    if (!entry) return null;
    if (entry.until <= this.now()) {
      this.activities.delete(member);
      return null;
    }
    const { until: _until, ...activity } = entry;
    return activity;
  }
}
