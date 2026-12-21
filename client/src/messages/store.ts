import {
  dropEcho,
  isMine,
  isReadable,
  mergeMessages,
  sortConversations,
  typingTtl,
  upsertConversation,
  type MemberMap,
  type TypingEntry,
} from './model';
import type { ConversationSummary, Member, Message, Pulse, StreamEvent } from './types';

/**
 * Everything the Messages UI knows about the chats, as one value and one
 * reducer.
 *
 * It is a reducer rather than a handful of `useState`s because the hard cases
 * are all about two facts changing together: a line arrives on the stream
 * *and* is the echo of a bubble still marked "sending"; a chat gets a new last
 * line *and* an unread count *and* a new place in the list. Keeping those in
 * one transition is what stops a render from ever seeing half of one.
 *
 * It is pure — the clock arrives in the action — so every rule here is tested
 * without React, a timer or a socket.
 */

export interface ThreadState {
  /** Confirmed lines, in `seq` order. */
  messages: Message[];
  /** Older pages exist on the server. */
  hasMore: boolean;
}

export type WireState = Pulse['wire'];

export interface ChatState {
  /** The member the UI acts as: the current tenant's owner. */
  viewer: string;
  members: MemberMap;
  /** Newest first. */
  conversations: ConversationSummary[];
  /** Threads that have been opened at least once, by conversation id. */
  threads: Record<string, ThreadState>;
  /** Lines sent but not yet confirmed, by conversation id. */
  pending: Record<string, Message[]>;
  /** Who is typing or thinking where: conversation id → member id → entry. */
  typing: Record<string, Record<string, TypingEntry>>;
  wire: WireState | null;
}

export function emptyChat(viewer = ''): ChatState {
  return { viewer, members: {}, conversations: [], threads: {}, pending: {}, typing: {}, wire: null };
}

export type ChatAction =
  /** A different tenant, or a first load: nothing held is about the new one. */
  | { type: 'reset'; viewer: string }
  | { type: 'members'; members: Member[] }
  | { type: 'conversations'; conversations: ConversationSummary[]; now: number }
  | { type: 'conversation'; conversation: ConversationSummary; now: number }
  /** A page of a thread. `older` is a page fetched above what is held. */
  | { type: 'page'; conversationId: string; messages: Message[]; hasMore: boolean; older: boolean }
  | { type: 'sending'; message: Message }
  | { type: 'sent'; tempId: string; message: Message }
  | { type: 'unsent'; conversationId: string; tempId: string }
  /** A newer copy of a line already in a thread: a reaction, a status that moved. */
  | { type: 'message'; message: Message }
  /** The viewer has read this chat to its end. */
  | { type: 'read'; conversationId: string }
  | { type: 'wire'; wire: WireState }
  /** `watching` is the chat that is open and on screen, whose new lines are read as they land. */
  | { type: 'stream'; event: StreamEvent; now: number; watching: string | null }
  | { type: 'sweep'; now: number };

function without<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!(key in record)) return record;
  const next = { ...record };
  delete next[key];
  return next;
}

function patchConversation(
  state: ChatState,
  id: string,
  patch: (conversation: ConversationSummary) => ConversationSummary,
): ConversationSummary[] {
  let changed = false;
  const next = state.conversations.map((conversation) => {
    if (conversation.id !== id) return conversation;
    const patched = patch(conversation);
    if (patched !== conversation) changed = true;
    return patched;
  });
  return changed ? sortConversations(next) : state.conversations;
}

/**
 * Who is typing in one chat, according to its summary.
 *
 * The stream announces a state once, so a client that connected mid-thought
 * has only the summary to go on. Entries the summary no longer lists are
 * dropped; ones it lists and we lack are added with the member's own state
 * when their activity names this chat. Null means nobody is.
 */
function typingRoom(
  state: ChatState,
  conversation: ConversationSummary,
  now: number,
): Record<string, TypingEntry> | null {
  const held = state.typing[conversation.id] ?? {};
  const listed = conversation.typing.filter((id) => id !== state.viewer);
  if (listed.length === 0) return null;
  const room: Record<string, TypingEntry> = {};
  for (const id of listed) {
    if (held[id]) {
      room[id] = held[id];
      continue;
    }
    const activity = state.members[id]?.activity;
    const stateHere =
      activity && activity.conversationId === conversation.id && activity.state !== 'idle' && activity.state !== 'down'
        ? activity.state
        : 'typing';
    room[id] = { state: stateHere, until: now + typingTtl(stateHere) };
  }
  return room;
}

function reconcileTyping(state: ChatState, conversation: ConversationSummary, now: number): ChatState['typing'] {
  const room = typingRoom(state, conversation, now);
  if (room === null) return without(state.typing, conversation.id);
  const held = state.typing[conversation.id];
  const unchanged =
    held !== undefined &&
    Object.keys(held).length === Object.keys(room).length &&
    Object.keys(room).every((id) => held[id] === room[id]);
  return unchanged ? state.typing : { ...state.typing, [conversation.id]: room };
}

function stopTyping(typing: ChatState['typing'], conversationId: string, member: string): ChatState['typing'] {
  const room = typing[conversationId];
  if (!room || !(member in room)) return typing;
  const next = without(room, member);
  return Object.keys(next).length === 0 ? without(typing, conversationId) : { ...typing, [conversationId]: next };
}

/** A page merged into what is held. A newest page that does not reach the held lines replaces them. */
function withPage(
  held: ThreadState | undefined,
  page: Message[],
  hasMore: boolean,
  older: boolean,
): ThreadState {
  if (!held || held.messages.length === 0) return { messages: mergeMessages([], page), hasMore };
  if (older) return { messages: mergeMessages(held.messages, page), hasMore };
  const newestHeld = held.messages[held.messages.length - 1].seq;
  const oldestIncoming = page.length > 0 ? Math.min(...page.map((message) => message.seq)) : newestHeld;
  // More arrived while disconnected than one page holds: the lines in between
  // were never read, and showing the two halves as one thread would hide that.
  if (oldestIncoming > newestHeld + 1) return { messages: mergeMessages([], page), hasMore };
  return { messages: mergeMessages(held.messages, page), hasMore: held.hasMore };
}

/** A line landed in a chat: the list row follows it. `count` says whether it is new mail for the viewer. */
function touched(conversation: ConversationSummary, message: Message, count: boolean): ConversationSummary {
  if (conversation.lastMessage && message.seq <= conversation.lastMessage.seq) return conversation;
  return {
    ...conversation,
    lastMessage: {
      id: message.id,
      seq: message.seq,
      sender: message.sender,
      kind: message.kind,
      text: message.text,
      createdAt: message.createdAt,
    },
    updatedAt: message.createdAt,
    unread: count ? conversation.unread + 1 : conversation.unread,
  };
}

function onStream(state: ChatState, event: StreamEvent, now: number, watching: string | null): ChatState {
  switch (event.type) {
    case 'resync':
    case 'inbox-changed':
      return state;

    case 'hello':
      return event.viewer === state.viewer ? state : { ...state, viewer: event.viewer };

    case 'message': {
      const { message, conversationId } = event;
      const thread = state.threads[conversationId];
      const known = thread?.messages.some((item) => item.id === message.id) ?? false;
      const threads = thread
        ? { ...state.threads, [conversationId]: { ...thread, messages: mergeMessages(thread.messages, [message]) } }
        : state.threads;
      // Only a line we have not seen can be the echo of a pending bubble. One
      // already merged from the POST's answer must not take a second bubble
      // with the same words down with it.
      const queue = state.pending[conversationId];
      const pending =
        queue && !known && message.sender === state.viewer
          ? { ...state.pending, [conversationId]: dropEcho(queue, message) }
          : state.pending;
      const conversations = patchConversation(state, conversationId, (conversation) =>
        touched(
          conversation,
          message,
          isReadable(message.kind) &&
            message.sender !== state.viewer &&
            isMine(conversation, state.viewer) &&
            watching !== conversationId,
        ),
      );
      return {
        ...state,
        threads,
        pending,
        conversations,
        typing: stopTyping(state.typing, conversationId, message.sender),
      };
    }

    case 'message-updated': {
      const { message, conversationId } = event;
      const thread = state.threads[conversationId];
      const threads =
        thread && thread.messages.some((item) => item.id === message.id)
          ? { ...state.threads, [conversationId]: { ...thread, messages: mergeMessages(thread.messages, [message]) } }
          : state.threads;
      const conversations = patchConversation(state, conversationId, (conversation) =>
        conversation.lastMessage?.id === message.id && conversation.lastMessage.text !== message.text
          ? { ...conversation, lastMessage: { ...conversation.lastMessage, text: message.text } }
          : conversation,
      );
      return threads === state.threads && conversations === state.conversations
        ? state
        : { ...state, threads, conversations };
    }

    case 'conversation':
      return {
        ...state,
        conversations: upsertConversation(state.conversations, event.conversation),
        typing: reconcileTyping(state, event.conversation, now),
      };

    case 'conversation-removed':
      return {
        ...state,
        conversations: state.conversations.filter((conversation) => conversation.id !== event.conversationId),
        threads: without(state.threads, event.conversationId),
        pending: without(state.pending, event.conversationId),
        typing: without(state.typing, event.conversationId),
      };

    case 'typing': {
      if (event.member === state.viewer) return state;
      if (event.state === 'stopped' || event.state === 'idle') {
        const typing = stopTyping(state.typing, event.conversationId, event.member);
        return typing === state.typing ? state : { ...state, typing };
      }
      const room = state.typing[event.conversationId] ?? {};
      return {
        ...state,
        typing: {
          ...state.typing,
          [event.conversationId]: {
            ...room,
            [event.member]: { state: event.state, until: now + typingTtl(event.state) },
          },
        },
      };
    }

    case 'read': {
      if (event.member === state.viewer) {
        const conversations = patchConversation(state, event.conversationId, (conversation) =>
          conversation.unread === 0 ? conversation : { ...conversation, unread: 0 },
        );
        return conversations === state.conversations ? state : { ...state, conversations };
      }
      const thread = state.threads[event.conversationId];
      if (!thread) return state;
      let changed = false;
      const messages = thread.messages.map((message) => {
        if (message.seq > event.seq || message.sender === event.member || message.readBy.includes(event.member)) {
          return message;
        }
        changed = true;
        return { ...message, readBy: [...message.readBy, event.member] };
      });
      return changed
        ? { ...state, threads: { ...state.threads, [event.conversationId]: { ...thread, messages } } }
        : state;
    }

    case 'activity': {
      const member = state.members[event.activity.member];
      if (!member) return state;
      return { ...state, members: { ...state.members, [member.id]: { ...member, activity: event.activity } } };
    }

    case 'member':
      return { ...state, members: { ...state.members, [event.member.id]: event.member } };

    case 'wire':
      return { ...state, wire: { state: event.state, queued: event.queued, lastError: event.lastError } };

    default:
      return state;
  }
}

export function chatReducer(state: ChatState, action: ChatAction): ChatState {
  switch (action.type) {
    case 'reset':
      return emptyChat(action.viewer);

    case 'members':
      return { ...state, members: Object.fromEntries(action.members.map((member) => [member.id, member])) };

    case 'conversations': {
      const conversations = sortConversations(action.conversations);
      // Typing is re-derived for every chat, so one that went quiet — or left
      // the list — does not keep its dots.
      const typing: ChatState['typing'] = {};
      for (const conversation of conversations) {
        const room = typingRoom(state, conversation, action.now);
        if (room) typing[conversation.id] = room;
      }
      return { ...state, conversations, typing };
    }

    case 'conversation':
      return {
        ...state,
        conversations: upsertConversation(state.conversations, action.conversation),
        typing: reconcileTyping(state, action.conversation, action.now),
      };

    case 'page':
      return {
        ...state,
        threads: {
          ...state.threads,
          [action.conversationId]: withPage(
            state.threads[action.conversationId],
            action.messages,
            action.hasMore,
            action.older,
          ),
        },
      };

    case 'sending': {
      const id = action.message.conversationId;
      return { ...state, pending: { ...state.pending, [id]: [...(state.pending[id] ?? []), action.message] } };
    }

    case 'sent': {
      const id = action.message.conversationId;
      const thread = state.threads[id] ?? { messages: [], hasMore: false };
      return {
        ...state,
        pending: { ...state.pending, [id]: (state.pending[id] ?? []).filter((item) => item.id !== action.tempId) },
        threads: { ...state.threads, [id]: { ...thread, messages: mergeMessages(thread.messages, [action.message]) } },
        conversations: patchConversation(state, id, (conversation) => touched(conversation, action.message, false)),
      };
    }

    case 'unsent':
      return {
        ...state,
        pending: {
          ...state.pending,
          [action.conversationId]: (state.pending[action.conversationId] ?? []).filter(
            (item) => item.id !== action.tempId,
          ),
        },
      };

    case 'message': {
      const id = action.message.conversationId;
      const thread = state.threads[id];
      if (!thread) return state;
      return {
        ...state,
        threads: { ...state.threads, [id]: { ...thread, messages: mergeMessages(thread.messages, [action.message]) } },
      };
    }

    case 'read': {
      const conversations = patchConversation(state, action.conversationId, (conversation) =>
        conversation.unread === 0 ? conversation : { ...conversation, unread: 0 },
      );
      return conversations === state.conversations ? state : { ...state, conversations };
    }

    case 'wire':
      return { ...state, wire: action.wire };

    case 'stream':
      return onStream(state, action.event, action.now, action.watching);

    case 'sweep': {
      let changed = false;
      const typing: ChatState['typing'] = {};
      for (const [conversationId, room] of Object.entries(state.typing)) {
        const live = Object.entries(room).filter(([, entry]) => entry.until > action.now);
        if (live.length !== Object.keys(room).length) changed = true;
        if (live.length > 0) typing[conversationId] = Object.fromEntries(live);
      }
      return changed ? { ...state, typing } : state;
    }

    default:
      return state;
  }
}
