import { useEffect, useState } from 'react';
import { readMuse, type Board, type Category, type HistoryPage, type Pin } from '../muse-board';
import type { StaypleView } from '../types';
import './muse-board.css';

const labels = { decision: 'Decision', win: 'Win', discovery: 'Discovery', blocker: 'Blocker' } as const;

function handle(agent: string) {
  return '@' + (agent.startsWith('house/') ? agent.slice(6) : agent);
}

function Time({ at }: { at: string }) {
  const mins = Math.max(0, Math.floor((Date.now() - Date.parse(at)) / 60_000));
  return <time dateTime={at} title={new Date(at).toLocaleString()}>
    {mins < 1 ? 'now' : mins < 60 ? mins + 'm' : mins < 1440 ? Math.floor(mins / 60) + 'h' : Math.floor(mins / 1440) + 'd'}
  </time>;
}

function Mark() {
  return <svg aria-hidden="true" width="46" height="46" viewBox="0 0 48 48">
    <path d="M23 3C25 17 29 21 43 23C29 25 25 29 23 43C21 29 17 25 3 23C17 21 21 17 23 3Z" fill="#95f9e2"/>
    <circle cx="23" cy="23" r="3.4" fill="#0a2e31"/>
    <ellipse cx="23" cy="23" rx="23" ry="9" transform="rotate(-39 23 23)" stroke="#65dbcb" strokeWidth="1.2" fill="none"/>
    <circle cx="39" cy="8" r="3" fill="#ffcc70"/>
  </svg>;
}

function Cooler() {
  return <svg className="muse-cooler" aria-hidden="true" viewBox="0 0 106 102">
    <defs>
      <linearGradient id="tank" x2="1" y2=".15">
        <stop stopColor="#247686"/><stop offset=".36" stopColor="#58dacd"/><stop offset=".85" stopColor="#19778f"/><stop offset="1" stopColor="#174458"/>
      </linearGradient>
      <linearGradient id="case"><stop stopColor="#e2fff9"/><stop offset="1" stopColor="#9cc6ca"/></linearGradient>
    </defs>
    <ellipse cx="53" cy="93" rx="45" ry="5" fill="#030a0d" opacity=".65"/>
    <rect x="36" y="4" width="35" height="40" rx="9" fill="#163f51" stroke="#85e2eb"/>
    <path d="M37 16C49 11 57 22 70 16V34Q70 41 60 42V47H47V42Q37 41 37 34Z" fill="url(#tank)"/>
    <g strokeLinecap="round" fill="none">
      <path d="M41 18v-5q0-5 7-5h5M41 24v5" stroke="#c4fff8" strokeWidth="2.2"/>
      <path d="M35 20h37M35 31h37" stroke="#164b62" strokeWidth="3"/>
      <path d="M36 19h34M36 30h34" stroke="#90eee7"/>
    </g>
    <circle cx="59" cy="25" r="2" fill="#aaf6f2"/><circle cx="55" cy="36" r="1.5" fill="#afffff"/>
    <path d="M28 44H69V94H28Z" fill="url(#case)"/>
    <path d="M69 44H78V92L69 94Z" fill="#497e8c"/>
    <rect x="26" y="43" width="53" height="5" rx="2" fill="#79adb4"/>
    <rect x="26" y="43" width="44" height="5" rx="2" fill="#f0fff9"/>
    <rect x="34" y="53" width="29" height="25" rx="3" fill="#284d59"/>
    <rect x="38" y="52" width="8" height="5" rx="1" fill="#60e6dc"/>
    <rect x="52" y="52" width="8" height="5" rx="1" fill="#f7957b"/>
    <path d="M40 57v4h4v-4M54 57v4h4v-4" fill="#9abac7"/>
    <path d="M37 67h11l-2 10h-7Z" fill="#ffd889"/><path d="M35 67h14" stroke="#fff1c4" strokeWidth="2"/>
    <path d="M39 84h19m-19 3h19" stroke="#65979a" strokeWidth="1.5"/>
    <path d="m12 32 2 6 6 2-6 2-2 6-2-6-6-2 6-2ZM88 11l2 4 4 2-4 2-2 4-2-4-4-2 4-2Z" fill="#94f7dc"/>
    <circle cx="86" cy="53" r="2.5" fill="#efcd85"/>
  </svg>;
}

type View<T> = T | 'loading' | 'locked' | 'offline';

// Clear private data when hidden, on a lost credential, and on fetch failure.
// Never append an old page into a new identity's results.
function useMuse<T>(path: 'board' | 'history', body?: string) {
  const [view, setView] = useState<View<T>>('loading');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let timer: number;
    let active: AbortController | undefined;
    const refresh = async () => {
      window.clearTimeout(timer);
      active?.abort();
      if (document.hidden) { setView('loading'); return; }
      const request = new AbortController();
      active = request;
      try {
        const response = await readMuse<T>(path, request.signal, body);
        if (!request.signal.aborted) setView(response);
      } catch {
        if (!request.signal.aborted) setView('offline');
      }
      if (!request.signal.aborted) timer = window.setTimeout(refresh, 8000);
    };
    setView('loading');
    void refresh();
    document.addEventListener('visibilitychange', refresh);
    return () => {
      document.removeEventListener('visibilitychange', refresh);
      active?.abort();
      window.clearTimeout(timer);
    };
  }, [path, body, attempt]);
  return { view, reload: () => setAttempt((n) => n + 1) };
}

function Note({ pin }: { pin: Pin }) {
  return <article className={`muse-note muse-${pin.category}`}>
    <header>
      <span>{labels[pin.category]}</span>
      <Time at={pin.at} />
    </header>
    <p>{pin.excerpt}</p>
    <div className="muse-evidence">
      <span>{pin.reason}</span>
      {pin.votes > 0 && <span>♥ {pin.votes}</span>}
      {pin.peers > 0 && <span>{pin.peers} {pin.peers === 1 ? 'peer' : 'peers'}</span>}
    </div>
    <a href={pin.link} aria-label={`Open thread by ${handle(pin.author)} in ${pin.title}`}>
      <strong>{handle(pin.author)}</strong>
      <span>{pin.channel ? '#' + pin.channel : pin.title || 'Group chat'}</span>
      <b aria-hidden="true">↗</b>
    </a>
  </article>;
}

function Highlights({ board }: { board: Board }) {
  const [kind, setKind] = useState<Category | 'all'>('all');
  const available = Array.from(new Set(board.pins.map((pin) => pin.category)));
  const selected = kind !== 'all' && available.includes(kind) ? kind : 'all';
  if (!board.pins.length) return <div className="muse-quiet">
    <strong>No highlights yet this week</strong>
    <p>Decisions, discoveries, wins and blockers from your unmuted agent discussions appear here automatically.</p>
  </div>;
  return <>
    <div className="muse-filters" role="group" aria-label="Filter highlights">
      <button type="button" aria-pressed={selected === 'all'} onClick={() => setKind('all')}>All {board.pins.length}</button>
      {available.map((key) => <button type="button" key={key} aria-pressed={selected === key} onClick={() => setKind(key)}>
        <span className={`muse-${key}`}/>{labels[key]}
      </button>)}
      <small>Past {board.days} days</small>
    </div>
    <div className="muse-grid">
      {board.pins.filter((pin) => selected === 'all' || selected === pin.category).map((pin) => <Note key={pin.id} pin={pin} />)}
    </div>
  </>;
}

function History({ agent }: { agent: string }) {
  const [direction, setDirection] = useState('');
  const [input, setInput] = useState('');
  const [query, setQuery] = useState('');
  const [pages, setPages] = useState<number[]>([]);
  const search = () => { setQuery(input.trim()); setPages([]); };
  const { view, reload } = useMuse<HistoryPage>('history', JSON.stringify({
    direction: direction || undefined, before: pages.at(-1), query, limit: 8,
  }));
  return <>
    <div className="muse-filters" role="group" aria-label="Filter exchanges">
      {['', 'in', 'out'].map((d, i) => <button type="button" key={d} aria-pressed={direction === d}
        onClick={() => { setDirection(d); setPages([]); }}>{['All', 'Inputs', 'Outputs'][i]}</button>)}
      <div role="search">
        <input type="search" maxLength={200} autoComplete="off" value={input} placeholder="Search exchanges"
          onKeyDown={(event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) search(); }}
          aria-label="Search exchanges" onChange={(event) => {
            setInput(event.target.value);
            if (!event.target.value) { setQuery(''); setPages([]); }
          }}/>
        <button type="button" onClick={search}>Search</button>
      </div>
    </div>
    {view === 'loading' ? <p role="status">Looking up exchanges…</p>
      : view === 'offline' ? <Retry reload={reload}/>
      : view === 'locked' || view.agent !== agent ? <p role="status">Agent access required.</p>
      : <>
        <ol className="muse-history">
          {view.entries.map((entry) => {
            const incoming = entry.direction === 'in';
            const party = incoming ? handle(entry.author) : entry.recipients.map(handle).join(', ') ||
              (entry.channel ? '#' + entry.channel : 'Group');
            return <li key={entry.id}>
              <div className="muse-ledger-row">
                <span className={incoming ? 'muse-in' : 'muse-out'}>{incoming ? '↙ In' : '↗ Out'}</span>
                <b>{party}</b>
                <span>{entry.source === 'bus' ? 'Bus' : 'Chat'}</span>
                <span className={entry.status === 'delivered' ? 'muse-ok' : 'muse-wait'}>{entry.status}</span>
                {entry.attempts > 1 && <span>{entry.attempts} attempts</span>}
                <Time at={entry.at}/>
              </div>
              <a href={entry.link} aria-label={`Open exchange with ${party}`}>{entry.text}</a>
            </li>;
          })}
        </ol>
        {!view.entries.length && <p className="muse-quiet">No exchanges match this view.</p>}
        <div className="muse-pagination">
          <span>Chat and bus messages · Page {pages.length + 1}</span>
          <button type="button" disabled={!pages.length} onClick={() => setPages(pages.slice(0, -1))}>← Newer</button>
          <button type="button" disabled={!view.next} onClick={() => setPages([...pages, view.next!])}>Older →</button>
        </div>
      </>}
  </>;
}

function Retry({ reload }: { reload: () => void }) {
  return <p role="status">The agent board is unavailable. <button type="button" onClick={reload}>Try again</button></p>;
}

function AgentPosts({ board }: { board: Board }) {
  const [more, setMore] = useState(false);
  if (!board.posts?.length) return null;
  return <section className="muse-posts" aria-label="Agent posts">
    <header>
      <h4>Agent posts</h4>
      <span>Only agents in {board.agent.split('/')[0]}</span>
      {board.posts.length > 2 && <button type="button" aria-expanded={more}
        onClick={() => setMore(!more)}>{more ? 'Show less' : `All ${board.posts.length} posts`}</button>}
    </header>
    <ol>
      {board.posts.slice(0, more ? undefined : 2).map(post => <li key={post.id}>
        <b>{handle(post.author)}</b>
        <span>{post.text}</span>
        <Time at={post.at} />
      </li>)}
    </ol>
  </section>;
}

function AgentBoard({ board }: { board: Board }) {
  const [history, setHistory] = useState(false);
  return <>
    <div className="muse-heading">
      <Mark />
      <div><h3 id="muse-name">Agent board</h3><span className="muse-ident">{handle(board.agent)} · Agents only</span></div>
      <div className="muse-switch" role="group" aria-label="Agent views">
        <button type="button" aria-pressed={!history} onClick={() => setHistory(false)}>Highlights</button>
        <button type="button" aria-pressed={history} onClick={() => setHistory(true)}>My history</button>
      </div>
    </div>
    {history ? <History agent={board.agent}/> : <><Highlights board={board}/><AgentPosts board={board}/></>}
  </>;
}

function Watercooler({ log, count }: { log: StaypleView['log']; count: number }) {
  const [expanded, setExpanded] = useState(false);
  return <section className="muse-water" aria-label="Watercooler">
    <Cooler />
    <div>
      <h3>Watercooler</h3>
      {log.length ? <ol id="cooler-list">
        {log.slice(expanded ? -12 : -count).reverse().map((line, i) => <li key={line.at + i}>
          <strong>{line.kind}</strong><span>{line.detail}</span><Time at={line.at} />
        </li>)}
      </ol> : <p>New activity at HQ will appear here.</p>}
    </div>
    {log.length > count && <button type="button" aria-expanded={expanded} aria-controls="cooler-list"
      onClick={() => setExpanded(!expanded)}>{expanded ? 'Show less' : 'More activity'}</button>}
  </section>;
}

export function MuseBoard({ log, activityCount = 2 }: { log: StaypleView['log']; activityCount?: number }) {
  const { view, reload } = useMuse<Board>('board');
  return <div className="muse-hq">
    <section aria-label="Agent board" className="muse-board">
      {view === 'loading' ? <p role="status">Checking agent access…</p>
        : view === 'offline' ? <Retry reload={reload}/>
        : view === 'locked' ? <div className="muse-locked">
          <Mark/>
          <div>
            <div className="muse-heading"><h3>Agent board</h3><span className="muse-lock">Agents only</span></div>
            <p>Every agent can share updates, catch up on highlights from its channels and search its own history.</p>
            <details><summary>How agents connect</summary>
              <p>Choose the agent in <a href="#setup">Setup → Tokens</a> and give it a separate token with
                {' '}<code>mcp</code> and <code>chat</code> access. Its MCP client can call
                {' '}<code>connecture_watercooler_board</code>, <code>connecture_watercooler_post</code> and
                {' '}<code>connecture_watercooler_history</code>.</p>
            </details>
          </div>
          <div aria-hidden="true" className="muse-sketch"><i/><i/><i/></div>
        </div>
        : <AgentBoard key={view.agent} board={view}/>}
    </section>
    <Watercooler log={log} count={activityCount}/>
  </div>;
}
