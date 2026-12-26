import { spawn } from 'node:child_process';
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
import { busRead, type BusMessage } from './aibus.js';
import { busNameKey, museSeat } from './muse-seats.js';

/**
 * Delivery: the layer the bus does not have.
 *
 * Retain addressed mail for agents that miss live notifications and push
 * through any configured webhook or local command. The same message can
 * arrive from the link, a later bus poll, or both.
 */

// --------------------------------------------------------------------- types

export interface Subscription {
  agent: string;
  /**
   * Other names this same agent is addressed by.
   *
   * One agent routinely has more than one name: the bus roster may know it as
   * `Buffy`, the host it runs on calls it `freebuff`, and a message sent to
   * either is meant for the same worker. Without this, mail addressed to the
   * other name is filed for nobody and lost when the window turns over.
   *
   * Case-insensitive, like every other name comparison here.
   */
  aliases: string[];
  /** POST new messages here. */
  webhook?: string;
  /**
   * Run this for each new message, with the message JSON on stdin.
   *
   * Operator-supplied and run through a shell, so it must be treated as a
   * config value someone who already has local exec access wrote down.
   */
  command?: string;
  /** Restrict to these topics. Empty means every topic. */
  topics: string[];
  /** Whether broadcasts (`to: "*"`) are wanted. Default true. */
  broadcasts: boolean;
  createdAt: string;
  /**
   * Created by delivery itself because mail was addressed to this name and
   * nobody had subscribed it. Retains the mail; pushes nothing. An explicit
   * subscribe later replaces it.
   */
  implicit?: boolean;
}

export interface InboxMessage {
  /** The bus id, or 0 for a frame filed from the outbox while the bus was down. */
  busId: number;
  from: string | null;
  to: string | null;
  topic: string | null;
  text: string;
  ts: number | null;
  payload?: unknown;
  /** The sender's unique id, when it gave one. What de-duplication keys on. */
  mid?: string;
  replyTo?: number;
  thread?: string;
  /** Filed by this hub while the bus was unreachable; the bus id is not known. */
  local?: boolean;
  receivedAt: string;
  /** Push outcome, for agents that have a channel. Null until attempted. */
  delivery: {
    attempts: number;
    lastError: string | null;
    deliveredAt: string | null;
    nextAttemptAt: number | null;
  };
}

interface AgentState {
  /** Highest bus id already considered for this agent. */
  cursor: number;
  /**
   * False until this agent's starting point has been established.
   *
   * Without this, a brand-new subscriber with cursor 0 would be handed every
   * message in the bus window — and since an agent *acts* on what it reads,
   * replaying an hour-old instruction is how you get the same task done twice.
   */
  primed: boolean;
  messages: InboxMessage[];
  /**
   * `mid`s already filed for this agent, newest last, bounded. A frame that
   * was filed from the outbox while the bus was down comes round again with a
   * bus id once the outbox drains; this is how it is recognised and not filed
   * twice.
   */
  seenMids?: string[];
}

interface PersistedShape {
  version: number;
  agents: Record<string, AgentState>;
  subscriptions: Record<string, Subscription>;
}

// ------------------------------------------------------------------ limits

/** Retained per agent. The oldest go first; the bus window is 50, so this is a lot of slack. */
export const INBOX_CAP = 500;
/** Give up pushing after this many failed attempts; the message stays readable. */
export const MAX_PUSH_ATTEMPTS = 6;
/** Bus window to consider per tick — the most the bus will return. */
export const READ_WINDOW = 50;
/** Frames one cursor read may return. The bus caps a `since` read at 500. */
export const CATCH_UP_PAGE = 500;
/** `mid`s remembered per agent for de-duplication. */
export const SEEN_MIDS_CAP = 2000;
/** Subscriptions delivery may create on its own for addressed-but-unsubscribed names. */
export const IMPLICIT_CAP = 200;
const PUSH_TIMEOUT_MS = 10_000;

const EMPTY: PersistedShape = { version: 1, agents: {}, subscriptions: {} };

// ------------------------------------------------------- injectable effects

/**
 * Everything with a side effect, injected.
 *
 * The matching, cursor, retention, and retry decisions are the parts worth
 * testing, and they are all decidable without a bus, a network, or a
 * subprocess. Tests supply these; production uses the defaults.
 */
export interface DeliveryDeps {
  read: (limit: number) => Promise<BusMessage[]>;
  /**
   * Cursor read: frames with id > since. `cursorSupported: false` means the bus
   * ignored `since` and the caller got a window instead. Optional: without it
   * the tick reads the window, the pre-cursor behaviour.
   */
  readSince?: (since: number, limit: number) => Promise<{ messages: BusMessage[]; cursorSupported: boolean }>;
  post: (url: string, body: unknown) => Promise<void>;
  run: (command: string, input: string) => Promise<void>;
  now: () => number;
  /**
   * Every lowercased name an agent goes by, from the directory. Merged with the
   * subscription's own aliases. Optional; without it only the aliases count.
   */
  namesFor?: (agent: string) => string[];
}

export function postJson(url: string, body: unknown): Promise<void> {
  return fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
  }).then(async (res) => {
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new Error(`webhook answered HTTP ${res.status}${detail ? `: ${detail.slice(0, 120)}` : ''}`);
    }
  });
}

export function runCommand(command: string, input: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, {
      shell: true,
      stdio: ['pipe', 'ignore', 'pipe'],
    });
    let stderr = '';
    child.stderr?.on('data', (chunk) => {
      // Bounded: a chatty command must not accumulate without limit.
      if (stderr.length < 400) stderr += String(chunk);
    });
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`command timed out after ${PUSH_TIMEOUT_MS / 1000}s`));
    }, PUSH_TIMEOUT_MS);
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`command exited ${code}${stderr ? `: ${stderr.trim().slice(0, 200)}` : ''}`));
    });
    child.stdin?.on('error', () => {
      /* the command may exit without reading; that is its business */
    });
    child.stdin?.end(input);
  });
}

// ------------------------------------------------------------ pure decisions

/** Who a message is from, using the same precedence the read API renders with. */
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

function busId(message: BusMessage): number | null {
  const id = Number(message.id);
  return Number.isFinite(id) ? id : null;
}

/**
 * Every name a subscription answers to, lowercased, primary name first.
 *
 * Deduplicated case-insensitively: an alias that repeats the primary name (in
 * any casing) is one name, not two.
 */
export function namesOf(sub: Subscription): string[] {
  const primary = busNameKey(sub.agent);
  const seen = new Set([primary]);
  for (const name of sub.aliases ?? []) {
    if (typeof name !== 'string') continue;
    // Older configurations sometimes listed the web app as a CLI alias.
    // A separate Muse address must never send its mail to another inbox.
    const seat = museSeat(name);
    if (seat && seat.seat !== primary) continue;
    const key = busNameKey(name);
    if (key !== '') seen.add(key);
  }
  return [...seen];
}

/**
 * Clean a caller's alias list for storage.
 *
 * Drops blanks and anything that repeats the primary name, keeping the first
 * spelling of each name that was given.
 */
function dedupeAliases(agent: string, aliases: readonly unknown[]): string[] {
  const taken = new Set([agent.trim().toLowerCase()]);
  const kept: string[] = [];
  for (const raw of aliases) {
    if (typeof raw !== 'string') continue;
    const name = raw.trim();
    const key = name.toLowerCase();
    if (key === '' || taken.has(key)) continue;
    taken.add(key);
    kept.push(name);
  }
  return kept;
}

/**
 * Whether one message concerns one subscriber.
 *
 * Regressions here would be silent in both directions — a dropped hand-off, or
 * an agent being fed traffic meant for someone else — so the rules are stated
 * one at a time.
 */
export function matchMessage(message: BusMessage, sub: Subscription): boolean {
  // Registrations are roster events, not traffic. Delivering them would mean
  // every agent is woken whenever any agent restarts.
  if (message.type === 'register') return false;

  const names = namesOf(sub);
  const to = typeof message.to === 'string' ? message.to.trim() : '';
  const broadcast = to === '' || to === '*' || to.toLowerCase() === 'broadcast';
  if (broadcast) {
    if (!sub.broadcasts) return false;
  } else if (!names.includes(busNameKey(to))) {
    return false;
  }

  // Never hand an agent its own message back. Without this, an agent that
  // replies to what it receives feeds itself forever.
  const from = actorOf(message);
  if (from && names.includes(busNameKey(from))) return false;

  // Topic filters apply to broadcasts only. A point-to-point frame is mail
  // for that seat; dropping it because the sender used `default` instead of
  // `stayple` is how DMs vanish.
  if (broadcast && sub.topics.length > 0) {
    const topic = typeof message.topic === 'string' ? message.topic : '';
    if (!sub.topics.some((wanted) => wanted.toLowerCase() === topic.toLowerCase())) return false;
  }

  return true;
}

/**
 * Whether this subscription is the one that should file a message.
 *
 * Two subscriptions can legitimately claim one name — an agent subscribed as
 * `freebuff` while another holds `freebuff` as an alias — and filing the same
 * message in both inboxes means it gets acted on twice.
 *
 * The dispute only exists for an addressed message. A broadcast has no name to
 * disambiguate, so everyone who asked for broadcasts gets one; pretending
 * otherwise would mean a tie-break silently starving a subscriber. When a name
 * *is* in dispute it is broken by rule rather than by list order: the exact
 * `agent` beats an alias, so the outcome is the same after a restart, when
 * `list()` order is whatever the JSON keys happen to be.
 */
export function ownsMessage(
  message: BusMessage,
  sub: Subscription,
  subs: readonly Subscription[],
): boolean {
  if (!matchMessage(message, sub)) return false;
  const claimants = subs.filter((candidate) => matchMessage(message, candidate));
  if (claimants.length <= 1) return true;

  const to = typeof message.to === 'string' ? message.to.trim().toLowerCase() : '';
  if (to === '' || to === '*' || to === 'broadcast') return true;

  const owner =
    claimants.find((candidate) => busNameKey(candidate.agent) === busNameKey(to)) ?? claimants[0];
  return owner === sub;
}

/** Backoff after a failed push: 5s, 10s, 20s, 40s, 80s, then give up. */
export function backoffMs(attempts: number): number {
  const base = 5_000 * 2 ** Math.max(0, attempts - 1);
  return Math.min(base, 10 * 60_000);
}

function toInboxMessage(message: BusMessage, id: number, now: number): InboxMessage {
  const mid = typeof message.mid === 'string' && message.mid.trim() !== '' ? message.mid.trim() : undefined;
  return {
    busId: id,
    from: actorOf(message),
    to: typeof message.to === 'string' ? message.to : null,
    topic: typeof message.topic === 'string' ? message.topic : null,
    text: typeof message.text === 'string' ? message.text : '',
    ts: Number.isFinite(Number(message.ts)) ? Number(message.ts) : null,
    ...(message.payload !== undefined ? { payload: message.payload } : {}),
    ...(mid !== undefined ? { mid } : {}),
    ...(typeof message.replyTo === 'number' ? { replyTo: message.replyTo } : {}),
    ...(typeof message.thread === 'string' ? { thread: message.thread } : {}),
    ...(id === 0 || message.queued === true ? { local: true } : {}),
    receivedAt: new Date(now).toISOString(),
    delivery: { attempts: 0, lastError: null, deliveredAt: null, nextAttemptAt: null },
  };
}

/** Both the link and the poller can see a post, in either order, even after Take. */
function retain(state: AgentState, incoming: InboxMessage[], report?: { added: number }): AgentState {
  if (!incoming.length) return state;
  const seen = new Set(state.seenMids);
  const messages = [...state.messages];
  let changed = false;
  for (const item of incoming) {
    if (item.mid && seen.has(item.mid)) {
      // Supply the real id on drain, keeping any previous push outcome.
      const index = messages.findIndex((m) => m.mid === item.mid && m.local);
      if (index >= 0 && !item.local) {
        const { local: _local, ...prior } = messages[index];
        messages[index] = { ...prior, busId: item.busId, ts: item.ts ?? prior.ts };
        changed = true;
      }
      continue;
    }
    if (item.busId > 0 && messages.some((m) => m.busId === item.busId)) continue;
    if (item.mid) seen.add(item.mid);
    messages.push(item);
    if (report) report.added += 1;
    changed = true;
  }
  return changed
    ? { ...state, messages: messages.slice(-INBOX_CAP), seenMids: [...seen].slice(-SEEN_MIDS_CAP) }
    : state;
}

/**
 * Fold a window of messages into one agent's state.
 *
 * The cursor advances past *every* id seen, not just the matching ones: a
 * message that does not concern this agent is not pending for it, and rescanning
 * it every tick would be work that grows with uptime.
 */
export function applyWindow(
  state: AgentState,
  messages: readonly BusMessage[],
  sub: Subscription,
  now: number,
  /**
   * Who a message belongs to across all subscriptions. Defaults to "this one,
   * if it matches", which is what a single-subscription call means.
   */
  resolve: (message: BusMessage) => Subscription | null = (message) =>
    matchMessage(message, sub) ? sub : null,
  report?: { added: number },
): AgentState {
  let cursor = state.cursor;
  const added: InboxMessage[] = [];

  for (const message of messages) {
    const id = busId(message);
    if (id === null) continue;
    // The cursor advances past every id seen, including ones that are not
    // this agent's: they are not pending for it, and rescanning them on every
    // tick would be work that grows with uptime.
    if (id > cursor) cursor = id;
    // Strictly newer than what this agent has already been offered.
    if (id <= state.cursor) continue;
    if (resolve(message) !== sub) continue;
    added.push(toInboxMessage(message, id, now));
  }

  if (added.length === 0 && cursor === state.cursor) return state;
  return { ...retain(state, added, report), cursor };
}

/** One line per message, for a reading agent rather than a parser. */
export function renderInboxText(agent: string, messages: readonly InboxMessage[]): string {
  if (messages.length === 0) return `Nothing pending for ${agent}.\n`;
  const lines = [`Pending for ${agent} (${messages.length}, oldest first):`, ''];
  for (const message of messages) {
    const route = message.to && message.to !== '*' ? `to ${message.to}` : 'broadcast';
    const topic = message.topic ? ` [${message.topic}]` : '';
    lines.push(`#${message.busId} from ${message.from ?? '?'} ${route}${topic}`);
    const body = message.text.replace(/\s+/g, ' ').trim();
    lines.push(`    ${body.length > 400 ? `${body.slice(0, 399)}…` : body}`);
    lines.push('');
  }
  return `${lines.join('\n')}\n`;
}

// ---------------------------------------------------------------- the store

interface TickReport {
  read: number;
  added: number;
  pushed: number;
  failed: number;
  /** Errors that did not stop the tick, so the caller can report without throwing. */
  notes: string[];
}

export interface DeliveryOptions {
  /** Where the state lives. Defaults to a file beside connecture's other state. */
  file?: string;
  deps?: Partial<DeliveryDeps>;
}

function defaultFile(): string {
  const home = process.env.CONNECTURE_HOME ?? join(homedir(), '.connecture');
  return join(home, 'delivery.json');
}

export class Delivery {
  private data: PersistedShape;
  private readonly file: string;
  private readonly deps: DeliveryDeps;
  /** Guards against a slow tick overlapping the next scheduled one. */
  private ticking = false;
  /**
   * The highest bus id any tick has seen, used to start a new subscriber at the
   * present. In memory only: it is a heuristic for where "now" is, and a stale
   * value after a restart would put a new subscriber behind, not ahead.
   */
  private lastSeenMaxId: number | null = null;
  /** The most recent tick, exposed so a status view can say what it is doing. */
  private lastTick: { at: number; report: TickReport } | null = null;
  private timer: NodeJS.Timeout | null = null;
  private intervalMs: number | null = null;

  /**
   * Start polling.
   *
   * Safe to leave on with nobody subscribed: `tick` returns before reading the
   * bus when there are no subscriptions, so an idle delivery layer costs
   * nothing and does not hammer the bus.
   */
  start(intervalMs: number): void {
    if (this.timer || intervalMs <= 0) return;
    this.intervalMs = intervalMs;
    let nextWarning=0;
    this.timer = setInterval(() => {
      void this.tick().then(
        (report) => {
          this.lastTick = { at: this.deps.now(), report };
          if (report.added > 0 || report.pushed > 0) {
            console.log(
              `[delivery] +${report.added} filed, ${report.pushed} pushed, ${report.failed} failed`,
            );
          }
          for (const note of report.notes) {
            if(note.startsWith('bus unreadable:')){
              if(Date.now()<nextWarning)continue;
              nextWarning=Date.now()+60000;
            }
            console.log(`[delivery] ${note}`);
          }
        },
        (err) => {
          // tick is not supposed to throw; if it does, say so and keep the loop
          // alive rather than taking the process down on a timer callback.
          if(Date.now()<nextWarning)return;
          nextWarning=Date.now()+60000;
          console.error(`[delivery] tick failed: ${err instanceof Error ? err.message : String(err)}`);
        },
      );
    }, intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** What the loop is doing, without exposing anyone's mail. */
  status(): { running: boolean; intervalMs: number | null; lastAt: string | null; last: TickReport | null } {
    return {
      running: this.timer !== null,
      intervalMs: this.timer ? this.intervalMs : null,
      lastAt: this.lastTick ? new Date(this.lastTick.at).toISOString() : null,
      last: this.lastTick?.report ?? null,
    };
  }


  constructor(opts: DeliveryOptions = {}) {
    this.file = opts.file ?? defaultFile();
    this.deps = {
      read: (limit) => busRead(limit),
      post: postJson,
      run: runCommand,
      now: () => Date.now(),
      ...opts.deps,
    };
    this.data = this.load();
  }

  private load(): PersistedShape {
    try {
      if (!existsSync(this.file)) return structuredClone(EMPTY);
      const parsed = JSON.parse(readFileSync(this.file, 'utf8')) as PersistedShape;
      if (!parsed || typeof parsed !== 'object') return structuredClone(EMPTY);
      return {
        version: 1,
        agents: parsed.agents && typeof parsed.agents === 'object' ? parsed.agents : {},
        subscriptions:
          parsed.subscriptions && typeof parsed.subscriptions === 'object'
            ? // A file written before aliases existed has subscriptions without
              // the field. Normalising on load keeps every later read from
              // having to treat `undefined` as "no aliases".
              Object.fromEntries(
                Object.entries(parsed.subscriptions as Record<string, Subscription>).map(
                  ([key, sub]) => [key, { ...sub, aliases: sub.aliases ?? [] }],
                ),
              )
            : {},
      };
    } catch {
      // A corrupt file must not take the server down; it also must not be
      // silently overwritten before someone can look at it, so it is renamed.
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
    // Atomic swap: a crash mid-write must not leave a half-written inbox.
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

  // --------------------------------------------------------------- commands

  /**
   * Subscriptions, sorted case-insensitively.
   *
   * Deliberately not `localeCompare` on the raw names: that orders by collation,
   * so `hermes` and `Muse` swap depending on locale and ICU version, and a list
   * that reorders between machines is a list that makes tests lie.
   */
  list(): Subscription[] {
    return Object.values(this.data.subscriptions).sort((a, b) =>
      a.agent.toLowerCase().localeCompare(b.agent.toLowerCase()),
    );
  }

  /**
   * Find a subscription by any name it answers to.
   *
   * Primary names are matched first, across every subscription, before aliases
   * are considered — the same precedence `ownerOf` applies, so looking one
   * agent up and being handed its mail can never disagree about who owns it.
   */
  get(agent: string): Subscription | null {
    const key = busNameKey(agent);
    if (key === '') return null;
    const all = Object.values(this.data.subscriptions);
    const exact = all.find((sub) => busNameKey(sub.agent) === key);
    if (exact) return exact;
    return all.find((sub) => namesOf(sub).includes(key)) ?? null;
  }

  /**
   * The key this subscription's state is stored under.
   *
   * State is keyed by the primary name even when the caller asked by alias, so
   * reading as `freebuff` and as `Buffy` cannot produce two divergent inboxes.
   */
  private stateKey(agent: string): string | null {
    return this.get(agent)?.agent ?? null;
  }

  /**
   * Add or replace a subscription.
   *
   * A new subscriber starts at the current end of the bus rather than at the
   * start: signing up is not the same as asking for history. The exception is
   * explicit — pass `history: 'window'` to be given the back catalogue.
   *
   * When the first read has not happened yet there is no end to start at, so the
   * result is left unprimed and the caller is expected to follow up with
   * `primeFromBus(agent)`. That is deliberate rather than incidental: priming is
   * the one part of this that needs the bus, and doing it here would make every
   * caller of a synchronous method pay for an await.
   *
   * Re-subscribing keeps the cursor, the primed flag, and the retained mail, so
   * changing a webhook does not resurrect a pile of already-read messages.
   */
  subscribe(input: {
    agent: string;
    aliases?: string[];
    webhook?: string;
    command?: string;
    topics?: string[];
    broadcasts?: boolean;
    /** 'none' (default) starts at the present; 'window' backfills the bus window. */
    history?: 'none' | 'window';
    /** Set the starting point directly, overriding `history`. */
    cursor?: number;
  }): Subscription {
    const requested = input.agent.trim();
    if (requested === '') throw new Error('agent is required');
    // A seat bootstrapped as "muse" and configured as "Muse" must keep one
    // inbox. Only reuse a primary name, since an alias can become its own seat.
    const agent = Object.keys(this.data.subscriptions)
      .find((name) => busNameKey(name) === busNameKey(requested)) ?? requested;
    const existing = this.data.agents[agent];
    const subscription: Subscription = {
      agent,
      // Stored trimmed and deduplicated against the primary name, so the
      // persisted file cannot disagree with how matching reads it.
      aliases: dedupeAliases(agent, input.aliases ?? []),
      ...(input.webhook ? { webhook: input.webhook } : {}),
      ...(input.command ? { command: input.command } : {}),
      topics: (input.topics ?? []).map((t) => t.trim()).filter((t) => t !== ''),
      broadcasts: input.broadcasts !== false,
      createdAt: this.data.subscriptions[agent]?.createdAt ?? new Date(this.deps.now()).toISOString(),
    };
    this.data.subscriptions[agent] = subscription;

    if (existing) {
      this.data.agents[agent] = existing;
      if (input.cursor !== undefined) existing.cursor = input.cursor;
    } else if (input.cursor !== undefined) {
      this.data.agents[agent] = { cursor: input.cursor, primed: true, messages: [] };
    } else if (input.history === 'window') {
      // Deliberate backfill: start from the beginning of what the bus still has.
      this.data.agents[agent] = { cursor: 0, primed: true, messages: [] };
    } else if (this.lastSeenMaxId !== null) {
      // The common case, and the tight one: start where the bus was at our last
      // read, so nothing posted between then and now is skipped.
      this.data.agents[agent] = { cursor: this.lastSeenMaxId, primed: true, messages: [] };
    } else {
      // No read has completed yet, so there is no "present" to start at from
      // here. The caller follows up with `primeFromBus`, and a tick primes it if
      // that could not reach the bus — leaving it unprimed only until then.
      this.data.agents[agent] = { cursor: 0, primed: false, messages: [] };
    }
    this.persist();
    return subscription;
  }

  /**
   * Establish a brand-new subscriber's starting point from the bus, now.
   *
   * `subscribe` cannot do this for itself: it is synchronous, and the starting
   * point is whatever the bus's newest frame is at this instant. Leaving it to
   * the next tick was the earlier behaviour, and it lost real mail. A subscriber
   * was left `primed: false` whenever no read had completed yet — which is
   * *always* the case for the first subscriber, because the tick returns before
   * reading the bus when nobody is subscribed — so its first tick primed at the
   * newest id and silently dropped everything posted between signing up and that
   * tick. Up to a full tick interval of mail, gone.
   *
   * Priming here makes the promise literal: anything posted *after* `subscribe`
   * returns is filed. Best effort by design — a bus that cannot be read leaves
   * the subscriber unprimed for the tick to prime, which is the old behaviour
   * and the right one when there is genuinely nothing to read.
   */
  async primeFromBus(agent: string): Promise<number | null> {
    const key = this.stateKey(agent);
    const state = key === null ? undefined : this.data.agents[key];
    if (!state) return null;
    // Already primed: re-subscribing must not move an existing cursor.
    if (state.primed) return state.cursor;

    let window: BusMessage[];
    try {
      window = await this.deps.read(READ_WINDOW);
    } catch {
      return null;
    }

    const maxId = window.reduce((highest, message) => {
      const id = busId(message);
      return id === null ? highest : Math.max(highest, id);
    }, 0);
    if (maxId > 0) this.lastSeenMaxId = maxId;
    // A link callback can file mail or a tick can finish during the read.
    const current = key === null ? undefined : this.data.agents[key];
    if (!current) return null;
    if (current.primed) return current.cursor;
    current.cursor = maxId;
    current.primed = true;
    this.persist();
    return maxId;
  }

  /**
   * Remove a name.
   *
   * By primary name this removes the subscription and its retained mail —
   * unsubscribing has to actually stop the agent being contacted later, so the
   * mail goes with it. By alias it removes only that name, because dropping a
   * whole subscriber because someone typed one of its other names would be a
   * destructive surprise.
   */
  unsubscribe(agent: string): boolean {
    const key = agent.trim().toLowerCase();
    const primary = Object.keys(this.data.subscriptions).find(
      (name) => name.toLowerCase() === key,
    );
    if (primary !== undefined) {
      delete this.data.subscriptions[primary];
      delete this.data.agents[primary];
      this.persist();
      return true;
    }
    const holder = Object.values(this.data.subscriptions).find((sub) =>
      namesOf(sub).includes(key),
    );
    if (!holder) return false;
    holder.aliases = (holder.aliases ?? []).filter((alias) => alias.toLowerCase() !== key);
    this.persist();
    return true;
  }

  /** Retained messages for one agent, oldest first. */
  inbox(agent: string, opts: { since?: number; limit?: number } = {}): InboxMessage[] {
    const key = this.stateKey(agent);
    const all = (key ? this.data.agents[key]?.messages : undefined) ?? [];
    const since = Number.isFinite(Number(opts.since)) ? Number(opts.since) : null;
    const filtered = since === null ? all : all.filter((m) => m.busId > since);
    const limit = Number.isFinite(Number(opts.limit))
      ? Math.min(Math.max(Math.trunc(Number(opts.limit)), 1), INBOX_CAP)
      : all.length || 1;
    return filtered.slice(-limit);
  }

  /** Counts without reading bodies, for a status view. */
  pending(): {
    agent: string;
    aliases: string[];
    pending: number;
    cursor: number;
    channels: string[];
  }[] {
    return this.list().map((sub) => {
      const state = this.data.agents[sub.agent];
      const channels = [sub.webhook ? 'webhook' : null, sub.command ? 'command' : null].filter(
        (c): c is string => c !== null,
      );
      return {
        agent: sub.agent,
        aliases: sub.aliases ?? [],
        pending: state?.messages.length ?? 0,
        cursor: state?.cursor ?? 0,
        channels,
      };
    });
  }

  /**
   * Drop everything up to and including `upTo`, i.e. "I have these".
   *
   * Removing rather than flagging: the inbox is a queue, and a queue that keeps
   * its delivered items is a queue that grows forever.
   */
  /**
   * File one frame now, without waiting for a bus tick.
   *
   * Used when this hub accepted a send the bus could not (outbox) and when a
   * caller posts a point-to-point message that must reach the addressee even
   * if hermes-aibus is down. `mid` is the de-dupe key: the same frame coming
   * back later with a real bus id is not filed twice.
   *
   * An addressed name with no subscription gets an implicit one so the mail
   * is retained instead of vanishing. Broadcasts do not create subscribers —
   * that would wake every unused seat.
   */
  fileFrame(message: BusMessage): { added: number; agents: string[] } {
    const now = this.deps.now();
    const to = typeof message.to === 'string' ? message.to.trim() : '';
    const addressed = to !== '' && to !== '*' && to.toLowerCase() !== 'broadcast';
    if (addressed && this.get(to) === null) {
      const implicitCount = this.list().filter((sub) => sub.implicit).length;
      if (implicitCount < IMPLICIT_CAP) {
        const created = this.subscribe({ agent: to, broadcasts: false });
        created.implicit = true;
        this.data.subscriptions[created.agent] = created;
        const state = this.data.agents[created.agent];
        if (state) state.primed = true;
        this.persist();
      }
    }

    const subs = this.list();
    const agents: string[] = [];
    let changed = false;

    for (const sub of subs) {
      if (!ownsMessage(message, sub, subs)) continue;
      const state = this.data.agents[sub.agent] ?? {
        cursor: 0,
        primed: true,
        messages: [],
        seenMids: [],
      };
      const id = busId(message) ?? 0;
      if (id > 0 && id <= state.cursor) continue;
      const report = { added: 0 };
      const next = retain(state, [toInboxMessage(message, id, now)], report);
      if (next === state) continue;
      this.data.agents[sub.agent] = next;
      changed = true;
      if (report.added) agents.push(sub.agent);
    }

    if (changed) this.persist();
    return { added: agents.length, agents };
  }

  ack(agent: string, upTo?: number): number {
    const key = this.stateKey(agent);
    const state = key ? this.data.agents[key] : undefined;
    if (!state) return 0;
    const before = state.messages.length;
    if (upTo === undefined) {
      state.messages = [];
    } else {
      state.messages = state.messages.filter((message) => message.busId > upTo);
    }
    const removed = before - state.messages.length;
    if (removed > 0) this.persist();
    return removed;
  }

  // ------------------------------------------------------------------- tick

  /**
   * One pass: read the bus, file what is new, then try any pending pushes.
   *
   * Never throws — a tick runs on a timer, and an exception there would take
   * the process down over a bus outage. Failures come back in `notes`.
   */
  async tick(): Promise<TickReport> {
    if (this.ticking) return { read: 0, added: 0, pushed: 0, failed: 0, notes: ['a tick is already running'] };
    this.ticking = true;
    const report: TickReport = { read: 0, added: 0, pushed: 0, failed: 0, notes: [] };
    try {
      const subscriptions = this.list();
      if (subscriptions.length === 0) return report;

      let window: BusMessage[] = [];
      try {
        window = await this.deps.read(READ_WINDOW);
        report.read = window.length;
      } catch (err) {
        // The bus being down is normal and must not spam the log every tick.
        report.notes.push(`bus unreadable: ${err instanceof Error ? err.message : String(err)}`);
        return report;
      }

      const now = this.deps.now();
      const maxId = window.reduce((highest, message) => {
        const id = busId(message);
        return id === null ? highest : Math.max(highest, id);
      }, 0);
      if (maxId > 0) this.lastSeenMaxId = maxId;

      let changed = false;
      for (const sub of subscriptions) {
        const state = this.data.agents[sub.agent] ?? { cursor: 0, primed: false, messages: [] };
        if (!state.primed) {
          // First sight of this agent: establish where the bus is and file
          // nothing, so a late subscriber is not handed stale instructions.
          state.cursor = maxId;
          state.primed = true;
          this.data.agents[sub.agent] = state;
          report.notes.push(`${sub.agent} primed at bus id ${maxId}`);
          continue;
        }
        // Ownership is decided across every subscription, so a name two of them
        // answer to is filed once, in the inbox that actually owns it.
        const next = applyWindow(state, window, sub, now,
          (message) => ownsMessage(message, sub, subscriptions) ? sub : null, report);
        if (next !== state) {
          changed = true;
          this.data.agents[sub.agent] = next;
        }
      }

      const attempted = await this.pushPending(now, report);
      // One write per tick rather than one per change.
      if (changed || attempted || report.notes.length > 0) this.persist();
      return report;
    } finally {
      this.ticking = false;
    }
  }

  /**
   * Attempt every push that is due.
   *
   * Returns true when state changed, so the caller knows to persist.
   */
  private async pushPending(now: number, report: TickReport): Promise<boolean> {
    let changed = false;
    for (const sub of this.list()) {
      const { webhook, command } = sub;
      if (!webhook && !command) continue;
      const state = this.data.agents[sub.agent];
      if (!state) continue;

      for (const message of state.messages) {
        if (message.delivery.deliveredAt) continue;
        if (message.delivery.attempts >= MAX_PUSH_ATTEMPTS) continue;
        if (message.delivery.nextAttemptAt !== null && message.delivery.nextAttemptAt > now) continue;

        message.delivery.attempts += 1;
        try {
          if (webhook) await this.deps.post(webhook, message);
          if (command) await this.deps.run(command, `${JSON.stringify(message)}\n`);
          message.delivery.deliveredAt = new Date(now).toISOString();
          message.delivery.lastError = null;
          message.delivery.nextAttemptAt = null;
          report.pushed += 1;
        } catch (err) {
          const detail = err instanceof Error ? err.message : String(err);
          message.delivery.lastError = detail;
          message.delivery.nextAttemptAt = now + backoffMs(message.delivery.attempts);
          report.failed += 1;
          report.notes.push(
            `${sub.agent} push attempt ${message.delivery.attempts} failed: ${detail}`,
          );
        }
        changed = true;
      }
    }
    return changed;
  }
}

export const delivery = new Delivery();
