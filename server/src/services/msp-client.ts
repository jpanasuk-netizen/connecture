import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { JSONRPC, type InitializeResult, type RpcErrorShape } from '../protocol.js';

export interface MspHostOptions {
  /** Path to the muse launcher. Defaults to ~/.local/bin/muse. */
  bin?: string;
  /** Extra args for `muse serve`. */
  args?: string[];
  /** Per-request timeout in ms (default 30s). */
  requestTimeoutMs?: number;
  /**
   * Re-run the handshake when the host process dies on its own. Muse updates
   * itself in place, so a crash or a swap is a normal event, not a fatal one.
   * A deliberate `stop()` is never restarted.
   */
  autoRestart?: boolean;
  /** First restart delay, doubling up to `maxRestartDelayMs` (default 500ms). */
  restartDelayMs?: number;
  /** Restart backoff ceiling (default 15s). */
  maxRestartDelayMs?: number;
}

/** A host run at least this long counts as healthy, so backoff starts over. */
const SUSTAINED_RUN_MS = 60_000;

/**
 * Notification method -> emitted event name.
 *
 * Every notification is also emitted verbatim as `notification`; these named
 * aliases save subscribers a method-string switch. MSP is additive, so an
 * unmapped method is expected and must not be an error.
 */
const NOTIFICATION_EVENTS: Record<string, string> = {
  'approval/requested': 'approvalRequested',
  'approval/updated': 'approvalUpdated',
  'approval/resolved': 'approvalResolved',
  'userInput/requested': 'userInputRequested',
  'userInput/settled': 'userInputSettled',
  'item/started': 'itemStarted',
  'item/updated': 'itemUpdated',
  'item/delta': 'itemDelta',
  'item/completed': 'itemCompleted',
  'turn/started': 'turnStarted',
  'turn/completed': 'turnCompleted',
  'turn/retracted': 'turnRetracted',
  'turn/retryScheduled': 'turnRetryScheduled',
  'view/gap': 'viewGap',
  'session/modelChanged': 'sessionModelChanged',
  'session/statusChanged': 'sessionStatusChanged',
  'session/todoListChanged': 'sessionTodoListChanged',
  'session/goalChanged': 'sessionGoalChanged',
  'session/tokenUsage': 'sessionTokenUsage',
  'session/contextUsage': 'sessionContextUsage',
  'session/nameChanged': 'sessionNameChanged',
  'session/listChanged': 'sessionListChanged',
  'session/viewHealthChanged': 'sessionViewHealthChanged',
};

/**
 * Server-initiated REQUEST methods that carry work for the user rather than a
 * receipt: the host re-issues these until the underlying approval/input is
 * actually settled, so a bare `{}` receipt is not a real answer. We still ack
 * immediately (the protocol requires a response) and surface them as events so
 * the caller can drive `approval/decide` / `userInput/answer`.
 */
const SERVER_REQUEST_EVENTS: Record<string, string> = {
  'approval/request': 'approvalRequested',
  'userInput/request': 'userInputRequested',
};

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
  method: string;
}

/**
 * MspHost — a Muse Session Protocol client.
 *
 * Framing is newline-delimited JSON-RPC 2.0 (verified against muse 1.3.0).
 * Lifecycle is initialize -> initialized-notification; any request before the
 * notification is answered with `-32600 notInitialized` by the host.
 *
 * Server-initiated frames are two kinds and must not be conflated:
 *   - requests  (method + id)  -> need a receipt response, or they re-issue
 *   - notifications (method, no id) -> fire-and-forget, surfaced as events
 */
export class MspHost extends EventEmitter {
  private child: ChildProcessWithoutNullStreams | null = null;
  private buf = '';
  private nextId = 1;
  private readonly pending = new Map<number | string, Pending>();
  private readonly opts: Required<MspHostOptions>;
  private ready: InitializeResult | null = null;
  private starting: Promise<InitializeResult> | null = null;
  /** Set by `stop()` so a deliberate shutdown is not mistaken for a crash. */
  private stopping = false;
  private restartTimer: NodeJS.Timeout | null = null;
  private restartDelay: number;
  /**
   * Monotonic count of restarts since construction.
   *
   * Deliberately NOT reset by a successful restart: the number exists so a
   * caller can tell a host that flapped apart from one that never did, and a
   * counter that zeroes itself the moment recovery works reports nothing.
   */
  private restarts = 0;
  /** When the last handshake succeeded, for deciding whether a crash is a flap. */
  private lastReadyAt = 0;

  constructor(opts: MspHostOptions = {}) {
    super();
    this.opts = {
      bin: opts.bin ?? join(homedir(), '.local', 'bin', 'muse'),
      args: opts.args ?? ['serve'],
      requestTimeoutMs: opts.requestTimeoutMs ?? 30_000,
      autoRestart: opts.autoRestart ?? false,
      restartDelayMs: opts.restartDelayMs ?? 500,
      maxRestartDelayMs: opts.maxRestartDelayMs ?? 15_000,
    };
    this.restartDelay = this.opts.restartDelayMs;
  }

  /** Total restarts attempted, including ones that succeeded. */
  get restartCount(): number {
    return this.restarts;
  }

  get initializeResult(): InitializeResult | null {
    return this.ready;
  }

  /** Capabilities the host actually granted. `sessionMcp` is required to mount MCP servers. */
  get grantedCapabilities(): string[] {
    return this.ready?.grantedCapabilities ?? [];
  }

  get isRunning(): boolean {
    return this.child !== null && !this.child.killed;
  }

  /** Start the host and complete the MSP handshake. Idempotent. */
  async start(): Promise<InitializeResult> {
    if (this.ready) return this.ready;
    if (this.starting) return this.starting;

    this.stopping = false;

    this.starting = new Promise<InitializeResult>((resolve, reject) => {
      const child = spawn(this.opts.bin, this.opts.args, {
        env: { ...process.env, MUSE_NO_AUTO_UPDATE: '1' },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      this.child = child;

      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => this.onData(chunk));

      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk: string) => {
        const text = chunk.trim();
        if (text) this.emit('stderr', text);
      });

      child.on('error', (err) => {
        if (this.child !== child) return;
        this.ready = null;
        this.starting = null;
        this.failAll(err);
        reject(err);
      });

      child.on('exit', (code, signal) => {
        // Ownership guard: a `stop()` whose SIGTERM was ignored can deliver its
        // exit AFTER a newer host has already handshaked, and that stale event
        // must not tear down the live host's state.
        if (this.child !== child) return;
        // A stop() we asked for detaches the child first, so anything reaching
        // here is the host going away on its own.
        this.child = null;
        this.ready = null;
        this.starting = null;
        this.failAll(new Error(`muse serve exited (code=${code} signal=${signal})`));
        this.emit('exit', { code, signal });
        if (!this.stopping) this.scheduleRestart(code, signal);
      });

      // Kick off the MSP handshake.
      this.request<InitializeResult>('initialize', {
        // `name` must match ^[a-z0-9_]+$ -- a dash is rejected with -32602.
        clientInfo: { name: 'connecture', title: 'Connecture', version: '0.1.0' },
        // Must be requested up front: the host rejects any `config.mcpServers`
        // at session/start with -32010 capabilityRequired without this grant.
        capabilities: { requestedCapabilities: ['sessionMcp'] },
      })
        .then((res) => {
          this.ready = res;
          // Backoff resets only after a run that actually lasted, so a host that
          // handshakes and dies immediately keeps escalating instead of spinning
          // at the base delay forever.
          const now = Date.now();
          if (!this.lastReadyAt || now - this.lastReadyAt > SUSTAINED_RUN_MS) {
            this.restartDelay = this.opts.restartDelayMs;
          }
          const wasRestart = this.restarts > 0;
          this.lastReadyAt = now;
          // The second lifecycle step: without this the host rejects every request.
          this.notify('initialized', {});
          this.emit('ready', res);
          if (wasRestart) this.emit('restarted', res);
          resolve(res);
        })
        .catch((err) => {
          this.starting = null;
          reject(err);
        });
    });

    return this.starting;
  }

  private onData(chunk: string): void {
    this.buf += chunk;
    let idx: number;
    while ((idx = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, idx).trim();
      this.buf = this.buf.slice(idx + 1);
      if (!line) continue;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(line) as Record<string, unknown>;
      } catch {
        this.emit('protocolError', line);
        continue;
      }
      this.dispatch(msg);
    }
  }

  private dispatch(msg: Record<string, unknown>): void {
    const id = msg.id as number | string | undefined;
    const method = msg.method as string | undefined;

    // Response to something we sent.
    if (id !== undefined && method === undefined) {
      const pending = this.pending.get(id);
      if (!pending) return;
      this.pending.delete(id);
      clearTimeout(pending.timer);
      if (msg.error) {
        const e = msg.error as RpcErrorShape;
        const err = new Error(`${pending.method}: ${e.message} (${e.code}${e.data?.kind ? ` ${e.data.kind}` : ''})`);
        Object.assign(err, { code: e.code, kind: e.data?.kind });
        pending.reject(err);
      } else {
        pending.resolve(msg.result);
      }
      return;
    }

    if (method === undefined) return;

    // Server-initiated request: acknowledge presentation with an empty receipt.
    // MSP re-issues a request whose receipt never arrives, so the ack must be
    // sent even when we cannot answer the request itself.
    if (id !== undefined) {
      this.emit('serverRequest', { id, method, params: msg.params });
      const requestEvent = SERVER_REQUEST_EVENTS[method];
      if (requestEvent) this.emit(requestEvent, msg.params);
      try {
        this.raw({ id, jsonrpc: JSONRPC, result: {} });
      } catch {
        // stdin already closed: the exit handler owns cleanup.
      }
      return;
    }

    // Notification.
    this.emit('notification', { method, params: msg.params });
    const event = NOTIFICATION_EVENTS[method];
    if (event) this.emit(event, msg.params);
  }

  /** Send a request and await its result. */
  request<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method}: timed out after ${this.opts.requestTimeoutMs}ms`));
      }, this.opts.requestTimeoutMs);
      this.pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
        timer,
        method,
      });
      this.raw({ id, jsonrpc: JSONRPC, method, ...(params ? { params } : {}) });
    });
  }

  /** Send a notification (no response expected). */
  notify(method: string, params?: Record<string, unknown>): void {
    this.raw({ jsonrpc: JSONRPC, method, ...(params ? { params } : {}) });
  }

  private raw(frame: Record<string, unknown>): void {
    if (!this.child?.stdin.writable) {
      throw new Error('muse serve stdin is not writable');
    }
    this.child.stdin.write(JSON.stringify(frame) + '\n');
  }

  /**
   * Re-handshake after an unrequested exit, with capped exponential backoff.
   *
   * A failing restart must not take the process down with it, so every error is
   * reported as an event and the next attempt is scheduled further out.
   */
  private scheduleRestart(code: number | null, signal: NodeJS.Signals | null): void {
    if (!this.opts.autoRestart || this.stopping || this.restartTimer) return;
    const delay = this.restartDelay;
    this.restarts += 1;
    this.restartDelay = Math.min(this.restartDelay * 2, this.opts.maxRestartDelayMs);
    this.emit('restartScheduled', { code, signal, delayMs: delay, attempt: this.restarts });
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      if (this.stopping) return;
      this.start().catch((err: unknown) => {
        // start() only rejects on a failed handshake; the child's own exit has
        // already booked the next attempt, so only the initial spawn error needs one.
        this.emit('restartFailed', err);
        this.scheduleRestart(null, null);
      });
    }, delay);
    this.restartTimer.unref();
  }

  private failAll(err: Error): void {
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    this.pending.clear();
  }

  /** Terminate the host. Deliberate: never auto-restarted. */
  async stop(): Promise<void> {
    this.stopping = true;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    const child = this.child;
    this.child = null;
    this.ready = null;
    this.starting = null;
    if (!child) return;
    this.failAll(new Error('host stopped'));
    return new Promise<void>((resolve) => {
      const done = () => resolve();
      child.once('exit', done);
      child.kill('SIGTERM');
      setTimeout(() => {
        if (!child.killed) child.kill('SIGKILL');
        resolve();
      }, 3000);
    });
  }
}
