import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { messagesApi, type NewShare } from './api';
import { Avatar } from './Avatar';
import { insertMention, mentionOptions, mentionQuery, mentionToken, nameOf, type MemberMap } from './model';
import type { Member, Message, ShareKind, VaultHit } from './types';

/**
 * Where a line is written.
 *
 * Enter sends, Shift+Enter breaks the line. `@` opens the people who can be
 * named: whoever is in the chat first, then everyone else in the tenant under
 * "Bring in" — naming someone who is not in the chat summons them to pitch in.
 * The `+` shares a piece of data into the chat rather than a line of text.
 *
 * A send that fails puts the draft back. Losing what someone typed because the
 * server said no is the one thing a composer must never do.
 */

const TYPING_EVERY_MS = 3_000;

const EXPIRY: { label: string; hours: number | null }[] = [
  { label: 'No expiry', hours: null },
  { label: '1 hour', hours: 1 },
  { label: '1 day', hours: 24 },
  { label: '1 week', hours: 24 * 7 },
];

function ShareSheet({
  tenant,
  home,
  onShare,
  onClose,
}: {
  tenant: string;
  /** Only the home tenant has a vault to share a note from. */
  home: boolean;
  onShare: (input: NewShare) => Promise<void>;
  onClose: () => void;
}) {
  const kinds: ShareKind[] = home ? ['note', 'link', 'snippet', 'dataset'] : ['link', 'snippet', 'dataset'];
  const [kind, setKind] = useState<ShareKind>(kinds[0]);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [url, setUrl] = useState('');
  const [hours, setHours] = useState<number | null>(null);
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<VaultHit[]>([]);
  const [root, setRoot] = useState<string | null | undefined>(undefined);
  const [picked, setPicked] = useState<VaultHit | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (kind !== 'note') return;
    let live = true;
    const timer = window.setTimeout(() => {
      messagesApi
        .vault(tenant, query)
        .then((found) => {
          if (!live) return;
          setHits(found.hits);
          setRoot(found.root);
        })
        .catch((err) => live && setError(err instanceof Error ? err.message : String(err)));
    }, 200);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [kind, query, tenant]);

  const ready =
    kind === 'note' ? picked !== null : kind === 'link' ? /^https?:\/\/\S+/i.test(url.trim()) : body.trim() !== '' && title.trim() !== '';

  const submit = async () => {
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    const expires = hours === null ? {} : { expiresInHours: hours };
    try {
      if (kind === 'note' && picked) await onShare({ kind, title: picked.title, source: picked.path, ...expires });
      else if (kind === 'link') await onShare({ kind, title: title.trim() || url.trim(), url: url.trim(), ...expires });
      else await onShare({ kind, title: title.trim(), body, ...expires });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };

  return (
    <div className="im-sheet" role="dialog" aria-label="Share into this chat">
      <div className="im-sheet-head">
        <strong>Share into this chat</strong>
        <button type="button" className="im-link" onClick={onClose}>
          Cancel
        </button>
      </div>
      <div className="im-segment" role="tablist">
        {kinds.map((value) => (
          <button key={value} type="button" role="tab" aria-selected={kind === value} className={kind === value ? 'is-on' : ''} onClick={() => setKind(value)}>
            {value[0].toUpperCase() + value.slice(1)}
          </button>
        ))}
      </div>

      {kind === 'note' ? (
        <>
          <input className="im-field" autoFocus placeholder="Search the vault" value={query} onChange={(event) => setQuery(event.target.value)} />
          {root === null ? (
            <p className="im-sheet-hint">No vault is configured on this machine, so there are no notes to share.</p>
          ) : hits.length === 0 ? (
            <p className="im-sheet-hint">{query.trim() === '' ? 'Type a word to find a note.' : 'No note mentions that.'}</p>
          ) : (
            <ul className="im-pick">
              {hits.map((hit) => (
                <li key={hit.path}>
                  <button type="button" className={picked?.path === hit.path ? 'is-on' : ''} onClick={() => setPicked(hit)}>
                    <strong>{hit.title}</strong>
                    <span>{hit.line}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      ) : kind === 'link' ? (
        <>
          <input className="im-field" autoFocus placeholder="https://…" value={url} onChange={(event) => setUrl(event.target.value)} />
          <input className="im-field" placeholder="Title (optional)" value={title} onChange={(event) => setTitle(event.target.value)} />
        </>
      ) : (
        <>
          <input className="im-field" autoFocus placeholder="Title" value={title} onChange={(event) => setTitle(event.target.value)} />
          <textarea
            className="im-field im-field-area"
            placeholder={kind === 'dataset' ? 'Paste CSV or JSON' : 'Paste the text'}
            value={body}
            onChange={(event) => setBody(event.target.value)}
          />
        </>
      )}

      <div className="im-sheet-foot">
        <label>
          Expires
          <select value={hours === null ? '' : String(hours)} onChange={(event) => setHours(event.target.value === '' ? null : Number(event.target.value))}>
            {EXPIRY.map((option) => (
              <option key={option.label} value={option.hours === null ? '' : String(option.hours)}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <button type="button" className="im-primary" disabled={!ready || busy} onClick={() => void submit()}>
          {busy ? 'Sharing…' : 'Share'}
        </button>
      </div>
      <p className="im-sheet-hint">A copy is shared, as it is now. Withdrawing it later erases that copy here.</p>
      {error ? <p className="im-sheet-error">{error}</p> : null}
    </div>
  );
}

export function Composer({
  conversationId,
  tenant,
  tenantId,
  home,
  members,
  participants,
  viewer,
  placeholder,
  replyingTo,
  onCancelReply,
  onSend,
  onTyping,
  onShare,
}: {
  conversationId: string;
  tenant: string;
  tenantId: string;
  home: boolean;
  members: MemberMap;
  participants: readonly string[];
  viewer: string;
  placeholder: string;
  replyingTo: Message | null;
  onCancelReply: () => void;
  onSend: (text: string, replyTo: string | null) => Promise<void>;
  onTyping: (on: boolean) => void;
  onShare?: (input: NewShare) => Promise<void>;
}) {
  const fieldId = useId();
  const [draft, setDraft] = useState('');
  const [caret, setCaret] = useState(0);
  const [choice, setChoice] = useState(0);
  const [sharing, setSharing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const drafts = useRef<Record<string, string>>({});
  const current = useRef({ conversationId, replyingTo });
  current.current = { conversationId, replyingTo };
  const lastTyping = useRef(0);

  // Each chat keeps its own half-written line.
  useEffect(() => {
    setDraft(drafts.current[conversationId] ?? '');
    setError(null);
    setSharing(false);
    box.current?.focus();
  }, [conversationId]);

  useEffect(() => {
    if (replyingTo) box.current?.focus();
  }, [replyingTo]);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [draft]);

  const mention = mentionQuery(draft, caret);
  const options = mention ? mentionOptions(members, participants, tenantId, viewer, mention.query) : null;
  const flat: Member[] = options ? [...options.inChat, ...options.bringIn] : [];
  const picking = mention !== null && flat.length > 0;

  const update = (value: string, at: number) => {
    setDraft(value);
    setCaret(at);
    setChoice(0);
    drafts.current[conversationId] = value;
    const stamp = Date.now();
    if (value.trim() !== '' && stamp - lastTyping.current > TYPING_EVERY_MS) {
      lastTyping.current = stamp;
      onTyping(true);
    }
  };

  const choose = (member: Member) => {
    if (!mention) return;
    const next = insertMention(draft, caret, mention.start, mentionToken(member, tenantId));
    update(next.text, next.caret);
    window.requestAnimationFrame(() => {
      box.current?.focus();
      box.current?.setSelectionRange(next.caret, next.caret);
    });
  };

  const submit = async () => {
    const text = draft.trim();
    if (text === '') return;
    const reply = replyingTo?.id ?? null;
    setDraft('');
    drafts.current[conversationId] = '';
    lastTyping.current = 0;
    setError(null);
    try {
      await onSend(text, reply);
      // The reply target also identifies a retry. Keep it until the server
      // confirms the send, unless the user has moved to another message.
      if (reply && current.current.replyingTo?.id === reply) onCancelReply();
    } catch (err) {
      // Never put a failed draft into the chat the user opened in the meantime.
      const held = drafts.current[conversationId];
      drafts.current[conversationId] = held ? `${text}\n${held}` : text;
      if (current.current.conversationId !== conversationId) return;
      setDraft(drafts.current[conversationId]);
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (picking) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        setChoice((value) => (value + (event.key === 'ArrowDown' ? 1 : flat.length - 1)) % flat.length);
        return;
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault();
        choose(flat[choice] ?? flat[0]);
        return;
      }
    }
    if (event.key === 'Escape' && replyingTo) {
      event.stopPropagation();
      onCancelReply();
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void submit();
    }
  };

  let index = -1;
  const option = (member: Member) => {
    index += 1;
    const at = index;
    return (
      <li key={member.id} role="option" aria-selected={at === choice}>
        <button
          type="button"
          className={at === choice ? 'is-on' : ''}
          // Mouse down, not click: a click would blur the textarea first and close the list.
          onMouseDown={(event) => {
            event.preventDefault();
            choose(member);
          }}
        >
          <Avatar member={member} id={member.id} size={26} presence />
          <span className="im-option-name">{member.name}</span>
          <span className="im-option-handle">{mentionToken(member, tenantId)}</span>
          <span className="im-option-role">{member.role}</span>
        </button>
      </li>
    );
  };

  return (
    <div className="im-composer">
      {sharing && onShare ? <ShareSheet tenant={tenant} home={home} onShare={onShare} onClose={() => setSharing(false)} /> : null}
      {picking && options ? (
        <ul className="im-options" role="listbox" aria-label="Mention someone">
          {options.inChat.map(option)}
          {options.bringIn.length > 0 ? <li className="im-options-divider">Bring in</li> : null}
          {options.bringIn.map(option)}
        </ul>
      ) : null}
      {replyingTo ? (
        <div className="im-replying">
          <span>
            Replying to <strong>{replyingTo.sender === viewer ? 'yourself' : nameOf(members, replyingTo.sender)}</strong>
            <em>{replyingTo.text}</em>
          </span>
          <button type="button" aria-label="Cancel reply" onClick={onCancelReply}>
            ×
          </button>
        </div>
      ) : null}
      {error ? <p className="im-composer-error">{error}</p> : null}
      <form
        className="im-compose-row"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        {onShare ? (
          <button type="button" className="im-plus" aria-label="Share data into this chat" aria-expanded={sharing} onClick={() => setSharing((value) => !value)}>
            +
          </button>
        ) : null}
        <div className="im-input">
          <label className="im-sr" htmlFor={fieldId}>
            {placeholder}
          </label>
          <textarea
            id={fieldId}
            ref={box}
            rows={1}
            value={draft}
            placeholder={placeholder}
            onChange={(event) => update(event.target.value, event.target.selectionStart ?? event.target.value.length)}
            onSelect={(event) => setCaret(event.currentTarget.selectionStart ?? 0)}
            onKeyDown={onKeyDown}
            onBlur={() => {
              if (lastTyping.current !== 0) {
                lastTyping.current = 0;
                onTyping(false);
              }
            }}
          />
          {draft.trim() !== '' ? (
            <button type="submit" className="im-send" aria-label="Send">
              <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
                <path fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" d="M12 19V5.5M6 11l6-6 6 6" />
              </svg>
            </button>
          ) : null}
        </div>
      </form>
    </div>
  );
}
