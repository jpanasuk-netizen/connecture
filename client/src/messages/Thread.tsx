import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Avatar, ChatAvatar } from './Avatar';
import { Bubble, Notice } from './Bubble';
import { Composer } from './Composer';
import { facesOf, isMine, isNamed, nameOf, PRESENCE_WORD, threadRows, typingLine } from './model';
import { separatorLabel } from './time';
import type { Chat } from './useChat';
import type { ActivityState, ConversationSummary, Message, Tenant } from './types';

/**
 * One conversation: who it is with, the lines, who is about to speak, who
 * could pitch in, and the place to write.
 */

export type Drawer = 'none' | 'details' | 'pulse';

function subtitle(conversation: ConversationSummary, chat: Chat, tenant: Tenant): string {
  const { members, viewer } = chat.state;
  if (conversation.broadcast) return tenant.home ? `Everyone in ${tenant.name} · goes out as a bus broadcast` : `Everyone in ${tenant.name}`;
  if (conversation.channel) {
    const n = conversation.participants.length;
    return `${n} ${n === 1 ? 'member' : 'members'} · ${tenant.name}`;
  }
  if (!isMine(conversation, viewer)) return 'You are watching this chat. Anything you write is pitching in.';
  if (conversation.kind === 'direct') {
    const other = members[conversation.participants.find((id) => id !== viewer) ?? ''];
    if (!other) return '';
    const activity = other.activity;
    if (activity && activity.state !== 'idle' && activity.state !== 'down') return activity.summary;
    return [PRESENCE_WORD[other.presence], other.role].filter((part) => part !== '').join(' · ');
  }
  const people = `${conversation.participants.length} people`;
  const tenants = conversation.tenants.length > 1 ? ` · ${conversation.tenants.length} tenants` : '';
  const topics = conversation.topics.length > 0 ? ` · ${conversation.topics.slice(0, 3).join(', ')}` : '';
  return `${people}${tenants}${topics}`;
}

export function Thread({
  chat,
  conversation,
  tenant,
  drawer,
  onDrawer,
  onBack,
  onOpen,
}: {
  chat: Chat;
  conversation: ConversationSummary;
  tenant: Tenant;
  drawer: Drawer;
  onDrawer: (drawer: Drawer) => void;
  onBack: () => void;
  onOpen: (conversationId: string, thread?: string) => void;
}) {
  const { members, viewer, threads, pending, typing } = chat.state;
  const thread = threads[conversation.id];
  const waiting = pending[conversation.id] ?? [];
  const mine = isMine(conversation, viewer);
  const named = isNamed(conversation, viewer);
  const [replyingTo, setReplyingTo] = useState<Message | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const anchor = useRef<{ height: number; top: number } | null>(null);

  const rows = useMemo(
    () => threadRows(thread?.messages ?? [], waiting, viewer, conversation.kind === 'direct'),
    [thread, waiting, viewer, conversation.kind],
  );
  const byId = useMemo(() => new Map((thread?.messages ?? []).map((message) => [message.id, message])), [thread]);

  const room = typing[conversation.id] ?? {};
  const busy = Object.entries(room).filter(([id, entry]) => id !== viewer && entry.until > chat.now - 1_000);
  // "Thinking" outranks "typing" as the word to show: it is the slower, more informative state.
  const busyState: ActivityState = busy.some(([, entry]) => entry.state === 'thinking')
    ? 'thinking'
    : busy.some(([, entry]) => entry.state === 'working')
      ? 'working'
      : 'typing';

  useEffect(() => {
    stick.current = true;
    setReplyingTo(null);
  }, [conversation.id]);

  // Keep the newest line in view unless the reader has scrolled up to read; when
  // an older page arrives above, hold the line they were on exactly where it was.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (anchor.current) {
      el.scrollTop = anchor.current.top + (el.scrollHeight - anchor.current.height);
      anchor.current = null;
      return;
    }
    if (stick.current) el.scrollTop = el.scrollHeight;
  }, [rows, busy.length, conversation.id]);

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 90;
    if (el.scrollTop < 60 && thread?.hasMore && !loadingOlder) {
      anchor.current = { height: el.scrollHeight, top: el.scrollTop };
      setLoadingOlder(true);
      void chat.loadOlder().finally(() => setLoadingOlder(false));
    }
  };

  const offers = chat.detail?.id === conversation.id ? chat.detail.offers : [];
  const others = conversation.participants.filter((id) => id !== viewer);
  const faces = facesOf(conversation, viewer);

  return (
    <section className="im-thread" aria-label={`Conversation with ${conversation.title}`}>
      <header className="im-thread-head">
        <button type="button" className="im-back" aria-label="Back to conversations" onClick={onBack}>
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
            <path fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" d="m14.5 5-7 7 7 7" />
          </svg>
        </button>
        <button type="button" className="im-thread-who" onClick={() => onDrawer(drawer === 'details' ? 'none' : 'details')}>
          <ChatAvatar ids={faces} members={members} size={38} presence={conversation.kind === 'direct'} broadcast={conversation.broadcast} channel={conversation.channel} />
          <span className="im-thread-title">
            <strong>
              {conversation.title}
              {conversation.kind === 'space' ? <span className="im-chip">Space</span> : null}
              {!mine && !conversation.broadcast && !conversation.channel ? <span className="im-chip im-chip-quiet">Watching</span> : null}
            </strong>
            <span>{subtitle(conversation, chat, tenant)}</span>
          </span>
        </button>
        {conversation.channel ? (
          <button type="button" className="im-channel-toggle" aria-label={mine ? 'Leave channel' : 'Join channel'}
            onClick={() => void (mine ? chat.removeParticipant(viewer) : chat.addParticipant(viewer))}>
            {mine ? 'Leave' : 'Join'}
          </button>
        ) : null}
        <div className="im-thread-actions">
          <button type="button" className={drawer === 'pulse' ? 'is-on' : ''} aria-label="The floor" aria-pressed={drawer === 'pulse'} onClick={() => onDrawer(drawer === 'pulse' ? 'none' : 'pulse')}>
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
              <path fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" d="M3 12h4l2.5-6 4 12 2.5-6h5" />
            </svg>
          </button>
          <button type="button" className={drawer === 'details' ? 'is-on' : ''} aria-label="Details" aria-pressed={drawer === 'details'} onClick={() => onDrawer(drawer === 'details' ? 'none' : 'details')}>
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
              <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeWidth="2" />
              <path fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" d="M12 11v6M12 7.5v.2" />
            </svg>
          </button>
        </div>
      </header>

      <div className="im-scroll" ref={scroller} onScroll={onScroll}>
        {!thread ? (
          <div className="im-skeleton" aria-label="Loading messages">
            <span /> <span className="is-right" /> <span />
          </div>
        ) : rows.length === 0 ? (
          <div className="im-empty">
            <ChatAvatar ids={faces} members={members} size={64} broadcast={conversation.broadcast} channel={conversation.channel} />
            <strong>{conversation.title}</strong>
            <p>{conversation.kind === 'direct' && mine ? (members[others[0] ?? '']?.lane ?? 'Nothing here yet.') : 'Nothing here yet. Say the first thing.'}</p>
          </div>
        ) : (
          <ol className="im-lines">
            {thread.hasMore ? <li className="im-notice">{loadingOlder ? 'Loading earlier messages…' : 'Scroll up for earlier messages'}</li> : null}
            {rows.map((row, index) => {
              if (row.type === 'separator') {
                return (
                  <li key={row.key} className="im-separator">
                    {separatorLabel(row.at, chat.now)}
                  </li>
                );
              }
              if (row.type === 'notice') return <Notice key={row.key} message={row.message} now={chat.now} onOpen={onOpen} />;
              // A reply is quoted so it can be read on its own. When the line it
              // answers is the one directly above, the quote only says it twice.
              const above = rows[index - 1];
              const adjacent = above?.type === 'bubble' && above.message.id === row.message.replyTo;
              return (
                <Bubble
                  key={row.key}
                  row={row}
                  members={members}
                  viewer={viewer}
                  named={named}
                  now={chat.now}
                  quoted={row.message.replyTo && !adjacent ? (byId.get(row.message.replyTo) ?? null) : null}
                  onReact={chat.react}
                  onReply={setReplyingTo}
                  onThread={(id) => onOpen(conversation.id, id)}
                  onOpen={onOpen}
                />
              );
            })}
            {busy.length > 0 ? (
              <li className="im-row is-theirs is-last im-typing-row" aria-live="polite">
                <span className="im-row-face">
                  <Avatar member={members[busy[0][0]]} id={busy[0][0]} size={28} />
                </span>
                <div className="im-stack">
                  <div className="im-bubble im-typing" aria-hidden="true">
                    <i />
                    <i />
                    <i />
                  </div>
                  <span className="im-status">
                    {typingLine(
                      busy.map(([id]) => nameOf(members, id)),
                      busyState,
                    )}
                  </span>
                </div>
              </li>
            ) : null}
          </ol>
        )}
      </div>

      {offers.length > 0 ? (
        <div className="im-offers" aria-label="Who could pitch in">
          {offers.map((offer) => (
            <button key={offer.member} type="button" onClick={() => void chat.pitch(offer.member)}>
              <Avatar member={members[offer.member]} id={offer.member} size={20} />
              <span>
                <strong>✦ {nameOf(members, offer.member)}</strong> could pitch in{offer.reason ? ` — ${offer.reason}` : ''}
              </span>
            </button>
          ))}
        </div>
      ) : null}

      <Composer
        conversationId={conversation.id}
        tenant={tenant.slug}
        tenantId={tenant.id}
        home={tenant.home}
        members={members}
        participants={conversation.participants}
        viewer={viewer}
        placeholder={mine ? (conversation.kind === 'direct' ? 'Message' : `Message ${conversation.title}`) : 'Pitch in…'}
        replyingTo={replyingTo}
        onCancelReply={() => setReplyingTo(null)}
        onSend={chat.send}
        onTyping={chat.typing}
        onShare={chat.share}
      />
    </section>
  );
}
