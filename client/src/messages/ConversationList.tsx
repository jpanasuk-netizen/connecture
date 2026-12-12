import { useMemo, useState } from 'react';
import { messagesApi } from './api';
import { ChatAvatar } from './Avatar';
import { facesOf, isMine, matchesQuery, nameOf, previewLine, stampOf, typingLine } from './model';
import { listTime } from './time';
import type { Chat } from './useChat';
import type { ConversationSummary, SearchHit } from './types';

/**
 * The sidebar: every conversation this tenant can see.
 *
 * Two lists share it. **Chats** are the ones the viewer is in. **Floor** is
 * everything else the tenant hosts — two agents talking to each other on the
 * bus, a group the owner was never added to. The tenant is the trust boundary,
 * so its owner can read the floor, but a chat they are not in never nags: the
 * server reports those with no unread count.
 */

type Scope = 'chats' | 'floor';

function Row({
  conversation,
  chat,
  active,
  onOpen,
}: {
  conversation: ConversationSummary;
  chat: Chat;
  active: boolean;
  onOpen: (id: string) => void;
}) {
  const { members, viewer, typing } = chat.state;
  const mine = isMine(conversation, viewer);
  const faces = facesOf(conversation, viewer);
  const room = Object.entries(typing[conversation.id] ?? {}).filter(([id, entry]) => id !== viewer && entry.until > chat.now - 1_000);
  const preview =
    room.length > 0
      ? typingLine(
          room.map(([id]) => nameOf(members, id)),
          room[0][1].state,
        )
      : previewLine(conversation, members, viewer);
  return (
    <li>
      <button type="button" className={`im-chat ${active ? 'is-on' : ''}`} aria-current={active ? 'true' : undefined} onClick={() => onOpen(conversation.id)}>
        <span className={`im-unread ${conversation.unread > 0 ? 'is-on' : ''}`} aria-label={conversation.unread > 0 ? `${conversation.unread} unread` : undefined} />
        <ChatAvatar ids={faces} members={members} size={46} presence={conversation.kind === 'direct'} broadcast={conversation.broadcast} />
        <span className="im-chat-body">
          <span className="im-chat-top">
            <strong>
              {conversation.title}
              {conversation.kind === 'space' ? <span className="im-chip">Space</span> : null}
            </strong>
            <time>{listTime(stampOf(conversation), chat.now)}</time>
          </span>
          <span className={`im-chat-preview ${room.length > 0 ? 'is-typing' : ''}`}>
            {!mine && !conversation.broadcast ? (
              <svg className="im-eye" viewBox="0 0 24 24" width="13" height="13" aria-label="Watching">
                <path fill="none" stroke="currentColor" strokeWidth="2" d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" />
                <circle cx="12" cy="12" r="2.6" fill="currentColor" />
              </svg>
            ) : null}
            {preview}
          </span>
        </span>
        {conversation.muted ? (
          <svg className="im-muted" viewBox="0 0 24 24" width="14" height="14" aria-label="Alerts hidden">
            <path fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" d="M6.5 16.5V11a5.5 5.5 0 0 1 9.4-3.9M17.5 11v5.5h-9M4 4l16 16M10 19.5a2 2 0 0 0 4 0" />
          </svg>
        ) : null}
      </button>
    </li>
  );
}

export function ConversationList({
  chat,
  openId,
  onOpen,
  onCompose,
  onPulse,
  searchRef,
  header,
}: {
  chat: Chat;
  openId: string | null;
  onOpen: (id: string) => void;
  onCompose: () => void;
  onPulse: () => void;
  searchRef: React.RefObject<HTMLInputElement | null>;
  /** The tenant switcher and house menu, which sit above the search field. */
  header: React.ReactNode;
}) {
  const { conversations, members, viewer } = chat.state;
  const [scope, setScope] = useState<Scope>('chats');
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<SearchHit[] | null>(null);

  const mine = useMemo(() => conversations.filter((c) => isMine(c, viewer)), [conversations, viewer]);
  const floor = useMemo(() => conversations.filter((c) => !isMine(c, viewer)), [conversations, viewer]);
  const pool = scope === 'chats' ? mine : floor;
  const shown = pool.filter((conversation) => matchesQuery(conversation, members, viewer, query));
  const pinned = query === '' && scope === 'chats' ? shown.filter((c) => c.pinned) : [];
  const rest = pinned.length > 0 ? shown.filter((c) => !c.pinned) : shown;

  const search = () => {
    const q = query.trim();
    if (q === '' || !chat.tenant) return;
    messagesApi
      .search(chat.tenant.slug, q)
      .then(({ results }) => setHits(results))
      .catch(() => setHits([]));
  };

  return (
    <aside className="im-side" aria-label="Conversations">
      <div className="im-side-head">
        {header}
        <div className="im-side-tools">
          <button type="button" aria-label="The floor" onClick={onPulse}>
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
              <path fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" d="M3 12h4l2.5-6 4 12 2.5-6h5" />
            </svg>
          </button>
          <button type="button" aria-label="New message" onClick={onCompose}>
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
              <path fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" d="M12 5H6a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-6M17.5 3.8l2.7 2.7-8 8-3.4.7.7-3.4z" />
            </svg>
          </button>
        </div>
      </div>

      <div className="im-search">
        <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true">
          <circle cx="11" cy="11" r="6.5" fill="none" stroke="currentColor" strokeWidth="2.2" />
          <path stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" d="m16 16 4.5 4.5" />
        </svg>
        <input
          ref={searchRef}
          type="search"
          placeholder="Search"
          aria-label="Search conversations"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setHits(null);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') search();
            if (event.key === 'Escape') {
              setQuery('');
              setHits(null);
            }
          }}
        />
      </div>

      <div className="im-segment im-scope" role="tablist" aria-label="Which conversations">
        <button type="button" role="tab" aria-selected={scope === 'chats'} className={scope === 'chats' ? 'is-on' : ''} onClick={() => setScope('chats')}>
          Chats
        </button>
        <button type="button" role="tab" aria-selected={scope === 'floor'} className={scope === 'floor' ? 'is-on' : ''} onClick={() => setScope('floor')}>
          Floor{floor.length > 0 ? <small>{floor.length}</small> : null}
        </button>
      </div>

      <nav className="im-list">
        {hits !== null ? (
          <>
            <div className="im-list-label">
              {hits.length === 0 ? 'No message matches' : `${hits.length} message${hits.length === 1 ? '' : 's'}`}
              <button type="button" className="im-link" onClick={() => setHits(null)}>
                Done
              </button>
            </div>
            <ul>
              {hits.map((hit) => (
                <li key={hit.message.id}>
                  <button type="button" className="im-chat im-hit" onClick={() => onOpen(hit.conversationId)}>
                    <span className="im-chat-body">
                      <span className="im-chat-top">
                        <strong>{hit.title}</strong>
                        <time>{listTime(hit.message.createdAt, chat.now)}</time>
                      </span>
                      <span className="im-chat-preview">
                        {hit.message.sender === viewer ? 'You' : nameOf(members, hit.message.sender)}: {hit.message.text}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        ) : !chat.loaded ? (
          <div className="im-skeleton im-skeleton-list" aria-label="Loading conversations">
            <span /> <span /> <span /> <span />
          </div>
        ) : (
          <>
            {pinned.length > 0 ? (
              <ul className="im-pins" aria-label="Pinned">
                {pinned.map((conversation) => {
                  const faces = facesOf(conversation, viewer);
                  return (
                    <li key={conversation.id}>
                      <button type="button" className={openId === conversation.id ? 'is-on' : ''} onClick={() => onOpen(conversation.id)}>
                        <span className="im-pin-face">
                          <ChatAvatar ids={faces} members={members} size={58} broadcast={conversation.broadcast} />
                          {conversation.unread > 0 ? <span className="im-pin-dot" /> : null}
                        </span>
                        <span>{conversation.title}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : null}
            {rest.length === 0 && pinned.length === 0 ? (
              <p className="im-list-empty">
                {query !== ''
                  ? 'No conversation matches. Press Enter to search inside messages.'
                  : scope === 'floor'
                    ? 'Nothing on the floor. Chats between other members show up here.'
                    : 'No conversations yet. Start one with the pencil above.'}
              </p>
            ) : (
              <ul>
                {rest.map((conversation) => (
                  <Row key={conversation.id} conversation={conversation} chat={chat} active={openId === conversation.id} onOpen={onOpen} />
                ))}
              </ul>
            )}
          </>
        )}
      </nav>
    </aside>
  );
}
