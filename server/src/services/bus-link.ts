import { EventEmitter } from 'node:events';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { busHealth, busSend, type BusHealth, type BusMessage, type BusPost } from './aibus.js';

/**
 * The link to the bus, with the bus allowed to be down.
 *
 * Every write to the bus goes through here. When the bus answers, a send is a
 * send. When it does not, the message is queued in an outbox on disk and the
 * caller is told so — `queued: true`, no id yet — and the message is still
 * handed to delivery (via the `frame` event) so the agents it was addressed to
 * receive it now, from this hub, rather than when the bus comes back.
 *
 * The outbox drains in order the moment a probe finds the bus answering. Each
 * message carries a `mid` the sender chose (or we minted) so the copy that
 * finally lands on the bus can be recognised as the one already delivered and
 * not filed twice. That one field is what makes store-and-forward safe.
 *
 * State is one of `up`, `down`, `unknown`. It is set by what actually happened
 * on the last call, not by a timer: a send that succeeds marks the link up; a
 * send or probe that fails marks it down. The probe timer only exists so a
 * queue does not sit waiting for someone to try a send.
 */

export type LinkState = 'up' | 'down' | 'unknown';

export interface Outbound {
  mid: string;
  post: BusPost;
  queuedAt: string;
  attempts: number;
  lastError: string | null;
}

export interface SendResult {
  /** True when the bus accepted it. False means it is in the outbox. */
  delivered: boolean;
  queued: boolean;
  id: number | null;
  mid: string;
  /** The frame as other parts of connecture should see it, bus id or not. */
  message: BusMessage;
}

export interface BusLinkDeps {
  send: (post: BusPost) => Promise<BusMessage>;
  health: () => Promise<BusHealth>;
  now: () => number;
}

interface PersistedShape {
  version: number;
  outbox: Outbound[];
}

/** The outbox is a buffer for an outage, not a second bus. Oldest go first. */
export const OUTBOX_CAP = 2000;
/** How quickly a probe follows a failure, and how often one runs while down. */
export const PROBE_MS = 5_000;
/** A health probe that takes longer than this is a down bus for our purposes. */
const PROBE_TIMEOUT_MS = 3_000;

const EMPTY: PersistedShape = { version: 1, outbox: [] };

function defaultFile(): string {
  const home = process.env.CONNECTURE_HOME ?? join(homedir(), '.connecture');
  return join(home, 'outbox.json');
}

export function newMid(): string {
  return `m-${randomUUID()}`;
}

export class BusLink extends EventEmitter {
  private data: PersistedShape;
  private readonly file: string;
  private readonly deps: BusLinkDeps;
  private state: LinkState = 'unknown';
  private lastOkAt: number | null = null;
  private lastError: string | null = null;
  private lastProbeAt: number | null = null;
  private busLastId: number | null = null;
  private features: string[] = [];
  private timer: NodeJS.Timeout | null = null;
  private draining = false;
  private sentSinceStart = 0;
  private queuedSinceStart = 0;
  private drainedSinceStart = 0;
  private droppedSinceStart = 0;

  constructor(opts: { file?: string; deps?: Partial<BusLinkDeps> } = {}) {
    super();
    this.file = opts.file ?? defaultFile();
    this.deps = {
      send: busSend,
      health: () => busHealth(PROBE_TIMEOUT_MS),
      now: () => Date.now(),
      ...opts.deps,
    };
    this.data = this.load();
  }

  private load(): PersistedShape {
    try {
      if (!existsSync(this.file)) return structuredClone(EMPTY);
      const parsed = JSON.parse(readFileSync(this.file, 'utf8')) as PersistedShape;
      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.outbox)) {
        return structuredClone(EMPTY);
      }
      return {
        version: 1,
        outbox: parsed.outbox.filter((o) => o && typeof o.mid === 'string' && o.post && typeof o.post.text === 'string'),
      };
    } catch {
      try {
        renameSync(this.file, `${this.file}.corrupt-${Date.now()}`);
      } catch {
        /* best effort */
      }
      return structuredClone(EMPTY);
    }
  }

  private persist(): void {
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.tmp-${process.pid}`;
    writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    try {
      chmodSync(tmp, 0o600);
    } catch {
      /* filesystems without POSIX perms */
    }
    try {
      renameSync(tmp, this.file);
    } catch (err) {
      try {
        unlinkSync(tmp);
      } catch {
        /* best effort */
      }
      throw err;
    }
  }

  // ------------------------------------------------------------------ state

  private markUp(health?: BusHealth): void {
    const was = this.state;
    this.state = 'up';
    this.lastOkAt = this.deps.now();
    this.lastError = null;
    if (health) {
      this.busLastId = health.lastId;
      this.features = health.features;
    }
    if (was !== 'up') this.emit('state', { state: 'up', was });
  }

  private markDown(err: unknown): void {
    const was = this.state;
    this.state = 'down';
    this.lastError = err instanceof Error ? err.message : String(err);
    if (was !== 'down') this.emit('state', { state: 'down', was, error: this.lastError });
  }

  status(): {
    state: LinkState;
    lastOkAt: string | null;
    lastProbeAt: string | null;
    lastError: string | null;
    busLastId: number | null;
    features: string[];
    outbox: { queued: number; oldestQueuedAt: string | null };
    counters: { sent: number; queued: number; drained: number; dropped: number };
    probing: boolean;
  } {
    return {
      state: this.state,
      lastOkAt: this.lastOkAt === null ? null : new Date(this.lastOkAt).toISOString(),
      lastProbeAt: this.lastProbeAt === null ? null : new Date(this.lastProbeAt).toISOString(),
      lastError: this.lastError,
      busLastId: this.busLastId,
      features: [...this.features],
      outbox: {
        queued: this.data.outbox.length,
        oldestQueuedAt: this.data.outbox[0]?.queuedAt ?? null,
      },
      counters: {
        sent: this.sentSinceStart,
        queued: this.queuedSinceStart,
        drained: this.drainedSinceStart,
        dropped: this.droppedSinceStart,
      },
      probing: this.timer !== null,
    };
  }

  /** The bus advertises `since` cursor reads. False for an old bus, or before any probe. */
  supports(feature: string): boolean {
    return this.features.includes(feature);
  }

  isUp(): boolean {
    return this.state === 'up';
  }

  /** The outbox, oldest first. Copies, so a caller cannot edit the queue. */
  outbox(): Outbound[] {
    return this.data.outbox.map((o) => ({ ...o, post: { ...o.post } }));
  }

  // ------------------------------------------------------------------- send

  /**
   * Send, or queue.
   *
   * By default a bus failure returns `queued: true`. The MCP bus tool reports
   * failures to the caller and leaves retries to it, including over stdio.
   */
  async send(input: BusPost, opts: { queueOnFailure?: boolean } = {}): Promise<SendResult> {
    const mid = input.mid?.trim() || newMid();
    const post: BusPost = { ...input, mid, to: input.to ?? '*', topic: input.topic ?? 'default' };
    this.emit('attempt', { post, status: 'sending', attempt: 1 });
    try {
      const sent = await this.deps.send(post);
      this.markUp();
      this.sentSinceStart += 1;
      const message: BusMessage = { ...post, ...sent, mid };
      this.emit('frame', message, { source: 'bus' });
      this.emit('attempt', { post, status: 'delivered', attempt: 1 });
      return { delivered: true, queued: false, id: sent.id ?? null, mid, message };
    } catch (err) {
      this.markDown(err);
      if (opts.queueOnFailure === false) {
        this.emit('attempt', { post, status: 'failed', attempt: 1 });
        throw err;
      }
      const message = this.enqueue(post);
      this.emit('frame', message, { source: 'outbox' });
      this.emit('attempt', { post, status: 'queued', attempt: 1 });
      this.schedule();
      return { delivered: false, queued: true, id: null, mid, message };
    }
  }

  private enqueue(post: BusPost): BusMessage {
    const now = this.deps.now();
    const entry: Outbound = {
      mid: post.mid as string,
      post,
      queuedAt: new Date(now).toISOString(),
      attempts: 0,
      lastError: this.lastError,
    };
    this.data.outbox.push(entry);
    this.queuedSinceStart += 1;
    if (this.data.outbox.length > OUTBOX_CAP) {
      const dropped = this.data.outbox.splice(0, this.data.outbox.length - OUTBOX_CAP);
      this.droppedSinceStart += dropped.length;
      for (const d of dropped) this.emit('attempt', { post: d.post, status: 'dropped', attempt: 1 + d.attempts, at: d.queuedAt });
      this.emit('dropped', dropped);
    }
    this.persist();
    return {
      id: undefined,
      type: 'message',
      from: post.from,
      to: post.to,
      topic: post.topic,
      text: post.text,
      ...(post.payload !== undefined ? { payload: post.payload } : {}),
      ...(post.replyTo !== undefined ? { replyTo: post.replyTo } : {}),
      ...(post.thread !== undefined ? { thread: post.thread } : {}),
      mid: post.mid,
      ts: now / 1000,
      queued: true,
    };
  }

  // ------------------------------------------------------------------ probe

  /** Ask the bus whether it is there, and drain the outbox if it is. */
  async probe(): Promise<{ state: LinkState; drained: number }> {
    this.lastProbeAt = this.deps.now();
    try {
      const health = await this.deps.health();
      this.markUp(health);
    } catch (err) {
      this.markDown(err);
      return { state: this.state, drained: 0 };
    }
    const drained = this.data.outbox.length > 0 ? await this.drain() : 0;
    return { state: this.state, drained };
  }

  /**
   * Replay the outbox in order. Stops at the first failure so ordering holds;
   * the next probe picks up where this one stopped.
   */
  async drain(): Promise<number> {
    if (this.draining) return 0;
    this.draining = true;
    let drained = 0;
    try {
      while (this.data.outbox.length > 0) {
        const head = this.data.outbox[0];
        head.attempts += 1;
        const retry = { post: head.post, attempt: 1 + head.attempts, at: head.queuedAt };
        this.emit('attempt', { ...retry, status: 'sending' });
        try {
          const sent = await this.deps.send(head.post);
          this.data.outbox.shift();
          this.markUp();
          drained += 1;
          this.drainedSinceStart += 1;
          this.emit('drained', { mid: head.mid, id: sent.id ?? null });
          this.emit('attempt', { ...retry, status: 'delivered' });
        } catch (err) {
          this.emit('attempt', { ...retry, status: 'queued' });
          head.lastError = err instanceof Error ? err.message : String(err);
          this.markDown(err);
          break;
        }
      }
      if (drained > 0 || this.data.outbox.length > 0) this.persist();
      return drained;
    } finally {
      this.draining = false;
    }
  }

  /** Keep probing while the bus is down or the outbox is not empty. */
  start(intervalMs = PROBE_MS): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      // Probing an up bus with an empty outbox would only be traffic; the
      // other callers mark the link up as they go.
      if (this.state === 'up' && this.data.outbox.length === 0) return;
      void this.probe().catch(() => undefined);
    }, intervalMs);
    this.timer.unref?.();
    // One probe at boot so the board does not say `unknown` for a tick.
    void this.probe().catch(() => undefined);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private schedule(): void {
    if (!this.timer) this.start();
  }

  /** Flush state to disk; called on shutdown. */
  flush(): void {
    this.persist();
  }

  get location(): string {
    return this.file;
  }
}

export const busLink = new BusLink();
