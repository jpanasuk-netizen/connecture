import type {
  ClaimAction,
  ConversationDetail,
  ConversationSummary,
  InboxPage,
  InboxReason,
  Member,
  MemberKind,
  Message,
  Pulse,
  ReplyThread,
  SearchHit,
  Share,
  ShareKind,
  StreamEvent,
  Tapback,
  Tenant,
  VaultHit,
} from './types';

/**
 * The typed client for `/api/messages`.
 *
 * Every call that acts for a tenant names it in the query string, including
 * the writes. The query is the one place that works for all of them: in
 * `POST …/grants { tenant }` the body's `tenant` is the *guest* being let in,
 * so the acting tenant cannot live there. The two creation routes whose
 * contract also lists `tenant` in the body are sent it in both places, so a
 * server reading either finds the same answer rather than defaulting to home.
 */

const BASE = '/api/messages';

type Query = Record<string, string | number | undefined | null>;

/** A route under `/api/messages`, acting as `tenant` when one is given. */
export function route(path: string, tenant: string | null, query: Query = {}): string {
  const params = new URLSearchParams();
  if (tenant) params.set('tenant', tenant);
  for (const [name, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === '') continue;
    params.set(name, String(value));
  }
  const qs = params.toString();
  return `${BASE}${path}${qs === '' ? '' : `?${qs}`}`;
}

async function json<T>(target: string, init?: RequestInit): Promise<T> {
  const res = await fetch(target, {
    headers: { 'Content-Type': 'application/json' },
    ...init,
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new Error(String(body.error ?? `${res.status} ${res.statusText}`));
  }
  return body as T;
}

function send(method: 'POST' | 'PATCH' | 'DELETE', body?: unknown): RequestInit {
  return body === undefined ? { method } : { method, body: JSON.stringify(body) };
}

/** Ids are addresses (`house/leo`), so a slash in a path segment has to be escaped. */
const seg = encodeURIComponent;

export interface NewShare {
  kind: ShareKind;
  title: string;
  body?: string;
  url?: string;
  /** Where it came from. For a vault note this is its path, and the server reads the note. */
  source?: string;
  expiresInHours?: number;
}

export const messagesApi = {
  /** `home` is not read by the UI: each tenant's own `home` flag says the same thing without a second shape. */
  tenants: () => json<{ tenants: Tenant[] }>(route('/tenants', null)),

  createTenant: (input: { name: string; slug?: string; color?: string; ownerName?: string }) =>
    json<{ tenant: Tenant }>(route('/tenants', null), send('POST', input)),

  /** `all` asks for every tenant's members — what the operator needs to put a name to any sender. */
  members: (tenant: string, opts: { all?: boolean } = {}) =>
    json<{ members: Member[] }>(route('/members', tenant, { all: opts.all ? 1 : undefined })),

  createMember: (
    tenant: string,
    input: { handle: string; name: string; kind?: MemberKind; role?: string; capabilities?: string[] },
  ) => json<{ member: Member }>(route('/members', tenant), send('POST', { tenant, ...input })),

  updateMember: (tenant: string, id: string, patch: { name?: string; role?: string; capabilities?: string[] }) =>
    json<{ member: Member }>(route(`/members/${seg(id)}`, tenant), send('PATCH', patch)),

  conversations: (tenant: string) =>
    json<{ conversations: ConversationSummary[] }>(route('/conversations', tenant)),

  createChannel: (tenant: string, name: string, members: string[]) =>
    json<{ conversation: ConversationDetail }>(route('/channels', tenant), send('POST', { name, members })),

  inbox: (tenant: string, opts: { before?: number; limit?: number; reason?: InboxReason } = {}) =>
    json<InboxPage>(route('/inbox', tenant, opts)),

  acknowledge: (tenant: string, id: string) =>
    json<{ ok: boolean }>(route(`/messages/${seg(id)}/ack`, tenant), send('POST')),

  thread: (tenant: string, id: string, since = 0, limit = 50) =>
    json<ReplyThread>(route(`/messages/${seg(id)}/thread`, tenant, { since, limit })),

  claims: (tenant: string) => json<{ claims: SearchHit[] }>(route('/claims', tenant)),

  claim: (tenant: string, id: string, action: ClaimAction) =>
    json<{ message: Message }>(route(`/messages/${seg(id)}/claim`, tenant), send('POST', { action })),

  /** One other member of this tenant is a direct chat; more is a group; anyone from another tenant makes a space. */
  createConversation: (tenant: string, input: { members: string[]; title?: string }) =>
    json<{ conversation: ConversationDetail }>(route('/conversations', tenant), send('POST', { tenant, ...input })),

  conversation: (tenant: string, id: string) =>
    json<{ conversation: ConversationDetail }>(route(`/conversations/${seg(id)}`, tenant)),

  updateConversation: (
    tenant: string,
    id: string,
    patch: { title?: string; pinned?: boolean; muted?: boolean; autopitch?: boolean },
  ) => json<{ conversation: ConversationDetail }>(route(`/conversations/${seg(id)}`, tenant), send('PATCH', patch)),

  /** Newest page by default. `before` is a `seq`, and pages backwards from it. */
  messages: (tenant: string, id: string, opts: { before?: number; limit?: number } = {}) =>
    json<{ messages: Message[]; hasMore: boolean }>(
      route(`/conversations/${seg(id)}/messages`, tenant, { before: opts.before, limit: opts.limit }),
    ),

  /** 201 when it went out, 202 when the wire queued it. Both carry the message; its `status` says which. */
  send: (tenant: string, id: string, input: { text: string; replyTo?: string; clientId?: string }) =>
    json<{ message: Message }>(route(`/conversations/${seg(id)}/messages`, tenant), send('POST', input)),

  markRead: (tenant: string, id: string, seq?: number) =>
    json<{ ok: boolean; seq: number }>(route(`/conversations/${seg(id)}/read`, tenant), send('POST', { seq })),

  setTyping: (tenant: string, id: string, typing: boolean) =>
    json<{ ok: boolean }>(route(`/conversations/${seg(id)}/typing`, tenant), send('POST', { typing })),

  addParticipant: (tenant: string, id: string, member: string) =>
    json<{ conversation: ConversationDetail }>(
      route(`/conversations/${seg(id)}/participants`, tenant),
      send('POST', { member }),
    ),

  removeParticipant: (tenant: string, id: string, member: string) =>
    json<{ conversation: ConversationDetail }>(
      route(`/conversations/${seg(id)}/participants/${seg(member)}`, tenant),
      send('DELETE'),
    ),

  /** Ask a member who was not addressed to add something, optionally about one line. */
  pitch: (tenant: string, id: string, input: { member: string; messageId?: string }) =>
    json<{ ok: boolean; message: Message | null }>(route(`/conversations/${seg(id)}/pitch`, tenant), send('POST', input)),

  share: (tenant: string, id: string, input: NewShare) =>
    json<{ share: Share; message: Message }>(route(`/conversations/${seg(id)}/shares`, tenant), send('POST', input)),

  withdrawShare: (tenant: string, shareId: string) =>
    json<{ share: Share }>(route(`/shares/${seg(shareId)}`, tenant), send('DELETE')),

  /** Let `guest` (a tenant slug or id) into a space. */
  grant: (tenant: string, id: string, guest: string) =>
    json<{ conversation: ConversationDetail }>(
      route(`/conversations/${seg(id)}/grants`, tenant),
      send('POST', { tenant: guest }),
    ),

  revokeGrant: (tenant: string, id: string, guest: string) =>
    json<{ conversation: ConversationDetail }>(
      route(`/conversations/${seg(id)}/grants/${seg(guest)}`, tenant),
      send('DELETE'),
    ),

  /** Toggles: the same tapback from the same member takes it back off. */
  react: (tenant: string, messageId: string, kind: Tapback) =>
    json<{ message: Message }>(route(`/messages/${seg(messageId)}/reactions`, tenant), send('POST', { kind })),

  pulse: (tenant: string) => json<{ pulse: Pulse }>(route('/pulse', tenant)),

  search: (tenant: string, q: string) => json<{ results: SearchHit[] }>(route('/search', tenant, { q })),

  vault: (tenant: string, q: string) =>
    json<{ hits: VaultHit[]; root: string | null }>(route('/vault', tenant, { q })),
};

// ------------------------------------------------------------------- stream

/**
 * connecting    first attempt, nothing heard yet
 * open          events are arriving
 * reconnecting  the socket dropped and is being re-opened
 * polling       this runtime has no EventSource, so `onResync` runs on a timer
 */
export type StreamState = 'connecting' | 'open' | 'reconnecting' | 'polling';

const EVENT_TYPES: readonly StreamEvent['type'][] = [
  'hello',
  'message',
  'message-updated',
  'inbox-changed',
  'resync',
  'bus-notice',
  'conversation',
  'conversation-removed',
  'typing',
  'read',
  'activity',
  'member',
  'wire',
];

/** How often the fallback re-reads when there is no stream at all. */
export const POLL_MS = 4_000;
/** The server pings every 15s. Three missed is a dead socket, whatever the browser thinks. */
export const SILENCE_MS = 45_000;
const BACKOFF_BASE_MS = 1_000;
const BACKOFF_MAX_MS = 15_000;

/** `EventSource.CONNECTING`, spelled out so a stand-in class in a test needs no statics. */
const CONNECTING = 0;

/**
 * Follow a tenant's stream until the returned function is called.
 *
 * The stream has no replay cursor: an event sent while the socket was down is
 * simply gone. So the one promise made here is `onResync` — it runs after every
 * reconnect, and the caller re-reads whatever it is showing. Where there is no
 * `EventSource` at all (an old webview, or jsdom) the same callback runs on a
 * timer instead, which makes polling the degraded form of the same contract
 * rather than a second code path through the UI.
 *
 * Reconnection is done by hand as well as by the browser. A browser retries a
 * dropped connection by itself but gives up for good on an HTTP error, and a
 * proxy can hold a dead socket open indefinitely — so a closed source is
 * re-opened with backoff, and one that goes silent past the ping interval is
 * torn down and replaced.
 */
export function openStream(
  tenant: string,
  onEvent: (event: StreamEvent) => void,
  onState: (state: StreamState) => void,
  onResync: () => void,
): () => void {
  if (typeof EventSource === 'undefined') {
    onState('polling');
    const poll = setInterval(onResync, POLL_MS);
    return () => clearInterval(poll);
  }

  let source: EventSource | null = null;
  let closed = false;
  let everOpened = false;
  let attempts = 0;
  let retry: ReturnType<typeof setTimeout> | null = null;
  let watchdog: ReturnType<typeof setTimeout> | null = null;

  const disarm = () => {
    if (watchdog) clearTimeout(watchdog);
    watchdog = null;
  };

  const drop = () => {
    disarm();
    source?.close();
    source = null;
  };

  const reconnect = (delayMs: number) => {
    drop();
    if (closed || retry) return;
    onState('reconnecting');
    retry = setTimeout(() => {
      retry = null;
      connect();
    }, delayMs);
  };

  const heard = () => {
    disarm();
    watchdog = setTimeout(() => reconnect(0), SILENCE_MS);
  };

  function connect(): void {
    if (closed) return;
    onState(everOpened ? 'reconnecting' : 'connecting');
    const es = new EventSource(route('/stream', tenant));
    source = es;

    es.onopen = () => {
      if (source !== es) return;
      attempts = 0;
      onState('open');
      // Anything sent while we were away was not kept for us.
      if (everOpened) onResync();
      everOpened = true;
      heard();
    };

    es.onerror = () => {
      if (closed || source !== es) return;
      // Still CONNECTING means the browser is retrying by itself; `onopen` will
      // fire again when it gets through.
      if (es.readyState === CONNECTING) {
        onState('reconnecting');
        return;
      }
      const delay = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** attempts);
      attempts += 1;
      reconnect(delay);
    };

    for (const type of EVENT_TYPES) {
      es.addEventListener(type, (raw) => {
        if (source !== es) return;
        heard();
        try {
          onEvent(JSON.parse((raw as MessageEvent<string>).data) as StreamEvent);
        } catch {
          // One unreadable frame is not a reason to drop a live stream.
        }
      });
    }
    es.addEventListener('ping', () => {
      if (source === es) heard();
    });
  }

  connect();

  return () => {
    closed = true;
    if (retry) clearTimeout(retry);
    retry = null;
    drop();
  };
}
