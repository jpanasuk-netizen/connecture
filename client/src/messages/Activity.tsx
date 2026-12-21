import { useEffect, useState } from 'react';
import { messagesApi } from './api';
import { Avatar } from './Avatar';
import { nameOf } from './model';
import { listTime } from './time';
import type { InboxPage, InboxReason, SearchHit } from './types';
import type { Chat } from './useChat';

const filters = [
  ['all', 'All'], ['mention', 'Mentions'], ['reply', 'Replies'], ['direct', 'DMs'],
] as const;
const reasons: Record<InboxReason, string> = { mention: 'Mention', reply: 'Reply', direct: 'Direct' };
type Filter = (typeof filters)[number][0];
interface Snapshot {
  slug: string;
  filter: Filter;
  before?: number;
  inbox: InboxPage;
  claims: SearchHit[];
}

/** Keep the badge visible in a chat, but only fetch a full page when Activity is open. */
export function useActivity(slug: string | undefined, revision: number, visible: boolean) {
  const [filter, setFilter] = useState<Filter>('all');
  const [pages, setPages] = useState<number[]>([]);
  const [data, setData] = useState<Snapshot | null>(null);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const before = pages.at(-1);

  useEffect(() => {
    setFilter('all');
    setPages([]);
    setData(null);
    setTotal(0);
    setError('');
  }, [slug]);

  useEffect(() => {
    if (!slug) return;
    let live = true;
    const reason = filter === 'all' ? undefined : filter;
    const inbox = messagesApi.inbox(slug, visible ? { before, reason } : { limit: 1 });
    const work = visible ? messagesApi.claims(slug) : Promise.resolve({ claims: [] });
    Promise.all([inbox, work]).then(([page, { claims }]) => {
      if (!live) return;
      setError('');
      setTotal(page.total);
      if (visible) setData({ slug, filter, before, inbox: page, claims });
    }).catch((err) => {
      if (live) setError(err instanceof Error ? err.message : String(err));
    });
    return () => { live = false; };
  }, [slug, revision, visible, filter, before, retry]);

  return {
    total, filter, error,
    data: data?.slug === slug && data?.filter === filter && data.before === before ? data : null,
    retry: () => setRetry((n) => n + 1),
    select: (next: Filter) => { setFilter(next); setPages([]); },
    newer: () => setPages((held) => held.slice(0, -1)),
    older: (cursor: number) => setPages((held) => [...held, cursor]),
  };
}

export function ActivityView({ chat, feed, onBack, onOpen, onChannel, onCompose, onPulse }: {
  chat: Chat;
  feed: ReturnType<typeof useActivity>;
  onBack: () => void;
  onOpen: (id: string, thread?: string) => void;
  onChannel: () => void;
  onCompose: () => void;
  onPulse: () => void;
}) {
  const { viewer, members } = chat.state;
  const { data, filter } = feed;
  const [error, setError] = useState('');
  const bots = Object.values(members).filter((m) => m.tenantId === chat.tenant?.id && m.kind === 'agent');
  const active = bots.filter((m) => m.presence === 'live' || m.activity?.state === 'working');
  const statuses = bots.filter((m) => m.activity && ['working', 'waiting'].includes(m.activity.state)
    && Date.parse(m.activity.since) > chat.now - 600_000);

  const dismiss = async (id: string) => {
    setError('');
    try {
      await chat.acknowledge(id);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <section className="im-activity" aria-label="Workspace activity">
      <div className="im-activity-body">
        <header className="im-activity-header">
          <button type="button" className="im-back" aria-label="Back to conversations" onClick={onBack}>
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
              <path fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" d="m14 5-7 7 7 7" />
            </svg>
          </button>
          <div>
            <h1>Activity</h1>
            <button type="button" className="im-team-link" onClick={onPulse} title="See the floor">
              <i className={active.length ? 'is-live' : ''} />
              {active.length} of {bots.length} bots active
            </button>
          </div>
          <div className="im-activity-actions">
            <button type="button" className="im-secondary" onClick={onChannel}>New channel</button>
            <button type="button" className="im-primary" onClick={onCompose}>Message a bot</button>
          </div>
        </header>

        {feed.error || error ? (
          <div role="alert" className="im-banner im-banner-error">
            {feed.error || error}
            <button type="button" onClick={() => { setError(''); feed.retry(); }}>Refresh</button>
          </div>
        ) : null}
        <div className="im-activity-grid">
          <section className="im-inbox" aria-label="Activity inbox">
            <div role="group" aria-label="Filter activity" className="im-filters">
              {filters.map(([value, label]) => (
                <button key={value} type="button" onClick={() => feed.select(value)} aria-pressed={value === filter}>
                  {label}{value === 'all' ? <small>{feed.total}</small> : null}
                </button>
              ))}
            </div>
            {!data ? (
              !feed.error && <p className="im-feed-empty" role="status">Loading activity…</p>
            ) : (
              <>
                {data.inbox.items.length === 0 ? (
                  <div className="im-feed-empty">
                    <strong>{filter === 'all' && !data.before ? 'You’re caught up' : 'No matching activity'}</strong>
                    <p>New direct messages, mentions and thread replies appear here.</p>
                  </div>
                ) : null}
                <ul>
                  {data.inbox.items.map(({ message, title, conversationId, reason }) => {
                    const sender = nameOf(members, message.sender);
                    return (
                      <li className="im-feed-row" key={message.id}>
                        <button type="button" className="im-feed-item" onClick={() => onOpen(conversationId, message.id)}>
                          <Avatar id={message.sender} member={members[message.sender]} size={38} presence />
                          <span className="im-feed-copy">
                            <span className="im-feed-line">
                              <strong>{sender}</strong>
                              <time dateTime={message.createdAt}>{listTime(message.createdAt, chat.now)}</time>
                            </span>
                            <span className="im-feed-source">
                              <span className={`is-${reason}`}>{reasons[reason]}</span>
                              {title !== sender ? ` · ${title}` : ''}
                            </span>
                            <span className="im-feed-preview">{message.text}</span>
                          </span>
                        </button>
                        <button type="button" className="im-ack" title="Dismiss this item"
                          aria-label={`Dismiss ${reasons[reason].toLowerCase()} from ${sender}`} onClick={() => void dismiss(message.id)}>
                          <svg viewBox="0 0 24 24" width="19" height="19" stroke="currentColor" strokeWidth="1.8" fill="none" aria-hidden="true">
                            <circle cx="12" cy="12" r="9" /><path d="m8 12 3 3 5-6" />
                          </svg>
                        </button>
                      </li>
                    );
                  })}
                </ul>
                {data.before || data.inbox.hasMore ? (
                  <div className="im-feed-pages">
                    <button type="button" className="im-link" disabled={!data.before} onClick={feed.newer}>Newer</button>
                    <button type="button" className="im-link" disabled={!data.inbox.hasMore}
                      onClick={() => feed.older(data.inbox.items.at(-1)!.cursor)}>Older</button>
                  </div>
                ) : null}
              </>
            )}
          </section>

          <div className="im-work">
            <section aria-label="In progress">
              <h2>In progress{data ? <small>{data.claims.length}</small> : null}</h2>
              {data?.claims.length === 0 ? (
                <p className="im-work-empty">Claim a thread to show the team who’s handling it.</p>
              ) : null}
              {data?.claims.map(({ message, conversationId, title }) => {
                const owner = message.claim?.owner;
                if (!owner) return null;
                return (
                  <button type="button" key={message.id} className="im-job" onClick={() => onOpen(conversationId, message.id)}>
                    <span className="im-job-title">
                      <Avatar id={owner} member={members[owner]} size={24} />
                      <strong>{owner === viewer ? 'You' : nameOf(members, owner)}</strong>
                      <span>{title}</span>
                    </span>
                    <span className="im-feed-preview">{message.text}</span>
                  </button>
                );
              })}
            </section>
            {statuses.length > 0 ? (
              <section aria-label="Bot status">
                <h2>Bot status</h2>
                {statuses.map((bot) => (
                  <div key={bot.id} className="im-job">
                    <span className="im-job-title">
                      <Avatar id={bot.id} member={bot} size={24} presence />
                      <strong>{bot.name}</strong><span>{bot.activity?.state}</span>
                    </span>
                    <span className="im-feed-preview">{bot.activity?.summary}</span>
                  </div>
                ))}
              </section>
            ) : null}
          </div>
        </div>
      </div>
    </section>
  );
}
