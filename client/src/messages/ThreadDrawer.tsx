import { useEffect, useRef, useState } from 'react';
import { messagesApi } from './api';
import { Avatar } from './Avatar';
import { CardView, RichText, ShareView } from './Bubble';
import { Composer } from './Composer';
import { nameOf } from './model';
import { TAPBACK_GLYPH, TapbackPicker } from './Tapbacks';
import { listTime } from './time';
import type { ClaimAction, ConversationSummary, Message, ReplyThread, Tenant } from './types';
import type { Chat } from './useChat';

function ThreadLine({ chat, line, focus, onOpen, onReply }: {
  chat: Chat;
  line: Message;
  focus: boolean;
  onOpen: (id: string) => void;
  onReply: (line: Message) => void;
}) {
  const { members, viewer } = chat.state;
  const [picking, setPicking] = useState(false);
  const mine = line.reactions.find((r) => r.by.includes(viewer))?.kind ?? null;
  const node = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (focus) node.current?.scrollIntoView?.({ block: 'nearest' });
  }, [focus]);

  return (
    <li ref={node} className={`im-thread-line ${focus ? 'is-focused' : ''}`}>
      <div className="im-job-title">
        <Avatar id={line.sender} member={members[line.sender]} size={28} />
        <strong>{line.sender === viewer ? 'You' : nameOf(members, line.sender)}</strong>
        <time dateTime={line.createdAt}>{listTime(line.createdAt, chat.now)}</time>
      </div>
      {line.text && !line.share ? <p><RichText message={line} members={members} /></p> : null}
      {line.card ? <CardView card={line.card} onOpen={onOpen} /> : null}
      {line.share ? <ShareView share={line.share} members={members} now={chat.now} /> : null}
      <div className="im-line-tools">
        {line.reactions.map(({ kind, by }) => (
          <button key={kind} type="button" onClick={() => chat.react(line.id, kind)}
            aria-pressed={mine === kind} title={by.map((id) => nameOf(members, id)).join(', ')}>
            {TAPBACK_GLYPH[kind]} {by.length}
          </button>
        ))}
        <button type="button" aria-expanded={picking} onClick={() => setPicking(!picking)}>React</button>
        <button type="button" onClick={() => onReply(line)}>Reply</button>
        {line.status !== 'delivered' ? <span>{line.status}</span> : null}
      </div>
      {picking ? (
        <TapbackPicker mine={mine} onPick={(kind) => { setPicking(false); chat.react(line.id, kind); }} />
      ) : null}
    </li>
  );
}

const PAGE = 50;

/** Replies have their own cursor. The original message might be far outside the open chat's loaded page. */
export function ThreadDrawer({ chat, tenant, conversation, messageId, onClose, onOpen }: {
  chat: Chat;
  tenant: Tenant;
  conversation: ConversationSummary;
  messageId: string;
  onClose: () => void;
  onOpen: (id: string) => void;
}) {
  const [data, setData] = useState<ReplyThread | null>(null);
  const [limit, setLimit] = useState(PAGE);
  const [reply, setReply] = useState<Message | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [copied, setCopied] = useState(false);
  const [retry, setRetry] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const toBottom = useRef(false);
  const { members, viewer } = chat.state;
  const root = data?.root;
  const claim = root?.claim;
  const canClaim = conversation.participants.includes(viewer) || root?.mentions.includes(viewer);

  useEffect(() => {
    let live = true;
    const load = async () => {
      let page = await messagesApi.thread(tenant.slug, messageId, 0, Math.min(limit, 200));
      if (page.conversationId !== conversation.id) throw new Error('That message belongs to another conversation.');
      const replies = [...page.replies];
      // A link may point at a reply after the first page. Follow the thread's
      // own cursor until that reply is in view, ignoring other channel traffic.
      while (live && page.hasMore && page.replies.length &&
        (replies.length < limit || (messageId !== page.root.id && !replies.some((r) => r.id === messageId)))) {
        page = await messagesApi.thread(tenant.slug, messageId, replies.at(-1)!.seq, PAGE);
        replies.push(...page.replies);
      }
      if (!live) return;
      setData({ ...page, replies });
      setLoadError('');
    };
    void load().catch((err) => {
      if (live) {
        setData(null);
        setLoadError(err instanceof Error ? err.message : String(err));
      }
    });
    return () => { live = false; };
  }, [tenant.slug, conversation.id, messageId, chat.revision, limit, retry]);

  useEffect(() => {
    if (!data || !toBottom.current || !list.current) return;
    list.current.scrollTop = list.current.scrollHeight;
    toBottom.current = false;
  }, [data]);

  const change = async (action: ClaimAction) => {
    if (!root || busy) return;
    setBusy(true);
    setError('');
    try {
      await chat.claim(root.id, action);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
    } catch {
      setError('Copy the thread link from the address bar.');
    }
  };

  const line = (message: Message) => (
    <ThreadLine key={message.id} chat={chat} line={message} focus={message.id === messageId && message.id !== root?.id}
      onReply={setReply} onOpen={onOpen} />
  );
  return (
    <aside className="im-drawer im-replies" aria-label="Reply thread">
      <div className="im-drawer-head">
        <strong>Thread</strong>
        <button type="button" className="im-link" onClick={() => void copy()}>{copied ? 'Link copied' : 'Copy link'}</button>
        <button type="button" aria-label="Close thread" className="im-close-thread" onClick={onClose}>×</button>
      </div>
      {error || loadError ? (
        <div className="im-banner im-banner-error" role="alert">
          {loadError || error}
          <button type="button" onClick={() => { setError(''); setRetry((n) => n + 1); }}>Refresh</button>
        </div>
      ) : null}
      {root && data ? (
        <>
          {root.kind === 'text' || root.kind === 'pitch' ? (
            <div className="im-ownership">
              <span role="status" className={claim?.state === 'done' ? 'is-finished' : ''}>
                {claim ? (
                  <>{claim.state === 'done' ? '✓ Done by ' : 'Claimed by '}
                    <strong>{claim.owner === viewer ? 'you' : nameOf(members, claim.owner)}</strong></>
                ) : 'Unclaimed'}
              </span>
              {!claim && canClaim ? (
                <button type="button" disabled={busy} onClick={() => void change('claim')}>Claim</button>
              ) : !claim && conversation.channel ? (
                <button type="button" onClick={() => void chat.addParticipant(viewer)}>Join to claim</button>
              ) : claim?.state === 'claimed' && claim.owner === viewer ? (
                <>
                  <button type="button" disabled={busy} onClick={() => void change('release')}>Release</button>
                  <button type="button" disabled={busy} onClick={() => void change('complete')}>Complete</button>
                </>
              ) : null}
            </div>
          ) : null}
          <div className="im-reply-scroll" ref={list}>
            <ol>{line(root)}</ol>
            <div className="im-reply-divider">
              {root.replyCount ? `${root.replyCount} ${root.replyCount === 1 ? 'reply' : 'replies'}` : 'No replies yet'}
            </div>
            <ol>{data.replies.map(line)}</ol>
            {data.hasMore ? (
              <button type="button" className="im-link im-more-replies" onClick={() => setLimit(data.replies.length + PAGE)}>More replies</button>
            ) : null}
          </div>
          <Composer
            conversationId={conversation.id}
            tenant={tenant.slug}
            tenantId={tenant.id}
            home={tenant.home}
            members={members}
            participants={conversation.participants}
            viewer={viewer}
            placeholder="Reply in thread"
            replyingTo={reply}
            onCancelReply={() => setReply(null)}
            onSend={async (text, parent) => {
              await chat.send(text, parent ?? root.id);
              toBottom.current = true;
              if (data.hasMore) setLimit((root.replyCount ?? 0) + 1);
            }}
            onTyping={chat.typing}
          />
        </>
      ) : !loadError ? <div className="im-skeleton" role="status" aria-label="Loading thread"><span /><span /></div> : null}
    </aside>
  );
}
