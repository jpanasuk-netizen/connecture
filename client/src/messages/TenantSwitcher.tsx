import { useEffect, useRef, useState } from 'react';
import { DesktopAlerts } from './BusAlert';
import type { Chat } from './useChat';

/**
 * Which tenant the screen is acting for, and the door to the rest of the house.
 *
 * On this machine one operator runs every tenant, so switching is a change of
 * view rather than a login. The menu says so, because the same control on a
 * hosted service would be an account switch and should not be mistaken for one.
 */

const HOUSE: { id: string; label: string }[] = [
  { id: 'bots', label: 'Classic desk' },
  { id: 'missions', label: 'Mission Control' },
  { id: 'stayple', label: 'Company' },
  { id: 'watercooler', label: 'AI Watercooler' },
  { id: 'status', label: 'Status' },
  { id: 'bus', label: 'Wire' },
  { id: 'inbox', label: 'Inbox' },
  { id: 'muse', label: 'Muse' },
  { id: 'connectors', label: 'Connectors' },
  { id: 'setup', label: 'Setup' },
  { id: 'thunderbird', label: 'Thunderbird' },
];

export function TenantSwitcher({ chat, unread, onOpenTab }: { chat: Chat; unread: number; onOpenTab: (tab: string) => void }) {
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [owner, setOwner] = useState('');
  const [error, setError] = useState<string | null>(null);
  const wrap = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const away = (event: MouseEvent) => {
      if (wrap.current && !wrap.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [open]);

  const create = async () => {
    if (name.trim() === '') return;
    setError(null);
    try {
      await chat.createTenant({ name: name.trim(), ...(owner.trim() === '' ? {} : { ownerName: owner.trim() }) });
      setCreating(false);
      setOpen(false);
      setName('');
      setOwner('');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const tenant = chat.tenant;
  return (
    <div className="im-switch" ref={wrap}>
      <button type="button" className="im-switch-button" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        <span className="im-switch-dot" style={{ background: tenant?.color ?? '#8e8e93' }} aria-hidden="true" />
        <span className="im-switch-name">
          <strong>Messages{unread > 0 ? <em>{unread}</em> : null}</strong>
          <small>{tenant ? tenant.name : 'Loading…'}</small>
        </span>
        <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
          <path fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" d="m7 10 5 5 5-5" />
        </svg>
      </button>
      {open ? (
        <div className="im-menu" role="menu">
          <div className="im-menu-label">Tenants</div>
          {chat.tenants.map((item) => (
            <button
              key={item.id}
              type="button"
              role="menuitemradio"
              aria-checked={item.slug === tenant?.slug}
              className={item.slug === tenant?.slug ? 'is-on' : ''}
              onClick={() => {
                chat.selectTenant(item.slug);
                setOpen(false);
              }}
            >
              <span className="im-switch-dot" style={{ background: item.color }} aria-hidden="true" />
              <span>
                {item.name}
                <small>
                  {item.home ? 'This machine · ' : ''}
                  {item.memberCount} members
                </small>
              </span>
            </button>
          ))}
          {creating ? (
            <form
              className="im-menu-form"
              onSubmit={(event) => {
                event.preventDefault();
                void create();
              }}
            >
              <input className="im-field" autoFocus placeholder="Tenant name" value={name} onChange={(event) => setName(event.target.value)} />
              <input className="im-field" placeholder="Owner's name (optional)" value={owner} onChange={(event) => setOwner(event.target.value)} />
              {error ? <p className="im-sheet-error">{error}</p> : null}
              <div className="im-inline">
                <button type="button" className="im-link" onClick={() => setCreating(false)}>
                  Cancel
                </button>
                <button type="submit" className="im-primary" disabled={name.trim() === ''}>
                  Create
                </button>
              </div>
            </form>
          ) : (
            <button type="button" role="menuitem" onClick={() => setCreating(true)}>
              <span className="im-switch-plus" aria-hidden="true">
                +
              </span>
              New tenant…
            </button>
          )}
          <p className="im-menu-note">One operator runs every tenant on this machine. Switching changes whose chats you see; it is not a login.</p>
          {tenant ? <DesktopAlerts key={tenant.owner} viewer={tenant.owner} /> : null}
          <div className="im-menu-label">House</div>
          <div className="im-menu-grid">
            {HOUSE.map((item) => (
              <button key={item.id} type="button" role="menuitem" onClick={() => onOpenTab(item.id)}>
                {item.label}
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}
