import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { messagesApi, openStream, type NewShare, type StreamState } from './api';
import { isMine, isReadable } from './model';
import { chatReducer, emptyChat, type ChatState } from './store';
import type { ConversationDetail, Message, StreamEvent, Tapback, Tenant } from './types';

/**
 * Everything the Messages screen does, as one hook.
 *
 * The reducer in `store.ts` decides what the state *is*; this decides when to
 * ask the server, when to listen, and what each button means. Keeping the two
 * apart is what lets the state rules be tested without a network and this file
 * stay a list of plain effects.
 *
 * Three things here are easy to get wrong, and each is deliberate:
 *
 *   - **The stream has no replay.** After a reconnect, or when there is no
 *     stream at all, `resync` re-reads the list and the open thread. Nothing
 *     else is trusted to have arrived.
 *   - **A chat is read when it is seen.** The marker moves only while the tab
 *     is visible and the thread is open, so a line that lands behind another
 *     window still shows as unread when you come back.
 *   - **Switching tenant drops everything.** No chat, member or draft of one
 *     tenant survives into the next, including in-flight responses.
 */

const TENANT_KEY = 'connecture.messages.tenant';
const READ_DELAY_MS = 350;
const DETAIL_DELAY_MS = 250;

type BusNotice = Extract<StreamEvent, { type: 'bus-notice' }>;

export interface Chat {
  tenants: Tenant[];
  tenant: Tenant | null;
  selectTenant: (slug: string) => void;
  createTenant: (input: { name: string; ownerName?: string }) => Promise<void>;
  state: ChatState;
  /** A clock that ticks slowly, so "4m ago" moves without re-rendering on every frame. */
  now: number;
  stream: StreamState;
  loaded: boolean;
  error: string | null;
  clearError: () => void;
  notice: BusNotice | null;
  dismissNotice: () => void;
  /** The open chat's details, or null while it loads or when none is open. */
  detail: ConversationDetail | null;
  /** True when the open chat id is not one this tenant can see. */
  missing: boolean;
  loadOlder: () => Promise<void>;
  send: (text: string, replyTo: string | null) => Promise<void>;
  react: (messageId: string, kind: Tapback) => void;
  typing: (on: boolean) => void;
  pitch: (member: string, messageId?: string) => Promise<void>;
  share: (input: NewShare) => Promise<void>;
  withdraw: (shareId: string) => Promise<void>;
  patch: (patch: { title?: string; pinned?: boolean; muted?: boolean; autopitch?: boolean }, id?: string) => Promise<void>;
  addParticipant: (member: string) => Promise<void>;
  removeParticipant: (member: string) => Promise<void>;
  grant: (tenant: string) => Promise<void>;
  revoke: (tenant: string) => Promise<void>;
  /** Start a chat and return its id. */
  start: (members: string[], title: string) => Promise<string>;
  updateMember: (id: string, patch: { capabilities?: string[] }) => Promise<void>;
}

function remembered(): string | null {
  try {
    return window.localStorage.getItem(TENANT_KEY);
  } catch {
    return null;
  }
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

let tempCounter = 0;

export function useChat(openId: string | null, onGone: () => void): Chat {
  const [tenants, setTenants] = useState<Tenant[]>([]);
  const [slug, setSlug] = useState<string | null>(null);
  const [state, dispatch] = useReducer(chatReducer, emptyChat());
  const [now, setNow] = useState(() => Date.now());
  const [stream, setStream] = useState<StreamState>('connecting');
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [detail, setDetail] = useState<ConversationDetail | null>(null);
  const [missing, setMissing] = useState(false);
  const [notice, setNotice] = useState<BusNotice | null>(null);
  const dismissNotice = useCallback(() => setNotice(null), []);

  const tenant = useMemo(() => tenants.find((item) => item.slug === slug) ?? null, [tenants, slug]);

  // Refs for what the stream callback needs to read without re-subscribing.
  const openRef = useRef(openId);
  openRef.current = openId;
  const slugRef = useRef(slug);
  slugRef.current = slug;
  const stateRef = useRef(state);
  stateRef.current = state;
  const detailTimer = useRef<number | null>(null);
  const readTimer = useRef<number | null>(null);
  const onGoneRef = useRef(onGone);
  onGoneRef.current = onGone;

  const fail = useCallback((err: unknown) => setError(messageOf(err)), []);

  // ----------------------------------------------------------------- tenants

  useEffect(() => {
    let live = true;
    messagesApi
      .tenants()
      .then(({ tenants: list }) => {
        if (!live) return;
        setTenants(list);
        const wanted = remembered();
        const pick = list.find((item) => item.slug === wanted) ?? list.find((item) => item.home) ?? list[0];
        setSlug(pick ? pick.slug : null);
        if (!pick) setLoaded(true);
      })
      .catch((err) => {
        if (!live) return;
        fail(err);
        setLoaded(true);
      });
    return () => {
      live = false;
    };
  }, [fail]);

  const selectTenant = useCallback((next: string) => {
    try {
      window.localStorage.setItem(TENANT_KEY, next);
    } catch {
      /* a private window still switches, it just will not remember */
    }
    setSlug(next);
  }, []);

  const createTenant = useCallback(
    async (input: { name: string; ownerName?: string }) => {
      const { tenant: made } = await messagesApi.createTenant(input);
      setTenants((list) => [...list.filter((item) => item.id !== made.id), made]);
      selectTenant(made.slug);
    },
    [selectTenant],
  );

  // ------------------------------------------------------------ list + stream

  const loadList = useCallback(async (forSlug: string) => {
    const [members, conversations] = await Promise.all([
      messagesApi.members(forSlug, { all: true }),
      messagesApi.conversations(forSlug),
    ]);
    if (slugRef.current !== forSlug) return;
    dispatch({ type: 'members', members: members.members });
    dispatch({ type: 'conversations', conversations: conversations.conversations, now: Date.now() });
  }, []);

  const loadThread = useCallback(async (forSlug: string, id: string) => {
    try {
      const [page, info] = await Promise.all([messagesApi.messages(forSlug, id), messagesApi.conversation(forSlug, id)]);
      if (slugRef.current !== forSlug || openRef.current !== id) return;
      dispatch({ type: 'page', conversationId: id, messages: page.messages, hasMore: page.hasMore, older: false });
      dispatch({ type: 'conversation', conversation: info.conversation, now: Date.now() });
      setDetail(info.conversation);
      setMissing(false);
    } catch (err) {
      if (slugRef.current !== forSlug || openRef.current !== id) return;
      setDetail(null);
      // A chat this tenant cannot see reads exactly like one that does not exist, on purpose.
      if (/no such conversation/i.test(messageOf(err))) setMissing(true);
      else fail(err);
    }
  }, [fail]);

  const refreshDetail = useCallback(() => {
    if (detailTimer.current !== null) window.clearTimeout(detailTimer.current);
    detailTimer.current = window.setTimeout(() => {
      detailTimer.current = null;
      const forSlug = slugRef.current;
      const id = openRef.current;
      if (!forSlug || !id) return;
      messagesApi
        .conversation(forSlug, id)
        .then((info) => {
          if (slugRef.current === forSlug && openRef.current === id) setDetail(info.conversation);
        })
        .catch(() => undefined);
    }, DETAIL_DELAY_MS);
  }, []);

  const markRead = useCallback(() => {
    if (readTimer.current !== null) window.clearTimeout(readTimer.current);
    readTimer.current = window.setTimeout(() => {
      readTimer.current = null;
      const forSlug = slugRef.current;
      const id = openRef.current;
      if (!forSlug || !id || document.visibilityState !== 'visible') return;
      const conversation = stateRef.current.conversations.find((item) => item.id === id);
      if (!conversation || conversation.unread === 0) return;
      dispatch({ type: 'read', conversationId: id });
      messagesApi.markRead(forSlug, id).catch(() => undefined);
    }, READ_DELAY_MS);
  }, []);

  useEffect(() => {
    if (!tenant) return;
    const forSlug = tenant.slug;
    dispatch({ type: 'reset', viewer: tenant.owner });
    setNotice(null);
    setDetail(null);
    setMissing(false);
    setLoaded(false);
    setError(null);
    loadList(forSlug)
      .catch(fail)
      .finally(() => {
        if (slugRef.current === forSlug) setLoaded(true);
      });
    if (openRef.current) void loadThread(forSlug, openRef.current);

    const onEvent = (event: StreamEvent) => {
      if (slugRef.current !== forSlug) return;
      const open = openRef.current;
      const watching = open && document.visibilityState === 'visible' ? open : null;
      if (event.type === 'bus-notice') {
        if (watching !== event.conversationId && event.sender !== tenant.owner) setNotice(event);
        return;
      }
      if (event.type === 'conversation-removed' || (event.type === 'read' && event.member === tenant.owner)) {
        setNotice((prior) => prior?.conversationId === event.conversationId &&
          (event.type === 'conversation-removed' || event.seq >= prior.seq) ? null : prior);
      }
      dispatch({ type: 'stream', event, now: Date.now(), watching });
      if (event.type === 'conversation-removed' && event.conversationId === open) onGoneRef.current();
      if (!open) return;
      if (event.type === 'message' && event.conversationId === open) {
        if (isReadable(event.message.kind) && event.message.sender !== tenant.owner) markRead();
        // Who is in the chat, what is shared, and who could pitch in all move with the lines.
        refreshDetail();
      }
      if (event.type === 'message-updated' && event.conversationId === open && event.message.share) refreshDetail();
      if (event.type === 'conversation' && event.conversation.id === open) refreshDetail();
    };
    const resync = () => {
      void loadList(forSlug).catch(() => undefined);
      if (openRef.current) void loadThread(forSlug, openRef.current);
    };
    const close = openStream(forSlug, onEvent, setStream, resync);
    return close;
  }, [tenant, loadList, loadThread, markRead, refreshDetail, fail]);

  // --------------------------------------------------------------- open chat

  useEffect(() => {
    setDetail(null);
    setMissing(false);
    if (!slug || !openId) return;
    setNotice((prior) => prior?.conversationId === openId ? null : prior);
    void loadThread(slug, openId).then(markRead);
    // `slug` changes are handled by the tenant effect above, which reloads the open thread itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openId]);

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') markRead();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [markRead]);

  useEffect(() => {
    const sweep = window.setInterval(() => dispatch({ type: 'sweep', now: Date.now() }), 2_000);
    const tick = window.setInterval(() => setNow(Date.now()), 20_000);
    return () => {
      window.clearInterval(sweep);
      window.clearInterval(tick);
    };
  }, []);

  // ----------------------------------------------------------------- actions

  const loadOlder = useCallback(async () => {
    const forSlug = slugRef.current;
    const id = openRef.current;
    if (!forSlug || !id) return;
    const thread = stateRef.current.threads[id];
    const first = thread?.messages[0];
    if (!thread || !thread.hasMore || !first) return;
    try {
      const page = await messagesApi.messages(forSlug, id, { before: first.seq });
      dispatch({ type: 'page', conversationId: id, messages: page.messages, hasMore: page.hasMore, older: true });
    } catch (err) {
      fail(err);
    }
  }, [fail]);

  const send = useCallback(async (text: string, replyTo: string | null) => {
    const forSlug = slugRef.current;
    const id = openRef.current;
    if (!forSlug || !id) return;
    tempCounter += 1;
    const tempId = `tmp-${Date.now()}-${tempCounter}`;
    const optimistic: Message = {
      id: tempId,
      seq: Number.MAX_SAFE_INTEGER,
      conversationId: id,
      sender: stateRef.current.viewer,
      kind: 'text',
      text,
      replyTo,
      mentions: [],
      reactions: [],
      status: 'sending',
      readBy: [],
      createdAt: new Date().toISOString(),
    };
    dispatch({ type: 'sending', message: optimistic });
    try {
      const { message } = await messagesApi.send(forSlug, id, replyTo ? { text, replyTo } : { text });
      dispatch({ type: 'sent', tempId, message });
    } catch (err) {
      dispatch({ type: 'unsent', conversationId: id, tempId });
      throw err;
    }
  }, []);

  const react = useCallback(
    (messageId: string, kind: Tapback) => {
      const forSlug = slugRef.current;
      if (!forSlug) return;
      messagesApi
        .react(forSlug, messageId, kind)
        .then(({ message }) => dispatch({ type: 'message', message }))
        .catch(fail);
    },
    [fail],
  );

  const typing = useCallback((on: boolean) => {
    const forSlug = slugRef.current;
    const id = openRef.current;
    if (forSlug && id) messagesApi.setTyping(forSlug, id, on).catch(() => undefined);
  }, []);

  /** Run something against the open chat, then show whatever it changed. */
  const act = useCallback(
    async (work: (forSlug: string, id: string) => Promise<{ conversation: ConversationDetail | null } | unknown>) => {
      const forSlug = slugRef.current;
      const id = openRef.current;
      if (!forSlug || !id) return;
      try {
        const result = (await work(forSlug, id)) as { conversation?: ConversationDetail | null } | undefined;
        if (result && result.conversation && openRef.current === id) {
          setDetail(result.conversation);
          dispatch({ type: 'conversation', conversation: result.conversation, now: Date.now() });
        } else {
          refreshDetail();
        }
      } catch (err) {
        fail(err);
      }
    },
    [fail, refreshDetail],
  );

  const pitch = useCallback(
    (member: string, messageId?: string) => act((s, id) => messagesApi.pitch(s, id, messageId ? { member, messageId } : { member })),
    [act],
  );
  const share = useCallback((input: NewShare) => act((s, id) => messagesApi.share(s, id, input)), [act]);
  const withdraw = useCallback((shareId: string) => act((s) => messagesApi.withdrawShare(s, shareId)), [act]);
  const addParticipant = useCallback((member: string) => act((s, id) => messagesApi.addParticipant(s, id, member)), [act]);
  const removeParticipant = useCallback((member: string) => act((s, id) => messagesApi.removeParticipant(s, id, member)), [act]);
  const grant = useCallback((guest: string) => act((s, id) => messagesApi.grant(s, id, guest)), [act]);
  const revoke = useCallback((guest: string) => act((s, id) => messagesApi.revokeGrant(s, id, guest)), [act]);

  const patch = useCallback(
    async (change: { title?: string; pinned?: boolean; muted?: boolean; autopitch?: boolean }, id?: string) => {
      const forSlug = slugRef.current;
      const target = id ?? openRef.current;
      if (!forSlug || !target) return;
      try {
        const { conversation } = await messagesApi.updateConversation(forSlug, target, change);
        dispatch({ type: 'conversation', conversation, now: Date.now() });
        if (openRef.current === target) setDetail(conversation);
      } catch (err) {
        fail(err);
      }
    },
    [fail],
  );

  const start = useCallback(async (members: string[], title: string) => {
    const forSlug = slugRef.current;
    if (!forSlug) throw new Error('no tenant is selected');
    const { conversation } = await messagesApi.createConversation(forSlug, title.trim() === '' ? { members } : { members, title });
    dispatch({ type: 'conversation', conversation, now: Date.now() });
    return conversation.id;
  }, []);

  const updateMember = useCallback(
    async (id: string, change: { capabilities?: string[] }) => {
      const forSlug = slugRef.current;
      if (!forSlug) return;
      try {
        await messagesApi.updateMember(forSlug, id, change);
        const { members } = await messagesApi.members(forSlug, { all: true });
        dispatch({ type: 'members', members });
        refreshDetail();
      } catch (err) {
        fail(err);
      }
    },
    [fail, refreshDetail],
  );

  // A chat the viewer is watching rather than in never needs marking read; one they are in does, when opened.
  const open = openId ? state.conversations.find((item) => item.id === openId) : undefined;
  const unreadOpen = open && isMine(open, state.viewer) ? open.unread : 0;
  useEffect(() => {
    if (unreadOpen > 0) markRead();
  }, [unreadOpen, markRead]);

  return {
    tenants,
    tenant,
    selectTenant,
    createTenant,
    state,
    now,
    stream,
    loaded,
    error,
    clearError: () => setError(null),
    notice: tenant?.owner === state.viewer ? notice : null,
    dismissNotice,
    detail,
    missing,
    loadOlder,
    send,
    react,
    typing,
    pitch,
    share,
    withdraw,
    patch,
    addParticipant,
    removeParticipant,
    grant,
    revoke,
    start,
    updateMember,
  };
}
