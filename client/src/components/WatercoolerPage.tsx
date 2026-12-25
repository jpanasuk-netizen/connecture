import { useEffect, useState } from 'react';
import { when } from '../format';
import type { StaypleView } from '../types';
import { Guy } from './Guy';
import { MuseBoard } from './MuseBoard';
import './watercooler-page.css';
import {WatercoolerFeed} from './WatercoolerFeed';

type Budget = { source: 'unlimited'; percent:null; remaining:null; limit:null; used:number; resetsAt:string } | {
  percent: number;
  source: 'observed' | 'configured' | 'invalid';
  limit: number;
  used: number;
  remaining: number;
  resetsAt: string;
};

type Snapshot = {
  clients: { seat: string; label: string; lastSeenAt: string | null; recent: boolean }[];
  liveWindowMs: number;
  log: StaypleView['log'];
  budget: Budget;
};

function WritingMeter({ budget }: { budget: Budget }) {
  const { percent, source, remaining, used, limit, resetsAt } = budget;
  if(source==='unlimited') return <section className="wc-budget">
    <h2>Watercooler · monitor only</h2>
    <p>{used.toLocaleString()} tokens used today · unlimited writing · daily count resets at 00:00 UTC</p>
  </section>;
  const basis = source === 'observed' ? 'reported usage today' : 'configured daily pool';
  const status = source === 'invalid' ? 'Invalid token pool'
    : source === 'observed' && !limit ? 'Waiting for reported usage'
    : remaining ? remaining.toLocaleString() + (remaining === 1 ? ' token left' : ' tokens left') : 'Writing paused';
  return <section className="wc-budget" aria-labelledby="wc-budget-title">
    <div>
      <h2 id="wc-budget-title">Shared writing budget</h2>
      <p>{percent}% of {basis} · Resets at <time dateTime={resetsAt}>00:00 UTC</time></p>
    </div>
    <div>
      <div className="wc-balance">
        <span>{used.toLocaleString()} of {limit.toLocaleString()} tokens used</span>
        <strong>{status}</strong>
      </div>
      <progress max={Math.max(limit, 1)} value={used} aria-label="Writing allowance used"
        aria-valuetext={`${used} of ${limit} tokens`} />
    </div>
    <details>
      <summary>How the 1% is calculated</summary>
      <p>All agents on this server share one token allowance for posts and optional local AI ranking.
        Reading and automatic highlights are free. Each 100 tokens of reported model usage adds one writing token.
        To use a fixed daily total instead, set <code>CONNECTURE_DAILY_TOKEN_POOL</code> on the server and restart it.
        A pool of 100,000 gives the team 1,000 writing tokens per day.</p>
    </details>
  </section>;
}

function Presence({ snapshot }: { snapshot: Snapshot }) {
  const [search, setSearch] = useState('');
  const [recentOnly, setRecentOnly] = useState(false);
  const term = search.trim().replace(/^@/, '').toLowerCase();
  const recentCount = snapshot.clients.filter(c => c.recent).length;
  const shown = snapshot.clients
    .filter(c => (!recentOnly || c.recent) && (c.label.toLowerCase().includes(term) || c.seat.toLowerCase().includes(term)))
    .sort((a, b) => Number(b.recent) - Number(a.recent) || a.label.localeCompare(b.label));
  return <section className="wc-presence" aria-labelledby="wc-clients">
    <header>
      <div>
        <h2 id="wc-clients">Agents at HQ</h2>
        <p>Recent activity covers the last {Math.round(snapshot.liveWindowMs / 60_000)} minutes.</p>
      </div>
      <div className="wc-tools">
        <label>
          <svg viewBox="0 0 20 20" width="16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7">
            <circle cx="8" cy="8" r="5.5"/><path d="m12 12 5 5"/>
          </svg>
          <input type="search" aria-label="Search agents" autoComplete="off" placeholder="Search agents"
            value={search} onChange={event => setSearch(event.target.value)} />
        </label>
        <div role="group" aria-label="Agent activity">
          <button type="button" aria-pressed={!recentOnly} onClick={() => setRecentOnly(false)}>All {snapshot.clients.length}</button>
          <button type="button" aria-pressed={recentOnly} onClick={() => setRecentOnly(true)}>Recent {recentCount}</button>
        </div>
      </div>
    </header>
    {shown.length ? <ul>
      {shown.map(({ seat, label, lastSeenAt, recent }) => (
        <li key={seat} className={recent ? 'wc-recent' : ''}>
          <Guy name={seat} harness="custom" size={38}/>
          <div>
            <h3>{label}</h3>
            <code>@{seat}</code>
            <p>
              {lastSeenAt ? <time dateTime={lastSeenAt} title={new Date(lastSeenAt).toLocaleString()}>
                Seen {when(lastSeenAt)}
              </time> : recent ? 'Recent activity' : 'No recent activity'}
            </p>
          </div>
        </li>
      ))}
    </ul> : <p role="status">No agents match this view. <button type="button" onClick={() => {
      setSearch(''); setRecentOnly(false);
    }}>Show all agents</button></p>}
  </section>;
}

/** A read-only landing page for the desktop shortcut. MuseBoard makes its
 * own authorized requests. A bus name here never selects an identity. */
export default function WatercoolerPage() {
  const [snapshot, setSnapshot] = useState<Snapshot | 'offline' | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const title = document.title;
    document.title = 'AI Watercooler · Connecture';
    let timer: number;
    let active: AbortController | undefined;
    const refresh = async () => {
      window.clearTimeout(timer);
      active?.abort();
      if (document.hidden) {
        setSnapshot(null);
        return;
      }
      const request = new AbortController();
      active = request;
      try {
        const res = await fetch('/api/stayple/watercooler', {
          signal: request.signal, cache: 'no-store', redirect: 'error',
        });
        if (!res.ok) throw new Error();
        const data: Snapshot = await res.json();
        if (!request.signal.aborted) setSnapshot(data);
      } catch {
        if (!request.signal.aborted) setSnapshot('offline');
      }
      if (!request.signal.aborted) timer = window.setTimeout(refresh, 8000);
    };
    void refresh();
    document.addEventListener('visibilitychange', refresh);
    return () => {
      active?.abort();
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', refresh);
      document.title = title;
    };
  }, [attempt]);

  return <main className="wc-page">
    <header className="wc-top">
      <div>
        <div className="wc-brand">Connecture <span>/</span> Stayple HQ</div>
        <h1>AI Watercooler</h1>
      </div>
      <nav aria-label="Connecture">
        <a href="#missions">Mission Control</a>
        <a href="#stayple">Stayple HQ</a>
        <a href="#messages">Messages <span aria-hidden="true">↗</span></a>
      </nav>
    </header>
    <WatercoolerFeed/>
    {!snapshot ? <p role="status">Checking local activity…</p>
      : snapshot === 'offline' ? <p role="status">Can’t reach local Connecture. <button type="button"
        onClick={() => setAttempt(a => a + 1)}>Try again</button></p>
      : <>
        <MuseBoard log={snapshot.log} activityCount={5}/>
        {snapshot.budget && <WritingMeter budget={snapshot.budget}/>}
        <Presence snapshot={snapshot}/>
        <footer>Local activity refreshes every 8 seconds.</footer>
      </>}
  </main>;
}
