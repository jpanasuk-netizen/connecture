import { needsSeparator } from './time';
import type {
  ActivityState,
  ConversationSummary,
  Member,
  Message,
  MessageKind,
  Presence,
} from './types';

/**
 * The rules of the Messages UI that are not React.
 *
 * Who a line belongs to, what a chat row previews, where a run of bubbles
 * starts and ends, what an `@` at the caret is asking for — each is a decision
 * with edge cases, and each is easier to get right, and to keep right, as a
 * plain function with a test than buried in a component's render.
 */

/** Every member the operator can see, by id. Senders are resolved from here, never from a participant list. */
export type MemberMap = Record<string, Member>;

// ----------------------------------------------------------------- identity

/** `house/leo` → `leo`. An id with no slash is already a handle. */
export function handleOf(id: string): string {
  const slash = id.lastIndexOf('/');
  return slash === -1 ? id : id.slice(slash + 1);
}

/** `house/leo` → `house`. Empty when the id carries no tenant. */
export function tenantSlugOf(id: string): string {
  const slash = id.indexOf('/');
  return slash === -1 ? '' : id.slice(0, slash);
}

/**
 * A member's name, or the handle half of the id when the map has not heard of
 * them. A service can pitch in without joining, and a guest tenant's member can
 * outlive its grant, so "unknown sender" is a normal state, not an error.
 */
export function nameOf(members: MemberMap, id: string): string {
  return members[id]?.name ?? handleOf(id);
}

export const PRESENCE_WORD: Record<Presence, string> = {
  live: 'Active',
  idle: 'Idle',
  away: 'Away',
  down: 'Down',
};

/** The verb for an activity state, or empty for idle — idle is the absence of one. */
export function activityVerb(state: ActivityState): string {
  switch (state) {
    case 'typing':
      return 'typing';
    case 'thinking':
      return 'thinking';
    case 'working':
      return 'working';
    case 'waiting':
      return 'waiting';
    case 'down':
      return 'down';
    default:
      return '';
  }
}

// ------------------------------------------------------------ conversations

/**
 * Whether the viewer is in the chat, as opposed to watching it.
 *
 * The tenant is the trust boundary, so its owner is also handed conversations
 * between other members. Those are the Floor; these are the Chats.
 */
export function isMine(conversation: Pick<ConversationSummary, 'participants'>, viewer: string): boolean {
  return conversation.participants.includes(viewer);
}

/** Bubbles carry names when there is more than one possible "them": any group, and any chat being watched. */
export function isNamed(conversation: Pick<ConversationSummary, 'kind' | 'participants'>, viewer: string): boolean {
  return conversation.kind !== 'direct' || !isMine(conversation, viewer);
}

/**
 * Whose faces stand for a chat. In a chat the viewer is in, that is everyone
 * else — your own face tells you nothing about which chat this is. In one they
 * are only watching, it is everyone in it.
 */
export function facesOf(conversation: Pick<ConversationSummary, 'participants'>, viewer: string): string[] {
  const others = conversation.participants.filter((id) => id !== viewer);
  return others.length > 0 ? others : [...conversation.participants];
}

/** The instant a conversation last moved, which is what orders the list. */
export function stampOf(conversation: ConversationSummary): string {
  return conversation.lastMessage?.createdAt ?? conversation.updatedAt;
}

/** Newest first. Ties fall back to the id so the order cannot flicker between renders. */
export function sortConversations(list: readonly ConversationSummary[]): ConversationSummary[] {
  return [...list].sort((a, b) => stampOf(b).localeCompare(stampOf(a)) || a.id.localeCompare(b.id));
}

export function upsertConversation(
  list: readonly ConversationSummary[],
  conversation: ConversationSummary,
): ConversationSummary[] {
  const known = list.some((item) => item.id === conversation.id);
  const next = known ? list.map((item) => (item.id === conversation.id ? conversation : item)) : [...list, conversation];
  return sortConversations(next);
}

/** Kinds that sit centred in the thread as a notice rather than in anyone's bubble. */
export function isCentred(kind: MessageKind): boolean {
  return kind === 'event' || kind === 'aware';
}

/** Kinds that count as something to read. Mirrors what the server counts as unread. */
export function isReadable(kind: MessageKind): boolean {
  return kind === 'text' || kind === 'pitch' || kind === 'card' || kind === 'share';
}

/** The second line of a chat row. */
export function previewLine(conversation: ConversationSummary, members: MemberMap, viewer: string): string {
  const last = conversation.lastMessage;
  if (!last) return 'No messages yet';
  const text = last.text.replace(/\s+/g, ' ').trim();
  const body = text !== '' ? text : last.kind === 'share' ? 'Shared something' : last.kind === 'card' ? 'Sent a card' : '';
  if (isCentred(last.kind)) return body;
  if (last.sender === viewer) return `You: ${body}`;
  return isNamed(conversation, viewer) ? `${nameOf(members, last.sender)}: ${body}` : body;
}

/** Local search: the title, the preview, and the names of who is in it. */
export function matchesQuery(
  conversation: ConversationSummary,
  members: MemberMap,
  viewer: string,
  query: string,
): boolean {
  const q = query.trim().toLowerCase();
  if (q === '') return true;
  if (conversation.title.toLowerCase().includes(q)) return true;
  if (previewLine(conversation, members, viewer).toLowerCase().includes(q)) return true;
  if (conversation.topics.some((topic) => topic.toLowerCase().includes(q))) return true;
  return conversation.participants.some((id) => nameOf(members, id).toLowerCase().includes(q));
}

export function unreadTotal(list: readonly ConversationSummary[]): number {
  return list.reduce((sum, conversation) => sum + Math.max(0, conversation.unread), 0);
}

// ------------------------------------------------------------------ messages

/**
 * One list, one copy of each message, in `seq` order.
 *
 * A send comes back twice — once as the POST's answer and once on the stream —
 * and a reconnect re-reads a page the stream already delivered, so every path
 * into a thread goes through here. The incoming copy wins: it is the newer
 * read of the same row (a reaction, a read receipt, a status that moved on).
 */
export function mergeMessages(held: readonly Message[], incoming: readonly Message[]): Message[] {
  if (incoming.length === 0) return [...held];
  const byId = new Map(held.map((message) => [message.id, message]));
  for (const message of incoming) byId.set(message.id, message);
  return [...byId.values()].sort((a, b) => a.seq - b.seq);
}

/**
 * Drop the optimistic copy of a line once the real one has arrived.
 *
 * Matched on text and reply target because the optimistic bubble has no server
 * id yet. Only the first match goes, so sending "ok" twice keeps the second
 * bubble on screen until its own echo lands.
 */
export function dropEcho(pending: readonly Message[], arrived: Message): Message[] {
  const hit = pending.findIndex((item) => item.text === arrived.text && item.replyTo === arrived.replyTo);
  return hit === -1 ? [...pending] : pending.filter((_, index) => index !== hit);
}

/** What stands under an outgoing bubble. Null when there is nothing worth saying. */
export function deliveryLine(message: Message, direct: boolean): string | null {
  switch (message.status) {
    case 'sending':
      return 'Sending…';
    case 'queued':
      return 'Queued — leaves when the wire is back';
    case 'failed':
      return 'Not delivered';
    case 'delivered':
      if (message.readBy.length === 0) return 'Delivered';
      return direct ? 'Read' : `Read by ${message.readBy.length}`;
    default:
      return null;
  }
}

export interface BubbleRow {
  type: 'bubble';
  key: string;
  message: Message;
  mine: boolean;
  /** First bubble of a run: the name goes above it. */
  first: boolean;
  /** Last bubble of a run: it gets the tail and the avatar. */
  last: boolean;
  /** The delivery line under it, when it earns one. */
  status: string | null;
  /** Not yet confirmed by the server. */
  pending: boolean;
}

export type ThreadRow =
  | { type: 'separator'; key: string; at: string }
  | { type: 'notice'; key: string; message: Message }
  | BubbleRow;

/**
 * A thread as rows: time separators where the talk paused, notices centred,
 * and bubbles grouped into runs by sender.
 *
 * A run breaks on a new sender, on a separator, on a notice, and before any
 * pitch — a pitch carries a label saying who stepped in, so it always opens
 * its own run even when the same member spoke just before.
 *
 * The delivery line follows the Messages rule: it stands under the viewer's
 * last outgoing line only. A line that is queued or was not delivered keeps
 * its own, wherever it sits, because that is the one a person has to act on.
 */
export function threadRows(
  messages: readonly Message[],
  pending: readonly Message[],
  viewer: string,
  direct: boolean,
): ThreadRow[] {
  const all = [
    ...messages.map((message) => ({ message, pending: false })),
    ...pending.map((message) => ({ message, pending: true })),
  ];
  let lastOutgoing = -1;
  all.forEach((entry, index) => {
    if (entry.message.sender === viewer && !isCentred(entry.message.kind)) lastOutgoing = index;
  });

  const rows: ThreadRow[] = [];
  let previousAt: string | null = null;
  let open: BubbleRow | null = null;

  for (const [index, entry] of all.entries()) {
    const { message } = entry;
    if (needsSeparator(previousAt, message.createdAt)) {
      rows.push({ type: 'separator', key: `sep:${message.id}`, at: message.createdAt });
      open = null;
    }
    if (Number.isFinite(Date.parse(message.createdAt))) previousAt = message.createdAt;

    if (isCentred(message.kind)) {
      rows.push({ type: 'notice', key: message.id, message });
      open = null;
      continue;
    }

    const mine = message.sender === viewer;
    const continues = open !== null && open.message.sender === message.sender && message.kind !== 'pitch';
    if (continues && open) open.last = false;
    const exceptional = message.status === 'queued' || message.status === 'failed';
    const row: BubbleRow = {
      type: 'bubble',
      key: message.id,
      message,
      mine,
      first: !continues,
      last: true,
      status: mine && (index === lastOutgoing || exceptional) ? deliveryLine(message, direct) : null,
      pending: entry.pending,
    };
    rows.push(row);
    open = row;
  }
  return rows;
}

// ------------------------------------------------------------------ mentions

/** An `@` that starts a word, with whatever has been typed after it, ending at the caret. */
const MENTION_AT_CARET = /(?:^|[\s(])@([\w.\-/]*)$/;

/** The mention being typed at the caret, or null when the caret is not in one. */
export function mentionQuery(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, caret);
  const match = MENTION_AT_CARET.exec(before);
  if (!match) return null;
  const query = match[1];
  return { start: before.length - query.length - 1, query };
}

/**
 * What to write for a member: `@handle` inside the tenant, `@tenant/handle`
 * across one. The address has to say which `leo` is meant the moment there is
 * more than one tenant in the room.
 */
export function mentionToken(member: Pick<Member, 'handle' | 'tenant' | 'tenantId'>, tenantId: string): string {
  return member.tenantId === tenantId ? `@${member.handle}` : `@${member.tenant}/${member.handle}`;
}

/** Replace the half-typed mention with the token, and say where the caret lands. */
export function insertMention(
  text: string,
  caret: number,
  start: number,
  token: string,
): { text: string; caret: number } {
  const head = text.slice(0, start);
  const tail = text.slice(caret);
  const spacer = tail.startsWith(' ') ? '' : ' ';
  return { text: `${head}${token}${spacer}${tail}`, caret: head.length + token.length + 1 };
}

function matchRank(member: Member, q: string): number | null {
  if (q === '') return 0;
  const handle = member.handle.toLowerCase();
  const name = member.name.toLowerCase();
  const address = `${member.tenant}/${member.handle}`.toLowerCase();
  if (handle.startsWith(q) || address.startsWith(q)) return 0;
  if (name.split(/[^a-z0-9]+/).some((word) => word.startsWith(q))) return 1;
  if (handle.includes(q) || name.includes(q)) return 2;
  return null;
}

const PRESENCE_ORDER: Record<Presence, number> = { live: 0, idle: 1, away: 2, down: 3 };

function ranked(candidates: Member[], q: string, limit: number): Member[] {
  return candidates
    .map((member) => ({ member, rank: matchRank(member, q) }))
    .filter((entry): entry is { member: Member; rank: number } => entry.rank !== null)
    .sort(
      (a, b) =>
        a.rank - b.rank ||
        PRESENCE_ORDER[a.member.presence] - PRESENCE_ORDER[b.member.presence] ||
        a.member.name.localeCompare(b.member.name),
    )
    .slice(0, limit)
    .map((entry) => entry.member);
}

export interface MentionOptions {
  /** Already in the chat — including a guest tenant's people in a space. */
  inChat: Member[];
  /** In this tenant but not in the chat. Naming one summons them to pitch in. */
  bringIn: Member[];
}

/** Who an `@` can name here: the room first, then everyone else in the tenant who could be brought in. */
export function mentionOptions(
  members: MemberMap,
  participants: readonly string[],
  tenantId: string,
  viewer: string,
  query: string,
  limit = 6,
): MentionOptions {
  const q = query.trim().toLowerCase();
  const inRoom = new Set(participants);
  const room = participants
    .filter((id) => id !== viewer)
    .map((id) => members[id])
    .filter((member): member is Member => member !== undefined);
  const others = Object.values(members).filter(
    (member) => member.tenantId === tenantId && member.id !== viewer && !inRoom.has(member.id),
  );
  return { inChat: ranked(room, q, limit), bringIn: ranked(others, q, limit) };
}

// ---------------------------------------------------------------- rich text

export type TextPart =
  | { type: 'text'; text: string }
  | { type: 'mention'; text: string; member: Member }
  | { type: 'link'; text: string; href: string };

const URL_RE = /https?:\/\/[^\s<>"']+/g;
/** Group 1 is whatever precedes the `@`, so `a@b.com` is not read as a mention of `b.com`. */
const MENTION_RE = /(^|[^\w@/])(@[A-Za-z0-9][\w.-]*(?:\/[A-Za-z0-9][\w.-]*)?)/g;

function splitMentions(text: string, resolve: (address: string) => Member | null): TextPart[] {
  const parts: TextPart[] = [];
  let cursor = 0;
  for (const match of text.matchAll(MENTION_RE)) {
    const lead = match[1];
    let token = match[2];
    const at = (match.index ?? 0) + lead.length;
    // A sentence can end on a mention, so the full stop is tried as punctuation
    // before the name is given up on.
    let member = resolve(token.slice(1));
    while (!member && /[.-]$/.test(token)) {
      token = token.slice(0, -1);
      member = resolve(token.slice(1));
    }
    if (!member) continue;
    if (at > cursor) parts.push({ type: 'text', text: text.slice(cursor, at) });
    parts.push({ type: 'mention', text: token, member });
    cursor = at + token.length;
  }
  if (cursor < text.length) parts.push({ type: 'text', text: text.slice(cursor) });
  return parts;
}

/**
 * A line of text as plain runs, links and mentions.
 *
 * Returned as data rather than markup so the bubble never has to inject HTML:
 * what a member typed is only ever rendered as a text node.
 */
export function textParts(text: string, resolve: (address: string) => Member | null): TextPart[] {
  const parts: TextPart[] = [];
  let cursor = 0;
  for (const match of text.matchAll(URL_RE)) {
    const at = match.index ?? 0;
    // Trailing punctuation belongs to the sentence, not the address.
    const href = match[0].replace(/[.,;:!?)\]]+$/, '');
    if (at > cursor) parts.push(...splitMentions(text.slice(cursor, at), resolve));
    parts.push({ type: 'link', text: href, href });
    cursor = at + href.length;
  }
  if (cursor < text.length) parts.push(...splitMentions(text.slice(cursor), resolve));
  return parts;
}

/**
 * Resolve the address in a mention to a member.
 *
 * The server's own reading of the line (`mentions`) is trusted first; a bare
 * handle then means someone in the sender's tenant.
 */
export function mentionResolver(
  members: MemberMap,
  message: Pick<Message, 'mentions' | 'sender'>,
): (address: string) => Member | null {
  return (address) => {
    const wanted = address.toLowerCase();
    if (wanted.includes('/')) return members[address] ?? members[wanted] ?? null;
    const named = message.mentions.find((id) => handleOf(id).toLowerCase() === wanted);
    if (named && members[named]) return members[named];
    const home = tenantSlugOf(message.sender);
    return members[`${home}/${address}`] ?? members[`${home}/${wanted}`] ?? null;
  };
}

// -------------------------------------------------------------------- typing

export interface TypingEntry {
  state: ActivityState;
  /** Epoch ms after which this entry is presumed stale. */
  until: number;
}

/**
 * How long a signal stands without news. These mirror the server's own
 * expiries: it announces a state once and a stop once, so the client keeps
 * "thinking" up for as long as the server would, not for the few seconds a
 * keystroke lasts.
 */
export const TYPING_TTL_MS = 8_000;
export const BUSY_TTL_MS = 90_000;

export function typingTtl(state: ActivityState): number {
  return state === 'typing' ? TYPING_TTL_MS : BUSY_TTL_MS;
}

/** "Gemini is thinking…", "Leo and Hermes are typing…", "3 people are typing…". */
export function typingLine(names: readonly string[], state: ActivityState): string {
  const verb = activityVerb(state) || 'typing';
  if (names.length === 0) return '';
  if (names.length === 1) return `${names[0]} is ${verb}…`;
  if (names.length === 2) return `${names[0]} and ${names[1]} are ${verb}…`;
  return `${names.length} people are ${verb}…`;
}
