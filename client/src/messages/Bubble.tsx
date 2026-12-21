import { useState } from 'react';
import { Avatar } from './Avatar';
import { mentionResolver, nameOf, textParts, type BubbleRow, type MemberMap } from './model';
import { TapbackBadge, TapbackPicker } from './Tapbacks';
import { ago, byteSize, timeLeft } from './time';
import type { Card, Message, Share, Tapback } from './types';

/**
 * One line of a thread.
 *
 * A bubble is plain text most of the time, and four other things some of the
 * time: a service's card, a piece of shared data, a pitch from someone who was
 * not asked, a reply to an earlier line. They all go through here so that a
 * line looks the same whichever chat it turns up in.
 *
 * What a member typed is only ever rendered as text nodes. Links and mentions
 * arrive from `textParts` as data, never as markup.
 */

export function RichText({ message, members }: { message: Message; members: MemberMap }) {
  const parts = textParts(message.text, mentionResolver(members, message));
  return (
    <>
      {parts.map((part, index) => {
        if (part.type === 'link') {
          return (
            <a key={index} href={part.href} target="_blank" rel="noreferrer noopener">
              {part.text}
            </a>
          );
        }
        if (part.type === 'mention') {
          return (
            <span key={index} className="im-mention" title={`${part.member.name} · ${part.member.role}`}>
              {part.text}
            </span>
          );
        }
        return <span key={index}>{part.text}</span>;
      })}
    </>
  );
}

export function CardView({ card, onOpen }: { card: Card; onOpen: (conversationId: string) => void }) {
  return (
    <div className={`im-card im-card-${card.tone}`}>
      <div className="im-card-title">{card.title}</div>
      {card.rows.length > 0 ? (
        <dl className="im-card-rows">
          {card.rows.map((row, index) => (
            <div key={`${row.label}-${index}`}>
              <dt>{row.label}</dt>
              <dd>{row.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {card.items && card.items.length > 0 ? (
        <ul className="im-card-items">
          {card.items.map((item, index) => {
            // A card links to another chat with `#messages/<id>`; anything else is not followed from here.
            const target = item.href?.startsWith('#messages/') ? item.href.slice('#messages/'.length) : null;
            return (
              <li key={`${item.title}-${index}`}>
                {target ? (
                  <button type="button" className="im-card-link" onClick={() => onOpen(target)}>
                    {item.title}
                  </button>
                ) : (
                  <span className="im-card-item-title">{item.title}</span>
                )}
                {item.detail ? <span className="im-card-item-detail">{item.detail}</span> : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      {card.footer ? <div className="im-card-footer">{card.footer}</div> : null}
    </div>
  );
}

const SHARE_LABEL: Record<Share['kind'], string> = { note: 'Note', link: 'Link', snippet: 'Snippet', dataset: 'Dataset' };

/** The first rows of a CSV, enough to see what the dataset is. */
function previewTable(body: string): string[][] | null {
  const lines = body.split(/\r?\n/).filter((line) => line.trim() !== '');
  if (lines.length < 2 || !lines[0].includes(',')) return null;
  return lines.slice(0, 5).map((line) => line.split(',').slice(0, 5).map((cell) => cell.trim()));
}

export function ShareView({ share, members, now }: { share: Share; members: MemberMap; now: number }) {
  const [open, setOpen] = useState(false);
  const gone = share.state !== 'active';
  const left = timeLeft(share.expiresAt, now);
  const table = !gone && share.kind === 'dataset' && share.body ? previewTable(share.body) : null;
  return (
    <div className={`im-share ${gone ? 'is-gone' : ''}`}>
      <div className="im-share-head">
        <span className="im-share-kind">{SHARE_LABEL[share.kind]}</span>
        <span className="im-share-title">{share.title}</span>
      </div>
      {gone ? (
        // The contents left with the grant. Nothing of them is kept to show.
        <div className="im-share-gone">{share.state === 'withdrawn' ? 'Withdrawn' : 'Expired'} — its contents are no longer here.</div>
      ) : (
        <>
          {share.url ? (
            <a className="im-share-url" href={share.url} target="_blank" rel="noreferrer noopener">
              {share.url}
            </a>
          ) : null}
          {table ? (
            <table className="im-share-table">
              <tbody>
                {table.map((row, r) => (
                  <tr key={r}>
                    {row.map((cell, c) => (r === 0 ? <th key={c}>{cell}</th> : <td key={c}>{cell}</td>))}
                  </tr>
                ))}
              </tbody>
            </table>
          ) : share.body ? (
            <pre className={`im-share-body ${open ? 'is-open' : ''}`}>{share.body}</pre>
          ) : null}
          {share.body && (table || share.body.length > 280) ? (
            <button type="button" className="im-share-more" onClick={() => setOpen((value) => !value)}>
              {open ? 'Show less' : table ? 'Show raw' : 'Show all'}
            </button>
          ) : null}
          {open && table ? <pre className="im-share-body is-open">{share.body}</pre> : null}
        </>
      )}
      <div className="im-share-foot">
        {nameOf(members, share.owner)} · {byteSize(share.bytes)}
        {share.source ? ` · ${share.source}` : ''}
        {!gone && left ? ` · expires ${left}` : ''}
      </div>
    </div>
  );
}

/** The centred lines: who joined, what was withdrawn, and what another chat is doing. */
export function Notice({
  message,
  now,
  onOpen,
}: {
  message: Message;
  now: number;
  onOpen: (conversationId: string) => void;
}) {
  if (message.kind === 'aware' && message.related && message.related.length > 0) {
    const ref = message.related[0];
    return (
      <li className="im-notice im-notice-aware">
        <span className="im-aware">
          <span className="im-aware-dot" aria-hidden="true" />
          Also in motion: <strong>{ref.title}</strong>
          {ref.topics.length > 0 ? <span className="im-aware-topics"> · {ref.topics.join(', ')}</span> : null}
          <span className="im-aware-when"> · {ago(ref.lastAt, now)}</span>
          <button type="button" onClick={() => onOpen(ref.conversationId)}>
            Open
          </button>
        </span>
      </li>
    );
  }
  return <li className="im-notice">{message.text}</li>;
}

export function Bubble({
  row,
  members,
  viewer,
  named,
  now,
  quoted,
  onReact,
  onReply,
  onThread,
  onOpen,
}: {
  row: BubbleRow;
  members: MemberMap;
  viewer: string;
  /** Whether bubbles carry names and faces: any group, and any chat being watched. */
  named: boolean;
  now: number;
  /** The line this one replies to, when it is on screen to quote. */
  quoted: Message | null;
  onReact: (messageId: string, kind: Tapback) => void;
  onReply: (message: Message) => void;
  onThread: (id: string) => void;
  onOpen: (conversationId: string) => void;
}) {
  const [picking, setPicking] = useState(false);
  const { message, mine } = row;
  const sender = members[message.sender];
  const pitched = message.kind === 'pitch';
  const myTapback = message.reactions.find((reaction) => reaction.by.includes(viewer))?.kind ?? null;
  const plain = !message.card && !message.share;
  const showName = !mine && row.first && (named || pitched);
  const showFace = !mine && (named || pitched);
  const count = message.replyCount ?? 0;
  const owner = message.claim?.owner;
  const openThread = () => onThread(message.id);

  return (
    <li className={`im-row ${mine ? 'is-mine' : 'is-theirs'} ${row.last ? 'is-last' : ''} ${row.pending ? 'is-pending' : ''}`}>
      {showFace ? (
        <span className="im-row-face">{row.last ? <Avatar member={sender} id={message.sender} size={28} /> : null}</span>
      ) : null}
      <div className="im-stack">
        {pitched && row.first ? (
          <span className="im-pitch-label" style={{ color: sender?.color }}>
            ✦ {nameOf(members, message.sender)} pitched in
          </span>
        ) : showName ? (
          <span className="im-sender">{nameOf(members, message.sender)}</span>
        ) : null}
        {quoted ? (
          <span className="im-quote">
            <strong>{quoted.sender === viewer ? 'You' : nameOf(members, quoted.sender)}</strong> {quoted.text}
          </span>
        ) : null}
        <div className="im-bubble-wrap">
          {picking ? (
            <TapbackPicker
              mine={myTapback}
              onPick={(kind) => {
                setPicking(false);
                onReact(message.id, kind);
              }}
            />
          ) : null}
          <div className={`im-bubble ${plain ? '' : 'im-bubble-rich'} ${pitched ? 'im-bubble-pitch' : ''}`}>
            {message.text !== '' && message.kind !== 'share' ? (
              <p>
                <RichText message={message} members={members} />
              </p>
            ) : null}
            {message.card ? <CardView card={message.card} onOpen={onOpen} /> : null}
            {message.share ? <ShareView share={message.share} members={members} now={now} /> : null}
            <TapbackBadge reactions={message.reactions} viewer={viewer} />
          </div>
          {row.pending ? null : (
            <span className="im-actions">
              <button type="button" aria-label="Tapback" aria-expanded={picking} onClick={() => setPicking((value) => !value)}>
                <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
                  <path
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    d="M12 20.5s-7.5-4.4-7.5-10A4.3 4.3 0 0 1 12 8a4.3 4.3 0 0 1 7.5 2.5c0 5.6-7.5 10-7.5 10z"
                  />
                </svg>
              </button>
              <button type="button" aria-label="Reply" onClick={() => onReply(message)}>
                <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
                  <path
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M9.5 7 4.5 12l5 5M4.5 12H14a5.5 5.5 0 0 1 5.5 5.5V19"
                  />
                </svg>
              </button>
              <button type="button" aria-label="Open thread" title="Open thread" onClick={openThread}>
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true">
                  <path d="M4 4h12v9H9l-5 3zM8 16v2h7l5 3V9h-2" />
                </svg>
              </button>
            </span>
          )}
        </div>
        {owner || count > 0 ? (
          <button type="button" className="im-reply-count" onClick={openThread}>
            {count > 0 ? <span>{count} {count === 1 ? 'reply' : 'replies'}</span> : null}
            {owner ? (
              <span className={message.claim?.state === 'done' ? 'is-finished' : 'is-claimed'}>
                {message.claim?.state === 'done' ? '✓ Done by ' : 'Claimed by '}
                {owner === viewer ? 'you' : nameOf(members, owner)}
              </span>
            ) : null}
          </button>
        ) : null}
        {row.status ? <span className={`im-status im-status-${message.status}`}>{row.status}</span> : null}
      </div>
    </li>
  );
}
