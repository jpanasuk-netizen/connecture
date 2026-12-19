import { useCallback, useEffect, useRef, useState } from 'react';
import { BusAlert } from './BusAlert';
import { ConversationList } from './ConversationList';
import { DetailsDrawer } from './DetailsDrawer';
import { isMine, unreadTotal } from './model';
import { NewConversation } from './NewConversation';
import { PulsePanel } from './PulsePanel';
import { TenantSwitcher } from './TenantSwitcher';
import { Thread, type Drawer } from './Thread';
import { useChat } from './useChat';
import './messages.css';

/**
 * Messages — the front door.
 *
 * Three columns: the conversations, the open one, and a drawer that is either
 * the chat's details or the floor. On a narrow screen it is one column at a
 * time, the way a phone does it.
 *
 * The open conversation lives in the URL (`#messages/<id>`), so a chat can be
 * linked to and survives a refresh. Everything else about what is on screen is
 * held here; everything about the chats themselves comes from `useChat`.
 */

export function MessagesApp({
  conversationId,
  onOpen,
  onOpenTab,
}: {
  conversationId: string | null;
  onOpen: (conversationId: string | null) => void;
  onOpenTab: (tab: string) => void;
}) {
  const chat = useChat(conversationId, () => onOpen(null));
  const [drawer, setDrawer] = useState<Drawer>('none');
  const [composing, setComposing] = useState(false);
  const search = useRef<HTMLInputElement | null>(null);
  const { conversations, viewer, wire } = chat.state;
  const open = conversationId ? (conversations.find((item) => item.id === conversationId) ?? null) : null;
  const unread = unreadTotal(conversations);

  useEffect(() => {
    document.title = unread > 0 ? `(${unread}) Messages — Connecture` : 'Messages — Connecture';
    return () => {
      document.title = 'Connecture';
    };
  }, [unread]);

  // A chat from another tenant is not this tenant's to show. Switching tenant clears the open chat.
  const slug = chat.tenant?.slug;
  const firstSlug = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (slug === undefined) return;
    if (firstSlug.current !== undefined && firstSlug.current !== slug) onOpen(null);
    firstSlug.current = slug;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug]);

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
        setComposing(true);
      } else if (event.altKey && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
        event.preventDefault();
        step(event.key === 'ArrowDown' ? 1 : -1);
      } else if (event.key === 'Escape') {
        if (composing) setComposing(false);
        else if (drawer !== 'none') setDrawer('none');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [composing, drawer, step]);

  const openChat = (id: string) => {
    setComposing(false);
    // On a phone-width window the drawer is the whole screen, so a chat opened
    // from it would otherwise open behind it.
    if (window.matchMedia?.('(max-width: 760px)').matches) setDrawer('none');
    onOpen(id);
  };

  return (
    <div className={`im ${conversationId ? 'im-has-open' : ''} ${drawer !== 'none' ? 'im-has-drawer' : ''}`}>
      <ConversationList
        chat={chat}
        openId={conversationId}
        onOpen={openChat}
        onCompose={() => setComposing(true)}
        onPulse={() => setDrawer(drawer === 'pulse' ? 'none' : 'pulse')}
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
          <Thread chat={chat} conversation={open} tenant={chat.tenant} drawer={drawer} onDrawer={setDrawer} onBack={() => onOpen(null)} onOpen={openChat} />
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
            ) : conversationId ? (
              <div className="im-skeleton" aria-label="Loading">
                <span /> <span className="is-right" /> <span />
              </div>
            ) : (
              <>
                <svg viewBox="0 0 64 64" width="72" height="72" aria-hidden="true">
                  <path
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="3"
                    strokeLinejoin="round"
                    d="M32 10C18.7 10 8 19 8 30.2c0 6.3 3.4 11.9 8.8 15.6-.4 3-1.7 6-4 8.4 4.6-.3 8.6-1.9 11.6-4.3 2.4.6 5 .9 7.6.9 13.3 0 24-9 24-20.6S45.300 10 32 10z"
                  />
                </svg>
                <strong>Every seat, service and tenant is a conversation.</strong>
                <p>Pick one on the left, or start a new one. Name anyone with @ to bring them into a chat.</p>
                <div className="im-blank-actions">
                  <button type="button" className="im-primary" onClick={() => setComposing(true)}>
                    New message
                  </button>
                  <button type="button" className="im-secondary" onClick={() => setDrawer('pulse')}>
                    See the floor
                  </button>
                </div>
              </>
            )}
          </div>
        )}
      </main>

      {drawer === 'details' && chat.tenant && open ? (
        <DetailsDrawer chat={chat} detail={chat.detail} tenant={chat.tenant} onClose={() => setDrawer('none')} onOpen={openChat} />
      ) : null}
      {drawer === 'pulse' || (drawer === 'details' && !open) ? (
        <PulsePanel chat={chat} onClose={() => setDrawer('none')} onOpen={openChat} />
      ) : null}

      <BusAlert chat={chat} onOpen={openChat} />
      {composing ? <NewConversation chat={chat} onClose={() => setComposing(false)} onCreated={openChat} /> : null}
    </div>
  );
}
