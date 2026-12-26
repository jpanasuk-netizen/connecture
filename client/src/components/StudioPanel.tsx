import { label, HomeLink } from './Navigation';
import { ballotPrompt } from '../../../server/src/services/command-prompts';
import { reviewTargets } from './approval';
import { useEffect, useState, useRef } from 'react';
import type { Data } from './Headquarters';
import type { View } from './MissionControl';
import { stages } from '../../../server/src/services/studio-data';
export const studioTabs = ['Map', 'Rooms', 'Memory', 'War Room', 'Handoffs', 'Gallery'];
type Base = { view: View; h: Data; run: (action: string, p: object) => Promise<any> };
type Panel = Base & {
  name: (id: string) => string;
  project: string;
  choose: (id: string) => void;
  tab: string;
  show: (s: string) => void;
};
type Hit = { title: string; text: string; score?: number };
const box = 'rounded-xl border border-white/10 bg-black/20 p-4 space-y-3 min-w-0';
const btn = 'rounded-lg bg-teal-400/10 text-teal-200 hover:bg-teal-400/20 px-3 py-2 disabled:opacity-40';
const field = 'rounded-lg border border-white/15 p-2 bg-zinc-950 text-white w-full';
const stamp = (at: number) => new Date(at).toLocaleString();
const local = (id: string) => id.startsWith('local:');
function Hits({ hits }: { hits?: Hit[] }) {
  return (
    <>
      {hits?.length === 0 && <p>No matches.</p>}
      {hits?.map((x, i) => (
        <details className={box} key={i}>
          <summary className="cursor-pointer">
            {x.title} {x.score !== undefined && ' · similarity ' + x.score.toFixed(2)}
          </summary>
          <p className="whitespace-pre-wrap">{x.text}</p>
        </details>
      ))}
    </>
  );
}
export function Launcher({
  h,
  view,
  run,
  show,
  tabs,
  hidden,
  theme,
  setTheme,
  setHidden,
}: Base & {
  tabs: string[];
  show: (t: string) => void;
  hidden: string[];
  setHidden: (x: string[]) => void;
  theme: string;
  setTheme: (t: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [q, set] = useState(''),
    [hits, results] = useState<Hit[]>(),
    [seen, mark] = useState(Number(localStorage.getItem('cq-seen') || 0));
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        dialog.current?.showModal();
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);
  const events = h.events.filter((x) => x.ok === false || /Review ready|Failed|Interrupted/.test(x.detail));
  return (
    <>
      <div className="flex flex-wrap gap-2">
        <button className={btn} onClick={() => dialog.current?.showModal()}>
          Search & navigate · Ctrl K
        </button>
        <button
          className={btn}
          aria-pressed={h.studio.offline}
          onClick={() => run('studio', { op: 'offline', enabled: !h.studio.offline })}
        >
          {h.studio.offline ? 'Offline mode on' : 'Work offline'}
        </button>
        <details className="flex-1 min-w-48">
          <summary className={btn}>Notifications · {events.filter((e) => e.at > seen).length} new</summary>
          <button
            className={btn}
            onClick={() => {
              const t = Date.now();
              mark(t);
              localStorage.setItem('cq-seen', String(t));
            }}
          >
            Mark read
          </button>
          {events.slice(0, 12).map((e, i) => (
            <p key={i}>
              {stamp(e.at)} · {e.detail}
            </p>
          ))}
        </details>
        <details>
          <summary className={btn}>Customize HQ</summary>
          <select
            aria-label="Theme"
            className={field}
            value={theme}
            onChange={(e) => setTheme(e.target.value)}
          >
            {['Navy', 'Gold', 'Cyan', 'Black'].map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
          {tabs
            .filter((t) => t !== 'Overview')
            .map((t) => (
              <label className="block" key={t}>
                <input
                  type="checkbox"
                  checked={!hidden.includes(t)}
                  onChange={(e) =>
                    setHidden(e.target.checked ? hidden.filter((x) => x !== t) : [...hidden, t])
                  }
                />{' '}
                {label(t)}
              </label>
            ))}
        </details>
      </div>
      {h.studio.offline && (
        <p>
          Mission Control blocks new remote inference and web searches. Local models remain available.
          Independent bus services continue.
        </p>
      )}
      <dialog
        ref={dialog}
        className="m-auto w-[680px] max-w-[95vw] space-y-3 rounded-xl border border-zinc-700 bg-zinc-950 p-5 text-zinc-200 backdrop:bg-black/70"
      >
        <div onClick={()=>dialog.current?.close()}><HomeLink/></div>
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            results(await run('studio', { op: 'search', query: q }));
          }}
        >
          <input
            className={field}
            placeholder="Find a tab or search local data"
            required
            value={q}
            onChange={(e) => {
              set(e.target.value);
              results(undefined);
            }}
          />
          <button className={btn}>Search local data</button>{' '}
          <button type="button" className={btn} onClick={() => dialog.current?.close()}>
            Close
          </button>
        </form>
        {['#watercooler', ...tabs]
          .filter((t) => label(t).toLowerCase().includes(q.toLowerCase()))
          .map((t) => (
            <button
              key={t}
              className={btn}
              onClick={() => {
                show(t);
                dialog.current?.close();
              }}
            >
              {label(t)}
            </button>
          ))}
        {q &&
          view.agents
            .filter((a) => a.name.toLowerCase().includes(q.toLowerCase()))
            .map((a) => (
              <p key={a.id}>
                {a.name} · {a.role?.owns ?? a.lastTask ?? 'No assignment recorded'}
              </p>
            ))}
        <Hits hits={hits} />
      </dialog>
    </>
  );
}

function FleetMap({ h, view, name }: Panel) {
  const [mode, set] = useState('Traffic'),
    [minute, seek] = useState(60),
    [selected, pick] = useState('leo');
  const until = Date.now() - (60 - minute) * 60000;
  const rows = h.traffic.filter((x) => x.at <= until && x.at > until - 3600000);
  const nodes = [
    ...new Set([
      ...h.org.map((x) => x.seat),
      ...view.agents.map((a) => (a.id.startsWith('local:Loyal ') ? 'loyal' : a.id)),
    ]),
  ];
  const center = nodes.includes(selected) ? selected : nodes[0];
  if (!center) return <p>No seats available yet.</p>;
  const rest = nodes.filter((id) => id !== center);
  const positions = new Map(
    rest.map((id, i) => {
      const angle = (2 * Math.PI * i) / rest.length;
      return [id, [450 + 290 * Math.cos(angle), 345 + 290 * Math.sin(angle)]];
    }),
  );
  positions.set(center, [450, 345]);
  const edges = mode === 'Hierarchy' ? h.org.map((x) => [x.boss, x.seat]) : rows.map((x) => [x.from, x.to]);
  const agent = view.agents.find(
    (x) => x.id === center || (center === 'loyal' && x.id.startsWith('local:Loyal ')),
  );
  const dept = h.org.find((x) => x.seat === center);
  return (
    <div className={box}>
      <div className="flex flex-wrap items-center gap-3">
        {['Traffic', 'Hierarchy'].map((m) => (
          <button className={btn} aria-pressed={mode === m} key={m} onClick={() => set(m)}>
            {m}
          </button>
        ))}
        <span>
          {mode === 'Traffic'
            ? rows.length + ' archived frames · one hour ending ' + stamp(until)
            : 'Active reporting lines'}
        </span>
      </div>
      {mode === 'Traffic' && (
        <label>
          Replay window · {minute === 60 ? 'Latest' : 60 - minute + ' min ago'}
          <input
            className="w-full"
            aria-label="Replay window"
            type="range"
            min={0}
            max={60}
            value={minute}
            onChange={(e) => seek(+e.target.value)}
          />
        </label>
      )}
      <svg viewBox="0 0 900 690" className="w-full rounded-xl bg-[#080e1b]" aria-label="Fleet relationships">
        {[120, 210, 290].map((r) => (
          <circle key={r} cx="450" cy="345" r={r} fill="none" stroke="#1a2b42" />
        ))}
        {edges.slice(-150).map(([a, b], i) => {
          const x = positions.get(a),
            y = positions.get(b);
          if (!x || !y) return null;
          const on = a === center || b === center;
          return (
            <g key={i}>
              <path
                d={'M' + x.join(' ') + ' L' + y.join(' ')}
                stroke={on ? '#2dd4bf' : '#435775'}
                opacity={on ? 0.7 : 0.23}
              />
              {on && mode === 'Traffic' && (
                <circle r="3" fill="#67e8f9">
                  <animateMotion
                    path={'M' + x.join(' ') + ' L' + y.join(' ')}
                    dur="4s"
                    begin={-(i % 8) / 2 + 's'}
                    repeatCount="indefinite"
                  />
                </circle>
              )}
            </g>
          );
        })}
        {[...positions].map(([id, [x, y]]) => {
          const a = view.agents.find((v) => v.id === id);
          return (
            <g
              role="button"
              aria-label={name(id)}
              tabIndex={0}
              key={id}
              className="cursor-pointer"
              onClick={() => pick(id)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') pick(id);
              }}
            >
              <circle
                cx={x}
                cy={y}
                r={id === center ? 25 : 9}
                fill={
                  a?.busy
                    ? '#fbbf24'
                    : id === center
                      ? '#14b8a6'
                      : a?.success && !a.error
                        ? '#22d3ee'
                        : '#64748b'
                }
              />
              <text
                x={x + (id === center ? 0 : x > 450 ? 14 : -14)}
                y={y + (id === center ? 47 : 4)}
                textAnchor={id === center ? 'middle' : x > 450 ? 'start' : 'end'}
                fill="#e2e8f0"
                fontSize="12"
              >
                {name(id).slice(0, 21)}
              </text>
            </g>
          );
        })}
      </svg>
      <p>
        Amber means busy. Cyan marks a prior successful reply. Gray means unverified or failed. Paths show
        mapped seats only. Traffic is limited to 150 archived frames.
      </p>
      <div className={box}>
        <b>
          {agent?.name ?? center} · {dept?.department} {dept?.role}
        </b>
        <p>{agent?.role?.owns ?? agent?.lastTask}</p>
        {agent?.tickets?.map((t, i) => (
          <p key={i}>
            {t.status} · {t.title}
          </p>
        ))}
        <p>{agent?.error}</p>
        {rows
          .filter((r) => r.to === center || r.from === center)
          .slice(-5)
          .map((r) => (
            <p key={r.seq}>
              {stamp(r.at)} · {name(r.from)} → {name(r.to)}
            </p>
          ))}
      </div>
    </div>
  );
}
function Actions({ id, h, run }: Pick<Base, 'h' | 'run'> & { id: string }) {
  const item = h.studio.social.find((x) => x.id === id);
  return (
    <div className="space-y-1">
      <button className={btn} onClick={() => run('studio', { op: 'social', id, kind: 'star' })}>
        {item?.star ? '★ Acknowledged' : '☆ Acknowledge'}
      </button>{' '}
      <button className={btn} onClick={() => run('studio', { op: 'social', id, kind: 'pin' })}>
        {item?.pinned ? 'Unpin' : 'Pin'}
      </button>
      {item?.comments.map((c, i) => (
        <p key={i}>
          {stamp(c.at)} · {c.text}{' '}
          {c.source && (
            <a className="underline" href={c.source} target="_blank" rel="noreferrer">
              Source
            </a>
          )}
        </p>
      ))}
      <details>
        <summary>Attach a local comment or source</summary>
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            const f = e.currentTarget;
            if (await run('studio', { op: 'social', id, ...Object.fromEntries(new FormData(f)) })) f.reset();
          }}
        >
          <input className={field} name="text" required placeholder="Private comment" />
          <input className={field} name="source" type="url" placeholder="Optional source link" />
          <button className={btn}>Save locally</button>
        </form>
      </details>
    </div>
  );
}
export function Social({ h, run, view }: Base) {
  const [q, set] = useState('');
  const tags = new Map<string, number>();
  for (const p of h.posts)
    for (const t of new Set(p.text.toLowerCase().match(/#[\w-]+/g))) tags.set(t, (tags.get(t) ?? 0) + 1);
  return (
    <div className={box}>
      <h3>Watercooler notebook · private annotations</h3>
      <button
        className={btn}
        disabled={h.paused || !h.posts.length}
        onClick={() => run('studio', { op: 'digest' })}
      >
        What did I miss? · last 20 posts, one Loyal call
      </button>
      <p className="whitespace-pre-wrap">{h.studio.digest}</p>
      {[...tags]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 6)
        .map(([t, n]) => (
          <button className={btn} key={t} onClick={() => set(t)}>
            {t} · {n}
          </button>
        ))}
      <input
        className={field}
        placeholder="Filter by handle, department or project keywords"
        value={q}
        onChange={(e) => set(e.target.value)}
      />
      {h.posts
        .slice()
        .sort(
          (a, b) =>
            Number(h.studio.social.find((x) => x.id === b.id)?.pinned ?? false) -
            Number(h.studio.social.find((x) => x.id === a.id)?.pinned ?? false),
        )
        .map((p) => {
          const poll = h.command?.polls.find((x) => x.post === p.id);
          const profile = h.org.find((x) => x.seat === p.handle);
          if (![p.handle, p.text, profile?.department].join(' ').toLowerCase().includes(q.toLowerCase()))
            return null;
          return (
            <details key={p.id}>
              <summary className="cursor-pointer">
                {h.studio.social.find((x) => x.id === p.id)?.pinned ? '★ ' : ''}@{p.handle} ·{' '}
                {profile?.department} · {p.text.slice(0, 88)}
              </summary>
              <p>{profile?.role}</p>
              <p>{p.text}</p>
              <Actions {...{ h, run, id: p.id }} />
              {poll ? (
                <div>
                  <b>{poll.question}</b>
                  <p>Your vote · stored locally</p>
                  {poll.choices.map((choice, i) => (
                    <button
                      key={choice}
                      className={btn}
                      onClick={() => run('studio', { command: true, op: 'ballot', id: p.id, choice: i })}
                    >
                      {poll.votes.some((x) => x.from === 'Jeremy' && x.choice === i) ? '✓ ' : ''}
                      {choice} · {poll.votes.filter((x) => x.choice === i).length}
                    </button>
                  ))}
                  <p>{poll.votes.map((v) => v.from + ' · ' + poll.choices[v.choice]).join(' / ')}</p>
                  <form
                    onSubmit={(ev) => {
                      ev.preventDefault();
                      const agent = String(new FormData(ev.currentTarget).get('agent'));
                      const text = ballotPrompt(poll.question);
                      if (reviewTargets([agent], text, 'Only this poll question is sent.'))
                        run('studio', { command: true, op: 'askVote', agent, id: p.id, confirm: text });
                    }}
                  >
                    <select className={field} name="agent" required>
                      <option value="">Choose one voter</option>
                      {view.agents
                        .filter((x) => x.ready && !poll.votes.some((v) => v.from === x.id))
                        .map((x) => (
                          <option key={x.id} value={x.id}>
                            {x.name}
                          </option>
                        ))}
                    </select>
                    <button className={btn}>Request one advisory vote</button>
                  </form>
                </div>
              ) : (
                <button
                  className={btn}
                  onClick={() => {
                    const question = prompt('Decision to record privately');
                    if (question) run('studio', { command: true, op: 'poll', id: p.id, question });
                  }}
                >
                  Add decision ballot
                </button>
              )}
            </details>
          );
        })}
    </div>
  );
}
export function StudioPanel(p: Panel) {
  const { tab, view, h, run, name, project, choose, show } = p;
  const [id, pick] = useState(''),
    [title, label] = useState(''),
    [text, write] = useState(''),
    [team, select] = useState<string[]>([]),
    [parent, reply] = useState(''),
    [attachment, attach] = useState(''),
    [reuse, cache] = useState(false),
    [model, embed] = useState(''),
    [hits, result] = useState<Hit[]>(),
    [owner, assign] = useState(''),
    [steps, change] = useState(
      ['Plan', 'Implement a draft', 'Review', 'Retest'].map((task, i) => ({
        task,
        agent:
          view.agents.find((a) => a.id.toLowerCase().includes(['hermes', 'kiro', 'commandcode', 'kiro'][i]))
            ?.id || '',
      })),
    );
  const s = h.studio,
    room = s.rooms.find((r) => r.id === id),
    pr = h.projects.find((r) => r.id === project);
  const op = (op: string, data: object = {}) => run('studio', { op, ...data });
  const options = (
    <>
      <option value="">Select agent</option>
      {view.agents.map((a) => (
        <option key={a.id} value={a.id}>
          {a.name} · {a.id}
        </option>
      ))}
    </>
  );
  const projects = (
    <select className={field} aria-label="Project" value={project} onChange={(e) => choose(e.target.value)}>
      <option value="">No project</option>
      {h.projects.map((a) => (
        <option key={a.id} value={a.id}>
          {a.title}
        </option>
      ))}
    </select>
  );
  const heading = (
    <input className={field} placeholder="Title" value={title} onChange={(e) => label(e.target.value)} />
  );
  const body = (
    <textarea
      rows={4}
      className={field}
      placeholder="Write here"
      value={text}
      onChange={(e) => write(e.target.value)}
    />
  );
  const docs = h.docs
    .filter((d) => !project || d.project === project)
    .map((d) => (
      <button key={d.id} className={btn} onClick={async () => result(await op('read', { id: d.id }))}>
        {d.title}
      </button>
    ));
  const work = view.missions
    .filter((m) => !project || h.missions.some((x) => x.id === m.id && x.project === project))
    .map((m) => (
      <details key={m.id} className={box}>
        <summary>
          {m.state} · {m.goal}
        </summary>
        <p>{m.reason ?? m.error}</p>
        {m.dossier && (
          <details>
            <summary>Evidence review</summary>
            <p>{m.dossier.answer}</p>
            <Hits hits={m.dossier.sources.map((x) => ({ title: x.title, text: x.excerpt }))} />
          </details>
        )}
        {m.outputs.map((o, i) => (
          <div key={i}>
            <b>{name(m.agents[i])}</b>
            <p className="whitespace-pre-wrap">{o}</p>
          </div>
        ))}
        <a
          className={btn}
          download="mission.json"
          href={'data:application/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(m, null, 2))}
        >
          Export checkpoint
        </a>
      </details>
    ));
  if (tab === 'Map') return <FleetMap {...p} />;
  if (tab === 'Rooms')
    return (
      <div className={box}>
        <div className="flex flex-wrap gap-2">
          {[{ id: '', title: '+ New room' }, ...s.rooms].map((r) => (
            <button
              className={btn}
              key={r.id}
              onClick={() => {
                pick(r.id);
                select([]);
                reply('');
                write('');
                attach('');
              }}
            >
              {r.title}
            </button>
          ))}
        </div>
        {room ? (
          <>
            <b>{room.title}</b>
            {!room.project && (
              <button
                className={btn}
                onClick={() => {
                  const notes = prompt('Project brief');
                  if (notes) void op('promote', { id, notes });
                }}
              >
                Promote to project
              </button>
            )}
            <div className="max-h-96 overflow-auto">
              {room.posts.map((m) => (
                <div className={box} key={m.id}>
                  <b>
                    {s.social.some((x) => x.id === m.id && x.pinned) && '★ '}
                    {name(m.from)}
                  </b>{' '}
                  · {stamp(m.at)} {m.status}
                  {m.parent && (
                    <blockquote>↳ {room.posts.find((x) => x.id === m.parent)?.text.slice(0, 100)}</blockquote>
                  )}
                  <p className="whitespace-pre-wrap">{m.text}</p>
                  {m.attachment && <pre className="whitespace-pre-wrap">{m.attachment}</pre>}
                  <button className={btn} onClick={() => reply(m.id)}>
                    Reply
                  </button>
                  <Actions {...{ id: m.id, h, run }} />
                </div>
              ))}
            </div>
            {parent && (
              <button className={btn} onClick={() => reply('')}>
                Clear quoted reply · {room.posts.find((x) => x.id === parent)?.text.slice(0, 800)}
              </button>
            )}
            {body}
            <input
              type="file"
              accept=".txt,.md"
              onChange={async (e) => {
                const f = e.target.files?.[0];
                if (f) attach((await f.slice(0, 6000).text()).slice(0, 1500));
              }}
            />
            <textarea
              className={field}
              value={attachment}
              placeholder="Attachment preview · first 1,500 characters"
              onChange={(e) => attach(e.target.value)}
            />
            <label>
              <input type="checkbox" checked={reuse} onChange={() => cache(!reuse)} /> Reuse identical local
              replies
            </label>
            <p>Check @mentions to request replies. Plain text alone stays here.</p>
          </>
        ) : (
          <>
            {heading}
            {projects}
            <p>Select up to ten members. Creating a room sends nothing.</p>
          </>
        )}
        <div className="grid sm:grid-cols-2 gap-1 max-h-56 overflow-auto">
          {(room?.team ?? view.agents.map((a) => a.id)).map((a) => (
            <label key={a}>
              <input
                type="checkbox"
                checked={team.includes(a)}
                onChange={() => select(team.includes(a) ? team.filter((x) => x !== a) : [...team, a])}
              />{' '}
              @{name(a)} · {local(a) ? 'local' : a}
            </label>
          ))}
        </div>
        <button
          className={btn}
          onClick={async () => {
            if (room) {
              if (await op('say', { id, text, team, parent, attachment, reuse })) {
                write('');
                attach('');
                reply('');
                select([]);
              }
            } else if (await op('room', { title, team, project })) {
              label('');
              select([]);
            }
          }}
        >
          {room ? (team.length ? 'Ask ' + team.length + ' selected' : 'Save locally') : 'Create room'}
        </button>
      </div>
    );
  if (tab === 'Memory')
    return (
      <div className={box}>
        <b>Personal notes · stored locally</b>
        {heading}
        {body}
        <button
          className={btn}
          onClick={async () => {
            if (await op('memory', { id, title, text })) {
              label('');
              write('');
              pick('');
            }
          }}
        >
          {id ? 'Save edit' : 'Remember'}
        </button>
        {s.notes.map((n) => (
          <details key={n.id}>
            <summary>
              {n.title} · {stamp(n.at)}
            </summary>
            <p>{n.text}</p>
            <button
              className={btn}
              onClick={() => {
                pick(n.id);
                write(n.text);
                label(n.title);
              }}
            >
              Edit
            </button>
            <button className={btn} onClick={() => op('forget', { id: n.id })}>
              Forget
            </button>
          </details>
        ))}
        <input
          className={field}
          placeholder="Search memory and Oracle"
          value={owner}
          onChange={(e) => assign(e.target.value)}
        />
        <select className={field} value={model} onChange={(e) => embed(e.target.value)}>
          <option value="">Keyword</option>
          <option>bge-m3:latest</option>
          <option>nomic-embed-text:latest</option>
        </select>
        <p>Semantic search embeds up to 48 candidates on demand using local GPU memory.</p>
        {['search', 'askMemory'].map((a) => (
          <button key={a} className={btn} onClick={async () => result(await op(a, { query: owner, model }))}>
            {a === 'search' ? 'Search' : 'Ask Loyal with sources'}
          </button>
        ))}
        <Hits hits={hits} />
      </div>
    );
  if (tab === 'Handoffs')
    return (
      <div className={box}>
        <b>Sequential advisory drafts · one pass per step</b>
        {projects}
        {body}
        {steps.map((x, i) => (
          <div className="flex gap-2" key={i}>
            <select
              className={field}
              value={x.agent}
              onChange={(e) => change(steps.map((y) => (y === x ? { ...y, agent: e.target.value } : y)))}
            >
              {options}
            </select>
            <input
              className={field}
              value={x.task}
              maxLength={300}
              onChange={(e) => change(steps.map((y) => (y === x ? { ...y, task: e.target.value } : y)))}
            />
            <button
              className={btn}
              disabled={steps.length <= 2}
              onClick={() => change(steps.filter((y) => y !== x))}
            >
              Remove
            </button>
          </div>
        ))}
        <button
          className={btn}
          disabled={steps.length >= 5}
          onClick={() => change([...steps, { task: '', agent: '' }])}
        >
          Add step
        </button>
        <button
          className={btn}
          disabled={steps.some((x) => !x.agent || !x.task.trim())}
          onClick={() =>
            run('start', {
              goal: text,
              agents: steps.map((x) => x.agent),
              tasks: steps.map((x) => x.task),
              project,
            })
          }
        >
          Start · {steps.filter((x) => !local(x.agent)).length} remote calls
        </button>
        {work}
      </div>
    );
  return (
    <div className={box}>
      {projects}
      <button className={btn} onClick={() => show('Projects')}>
        Manage projects & files
      </button>
      {tab === 'War Room' && pr && (
        <>
          <h3>{pr.title}</h3>
          <p>{pr.notes}</p>
          <form
            key={pr.id}
            className={box}
            onSubmit={(e) => {
              e.preventDefault();
              const value = new FormData(e.currentTarget).get('limit');
              void op('projectLimit', { project, limit: value === '' ? null : Number(value) });
            }}
          >
            <label>
              Project remote attempts · {pr.remoteUsed ?? 0} used / {view.unlimited ? 'unlimited (saved limit inactive)' : pr.remoteLimit ?? 'global limits only'}
              <input
                className={field}
                type="number"
                name="limit"
                min={0}
                defaultValue={pr.remoteLimit}
                placeholder="Blank uses global limits. Zero blocks remote calls."
              />
            </label>
            <button className={btn}>Set lifetime limit</button>
            <p>
              Counts linked missions and room requests, including failed attempts. Local models are unlimited.
            </p>
          </form>
          {heading}
          <select className={field} value={owner} onChange={(e) => assign(e.target.value)}>
            {options}
          </select>
          <button
            className={btn}
            onClick={async () => {
              if (await op('card', { project, title, owner })) label('');
            }}
          >
            Add card without dispatch
          </button>
          <div className="grid lg:grid-cols-5 gap-2">
            {stages.map((stage) => (
              <div key={stage} className={box}>
                <b>{stage}</b>
                {s.cards
                  .filter((c) => c.project === project && c.stage === stage)
                  .map((c) => (
                    <div key={c.id}>
                      {c.title} · {name(c.owner)}
                      <select
                        className={field}
                        value={stage}
                        onChange={(e) => op('card', { id: c.id, stage: e.target.value })}
                      >
                        {stages.map((t) => (
                          <option key={t}>{t}</option>
                        ))}
                      </select>
                    </div>
                  ))}
              </div>
            ))}
          </div>
          <details>
            <summary>Project history</summary>
            {s.history
              .filter((x) => x.project === project)
              .map((x, i) => (
                <p key={i}>
                  {stamp(x.at)} · {x.text}
                </p>
              ))}
          </details>
        </>
      )}
      <h3>Indexed files</h3>
      {docs}
      <Hits hits={hits} />
      <h3>Mission drafts and checkpoints</h3>
      {work}
    </div>
  );
}
