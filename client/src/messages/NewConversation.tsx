import { useEffect, useMemo, useRef, useState } from 'react';
import { Avatar } from './Avatar';
import type { Chat } from './useChat';
import type { Member } from './types';

/**
 * The "To:" sheet.
 *
 * One member of this tenant is a direct chat. More is a group. Anyone from
 * another tenant makes it a space, which the sheet says before it is created,
 * because a space is the one kind of chat another tenant can read.
 */

function matches(member: Member, q: string): boolean {
  if (q === '') return true;
  return `${member.name} ${member.handle} ${member.tenant}/${member.handle} ${member.role}`.toLowerCase().includes(q);
}

export function NewConversation({ chat, channel = false, onClose, onCreated }: {
  chat: Chat;
  channel?: boolean;
  onClose: () => void;
  onCreated: (id: string) => void;
}) {
  const { members, viewer } = chat.state;
  const tenantId = chat.tenant?.id ?? '';
  const [picked, setPicked] = useState<string[]>([]);
  const [query, setQuery] = useState('');
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const name = useRef<HTMLInputElement>(null);

  useEffect(() => (channel ? name : input).current?.focus(), [channel]);

  const q = query.trim().toLowerCase();
  const pool = useMemo(
    () => Object.values(members).filter((member) => member.id !== viewer && !picked.includes(member.id) && matches(member, q)),
    [members, viewer, picked, q],
  );
  const own = pool.filter((member) => member.tenantId === tenantId)
    .sort((a, b) => Number(b.kind === 'agent') - Number(a.kind === 'agent') || a.name.localeCompare(b.name));
  // Another tenant's people are reached through their owner: inviting a tenant is what opens a space.
  const guests = channel ? [] : pool.filter((member) => member.tenantId !== tenantId && member.kind === 'human');
  const tenantName = (id: string): string => chat.tenants.find((item) => item.id === id)?.name ?? '';
  const foreign = picked.some((id) => members[id]?.tenantId !== tenantId);
  const kind = picked.length === 0 ? null : foreign ? 'space' : picked.length === 1 && title.trim() === '' ? 'direct' : 'group';

  const heading = channel ? 'New channel' : 'New message';
  const ready = channel ? title.trim() !== '' : picked.length > 0;
  const create = async () => {
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    try {
      onCreated(channel ? await chat.createChannel(title.trim(), picked) : await chat.start(picked, title));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };

  const row = (member: Member) => (
    <li key={member.id}>
      <button
        type="button"
        onClick={() => {
          setPicked((list) => [...list, member.id]);
          setQuery('');
          input.current?.focus();
        }}
      >
        <Avatar member={member} id={member.id} size={32} presence />
        <span>
          <strong>{member.name}</strong>
          <small>{member.tenantId === tenantId ? `@${member.handle} · ${member.role}` : `${tenantName(member.tenantId)} · ${member.role}`}</small>
        </span>
      </button>
    </li>
  );

  return (
    <div className="im-modal" role="dialog" aria-modal="true" aria-label={heading} onClick={(event) => event.target === event.currentTarget && onClose()}>
      <div className="im-modal-card">
        <div className="im-sheet-head">
          <strong>{heading}</strong>
          <button type="button" className="im-link" onClick={onClose}>
            Cancel
          </button>
        </div>
        {channel ? (
          <label className="im-to im-channel-name">
            <span aria-hidden="true">#</span>
            <input
              ref={name}
              value={title}
              maxLength={48}
              aria-label="Channel name"
              placeholder="project-name"
              onChange={(event) => setTitle(event.target.value.replace(/^#/, '').toLowerCase())}
              onKeyDown={(event) => { if (event.key === 'Enter') void create(); }}
            />
          </label>
        ) : null}
        <div className="im-to">
          <span>{channel ? 'Invite' : 'To:'}</span>
          {picked.map((id) => (
            <button key={id} type="button" className="im-to-chip" onClick={() => setPicked((list) => list.filter((item) => item !== id))} aria-label={`Remove ${members[id]?.name ?? id}`}>
              {members[id]?.name ?? id} ×
            </button>
          ))}
          <input
            ref={input}
            value={query}
            aria-label={channel ? 'Invite members' : 'Recipients'}
            placeholder={picked.length === 0 ? channel ? 'Search this workspace (optional)' : 'A name, a service, or another tenant' : ''}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Backspace' && query === '') setPicked((list) => list.slice(0, -1));
              if (event.key === 'Enter') {
                event.preventDefault();
                const first = own[0] ?? guests[0];
                if (q !== '' && first) {
                  setPicked((list) => [...list, first.id]);
                  setQuery('');
                } else void create();
              }
              if (event.key === 'Escape') onClose();
            }}
          />
        </div>
        {!channel && (picked.length > 1 || foreign) ? (
          <input className="im-field" placeholder="Name (optional)" value={title} onChange={(event) => setTitle(event.target.value)} />
        ) : null}
        <ul className="im-pick im-pick-people">
          {own.map(row)}
          {guests.length > 0 ? <li className="im-options-divider">Other tenants</li> : null}
          {guests.map(row)}
          {own.length + guests.length === 0 ? <li className="im-sheet-hint">Nobody matches.</li> : null}
        </ul>
        <div className="im-sheet-foot">
          <span className="im-dim">
            {channel
              ? `Everyone in ${chat.tenant?.name} can find and join this channel. Use @mentions to notify a bot.`
              : kind === 'space'
              ? 'This will be a space: the other tenant can read and write in it until you end its access.'
              : kind === 'group'
                ? 'A group in this tenant.'
                : kind === 'direct'
                  ? 'A direct chat.'
                  : 'Pick who to talk to.'}
          </span>
          <button type="button" className="im-primary" disabled={!ready || busy} onClick={() => void create()}>
            {busy ? 'Starting…' : channel ? 'Create channel' : kind === 'space' ? 'Open space' : 'Start'}
          </button>
        </div>
        {error ? <p className="im-sheet-error" role="alert">{error}</p> : null}
      </div>
    </div>
  );
}
