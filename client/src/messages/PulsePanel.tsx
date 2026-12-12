import { useEffect, useState } from 'react';
import { messagesApi } from './api';
import { Avatar, ChatAvatar } from './Avatar';
import { facesOf, nameOf, PRESENCE_WORD, previewLine } from './model';
import { ago } from './time';
import type { Chat } from './useChat';
import type { Member, Pulse } from './types';

/**
 * The floor: what everyone is doing, and every chat in motion.
 *
 * This is the board behind "every chat knows what the others are doing". It
 * is read from the server rather than assembled from what the sidebar holds,
 * because the server is the one place that knows what each member's lane is
 * doing right now — and it re-reads whenever anything on the stream moves.
 */

const BUSY = new Set(['typing', 'thinking', 'working']);

function rank(member: Member): number {
  if (member.activity && BUSY.has(member.activity.state)) return 0;
  if (member.activity) return 1;
  return { live: 2, idle: 3, away: 4, down: 5 }[member.presence];
}

export function PulsePanel({ chat, onClose, onOpen }: { chat: Chat; onClose: () => void; onOpen: (conversationId: string) => void }) {
  const [pulse, setPulse] = useState<Pulse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const slug = chat.tenant?.slug ?? null;
  // Anything that moves on the stream changes one of these, which is the cue to re-read.
  const stamp = `${chat.state.conversations.map((c) => `${c.id}:${c.lastMessage?.id ?? ''}:${c.typing.length}`).join('|')}#${Object.keys(chat.state.typing).length}`;

  useEffect(() => {
    if (!slug) return;
    let live = true;
    const timer = window.setTimeout(() => {
      messagesApi
        .pulse(slug)
        .then(({ pulse: next }) => {
          if (!live) return;
          setPulse(next);
          setError(null);
        })
        .catch((err) => live && setError(err instanceof Error ? err.message : String(err)));
    }, 150);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [slug, stamp, chat.now]);

  const { members: known, viewer } = chat.state;
  const people = pulse ? [...pulse.members].filter((member) => member.id !== viewer).sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name)) : [];
  const active = people.filter((member) => member.activity !== null);
  const quiet = people.filter((member) => member.activity === null);

  return (
    <aside className="im-drawer im-pulse" aria-label="The floor">
      <div className="im-drawer-head">
        <strong>The floor</strong>
        <button type="button" className="im-link" onClick={onClose}>
          Done
        </button>
      </div>

      {error ? <p className="im-sheet-error">{error}</p> : null}
      {!pulse ? (
        <div className="im-skeleton im-skeleton-list">
          <span /> <span /> <span />
        </div>
      ) : (
        <>
          <p className="im-headline">{pulse.headline}</p>
          {chat.tenant?.home ? (
            <div className={`im-wire im-wire-${pulse.wire.state}`}>
              <span className="im-wire-dot" aria-hidden="true" />
              {pulse.wire.state === 'up'
                ? pulse.wire.queued > 0
                  ? `Wire up · ${pulse.wire.queued} still queued`
                  : 'Wire up'
                : pulse.wire.state === 'down'
                  ? `Wire down · ${pulse.wire.queued} queued`
                  : 'Wire not probed yet'}
            </div>
          ) : null}

          <div className="im-drawer-section">
            <div className="im-label">Doing something</div>
            {active.length === 0 ? (
              <p className="im-dim">Nobody has done anything yet today.</p>
            ) : (
              <ul className="im-doing">
                {active.map((member) => (
                  <li key={member.id}>
                    <button type="button" disabled={!member.activity?.conversationId} onClick={() => member.activity?.conversationId && onOpen(member.activity.conversationId)}>
                      <Avatar member={member} id={member.id} size={32} presence />
                      <span>
                        <strong>{member.name}</strong>
                        <span className={member.activity && BUSY.has(member.activity.state) ? 'is-busy' : ''}>
                          {member.activity?.summary}
                          {member.activity && !BUSY.has(member.activity.state) ? ` · ${ago(member.activity.since, chat.now)}` : ''}
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="im-drawer-section">
            <div className="im-label">In motion</div>
            {pulse.conversations.length === 0 ? (
              <p className="im-dim">No chat has had a line in the last day.</p>
            ) : (
              <ul className="im-motion">
                {pulse.conversations.map(({ conversation, active: busy }) => {
                  const faces = facesOf(conversation, viewer);
                  return (
                    <li key={conversation.id}>
                      <button type="button" onClick={() => onOpen(conversation.id)}>
                        <ChatAvatar ids={faces} members={known} size={34} broadcast={conversation.broadcast} />
                        <span>
                          <strong>
                            {conversation.title}
                            <time>{ago(conversation.lastMessage?.createdAt ?? conversation.updatedAt, chat.now)}</time>
                          </strong>
                          {busy.length > 0 ? (
                            <span className="is-busy">{busy.map((activity) => `${nameOf(known, activity.member)}: ${activity.summary}`).join(' · ')}</span>
                          ) : (
                            <span>{previewLine(conversation, known, viewer)}</span>
                          )}
                          {conversation.topics.length > 0 ? (
                            <span className="im-topics">
                              {conversation.topics.slice(0, 4).map((topic) => (
                                <i key={topic}>{topic}</i>
                              ))}
                            </span>
                          ) : null}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          <div className="im-drawer-section">
            <div className="im-label">Everyone else</div>
            <ul className="im-roster">
              {quiet.map((member) => (
                <li key={member.id} title={member.lane}>
                  <Avatar member={member} id={member.id} size={26} presence />
                  <span>
                    {member.name}
                    <small>{PRESENCE_WORD[member.presence]}</small>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </>
      )}
    </aside>
  );
}
