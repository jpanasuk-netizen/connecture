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

export function NewConversation({ chat, onClose, onCreated }: { chat: Chat; onClose: () => void; onCreated: (id: string) => void }) {
  const { members, viewer } = chat.state;
  const tenantId = chat.tenant?.id ?? '';
  const [picked, setPicked] = useState<string[]>([]);
  const [query, setQuery] = useState('');
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => input.current?.focus(), []);

  const q = query.trim().toLowerCase();
  const pool = useMemo(
    () => Object.values(members).filter((member) => member.id !== viewer && !picked.includes(member.id) && matches(member, q)),
    [members, viewer, picked, q],
  );
  const own = pool.filter((member) => member.tenantId === tenantId).sort((a, b) => Number(b.kind === 'service') - Number(a.kind === 'service') || a.name.localeCompare(b.name));
  // Another tenant's people are reached through their owner: inviting a tenant is what opens a space.
  const guests = pool.filter((member) => member.tenantId !== tenantId && member.kind === 'human');
  const tenantName = (id: string): string => chat.tenants.find((item) => item.id === id)?.name ?? '';
  const foreign = picked.some((id) => members[id]?.tenantId !== tenantId);
  const kind = picked.length === 0 ? null : foreign ? 'space' : picked.length === 1 && title.trim() === '' ? 'direct' : 'group';

  const create = async () => {
    if (picked.length === 0 || busy) return;
    setBusy(true);
    setError(null);
    try {
      onCreated(await chat.start(picked, title));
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
          <small>{member.tenantId === tenantId ? member.role : `${tenantName(member.tenantId)} · ${member.role}`}</small>
        </span>
      </button>
    </li>
  );

  return (
    <div className="im-modal" role="dialog" aria-label="New message" onClick={(event) => event.target === event.currentTarget && onClose()}>
      <div className="im-modal-card">
        <div className="im-sheet-head">
          <strong>New message</strong>
          <button type="button" className="im-link" onClick={onClose}>
            Cancel
          </button>
        </div>
        <div className="im-to">
          <span>To:</span>
          {picked.map((id) => (
            <button key={id} type="button" className="im-to-chip" onClick={() => setPicked((list) => list.filter((item) => item !== id))} aria-label={`Remove ${members[id]?.name ?? id}`}>
              {members[id]?.name ?? id} ×
            </button>
          ))}
          <input
            ref={input}
            value={query}
            placeholder={picked.length === 0 ? 'A name, a service, or another tenant' : ''}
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
        {picked.length > 1 || foreign ? (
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
            {kind === 'space'
              ? 'This will be a space: the other tenant can read and write in it until you end its access.'
              : kind === 'group'
                ? 'A group in this tenant.'
                : kind === 'direct'
                  ? 'A direct chat.'
                  : 'Pick who to talk to.'}
          </span>
          <button type="button" className="im-primary" disabled={picked.length === 0 || busy} onClick={() => void create()}>
            {busy ? 'Starting…' : kind === 'space' ? 'Open space' : 'Start'}
          </button>
        </div>
        {error ? <p className="im-sheet-error">{error}</p> : null}
      </div>
    </div>
  );
}
