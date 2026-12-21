import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { ActivityView, useActivity } from './Activity';
import { BusAlert } from './BusAlert';
import { ConversationList } from './ConversationList';
import { isMine, unreadTotal } from './model';
import { TenantSwitcher } from './TenantSwitcher';
import { Thread, type Drawer } from './Thread';
import { useChat } from './useChat';
import './messages.css';

const ThreadDrawer = lazy(() => import('./ThreadDrawer').then(({ ThreadDrawer }) => ({ default: ThreadDrawer })));
const DetailsDrawer = lazy(() => import('./DetailsDrawer').then(({ DetailsDrawer }) => ({ default: DetailsDrawer })));
const PulsePanel = lazy(() => import('./PulsePanel').then(({ PulsePanel }) => ({ default: PulsePanel })));
const NewConversation = lazy(() => import('./NewConversation').then(({ NewConversation }) => ({ default: NewConversation })));

/**
 * Messages — the front door.
 *
 * Three columns: conversations, activity or a conversation, and a drawer for
 * replies, details or the floor. On a narrow screen it is one column at a
 * time, the way a phone does it.
 *
 * The open conversation lives in the URL (`#messages/<id>`), so a chat can be
 * linked to and survives a refresh. Everything else about what is on screen is
 * held here; everything about the chats themselves comes from `useChat`.
 */

export function MessagesApp({
  conversationId,
  threadId,
  onOpen,
  onOpenTab,
}: {
  conversationId: string | null;
  threadId?: string;
  onOpen: (conversationId: string | null, thread?: string) => void;
  onOpenTab: (tab: string) => void;
}) {
  const chat = useChat(conversationId, () => onOpen(null), !!threadId);
  const [drawer, setDrawer] = useState<Drawer>('none');
  const [composing, setComposing] = useState<'chat' | 'channel' | null>(null);
  const [phoneActivity, setPhoneActivity] = useState(false);
  const origin = useRef<{ thread: string; prior: string | null } | null>(null);
  const search = useRef<HTMLInputElement | null>(null);
  const { conversations, viewer, wire } = chat.state;
  const slug = chat.tenant?.slug;
  const ready = chat.tenant?.owner === viewer;
  const open = conversationId && ready ? (conversations.find((item) => item.id === conversationId) ?? null) : null;
  const feed = useActivity(ready ? slug : undefined, chat.revision, !conversationId);
  const hasThread = !!(threadId && open);
  const unread = unreadTotal(conversations);

  useEffect(() => {
    document.title = unread > 0 ? `(${unread}) Messages — Connecture` : 'Messages — Connecture';
    return () => {
      document.title = 'Connecture';
    };
  }, [unread]);

  // A chat from another tenant is not this tenant's to show. Switching tenant clears the open chat.
  const firstSlug = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (slug === undefined) return;
    if (firstSlug.current !== undefined && firstSlug.current !== slug) {
      setDrawer('none');
      setComposing(null);
      setPhoneActivity(false);
      origin.current = null;
      onOpen(null);
    }
    firstSlug.current = slug;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug]);

  const closeThread = useCallback(() => {
    const prior = origin.current && origin.current.thread === threadId ? origin.current.prior : conversationId;
    origin.current = null;
    setPhoneActivity(prior === null);
    onOpen(prior);
  }, [threadId, conversationId, onOpen]);

  const step = useCallback(
    (delta: number) => {
      const mine = conversations.filter((item) => isMine(item, viewer));
      if (mine.length === 0) return;
      const at = mine.findIndex((item) => item.id === conversationId);
      const next = mine[(at === -1 ? 0 : at + delta + mine.length) % mine.length];
      onOpen(next.id);
    },
    [conversations, viewer, conversationId, onOpen],
  );

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const mod = event.metaKey || event.ctrlKey;
      if (mod && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        search.current?.focus();
      } else if (mod && event.key.toLowerCase() === 'n' && !event.shiftKey) {
        // The browser keeps Ctrl+N for itself in a tab; this is for the desktop window, and harmless elsewhere.
        event.preventDefault();
        setComposing('chat');
      } else if (event.altKey && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
        event.preventDefault();
        step(event.key === 'ArrowDown' ? 1 : -1);
      } else if (event.key === 'Escape') {
        if (composing) setComposing(null);
        else if (threadId) closeThread();
        else if (drawer !== 'none') setDrawer('none');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [composing, drawer, step, threadId, closeThread]);

  const openChat = (id: string, thread?: string) => {
    setComposing(null);
    setPhoneActivity(false);
    setDrawer('none');
    origin.current = thread ? { thread, prior: conversationId } : null;
    if (thread) onOpen(id, thread);
    else onOpen(id);
  };
  const showDrawer = (next: Drawer) => {
    if (threadId) onOpen(conversationId);
    setDrawer(next);
  };

  return (
    <div className={`im ${conversationId || phoneActivity ? 'im-has-open' : ''} ${hasThread || drawer !== 'none' ? 'im-has-drawer' : ''}`}>
      <ConversationList
        key={slug}
        chat={chat}
        openId={conversationId}
        onOpen={openChat}
        onCompose={() => setComposing('chat')}
        onChannel={() => setComposing('channel')}
        onActivity={() => { setDrawer('none'); setPhoneActivity(true); onOpen(null); }}
        activityCount={feed.total}
        onPulse={() => showDrawer(drawer === 'pulse' ? 'none' : 'pulse')}
        searchRef={search}
        header={<TenantSwitcher chat={chat} unread={unread} onOpenTab={onOpenTab} />}
      />

      <main className="im-main">
        {chat.error ? (
          <div className="im-banner im-banner-error" role="alert">
            <span>{chat.error}</span>
            <button type="button" onClick={chat.clearError}>
              Dismiss
            </button>
          </div>
        ) : null}
        {chat.tenant?.home && wire?.state === 'down' ? (
          <div className="im-banner im-banner-wire" role="status">
            The wire is down — messages queue and leave when it is back{wire.queued > 0 ? ` (${wire.queued} queued)` : ''}. Seats still answer here.
          </div>
        ) : null}
        {chat.stream === 'reconnecting' ? (
          <div className="im-banner im-banner-quiet" role="status">
            Reconnecting…
          </div>
        ) : null}

        {open && chat.tenant ? (
          <Thread chat={chat} conversation={open} tenant={chat.tenant} drawer={drawer} onDrawer={showDrawer} onBack={() => onOpen(null)} onOpen={openChat} />
        ) : !conversationId && ready ? (
          <ActivityView
            key={slug} chat={chat} feed={feed} onOpen={openChat} onBack={() => setPhoneActivity(false)}
            onChannel={() => setComposing('channel')} onCompose={() => setComposing('chat')} onPulse={() => showDrawer('pulse')}
          />
        ) : (
          <div className="im-blank">
            {conversationId && chat.missing ? (
              <>
                <strong>That conversation is not in {chat.tenant?.name ?? 'this tenant'}.</strong>
                <p>It may belong to another tenant, or the access that showed it to you has ended.</p>
                <button type="button" className="im-primary" onClick={() => onOpen(null)}>
                  Back to conversations
                </button>
              </>
            ) : (
              <div className="im-skeleton" aria-label="Loading">
                <span /> <span className="is-right" /> <span />
              </div>
            )}
          </div>
        )}
      </main>

      <Suspense fallback={<aside className="im-drawer im-skeleton" aria-label="Loading"><span /><span /></aside>}>
        {hasThread && open && threadId && chat.tenant ? (
          <ThreadDrawer key={threadId} chat={chat} tenant={chat.tenant} conversation={open} messageId={threadId}
            onClose={closeThread} onOpen={openChat} />
        ) : drawer === 'details' && chat.tenant && open ? (
          <DetailsDrawer chat={chat} detail={chat.detail} tenant={chat.tenant} onClose={() => setDrawer('none')} onOpen={openChat} />
        ) : drawer !== 'none' ? (
          <PulsePanel chat={chat} onClose={() => setDrawer('none')} onOpen={openChat} />
        ) : null}
      </Suspense>

      <BusAlert chat={chat} onOpen={openChat} />
      <Suspense fallback={<div className="im-modal" role="status">Loading…</div>}>
        {composing && ready ? (
          <NewConversation key={composing} chat={chat} channel={composing === 'channel'} onClose={() => setComposing(null)} onCreated={openChat} />
        ) : null}
      </Suspense>
    </div>
  );
}
