/**
 * Connecture Messages — the wire contract.
 *
 * This file is the single source of truth for what `/api/messages` returns and
 * what its stream emits. `client/src/messages/types.ts` is a verbatim copy of
 * everything above the `server-only` marker, so a shape cannot drift between
 * the two halves without one of them failing to typecheck.
 *
 * Vocabulary, because the rest of the module leans on it:
 *
 *   - **Tenant** — a workspace with its own members, conversations and data.
 *     The *home* tenant is the one wired to this machine's bus. Other tenants
 *     are hosted here and reach their own agents through tenant tokens.
 *   - **Member** — anyone who can be in a chat: the human (`kind: human`), a bot
 *     on the bus (`agent`), or a part of connecture itself (`service`) — the
 *     wire, the vault, the mailroom. A member's id is its address,
 *     `tenant/handle`, so `house/leo` and `acme/leo` are different people.
 *   - **Conversation** — `direct` (two members), `group` (a named set in one
 *     tenant), or `space` (a group that spans tenants, held open by grants).
 *   - **Pitch in** — a member who was not the one asked adds something real.
 *     Services pitch in from live state; agents through their own lanes.
 *   - **Pulse** — what every member and every chat is doing right now. It is
 *     how one chat knows what the others are up to.
 */

// ---------------------------------------------------------------- identity

export type MemberKind = 'human' | 'agent' | 'service';

/** live: heard from in the last 10 min · idle: within 6h · away: older or never · down: known unreachable. */
export type Presence = 'live' | 'idle' | 'away' | 'down';

export type ActivityState = 'idle' | 'typing' | 'thinking' | 'working' | 'waiting' | 'down';

export interface Tenant {
  id: string;
  /** Immutable. The prefix of every member address in this tenant. */
  slug: string;
  name: string;
  /** Hex colour for the tenant badge. */
  color: string;
  /** True for the tenant wired to this machine's bus. Exactly one is. */
  home: boolean;
  /** The human member who acts for this tenant in the UI. */
  owner: string;
  memberCount: number;
  createdAt: string;
}

export interface Activity {
  /** Member id. */
  member: string;
  state: ActivityState;
  /** One plain sentence: what they are doing. */
  summary: string;
  conversationId: string | null;
  since: string;
}

export interface Member {
  /** `tenant/handle` — the address is the id. */
  id: string;
  tenantId: string;
  /** Tenant slug. */
  tenant: string;
  handle: string;
  name: string;
  kind: MemberKind;
  role: string;
  /** Look family for the avatar: grok, hermes, muse, mimo, local, codex, claude-code, service, human, custom… */
  harness: string;
  /** Avatar colour, hex. */
  color: string;
  /** What this member pitches in on. Lower-case keywords. */
  capabilities: string[];
  presence: Presence;
  activity: Activity | null;
  /** One honest sentence about how a line actually reaches this member. */
  lane: string;
  /** Where this member came from: seats, stayple, roster, wire (seen in a frame), service, api. */
  source: string;
}

// ----------------------------------------------------------- conversations

export type ConversationKind = 'direct' | 'group' | 'space';

/**
 * text   — an ordinary line.
 * pitch  — a member who was not the one asked, adding something (optionally with a card).
 * card   — a service's structured answer.
 * event  — membership and governance lines: added, left, granted, revoked.
 * aware  — "this is also being talked about over there".
 * share  — a piece of data shared into the conversation.
 */
export type MessageKind = 'text' | 'pitch' | 'card' | 'event' | 'aware' | 'share';

export type MessageStatus = 'sending' | 'queued' | 'delivered' | 'failed';

export type Tapback = 'love' | 'like' | 'dislike' | 'laugh' | 'emphasize' | 'question' | 'eyes' | 'done';

export const TAPBACKS: readonly Tapback[] = ['love', 'like', 'dislike', 'laugh', 'emphasize', 'question', 'eyes', 'done'];

export interface Reaction {
  kind: Tapback;
  /** Member ids, in the order they reacted. */
  by: string[];
}

export interface CardRow {
  label: string;
  value: string;
}

export interface CardItem {
  title: string;
  detail?: string;
  href?: string;
}

export interface Card {
  title: string;
  tone: 'ok' | 'warn' | 'bad' | 'info';
  rows: CardRow[];
  items?: CardItem[];
  footer?: string;
}

export interface RelatedRef {
  conversationId: string;
  title: string;
  /** The keywords the two chats share. */
  topics: string[];
  participants: string[];
  lastAt: string;
}

export type ShareKind = 'note' | 'link' | 'snippet' | 'dataset';

export interface Share {
  id: string;
  conversationId: string;
  /** Member id of whoever shared it. */
  owner: string;
  ownerTenant: string;
  kind: ShareKind;
  title: string;
  /** Null once withdrawn or expired: the data leaves with the grant. */
  body: string | null;
  url: string | null;
  /** Where it came from, e.g. the vault path of a shared note. */
  source: string | null;
  bytes: number;
  expiresAt: string | null;
  withdrawnAt: string | null;
  /** active | withdrawn | expired — derived at read time, never stored stale. */
  state: 'active' | 'withdrawn' | 'expired';
  createdAt: string;
}

export interface BusRef {
  /** The bus's own id, null while queued in the outbox. */
  id: number | null;
  mid: string | null;
  queued: boolean;
}

export interface ThreadClaim {
  owner: string;
  state: 'claimed' | 'done';
  updatedAt: string;
}

export type ClaimAction = 'claim' | 'release' | 'complete';

export interface Message {
  id: string;
  /** Per-conversation, monotonic, starts at 1. */
  seq: number;
  conversationId: string;
  /** Member id. */
  sender: string;
  kind: MessageKind;
  text: string;
  /** Message id this one replies to. */
  replyTo: string | null;
  /** First message of this discussion, even on a reply to a reply. */
  threadRoot?: string;
  /** Thread totals and ownership live on the root message. */
  replyCount?: number;
  claim?: ThreadClaim;
  /** Member ids @-mentioned or named. */
  mentions: string[];
  reactions: Reaction[];
  status: MessageStatus;
  /** Member ids (not the sender) whose read marker has passed this message. */
  readBy: string[];
  card?: Card;
  related?: RelatedRef[];
  share?: Share;
  /** For `pitch`: the message id it pitched in on. */
  pitchFor?: string | null;
  bus?: BusRef;
  createdAt: string;
}

export interface MessagePreview {
  id: string;
  seq: number;
  sender: string;
  kind: MessageKind;
  text: string;
  createdAt: string;
}

export interface ConversationSummary {
  id: string;
  /** Host tenant. */
  tenantId: string;
  kind: ConversationKind;
  /** Display title. For a direct chat, the other member's name. */
  title: string;
  /** Workspace-local address without the leading #. */
  channel?: string;
  /** Member ids. */
  participants: string[];
  /** Tenant ids taking part. More than one only for a space. */
  tenants: string[];
  pinned: boolean;
  muted: boolean;
  /** Let relevant members pitch in on their own. */
  autopitch: boolean;
  /** The tenant's Everyone channel — the bus broadcast, `to: "*"`. */
  broadcast: boolean;
  lastMessage: MessagePreview | null;
  /** Unread `text`, `pitch`, `card` and `share` lines for the viewer. */
  unread: number;
  /** Member ids typing or thinking here right now. */
  typing: string[];
  /** What this chat is about lately. */
  topics: string[];
  createdAt: string;
  updatedAt: string;
}

export interface Grant {
  tenantId: string;
  tenant: string;
  name: string;
  grantedBy: string;
  grantedAt: string;
  revokedAt: string | null;
}

export interface PitchOffer {
  /** Member id. */
  member: string;
  /** Why they could help, in one line. */
  reason: string;
  score: number;
}

export interface ConversationDetail extends ConversationSummary {
  members: Member[];
  shares: Share[];
  /** Other chats in motion on the same topics. */
  related: RelatedRef[];
  /** Who could pitch in on the latest line, and has not yet. */
  offers: PitchOffer[];
  /** Spaces only: which tenants hold this open. */
  grants: Grant[];
}

export interface PulseEntry {
  conversation: ConversationSummary;
  /** Activities happening in it now. */
  active: Activity[];
}

export interface Pulse {
  tenantId: string;
  generatedAt: string;
  /** One sentence for the top of the board. */
  headline: string;
  members: Member[];
  /** Conversations with traffic in the last 24h, newest first. */
  conversations: PulseEntry[];
  wire: { state: 'up' | 'down' | 'unknown'; queued: number; lastError: string | null };
}

export interface SearchHit {
  conversationId: string;
  title: string;
  message: Message;
}

export type InboxReason = 'mention' | 'direct' | 'reply';

export interface InboxItem extends SearchHit {
  cursor: number;
  reason: InboxReason;
}

export interface InboxPage {
  items: InboxItem[];
  /** Across all reasons, for the badge even when filtering the list. */
  total: number;
  hasMore: boolean;
}

export interface ReplyThread {
  conversationId: string;
  root: Message;
  replies: Message[];
  hasMore: boolean;
}

export interface VaultHit {
  path: string;
  title: string;
  line: string;
}

// ------------------------------------------------------------------- stream

/**
 * `GET /api/messages/stream?tenant=` — Server-Sent Events. The SSE `event:`
 * name is the `type`; `data:` is the whole object as JSON. A `ping` event with
 * `{ t }` arrives every 15s so a dead socket is noticed.
 */
export type StreamEvent =
  | { type: 'hello'; tenantId: string; viewer: string; at: string }
  | { type: 'message'; conversationId: string; message: Message }
  | { type: 'message-updated'; conversationId: string; message: Message }
  | { type: 'inbox-changed' }
  | { type: 'resync' }
  | { type: 'bus-notice'; conversationId: string; sender: string; busId: number; seq: number }
  | { type: 'conversation'; conversation: ConversationSummary }
  | { type: 'conversation-removed'; conversationId: string }
  | { type: 'typing'; conversationId: string; member: string; state: ActivityState | 'stopped' }
  | { type: 'read'; conversationId: string; member: string; seq: number }
  | { type: 'activity'; activity: Activity }
  | { type: 'member'; member: Member }
  | { type: 'wire'; state: 'up' | 'down' | 'unknown'; queued: number; lastError: string | null };

// -------------------------------------------------------------------- routes
//
// Everything is under `/api/messages` and is local only: the gate publishes
// none of it, same rule as `/api/mesh` and `/api/inbox`. `tenant` is a slug or
// id and defaults to the home tenant; the viewer is that tenant's owner.
//
//   GET    /tenants                                   → { tenants, home }
//   POST   /tenants  { name, slug?, color?, ownerName? } → { tenant }
//   GET    /members?tenant=&all=1                     → { members }
//   POST   /members  { tenant?, handle, name, kind?, role?, capabilities? } → { member }
//   PATCH  /members/:id  { name?, role?, capabilities? } → { member }
//   GET    /conversations?tenant=                     → { conversations }
//   POST   /channels { name, members? }               → { conversation }
//   GET    /inbox?before=&limit=&reason=              → InboxPage, newest first
//   POST   /messages/:id/ack                          → { ok }
//   GET    /messages/:id/thread?since=&limit=         → ReplyThread
//   GET    /claims                                    → { claims: SearchHit[] }
//   POST   /messages/:id/claim { action }             → { message } (root)
//   POST   /conversations  { tenant?, members, title? } → { conversation: ConversationDetail }
//          one other member of the same tenant → direct (existing one reused);
//          more → group; anyone from another tenant → space.
//   GET    /conversations/:id?tenant=                 → { conversation: ConversationDetail }
//   PATCH  /conversations/:id  { title?, pinned?, muted?, autopitch? } → { conversation }
//   GET    /conversations/:id/messages?before=SEQ&limit=N → { messages, hasMore }
//   POST   /conversations/:id/messages  { text, replyTo?, clientId? } → { message } (201, or 202 when queued)
//   POST   /conversations/:id/read  { seq? }          → { ok, seq }
//   POST   /conversations/:id/typing  { typing }      → { ok }
//   POST   /conversations/:id/participants  { member } → { conversation }
//   DELETE /conversations/:id/participants/:member    → { conversation }
//   POST   /conversations/:id/pitch  { member, messageId? } → { ok, message }
//   POST   /conversations/:id/shares  { kind, title, body?, url?, source?, expiresInHours? } → { share, message }
//   DELETE /shares/:id                                 → { share }
//   POST   /conversations/:id/grants  { tenant }      → { conversation }
//   DELETE /conversations/:id/grants/:tenant          → { conversation }
//   POST   /messages/:id/reactions  { kind }          → { message }   (toggles)
//   GET    /pulse?tenant=                             → { pulse }
//   GET    /search?tenant=&q=                         → { results: SearchHit[] }
//   GET    /vault?q=                                  → { hits: VaultHit[], root: string | null }
//   GET    /stream?tenant=                            → SSE of StreamEvent
//
// Errors are `{ error: string }` with 400 (bad input), 403 (not yours to see),
// 404 (no such thing), or 409 (conflict, e.g. a slug already taken).

// -------------------------------------------------------------- server-only

/** Data a message row carries beside its text. Stored as one JSON column. */
export interface MessagePayload {
  /** Agent recipients selected by routing or the incoming bus address. */
  addressed?: string[];
  /** Original bus address for matching recipient aliases on dual-scope streams. */
  busTarget?: string;
  history?: boolean;
  /** A human addressee. Kept here so a deferred send can alert the right owner on drain. */
  busRecipient?: string;
  card?: Card;
  related?: RelatedRef[];
  pitchFor?: string | null;
}

export interface TenantRow {
  id: string;
  slug: string;
  name: string;
  color: string;
  home: boolean;
  ownerHandle: string;
  createdAt: string;
}

export interface MemberRow {
  id: string;
  tenantId: string;
  handle: string;
  name: string;
  kind: MemberKind;
  role: string;
  harness: string;
  color: string;
  capabilities: string[];
  /** True once a person edited the list, so a later sync does not overwrite it. */
  capabilitiesSet: boolean;
  lane: string;
  source: string;
  /** The name this member uses on the bus. Home-tenant agents only. */
  busName: string | null;
  /** Other bus spellings that mean this member. */
  aliases: string[];
  lastSeenAt: string | null;
  createdAt: string;
}

export interface ConversationRow {
  id: string;
  tenantId: string;
  kind: ConversationKind;
  title: string;
  channel: string | null;
  directKey: string | null;
  broadcast: boolean;
  autopitch: boolean;
  lastSeq: number;
  createdAt: string;
  updatedAt: string;
}

export interface MessageRow {
  id: string;
  conversationId: string;
  seq: number;
  sender: string;
  kind: MessageKind;
  text: string;
  replyTo: string | null;
  threadRoot: string | null;
  mentions: string[];
  status: MessageStatus;
  payload: MessagePayload | null;
  shareId: string | null;
  mid: string | null;
  busId: number | null;
  busQueued: boolean;
  createdAt: string;
}

export interface ShareRow {
  id: string;
  conversationId: string;
  owner: string;
  ownerTenant: string;
  kind: ShareKind;
  title: string;
  body: string | null;
  url: string | null;
  source: string | null;
  bytes: number;
  expiresAt: string | null;
  withdrawnAt: string | null;
  createdAt: string;
}

export interface GrantRow {
  conversationId: string;
  tenantId: string;
  grantedBy: string;
  grantedAt: string;
  revokedAt: string | null;
}
