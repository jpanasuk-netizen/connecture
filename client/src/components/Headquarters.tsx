import { DirectChat } from './DirectChat';
import { Board, currentGroup, label, link, useRoute } from './Navigation';
import { FleetChecks } from './FleetChecks';
import { Forge } from './Forge';
import type { Flow } from '../../../server/src/services/bridge';
import { World } from './World';
import { Command } from './Command';
import { Continuity } from './Continuity';
import { Operations, Alerts, operationTabs } from './Operations';
import { StudioPanel, Launcher, Social, studioTabs } from './StudioPanel';
import type { Studio } from '../../../server/src/services/studio-data';
import { reviewTargets } from './approval';
import { Spending, DecisionRoom } from './DecisionRoom';
import { useEffect, useState, useRef } from 'react';
import type { HQ } from '../../../server/src/services/hq-data';
import type { View } from './MissionControl';
type Source = { title: string; excerpt: string; url?: string };
type Plan = { goal: string; tasks: string[]; agents: string[]; duplicates: string[] };
export type Data = HQ & {
  studio: Studio;
  org: { seat: string; boss: string; department: string; role: string }[];
  schedule: Record<string, string>;
  queued: number;
  host?: { devices: string[]; reason: string; processes?: { servers: number; wow: boolean } };
  docs: { id: string; title: string; project: string }[];
  traffic: { at: number; from: string; to: string; seq: number }[];
  posts: { id: string; text: string; handle: string; created_at: string }[];
  tickets: { title: string; owner: string; gate: string; status: string; updated: string }[];
  missions: {
    id: string;
    goal: string;
    state: string;
    agents: string[];
    project?: string;
    finished?: number;
    tasks?: string[];
    steps: number;
  }[];
};
const tabs = [
  'Command',
  'World',
  'Forge',
  'Fleet checks',
  'Overview',
  'Desk',
  ...operationTabs,
  ...studioTabs,
  'Decision Room',
  'Dispatch',
  'Floor',
  'Projects',
  'Learning',
  'Research',
  'Training',
  'Watercooler',
  'Timeline',
];
const btn = 'rounded-lg px-3 py-2 bg-teal-400/10 text-teal-200 hover:bg-teal-400/20 disabled:opacity-40';
const field = 'w-full min-w-0 rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-zinc-100';
const tile = 'rounded-xl border border-zinc-800 bg-black/20 p-4 space-y-2';
const stamp = (n: number) => new Date(n).toLocaleString();
const dollars = (n: number) => (n / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
const path = '/api/missions/hq';
const headers = { 'X-Connecture-Control': '1' };
function sources(rows: Source[]) {
  return rows.map((s, i) => (
    <div key={i} className="my-2 break-words">
      <b>{s.title}</b>{' '}
      {s.url && /^https?:\/\//.test(s.url) && (
        <a className="text-teal-300 underline" href={s.url} target="_blank" rel="noreferrer">
          Source
        </a>
      )}
      <p>{s.excerpt}</p>
    </div>
  ));
}
export default function Headquarters({ view, refresh }: { view: View; refresh: () => Promise<void> }) {
  const [data, set] = useState<Data>(),
    [error, fail] = useState(''),
    [busy, wait] = useState(false);
  const route = useRoute();
  const group = currentGroup(route);
  const tab = tabs.includes(route.split('/')[0]) ? route.split('/')[0] : '';
  const show = (target:string) => { location.hash = link(target); };
  const [selected, select] = useState(''),
    [project, choose] = useState(''),
    [work, pick] = useState(''),
    [plan, preview] = useState<Plan>(),
    [hits, results] = useState<Source[]>(),
    [owner, assign] = useState('leo');
  const [theme, themeSet] = useState(() => localStorage.getItem('cq-theme') ?? 'Navy');
  const [hidden, setHidden] = useState<string[]>(() => JSON.parse(localStorage.getItem('cq-hidden') ?? '[]'));
  const [objective, writeGoal] = useState(''),
    [proposal, offer] = useState<{ title: string; steps: Flow['steps']; project: string; at: number }>();
  const [expanded, expand] = useState(false);
  const [planning, setPlanning] = useState(false);
  const bar = useRef<HTMLInputElement>(null);
  useEffect(() => {
    function focus(e: KeyboardEvent) {
      if ((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k') expand(true);
      if (e.altKey && e.key.toLowerCase() === 'j') {
        e.preventDefault();
        setPlanning(true);
        if (location.hash !== '#missions') location.hash = 'missions';
        requestAnimationFrame(()=>bar.current?.focus());
      }
    }
    window.addEventListener('keydown', focus);
    return () => window.removeEventListener('keydown', focus);
  }, []);
  const seq = useRef(0);
  async function load() {
    const n = ++seq.current;
    try {
      const r = await fetch(path, { headers });
      if (!r.ok) throw Error();
      const v = await r.json();
      if (n === seq.current) set(v);
    } catch {
      if (n === seq.current) fail('HQ refresh failed. Check the local service.');
    }
  }
  useEffect(() => {
    void load();
    const timer = setInterval(load, tab === 'Forge' ? 2000 : 10000);
    return () => clearInterval(timer);
  }, [tab]);
  async function run(action: string, params: object = {}, file?: File) {
    const plan = params as {
      tasks?: string[];
      agents?: string[];
      goal?: string;
      team?: string[];
      text?: string;
      attachment?: string;
      parent?: string;
      op?: string;
    };
    if (
      action === 'start' &&
      !reviewTargets(
        plan.agents ?? [],
        [plan.goal, ...(plan.tasks ?? [])].join('\n'),
        'The goal, instructions and prior drafts will be shared.',
      )
    )
      return;
    if (
      action === 'studio' &&
      plan.op === 'say' &&
      !reviewTargets(
        plan.team ?? [],
        [plan.text, plan.attachment].filter(Boolean).join('\n'),
        plan.parent
          ? 'Includes up to 800 characters of the selected reply.'
          : 'Only this message and the shown attachment are shared.',
      )
    )
      return;
    if (
      action === 'studio' &&
      (plan.op === 'continue' || plan.op === 'arena') &&
      !reviewTargets(
        plan.team ?? [],
        plan.text ?? '',
        'Only the reviewed text plus advisory instructions will be shared.',
      )
    )
      return;
    const priority = action === 'pause';
    if (!priority) wait(true);
    fail('');
    try {
      const url = file
        ? path + '/document?' + new URLSearchParams({ title: file.name, project })
        : action === 'start' || action === 'studio'
          ? '/api/missions'
          : path;
      const response = await fetch(url, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': file ? 'application/octet-stream' : 'application/json' },
        body: file ?? JSON.stringify({ action, ...params, approved: true }),
      });
      if (response.status === 413) throw Error('Maximum file size is 8 MB.');
      const v = await response.json();
      if (!response.ok) throw Error(v.error || 'Request failed');
      if (action === 'plan') preview(v.result);
      if (action === 'start') preview(undefined);
      if (action === 'find') results(v.result);
      await Promise.all([load(), refresh()]);
      return v.result ?? true;
    } catch (err) {
      fail(String(err));
    } finally {
      if (!priority) wait(false);
    }
  }
  if (!data) return <p>{error || 'Opening headquarters…'}</p>;
  const h = data;
  const name = (id: string) => view.agents.find((a) => a.id === id)?.name ?? id;
  const ready = (id: string) =>
    view.agents.some(
      (a) => a.id === id && a.ready && !a.busy && !a.error && a.success && Date.now() - a.success < 300000,
    );
  const complete = h.missions.filter((m) => ['approved', 'rejected', 'review'].includes(m.state));
  const active = h.missions.filter((m) => m.state === 'running');
  const blocked = h.tickets.filter((t) => t.status === 'blocked' || t.gate === 'human');
  const current = h.projects.find((p) => p.id === project);
  const chosen = h.missions.find((m) => m.id === work);
  const activity = h.events.filter((e) => e.at > Date.now() - 86400000 && e.agent);
  const calls = view.agents.reduce((n, a) => n + (a.calls ?? 0), 0);
  const local = view.agents.filter((a) => a.id.startsWith('local:')).reduce((n, a) => n + (a.calls ?? 0), 0);
  const money = h.revenue.reduce((n, r) => n + r.cents, 0);
  const projects = (
    <select aria-label="Project" className={field} value={project} onChange={(e) => choose(e.target.value)}>
      <option value="">No project selected</option>
      {h.projects.map((p) => (
        <option value={p.id} key={p.id}>
          {p.title}
        </option>
      ))}
    </select>
  );
  const workSelect = (
    <select aria-label="Mission record" className={field} value={work} onChange={(e) => pick(e.target.value)}>
      <option value="">Choose a mission</option>
      {h.missions.map((m) => (
        <option key={m.id} value={m.id}>
          {m.state} · {m.goal}
        </option>
      ))}
    </select>
  );
  return (
    <section
      style={{
        background: (
          { Navy: '#081523', Cyan: '#042328', Gold: '#211b12', Black: '#090909' } as Record<string, string>
        )[theme],
      }}
      className="mc-hq wire-panel overflow-hidden rounded-2xl border border-teal-400/20 bg-gradient-to-br from-teal-950/30 via-zinc-950 to-zinc-950 p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-xs uppercase tracking-widest text-teal-300">LightBringer  /  {group?.title ?? 'Desktop'}</p>
          <h2 className="text-2xl font-semibold text-white">{tab ? label(route) : 'Ask Connecture'}</h2>
        </div>
        <div className="flex gap-2">
          <button
            className={btn}
            aria-pressed={h.gaming}
            onClick={() => run('gaming', { enabled: !h.gaming })}
          >
            Gaming {h.gaming ? 'on' : 'off'}
          </button>
          <button
            className="rounded-lg border border-rose-400/40 bg-rose-950/40 px-3 py-2 text-rose-200"
            onClick={() => run(h.paused ? 'resume' : 'pause')}
          >
            {h.paused ? 'Resume' : 'Emergency pause'}
          </button>
        </div>
      </div>
      <p hidden={!h.paused&&!h.gaming} className="my-2 text-xs text-zinc-400">
        {h.paused
          ? 'Mission Control paused. Running missions were cancelled. Requests already sent may finish.'
          : 'Pause cancels missions and blocks new Mission Control calls. Other services stay online.'}{' '}
        {h.gaming ? 'Schedules and benchmarks paused.' : ''}
      </p>
      {group && <nav aria-label="Workspace tools" className="mc-tools">
        {group.tools.filter(t=> !hidden.includes(t) || route===t).map(t=>
          <a key={t} href={link(t)} aria-current={t===route?'page':undefined}>{label(t)}</a>)}
      </nav>}
      <div className="dc-front" hidden={!!tab}>
        <div hidden={planning}>
          <DirectChat view={view} held={h.paused ? 'Mission Control is paused. Choose Resume to chat.' : h.profile==='Gaming' ? 'Gaming mode holds local chat. Switch profiles to continue.' : ''}
            refresh={async()=>{await Promise.all([load(),refresh()])}}/>
        </div>
      </div>
      <form hidden={!!tab||!planning}
        className="cq-objective"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!objective.trim() || busy || h.paused) return;
          if (
            tab === 'World' &&
            !confirm('Replace the current World editor with a proposed plan? Save unsent drafts first.')
          )
            return;
          const steps = await run('studio', { bridge: true, op: 'propose', goal: objective });
          if (Array.isArray(steps)) {
            offer({ at: Date.now(), title: objective, steps, project });
            setPlanning(false);
            show('World/Assembly');
          }
        }}
      >
        <label htmlFor="cq-goal">Mission objective</label>
        <input
          id="cq-goal"
          ref={bar}
          placeholder="What should the fleet deliver?"
          value={objective}
          disabled={busy}
          onChange={(e) => writeGoal(e.target.value)}
          maxLength={200}
        />
        <button disabled={!objective.trim() || busy || h.paused}>{busy?'Planning…':'Go · Plan with Loyal'}</button>
        <small>
          Alt + J · One local call. Review assignments before dispatch. Ctrl + K opens navigation.
        </small>
      </form>
      {!tab && <details className="dc-more" open={planning}><summary>Workflows &amp; tools</summary>
        <nav aria-label="Start here" className="dc-mode">
          <button aria-pressed={!planning} onClick={()=>setPlanning(false)}>Chat</button>
          <button aria-pressed={planning} onClick={()=>setPlanning(true)}>Plan a mission</button>
          <button onClick={()=>show('World/Assembly')}>Saved workflows</button>
        </nav>
      </details>}
      <details key={`controls-${tab}`} open={!!tab||expanded} onToggle={e=>{if(!tab)expand(e.currentTarget.open)}} className="dc-more"><summary>{tab?"Workspace controls":"All workspaces & settings"}</summary>
      <Launcher
        {...{ theme, hidden, tabs, show, run, h, view }}
        setTheme={(v) => {
          themeSet(v);
          localStorage.setItem('cq-theme', v);
        }}
        setHidden={(v) => {
          setHidden(v);
          localStorage.setItem('cq-hidden', JSON.stringify(v));
        }}
      />
      {!tab && <>
        <nav className="mc-pulse" aria-label="Live mission totals">
          <a href={link('Command')}><b>{active.length}</b> running</a>
          <a href={link('Command/Approvals')}><b>{view.missions.filter(m=>m.state==='review').length + h.reviews.filter(r=>r.status==='pending').length}</b> awaiting review</a>
          <a href={link('Overview')}><b>{blocked.length}</b> tickets need attention</a>
          <a href={link('Projects')}><b>{h.projects.length}</b> projects</a>
        </nav>
        <Board hidden={hidden}/>
      </>}
      </details>
      <details className="mc-meter" key={`usage-${tab}`}>
        <summary>Usage &amp; limits · {h.meter?.localCalls ?? '—'} local · {h.meter?.calls ?? '—'} remote · ${h.meter?.cost?.toFixed(4) ?? '—'} reported</summary>
        <Spending h={h} run={run} name={name} />
        <Alerts h={h} />
      </details>
      {error && (
        <p role="alert" className="mb-3 text-amber-300">
          {error}
        </p>
      )}
      {busy && <p className="dc-busy" role="status">{planning ? "Loyal is preparing your plan…" : "Working…"} </p>}
      {tab === 'Command' && <Command {...{ view, h, name, run, show, busy, error }} />}
      <fieldset disabled={busy} className="min-w-0 space-y-4 break-words">
        {tab === 'World' && (
          <World
            key={proposal?.at}
            proposal={proposal?.project === project ? proposal : undefined}
            {...{ view, h, name, run, show, project, choose }}
          />
        )}
        {tab === 'Forge' && <Forge {...{ view, h, name, run, project, choose }} />}
        {tab === 'Fleet checks' && <FleetChecks {...{ view, h, run }} />}
        {tab === 'Desk' && <Continuity {...{ h, view, run, name, project, choose, show }} />}
        {operationTabs.includes(tab) && (
          <Operations {...{ h, view, show, run, name, tab, project, choose }} />
        )}
        {tab === 'Decision Room' && <DecisionRoom view={view} run={run} paused={h.paused} />}
        {studioTabs.includes(tab) && (
          <StudioPanel key={tab} {...{ tab, h, view, run, project, choose, name, show }} />
        )}
        {tab === 'Overview' && (
          <>
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              {[
                [
                  view.agents.filter((a) => ready(a.id)).length + ' / ' + view.agents.length,
                  'Verified & idle · 5 min',
                ],
                [
                  h.missions.filter((m) => m.finished && m.finished > Date.now() - 86400000).length,
                  'Delivered · 24 hours',
                ],
                [complete.filter((m) => m.state === 'review').length, 'Waiting for review'],
                [calls ? Math.round((local * 100) / calls) + '%' : '—', 'Local calls · current roster'],
              ].map(([value, label]) => (
                <div className={tile} key={label}>
                  <strong className="text-2xl text-white">{value}</strong>
                  <p className="text-xs text-zinc-400">{label}</p>
                </div>
              ))}
            </div>
            <div className="grid gap-3 lg:grid-cols-2">
              <div className={tile}>
                <h3 className="font-semibold text-amber-200">Needs attention · {blocked.length}</h3>
                {blocked.length === 0 && <p>No blocked or human-gated tickets.</p>}
                {blocked.slice(0, 8).map((t, i) => (
                  <p key={i}>
                    {name(t.owner)} · {t.title}{' '}
                    <span className="text-amber-300">{t.gate === 'human' ? 'Approval gate' : t.status}</span>
                  </p>
                ))}
                <p>
                  {active.length} active missions · {activity.length} calls in recent history (24h)
                </p>
                <button className={btn} onClick={() => show('Projects')}>
                  {dollars(money)} recorded revenue
                </button>
              </div>
              <div className={tile}>
                <h3 className="font-semibold text-white">GPU & queue · {h.queued} waiting</h3>
                <button className={btn} onClick={() => run('inspect')}>
                  Refresh GPU
                </button>
                {h.host && (
                  <>
                    <p>{h.host.devices.join(' / ') || 'GPU unavailable'} · used MiB / total MiB / load %</p>
                    <p>
                      {h.host.processes
                        ? h.host.processes.servers +
                          ' model servers · WoW ' +
                          (h.host.processes.wow ? 'running' : 'not detected')
                        : 'Windows process data unavailable'}
                    </p>
                    <p className="text-amber-200">{h.host.reason}</p>
                  </>
                )}
                <p>Scheduled checks defer for detected WoW, competing servers, full slots or GPU pressure.</p>
              </div>
            </div>
            <div className={tile}>
              {Object.keys(h.schedule).length ? (
                <h3>Loyal · Chicago schedule</h3>
              ) : (
                <p className="text-teal-200">Manual mode · no scheduled research or briefings</p>
              )}
              {Object.entries(h.schedule).map(([hour, label]) => (
                <label key={hour} className="block">
                  <input
                    type="checkbox"
                    checked={h.hours.includes(+hour)}
                    onChange={(e) => run('schedule', { hour: +hour, enabled: e.target.checked })}
                  />{' '}
                  {hour.padStart(2, '0')}:00 · {label}
                </label>
              ))}
              {h.reports.map((r, i) => (
                <details key={i}>
                  <summary>
                    {stamp(r.at)} · {r.title}
                  </summary>
                  <p className="whitespace-pre-wrap">{r.answer}</p>
                </details>
              ))}
            </div>
          </>
        )}
        {tab === 'Dispatch' && (
          <>
            <form
              className={tile}
              onSubmit={(e) => {
                e.preventDefault();
                run('plan', { goal: new FormData(e.currentTarget).get('goal') });
              }}
            >
              <h3 className="font-semibold text-white">Objective → Leo → specialists → Loyal</h3>
              <textarea
                name="goal"
                aria-label="Objective"
                className={field}
                maxLength={1000}
                required
                placeholder="What should the team deliver?"
                onChange={() => preview(undefined)}
              />
              {projects}
              <button className={btn}>Build assignment plan</button>
            </form>
            {plan && (
              <div className={tile}>
                <b>{plan.goal}</b>
                {plan.duplicates.map((d, i) => (
                  <p className="text-amber-200" key={i}>
                    Similar work · {d}
                  </p>
                ))}
                {plan.agents.map((id, i) => (
                  <div key={id}>
                    <b>
                      {i + 1}. {name(id)} · {ready(id) ? 'Verified' : 'Test this agent below first'}
                    </b>
                    <p>{plan.tasks[i]}</p>
                  </div>
                ))}
                <p>
                  Starts sequential advisory work. The goal and drafts go to selected agents through the
                  shared bus or local model. Charges may apply. No project files or private role notes are
                  attached.
                </p>
                <button
                  className={btn}
                  disabled={h.paused || !plan.agents.every(ready)}
                  onClick={() =>
                    run('start', { goal: plan.goal, agents: plan.agents, tasks: plan.tasks, project })
                  }
                >
                  Go · Launch reviewed plan
                </button>
              </div>
            )}
            {h.missions
              .filter((m) => m.tasks)
              .map((m) => (
                <details key={m.id}>
                  <summary>
                    {m.state} · {m.goal}
                  </summary>
                  {m.tasks?.map((t, i) => (
                    <p key={i}>
                      {name(m.agents[i])} ·{' '}
                      {i < m.steps ? 'Delivered' : i === m.steps ? m.state : 'Waiting on previous step'} · {t}
                    </p>
                  ))}
                </details>
              ))}
          </>
        )}
        {tab === 'Floor' && (
          <>
            <p>
              Choose a workstation for its assigned work and performance. Ratings cover the entire team on
              each mission.
            </p>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {view.agents.map((a) => {
                const jobs = h.missions.filter((m) => m.agents.includes(a.id));
                const accepted = jobs.filter((m) => m.state === 'approved').length;
                const ratings = h.ratings.filter((r) => jobs.some((m) => m.id === r.id));
                const total = jobs.filter((m) => ['approved', 'rejected'].includes(m.state)).length;
                const recent = h.events.filter((e) => e.agent === a.id);
                const task = active.find((m) => m.agents[m.steps] === a.id);
                return (
                  <div className={tile} key={a.id}>
                    <button
                      className="w-full text-left"
                      aria-expanded={selected === a.id}
                      onClick={() => select(selected === a.id ? '' : a.id)}
                    >
                      <span
                        className={
                          a.busy ? 'text-amber-300' : ready(a.id) ? 'text-teal-300' : 'text-zinc-500'
                        }
                      >
                        ●{' '}
                      </span>
                      <b>{a.name}</b>
                      <p>
                        {a.busy ? 'Working' : ready(a.id) ? 'Verified' : 'Unverified'} · {a.successes ?? 0}/
                        {a.calls ?? 0} replies
                      </p>
                      <p className="text-xs">
                        {task?.goal ||
                          a.tickets?.[0]?.title ||
                          a.role?.owns ||
                          'No current assignment recorded'}
                      </p>
                    </button>
                    {selected === a.id && (
                      <>
                        <p>
                          {accepted}/{total} team decisions approved ·{' '}
                          {jobs.filter((m) => m.state === 'failed' && m.agents[m.steps] === a.id).length}{' '}
                          stalled here
                        </p>
                        <p>
                          {a.tokens ?? 0} tokens · {dollars((a.cost ?? 0) * 100)} reported · {a.unpriced ?? 0}{' '}
                          unpriced
                        </p>
                        <p>
                          {recent.length
                            ? Math.round(recent.reduce((n, x) => n + (x.ms ?? 0), 0) / recent.length) +
                              ' ms mean'
                            : 'No timing data'}
                        </p>
                        {ratings.length > 0 && (
                          <p>
                            Accuracy{' '}
                            {(ratings.reduce((n, r) => n + r.accuracy, 0) / ratings.length).toFixed(1)}/5 ·
                            Evidence{' '}
                            {(ratings.reduce((n, r) => n + r.evidence, 0) / ratings.length).toFixed(1)}/5
                          </p>
                        )}
                        {a.tickets?.map((t, i) => (
                          <p key={i}>
                            {t.title} · {t.status}
                          </p>
                        ))}
                        <button
                          className={btn}
                          onClick={() => {
                            assign(a.id);
                            show('Watercooler');
                          }}
                        >
                          Route a post to this seat
                        </button>
                        {h.traffic
                          .filter((x) => x.from === a.id || x.to === a.id)
                          .slice(-3)
                          .map((x) => (
                            <div key={x.seq}>
                              {stamp(x.at)} · {name(x.from)} → {name(x.to)}
                            </div>
                          ))}
                        <a className="text-teal-300 underline" href="#bus">
                          Open bus history
                        </a>
                        <p>{a.error}</p>
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          </>
        )}
        {tab === 'Projects' && (
          <>
            {projects}
            <form
              key={project}
              className={tile}
              onSubmit={(e) => {
                e.preventDefault();
                run('project', { ...Object.fromEntries(new FormData(e.currentTarget)), id: project });
              }}
            >
              <input
                className={field}
                name="title"
                required
                placeholder="Project title"
                defaultValue={current?.title}
              />
              <input
                className={field}
                type="date"
                aria-label="Deadline"
                name="due"
                defaultValue={current?.due}
              />
              <textarea
                className={field}
                name="notes"
                required
                placeholder="Objective, shared notes and decisions"
                defaultValue={current?.notes}
              />
              <button className={btn}>{current ? 'Save changes' : 'Create project'}</button>
            </form>
            {current && (
              <div className={tile}>
                <p>
                  Index a local text, Markdown, CSV or searchable PDF file. Up to 8 MB, first 80 PDF pages and
                  180,000 characters. Text stays in the local database.
                </p>
                <input
                  type="file"
                  accept=".pdf,.txt,.md,.csv"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) run('document', {}, file);
                    e.target.value = '';
                  }}
                />
                {h.docs
                  .filter((d) => d.project === project)
                  .map((d) => (
                    <p key={d.id}>
                      {d.title}{' '}
                      <button
                        className={btn}
                        onClick={() => confirm('Remove this indexed copy?') && run('removeDoc', { id: d.id })}
                      >
                        Remove
                      </button>
                    </p>
                  ))}
                {h.missions
                  .filter((m) => m.project === project)
                  .map((m) => (
                    <p key={m.id}>
                      {m.goal} · {m.state}
                    </p>
                  ))}
              </div>
            )}
            <form
              className={tile}
              onSubmit={(e) => {
                e.preventDefault();
                const f = new FormData(e.currentTarget);
                run('revenue', {
                  id: work,
                  cents: Math.round(Number(f.get('amount')) * 100),
                  receipt: f.get('receipt'),
                });
              }}
            >
              <h3>Revenue · {dollars(money)}</h3>
              {workSelect}
              <input
                name="amount"
                type="number"
                step=".01"
                min=".01"
                required
                className={field}
                placeholder="USD received"
              />
              <input
                className={field}
                required
                name="receipt"
                placeholder="Receipt reference, no credentials"
              />
              <button className={btn} disabled={chosen?.state !== 'approved'}>
                Record against approved mission
              </button>
              {h.revenue.map((r) => (
                <p key={r.receipt}>
                  {dollars(r.cents)} · {r.receipt} · {h.missions.find((m) => m.id === r.id)?.goal ?? r.id}
                </p>
              ))}
            </form>
          </>
        )}
        {tab === 'Learning' && (
          <>
            {workSelect}
            <form
              className={tile}
              key={work}
              onSubmit={(e) => {
                e.preventDefault();
                const f = new FormData(e.currentTarget);
                run('rate', {
                  id: work,
                  accuracy: Number(f.get('accuracy')),
                  evidence: Number(f.get('evidence')),
                  proof: f.get('proof'),
                });
              }}
            >
              {['accuracy', 'evidence'].map((k) => (
                <label key={k} className="block capitalize">
                  {k} / 5<input className={field} required name={k} type="number" min="1" max="5" />
                </label>
              ))}
              <textarea
                name="proof"
                className={field}
                required
                placeholder="What did you verify? Include a reference."
              />
              <button disabled={!complete.some((m) => m.id === work)} className={btn}>
                Save team rating
              </button>
              {h.ratings
                .filter((r) => r.id === work)
                .map((r) => (
                  <p key={r.id}>
                    Accuracy {r.accuracy}/5 · Evidence {r.evidence}/5 · {r.proof}
                  </p>
                ))}
            </form>
            <button
              disabled={
                !chosen || !['failed', 'review', 'approved', 'rejected'].includes(chosen.state) || h.paused
              }
              className={btn}
              onClick={() => run('learn', { id: work })}
            >
              Draft and audit lesson · two Loyal calls
            </button>
            {h.reviews.map((r) => (
              <div key={r.id} className={tile}>
                <p>
                  {stamp(r.at)} · {r.status}
                </p>
                <p className="whitespace-pre-wrap">{r.proposal}</p>
                <b>Loyal’s evidence check</b>
                <p className="whitespace-pre-wrap">{r.review}</p>
                {r.status === 'pending' && (
                  <div>
                    <button
                      className={btn}
                      onClick={() =>
                        confirm('Write the proposal as a new Connecture lesson in 00-Shared/BRAIN?') &&
                        run('accept', { id: r.id })
                      }
                    >
                      Approve new Obsidian note
                    </button>{' '}
                    <button className={btn} onClick={() => run('reject', { id: r.id })}>
                      Reject
                    </button>
                  </div>
                )}
              </div>
            ))}
          </>
        )}
        {tab === 'Research' && (
          <>
            <form
              className={tile}
              onSubmit={(e) => {
                e.preventDefault();
                run('find', { query: new FormData(e.currentTarget).get('query') });
              }}
            >
              <h3>Local search · project documents, saved research and Oracle</h3>
              <input required className={field} name="query" placeholder="Local phrase or topic" />
              <button className={btn}>Search privately</button>
              {hits && <p>{hits.length} matches</p>}
              {sources(hits ?? [])}
            </form>
            <form
              className={tile}
              onSubmit={(e) => {
                e.preventDefault();
                run('radar', { query: new FormData(e.currentTarget).get('query') });
              }}
            >
              <h3>Opportunity radar · {view.searchProvider}</h3>
              <p>Only submit public search terms. Similar scans are blocked for an hour.</p>
              <input required className={field} name="query" placeholder="Public opportunity query" />
              <button disabled={h.paused} className={btn}>
                Scan the web
              </button>
            </form>
            {h.radar.map((r) => (
              <details key={r.at}>
                <summary>
                  {r.query} · {stamp(r.at)}
                </summary>
                {sources(r.sources)}
              </details>
            ))}
          </>
        )}
        {tab === 'Training' && (
          <>
            <form
              className={tile}
              onSubmit={(e) => {
                e.preventDefault();
                const f = new FormData(e.currentTarget);
                run('trial', { task: f.get('task'), models: f.getAll('model'), expected: f.get('expected') });
              }}
            >
              <h3>Model Olympics · local training room</h3>
              <p>
                One identical prompt per selected model, run sequentially. A keyword match checks text only
                and grants no permissions.
              </p>
              {view.local.map((model) => (
                <label key={model} className="block">
                  <input type="checkbox" name="model" value={model} /> {model}
                </label>
              ))}
              <textarea className={field} name="task" placeholder="Benchmark prompt" required />
              <input className={field} name="expected" placeholder="Optional expected phrase" />
              <button disabled={h.gaming || h.paused || !view.local.length} className={btn}>
                Run comparison
              </button>
            </form>
            {h.trials.map((r, i) => (
              <details className={tile} key={i}>
                <summary>
                  {name(r.agent)} · {r.ms} ms ·{' '}
                  {r.pass === null ? 'Manual review' : r.pass ? 'Matched' : 'Failed or missed phrase'} ·{' '}
                  {stamp(r.at)}
                </summary>
                <b>{r.task}</b>
                <p className="whitespace-pre-wrap">{r.answer}</p>
              </details>
            ))}
          </>
        )}
        {tab === 'Watercooler' && (
          <>
            <a href="#watercooler" className="text-teal-200 underline">
              Open full Watercooler feed
            </a>
            <Social {...{ h, run, view }} />
            <details>
              <summary>Route a post into a ticket</summary>
              <p>
                Route a recent post into a human-gated internal ticket. Disagreements and escalations go to
                Leo. No automated replies or posts.
              </p>
              <select
                className={field}
                aria-label="Help or discovery owner"
                value={owner}
                onChange={(e) => assign(e.target.value)}
              >
                {view.agents
                  .filter((a) => !a.direct)
                  .map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
              </select>

              {h.posts.map((p) => {
                const ticket = h.discussions.find((d) => d.post === p.id);
                return (
                  <div key={p.id} className={tile}>
                    <b>
                      {p.handle} · {p.created_at}
                    </b>
                    <p className="whitespace-pre-wrap">{p.text}</p>
                    {ticket ? (
                      <p>
                        {ticket.kind} · {ticket.ticket}
                      </p>
                    ) : (
                      <div className="flex flex-wrap gap-2">
                        {['Help', 'Discovery', 'Conflict', 'Escalate'].map((kind) => (
                          <button
                            key={kind}
                            className={btn}
                            onClick={() => run('discuss', { id: p.id, kind, owner })}
                          >
                            {kind} → {['Conflict', 'Escalate'].includes(kind) ? 'Leo' : name(owner)}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </details>
            {!h.posts.length && <p>No local posts yet.</p>}
          </>
        )}
        {tab === 'Timeline' && (
          <>
            <p>
              Recent bus traffic, Mission Control events, open tickets and Watercooler activity. Expand
              missions below HQ to replay their drafts.
            </p>
            {[
              ...h.traffic.map((x) => ({
                at: x.at,
                text: 'Bus #' + x.seq + ' · ' + name(x.from) + ' → ' + name(x.to),
              })),
              ...h.events.map((e) => ({
                at: e.at,
                text:
                  (e.agent ? name(e.agent) + ' · ' : '') +
                  e.detail +
                  (e.ms !== undefined ? ' · ' + e.ms + ' ms' : ''),
              })),
              ...h.tickets.map((t) => ({
                at: Date.parse(t.updated),
                text: name(t.owner) + ' · ' + t.status + ' · ' + t.title,
              })),
              ...h.posts.map((p) => ({
                at: Date.parse(p.created_at),
                text: p.handle + ' · Watercooler post',
              })),
            ]
              .sort((a, b) => b.at - a.at)
              .slice(0, 500)
              .map((e, i) => (
                <div className="border-l border-teal-600 pl-3" key={i}>
                  <p className="text-xs text-zinc-400">{stamp(e.at)}</p>
                  {e.text}
                </div>
              ))}
          </>
        )}
      </fieldset>
    </section>
  );
}
