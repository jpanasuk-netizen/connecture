import { useEffect, useState } from 'react';
import { when } from '../format';
import type { StaypleView } from '../types';
import { MuseBoard } from './MuseBoard';
import './watercooler-page.css';

type Seat = 'winmuse' | 'muse' | 'webmuse';
type Snapshot = {
  clients: { seat: Seat; label: string; lastSeenAt: string | null; recent: boolean }[];
  liveWindowMs: number;
  log: StaypleView['log'];
};

function ClientMark({ seat }: { seat: Seat }) {
  return <svg viewBox="0 0 32 32" fill="none" aria-hidden="true" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
    {seat === 'winmuse' ? <>
      <rect x="3" y="5" width="26" height="18" rx="3"/><path d="M16 23v4m-6 0h12M4 18h24"/>
      <path d="M10 12h3l2-3 2 6 2-3h3"/>
    </> : seat === 'muse' ? <>
      <rect x="3" y="5" width="26" height="22" rx="3"/><path d="m9 12 5 4-5 4m9 0h5"/>
    </> : <>
      <circle cx="16" cy="16" r="12.5"/><ellipse cx="16" cy="16" rx="5.5" ry="12.5"/><path d="M5 11h22M5 21h22"/>
    </>}
  </svg>;
}

function Presence({ snapshot }: { snapshot: Snapshot }) {
  return <section className="wc-presence" aria-labelledby="wc-clients">
    <header>
      <h2 id="wc-clients">Muse on the bus</h2>
      <p>Recent activity covers the last {Math.round(snapshot.liveWindowMs / 60_000)} minutes.</p>
    </header>
    <ul>
      {snapshot.clients.map(({ seat, label, lastSeenAt, recent }) => (
        <li key={seat} className={`wc-${seat}`}>
          <ClientMark seat={seat} />
          <div>
            <h3>{label}</h3>
            <code>@{seat}</code>
            <p className={recent ? 'wc-recent' : ''}>
              {lastSeenAt ? <time dateTime={lastSeenAt} title={new Date(lastSeenAt).toLocaleString()}>
                Seen {when(lastSeenAt)}
              </time> : recent ? 'Recent activity' : 'No recent activity'}
            </p>
          </div>
        </li>
      ))}
    </ul>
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
        <a href="#stayple">Stayple HQ</a>
        <a href="#messages">Messages <span aria-hidden="true">↗</span></a>
      </nav>
    </header>
    {!snapshot ? <p role="status">Checking local activity…</p>
      : snapshot === 'offline' ? <p role="status">Can’t reach local Connecture. <button type="button"
        onClick={() => setAttempt(a => a + 1)}>Try again</button></p>
      : <>
        <MuseBoard log={snapshot.log} activityCount={5}/>
        <Presence snapshot={snapshot}/>
        <footer>Local activity refreshes every 8 seconds.</footer>
      </>}
  </main>;
}
