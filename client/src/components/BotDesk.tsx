import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { api } from '../api';
import {
  DESK_NAME,
  deskBots,
  foldRoster,
  guestBot,
  harnessLook,
  headerForBus,
  mergePending,
  receiptFor,
  sameName,
  seatLine,
  systemRail,
  withGrokCast,
  withTalkSeats,
  type DeskBot,
} from '../bots';
import { Guy } from './Guy';
import { clock } from '../format';
import type { BusMessage, BusRoster, MeshView, StaypleView } from '../types';

const HOUSE: { id: string; label: string }[] = [
  { id: 'messages', label: 'Messages' },
  { id: 'stayple', label: 'Company' },
  { id: 'status', label: 'Status' },
  { id: 'bus', label: 'Wire' },
  { id: 'inbox', label: 'Inbox' },
  { id: 'muse', label: 'Muse' },
  { id: 'connectors', label: 'Connectors' },
  { id: 'setup', label: 'Setup' },
  { id: 'thunderbird', label: 'Thunderbird' },
];

function lookStyle(bot: DeskBot): CSSProperties {
  const look = harnessLook(bot.harness);
  return { '--orb': look.ring, '--orb-glow': look.glow, '--orb-ink': look.ink } as CSSProperties;
}

export function BotDesk({
  bot,
  onSelectBot,
  onOpenTab,
}: {
  bot: string | null;
  onSelectBot: (name: string | null) => void;
  onOpenTab: (tab: string) => void;
}) {
  const [stayple, setStayple] = useState<StaypleView | null>(null);
  const [mesh, setMesh] = useState<MeshView | null>(null);
  const [roster, setRoster] = useState<BusRoster | null>(null);
  const [frames, setFrames] = useState<BusMessage[]>([]);
  const [pending, setPending] = useState<BusMessage[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [houseOpen, setHouseOpen] = useState(false);
  const [openIds, setOpenIds] = useState<Set<string>>(() => new Set());
  const drafts = useRef<Record<string, string>>({});
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const box = useRef<HTMLTextAreaElement>(null);
  const electron = typeof navigator !== 'undefined' && /Electron/i.test(navigator.userAgent);
  const winChrome = electron && /Windows/i.test(navigator.userAgent);

  const bots = useMemo(
    () => withGrokCast(withTalkSeats(foldRoster(deskBots(stayple, mesh), roster))),
    [stayple, mesh, roster],
  );
  const rail = useMemo(() => systemRail(bots), [bots]);
  const active = bot ? (bots.find((item) => sameName(item.busName, bot)) ?? guestBot(bot)) : null;
  const lines = useMemo(
    () => (active ? mergePending(frames, pending, active.busName) : []),
    [active, frames, pending],
  );

  useEffect(() => {
    let stop = false;
    const tick = async () => {
      const [staypleRes, meshRes, archRes, liveRes, rosterRes] = await Promise.allSettled([
        api.stayple(),
        api.mesh(),
        api.busArchive({ limit: 500 }),
        api.busMessages({ limit: 50 }),
        api.busRoster(),
      ]);
      if (stop) return;
      if (staypleRes.status === 'fulfilled') setStayple(staypleRes.value);
      if (meshRes.status === 'fulfilled') setMesh(meshRes.value);
      if (rosterRes.status === 'fulfilled') setRoster(rosterRes.value);
      const next: BusMessage[] = [];
      if (archRes.status === 'fulfilled') next.push(...archRes.value.messages);
      if (liveRes.status === 'fulfilled') next.push(...liveRes.value.messages);
      if (archRes.status === 'fulfilled' || liveRes.status === 'fulfilled') setFrames(next);
      if (staypleRes.status === 'rejected' && meshRes.status === 'rejected') {
        const reason = staypleRes.reason;
        setError(reason instanceof Error ? reason.message : 'The seats could not be read.');
      } else {
        setError(null);
      }
      setLoaded(true);
    };
    void tick();
    const id = window.setInterval(() => void tick(), 3000);
    return () => {
      stop = true;
      window.clearInterval(id);
    };
  }, []);

  useEffect(() => {
    setDraft(drafts.current[bot ?? ''] ?? '');
    stick.current = true;
  }, [bot]);

  useEffect(() => {
    if (!stick.current) return;
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lines, bot]);

  useEffect(() => {
    if (active) box.current?.focus();
  }, [active]);

  useEffect(() => {
    if (!notice) return;
    const id = window.setTimeout(() => setNotice(null), 6000);
    return () => window.clearTimeout(id);
  }, [notice]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (houseOpen) {
        setHouseOpen(false);
        return;
      }
      if (bot) onSelectBot(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [bot, houseOpen, onSelectBot]);

  useEffect(() => {
    if (!active) return;
    const headerId = headerForBus(rail, active.busName);
    if (!headerId) return;
    setOpenIds((prev) => (prev.has(headerId) ? prev : new Set(prev).add(headerId)));
  }, [active, rail]);

  useEffect(() => {
    document.title = active ? `${active.name} — Connecture` : 'Connecture';
    return () => {
      document.title = 'Connecture';
    };
  }, [active]);

  const link = mesh?.link.state ?? 'unknown';

  const send = async () => {
    if (!active) return;
    const text = draft.trim();
    if (text === '' || sending) return;
    setSending(true);
    setNotice(null);
    const optimistic: BusMessage = {
      from: DESK_NAME,
      to: active.busName,
      text,
      ts: Date.now() / 1000,
      type: 'message',
      queued: true,
    };
    setPending((prev) => [...prev, optimistic]);
    drafts.current[active.busName] = '';
    setDraft('');
    if (box.current) box.current.style.height = 'auto';
    try {
      const result = await api.meshDm({
        from: DESK_NAME,
        to: active.busName,
        text,
        topic: 'talk',
      });
      if (result.message) setFrames((prev) => [...prev, result.message as BusMessage]);
      setNotice(
        result.queued
          ? `Queued for ${active.name}. It leaves when the bus is back.`
          : `Sent to ${active.name}.`,
      );
    } catch (err) {
      setPending((prev) => prev.filter((item) => item !== optimistic));
      setDraft(text);
      drafts.current[active.busName] = text;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
    }
  };

  const toggle = (id: string) => {
    setOpenIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  /** The section's own bot first, then the people under it. The header is the section, not the chat. */
  const sectionBots = (header: { bot: DeskBot | null; busName: string | null; children: DeskBot[] }): DeskBot[] => {
    const lead = header.bot && header.busName ? [header.bot] : [];
    const rest = header.children.filter((child) => !lead.some((bot) => sameName(bot.busName, child.busName)));
    return [...lead, ...rest];
  };

  return (
    <div className={`desk ${winChrome ? 'desk-win' : ''}`}>
      <header className="desk-top">
        <button type="button" className="desk-mark" onClick={() => onSelectBot(null)}>
          <span className="desk-kicker">connecture</span>
          <span className="desk-title">Talk to a bot</span>
        </button>
        <div className="desk-top-actions">
          <span className={`desk-link ${link}`} title="Bus link">
            <span className={`pulse-dot ${link === 'up' ? '' : link === 'down' ? 'down' : 'warn'}`} />
            {link === 'up' ? 'wire up' : link === 'down' ? 'wire down' : 'wire'}
          </span>
          <div className="desk-house-wrap">
            <button
              type="button"
              className="desk-ghost"
              aria-expanded={houseOpen}
              onClick={() => setHouseOpen((open) => !open)}
            >
              House
            </button>
            {houseOpen && (
              <div className="desk-house" role="menu">
                {HOUSE.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setHouseOpen(false);
                      onOpenTab(item.id);
                    }}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </header>

      {error && <p className="desk-error">{error}</p>}

      {!loaded ? (
        <p className="desk-wait">Waking the seats…</p>
      ) : (
        <div className="desk-body">
          <aside className="agent-side" aria-label="Agents">
            <ul className="agent-tree">
              {rail.map((header) => {
                const expanded = openIds.has(header.id);
                const people = sectionBots(header);
                return (
                  <li key={header.id}>
                    <button
                      type="button"
                      className={`agent-row agent-head ${expanded ? 'is-open' : ''}`}
                      aria-expanded={expanded}
                      onClick={() => toggle(header.id)}
                    >
                      <span className={`agent-chev ${expanded ? 'is-open' : 'is-shut'}`} aria-hidden="true" />
                      <span className="agent-name">{header.label}</span>
                    </button>
                    {expanded ? (
                      <ul className="agent-nest">
                        {people.length === 0 ? (
                          <li className="agent-sub-empty">No one under this yet.</li>
                        ) : (
                          people.map((person, index) => {
                            const lead = index === 0 && header.bot !== null && person.id === header.bot.id;
                            const on = active !== null && sameName(active.busName, person.busName);
                            return (
                              <li key={person.id}>
                                <button
                                  type="button"
                                  className={`agent-row agent-bot ${lead ? 'agent-lead' : 'agent-sub'} ${on ? 'is-on' : ''}`}
                                  aria-label={`Talk to ${person.name}`}
                                  onClick={() => onSelectBot(person.busName)}
                                >
                                  <span className="agent-ava" aria-hidden="true">
                                    <Guy name={person.name} harness={person.harness} size={lead ? 32 : 26} />
                                  </span>
                                  <span className="agent-copy">
                                    <span className="agent-name">{person.name}</span>
                                    {lead && person.role ? <span className="agent-label">{person.role}</span> : null}
                                  </span>
                                  {person.pulse === 'live' ? <span className="agent-live" title="awake" /> : null}
                                </button>
                              </li>
                            );
                          })
                        )}
                      </ul>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </aside>
          {active ? (
          <section className="desk-stage" style={lookStyle(active)}>
            <div className="desk-hero">
              <div className="desk-who">
                <Guy name={active.name} harness={active.harness} size={44} />
                <div>
                  <h2>{active.name}</h2>
                  <p>
                    {active.role}
                    {active.department ? ` · ${active.department}` : ''}
                    <span className={active.pulse === 'live' ? 'is-live-word' : ''}>
                      {active.pulse === 'live' ? ' · awake' : ' · quiet'}
                    </span>
                  </p>
                </div>
              </div>
            </div>
            <div
              className="desk-thread"
              ref={scroller}
              onScroll={() => {
                const el = scroller.current;
                if (!el) return;
                stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
              }}
            >
              {lines.length === 0 ? (
                <div className="desk-empty">
                  <p>{seatLine(active.harness)}</p>
                  <p className="desk-empty-sub">Nothing in this chat yet. Your line goes to {active.busName}.</p>
                </div>
              ) : (
                <ol>
                  {lines.map((message, index) => {
                    const from = String(message.from ?? '');
                    const to = String(message.to ?? '').trim();
                    const mine = sameName(from, DESK_NAME);
                    const fromHere = sameName(from, active.busName);
                    const who = mine ? 'You' : fromHere ? active.name : from;
                    const when = clock(message.ts);
                    const sentOn = fromHere && to !== '' && to !== '*' && !sameName(to, DESK_NAME);
                    const receipt = receiptFor(message, lines);
                    return (
                      <li key={`${message.id ?? 'local'}-${index}`} className={mine ? 'mine' : 'theirs'}>
                        {mine ? null : <Guy name={who} harness={fromHere ? active.harness : 'custom'} size={28} />}
                        <div className="bubble">
                          <span className="bubble-who">{who}</span>
                          <p>{message.text}</p>
                          <span className="bubble-meta">
                            {when}
                            {message.queued === true ? ' · queued' : ''}
                            {sentOn ? ` · to ${to}` : ''}
                            {!mine && message.to === '*' ? ' · to everyone' : ''}
                            {receipt ? ` · receipt from ${to} (#${receipt.id ?? '?'})` : ''}
                            {typeof message.replyTo === 'number' ? ` · replies to #${message.replyTo}` : ''}
                          </span>
                        </div>
                      </li>
                    );
                  })}
                </ol>
              )}
            </div>
            <form
              className="desk-compose"
              onSubmit={(event) => {
                event.preventDefault();
                void send();
              }}
            >
              <label className="sr-only" htmlFor="desk-draft">
                Message {active.name}
              </label>
              <textarea
                id="desk-draft"
                ref={box}
                rows={1}
                value={draft}
                placeholder={link === 'down' ? `Queued until the bus is back…` : `Message ${active.name}`}
                onChange={(event) => {
                  const value = event.target.value;
                  setDraft(value);
                  drafts.current[active.busName] = value;
                  const el = event.target;
                  el.style.height = 'auto';
                  el.style.height = `${Math.min(el.scrollHeight, 140)}px`;
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.shiftKey) {
                    event.preventDefault();
                    void send();
                  }
                }}
              />
              <button type="submit" className="desk-send" disabled={sending || draft.trim() === ''}>
                {sending ? '…' : 'Send'}
              </button>
            </form>
            {notice && <p className="desk-notice">{notice}</p>}
          </section>
          ) : (
            <section className="desk-stage">
              <div className="desk-empty">
                <p>Click an agent.</p>
                <p className="desk-empty-sub">The people under them open on the left.</p>
              </div>
            </section>
          )}
        </div>
      )}
    </div>
  );
}
