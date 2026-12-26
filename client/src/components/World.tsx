import { usePage } from './Navigation';
import { readiness } from './FleetChecks';
import { Intelligence, tools } from './Intelligence';
import { useState, useEffect, useRef } from 'react';
import type { Data } from './Headquarters';
import type { View } from './MissionControl';
import type { Flow } from '../../../server/src/services/bridge';
import { stepPrompt } from '../../../server/src/services/step-prompt';
import { reviewTargets } from './approval';
import './world.css';

type Props = {
  proposal?: { title: string; steps: Flow['steps'] };
  view: View;
  h: Data;
  run: (action: string, p: object) => Promise<any>;
  name: (x: string) => string;
  show: (s: string) => void;
  project: string;
  choose: (p: string) => void;
};
const when = (x: number) => new Date(x).toLocaleString();
type Step = Pick<Flow['steps'][number], 'agent' | 'task' | 'needs' | 'condition'>;
const fresh = (agent = ''): Step => ({ agent, task: '', needs: [], condition: 'always' });
const pages = ['World', 'Switchboard', 'Assembly', 'Library', 'Research', 'Lab', 'Bridge', ...tools];
function save(value: unknown) {
  const text = JSON.stringify(value, null, 2);
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = 'connecture-package.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
}
export function World({ proposal, view, h, run, name, show, project, choose }: Props) {
  const started = useRef(false);
  const [starting, setStarting] = useState(false);
  const [light, theme] = useState(false);
  const [page, open] = usePage('World', pages, proposal ? 'Assembly' : 'World'),
    [zoom, size] = useState(100),
    [agent, seat] = useState(''),
    [draft, write] = useState(''),
    [title, label] = useState(''),
    [context, include] = useState<string[]>([]),
    [workflow, setFlow] = useState(proposal?.title ?? ''),
    [steps, edit] = useState<Step[]>(proposal?.steps ?? [fresh()]),
    [flow, pick] = useState(''),
    [query, ask] = useState(''),
    [term, find] = useState(''),
    [left, setLeft] = useState(''),
    [right, setRight] = useState(''),
    [hits, setHits] = useState<{ title: string; text: string }[]>([]),
    [model, embed] = useState(''),
    [manifest, preview] = useState(''),
    [issue, fail] = useState('');
  const [live, signal] = useState<{ busy: string[]; queued: number }>();
  useEffect(() => {
    if (page !== 'World' || typeof window.fetch !== 'function') return;
    const stop = new AbortController();
    async function listen() {
      try {
        const response = await window.fetch('/api/missions/activity', {
          headers: { 'X-Connecture-Control': '1' },
          signal: stop.signal,
        });
        if (!response.ok || !response.body) return;
        const stream = response.body.pipeThrough(new TextDecoderStream()).getReader();
        let buf = '';
        while (!stop.signal.aborted) {
          const x = await stream.read();
          if (x.done) break;
          buf += x.value;
          const rows = buf.split('\n');
          buf = rows.pop()!;
          for (const row of rows) if (row && !stop.signal.aborted) signal(JSON.parse(row));
        }
      } catch {
        /* Fall back to ordinary snapshots. */
      } finally {
        if (!stop.signal.aborted) signal(undefined);
      }
    }
    void listen();
    return () => {
      stop.abort();
      signal(undefined);
    };
  }, [page]);
  const working = (a: View['agents'][number]) => (live ? live.busy.includes(a.id) : a.busy);
  const w = h.world;
  if (!w) return <p>Update the server to load World.</p>;
  const act = (op: string, p: object = {}) => run('studio', { bridge: true, op, ...p });
  const sessions = (h.desk?.sessions ?? []).filter((x) => x.project === project);
  const selected = context.map((id) => sessions.find((s) => s.id === id)).filter((s) => !!s);
  const message = [...selected.map((x) => x.title + '\n' + x.text), draft].filter(Boolean).join('\n\n');
  const options = (
    <>
      <option value="">Choose a seat</option>
      {view.agents.map((a) => (
        <option key={a.id} value={a.id}>
          {a.name} · {a.id}
        </option>
      ))}
    </>
  );
  const panels = new Map<string, View['agents']>();
  for (const a of view.agents) {
    const room =
      h.org.find((x) => x.seat === a.id)?.department ||
      (a.id.startsWith('local:') ? 'Local lab' : a.direct ? 'Providers' : 'Shared desks');
    if (!panels.has(room)) panels.set(room, []);
    panels.get(room)!.push(a);
  }
  function switchProject(value: string) {
    if (value !== project) {
      if (
        (draft || context.length || steps.some((x) => x.task)) &&
        !confirm('Change project and clear draft, selected excerpts and workflow editor?')
      )
        return false;
      choose(value);
      write('');
      label('');
      include([]);
      edit([fresh()]);
      setFlow('');
      pick('');
      setLeft('');
      setRight('');
      setHits([]);
      ask('');
      preview('');
    }
    return true;
  }
  const f = w.flows.find((x) => x.project === project && x.id === flow);
  const ready = (i: number) => {
    const n = f?.steps[i];
    return !!(
      n &&
      f &&
      !n.answer &&
      !n.running &&
      n.needs.every((k) => f.steps[k].answer) &&
      (n.condition !== 'approved' || n.approved)
    );
  };
  const nextIndex = (plan: Flow) => plan.stages.flat().find(i=>{
    const node=plan.steps[i];
    return !node.answer && !node.running && node.needs.every(j=>plan.steps[j].answer);
  });
  const next=f && nextIndex(f);
  async function go(plan?: Flow) {
    if(started.current)return;
    started.current=true;setStarting(true);
    try {
      if(!plan){
        const saved=await act('flow',{title:workflow,project,steps});
        if(!saved?.id)return;
        pick(saved.id);
        plan=saved.flow;
      }
      if(!plan)return;
      const index=nextIndex(plan);
      if(index===undefined)return;
      const n=plan.steps[index];
      const prompt=stepPrompt(plan,n);
      const sign=n.condition==='approved'&&!n.approved;
      if(sign&&!confirm('Sign off on step '+(index+1)+' for '+name(n.agent)+'?\n\n'+prompt))return;
      if(n.needs.length && !n.agent.startsWith('local:') &&
         !confirm('Share prior work with '+name(n.agent)+'?\n\n'+prompt))return;
      if(sign && !(await act('approveStep',{id:plan.id,index})))return;
      await act('execute',{id:plan.id,indexes:[index],preview:[{agent:n.agent,prompt}]});
    } finally {started.current=false;setStarting(false)}
  }
  function execute(indexes: number[]) {
    if (!f) return;
    const batch = indexes.map((i) => ({ agent: f.steps[i].agent, prompt: stepPrompt(f, f.steps[i]) }));
    if (
      reviewTargets(
        batch.map((x) => x.agent),
        batch.map((x) => name(x.agent) + '\n' + x.prompt).join('\n\n'),
        'Each agent receives its listed prompt. Parallel requests may finish independently.',
      )
    ) {
      void act('execute', { id: f.id, indexes, preview: batch });
    }
  }
  function update(i: number, p: Partial<Step>) {
    edit(steps.map((s, j) => (i === j ? { ...s, ...p } : s)));
  }
  function useTemplate(raw: string) {
    try {
      const x = JSON.parse(raw);
      if (
        x?.format !== 'connecture.workflow.v1' ||
        typeof x.title !== 'string' ||
        !Array.isArray(x.steps) ||
        x.steps.length < 1 ||
        x.steps.length > 12 ||
        !x.steps.every(
          (n: Step, i: number) =>
            typeof n.task === 'string' &&
            n.task.length <= 700 &&
            typeof n.agent === 'string' &&
            Array.isArray(n.needs) &&
            n.needs.every((k) => Number.isInteger(k) && k >= 0 && k < i),
        )
      )
        throw Error();
      setFlow(x.title);
      edit(
        x.steps.map((n: Step) => ({ task: n.task, agent: n.agent, needs: n.needs, condition: 'approved' })),
      );
      fail('');
    } catch {
      fail('Use a workflow package with up to twelve steps and only earlier dependencies.');
    }
  }
  const items = [
    ...sessions.map((x) => ({ id: x.id, title: x.title, text: x.text })),
    ...w.flows
      .filter((x) => x.project === project)
      .flatMap((x) =>
        x.steps
          .filter((n) => n.answer)
          .map((n, i) => ({ id: x.id + i, title: x.title + ' · ' + name(n.agent), text: n.answer! })),
      ),
    ...(h.bench?.receipts ?? [])
      .filter((r) => (h.missions.find((m) => m.id === r.mission)?.project ?? '') === project)
      .map((r) => ({ id: r.id, title: r.kind + ' · ' + name(r.agent), text: r.body })),
  ];
  const latest = w.checks[0];
  return (
    <section className={light ? 'cq-world cq-day' : 'cq-world'}>
      <header>
        <div>
          <small>CONNECTURE / {view.online ? 'BUS ONLINE' : 'BUS UNAVAILABLE'}</small>
          <h2>{page}</h2>
        </div>
        <select value={project} aria-label="World project" onChange={(e) => switchProject(e.target.value)}>
          <option value="">Unassigned</option>
          {h.projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.title}
            </option>
          ))}
        </select>
      </header>
      <nav>
        {pages.map((x) => (
          <button key={x} aria-pressed={page === x} onClick={() => open(x)}>
            {x}
          </button>
        ))}
      </nav>
      {tools.includes(page) && (
        <Intelligence
          key={project}
          {...{ h, view, run, name, page, project, items, save }}
          send={(s) => {
            if (draft && !confirm('Replace the current draft?')) return;
            write(s);
            include([]);
            open('Switchboard');
          }}
          assembly={(id) => {
            pick(id ?? '');
            open('Assembly');
          }}
        />
      )}
      {page === 'World' && (
        <>
          <div className="cq-place">
            <header>
              <div>
                <h3>LightBringer headquarters</h3>
                <button onClick={() => theme(!light)}>{light ? 'Night' : 'Day'} lighting</button>
                <p>
                  {view.agents.length} seats · {view.agents.filter(working).length} working ·{' '}
                  {live?.queued ?? h.queued ?? 0} queued · {live ? 'Live' : 'Snapshot'} · {h.traffic.length}{' '}
                  archived frames
                </p>
              </div>
              <label>
                Zoom {zoom}%{' '}
                <input
                  type="range"
                  min={70}
                  max={160}
                  step={10}
                  value={zoom}
                  onChange={(e) => size(+e.target.value)}
                />
              </label>
            </header>
            <div className="cq-campus">
              <div style={{ zoom: zoom / 100 }}>
                <nav>
                  <button onClick={() => show('#watercooler')}>Watercooler · {h.posts.length} recent</button>
                  <button onClick={() => show('Map')}>Bus traffic</button>
                  <button onClick={() => open('Library')}>Oracle Library</button>
                  <button onClick={() => show('Command')}>Mission Command</button>
                </nav>
                <div className="cq-rooms">
                  {[...panels].map(([dept, agents]) => (
                    <article key={dept}>
                      <small>{dept}</small>
                      <div className="cq-desks">
                        {agents.map((a) => {
                          const status = readiness({ ...a, busy: working(a) }, view.online);
                          return (
                            <button
                              key={a.id}
                              title={a.role?.owns ?? a.id}
                              data-state={status}
                              onClick={() => {
                                seat(a.id);
                                open('Switchboard');
                              }}
                            >
                              <span>{a.name.slice(0, 2).toUpperCase()}</span>
                              <b>{a.name}</b>
                              <small>{status}</small>
                            </button>
                          );
                        })}
                      </div>
                    </article>
                  ))}
                </div>
                <details>
                  <summary>Recent bus activity</summary>
                  {h.traffic
                    .slice()
                    .sort((a, b) => b.at - a.at)
                    .slice(0, 12)
                    .map((m) => (
                      <p key={m.seq}>
                        {when(m.at)} · {name(m.from)} → {name(m.to)}
                      </p>
                    ))}
                </details>
                <h3>Project spaces</h3>
                <nav>
                  {h.projects.map((p) => (
                    <button
                      key={p.id}
                      onClick={() => {
                        if (switchProject(p.id)) open('Assembly');
                      }}
                    >
                      {p.title} ·{' '}
                      {h.missions.filter((m) => m.project === p.id && m.state === 'running').length} running
                    </button>
                  ))}
                  <button onClick={() => show('Projects')}>Manage projects</button>
                </nav>
              </div>
            </div>
          </div>
          <article>
            <h3>Active assignments</h3>
            {view.missions
              .filter((m) => m.state === 'running')
              .map((m) => (
                <button key={m.id} onClick={() => show('Workbench')}>
                  {name(m.agents[m.outputs.length] ?? '')} · {m.goal} · {m.outputs.length}/{m.agents.length}
                </button>
              ))}
          </article>
        </>
      )}
      {page === 'Switchboard' && (
        <>
          <article>
            <h3>Continue or fork</h3>
            <p>
              Check only the excerpts to share. Select another seat to request a second opinion. Responses
              stay in this project.
            </p>
            <div className="cq-scroll">
              {sessions.map((x) => (
                <details key={x.id}>
                  <summary>
                    {x.agent ? name(x.agent) : 'You'} · {x.title} · {when(x.at)}
                  </summary>
                  <pre>{x.text}</pre>
                  <label>
                    <input
                      type="checkbox"
                      checked={context.includes(x.id)}
                      onChange={() =>
                        include(
                          context.includes(x.id) ? context.filter((k) => k !== x.id) : [...context, x.id],
                        )
                      }
                    />{' '}
                    Include in next turn
                  </label>
                </details>
              ))}
            </div>
            <select value={agent} aria-label="Recipient" onChange={(e) => seat(e.target.value)}>
              {options}
            </select>
            <input
              value={title}
              placeholder="Thread title"
              maxLength={100}
              onChange={(e) => label(e.target.value)}
            />
            <textarea
              rows={5}
              value={draft}
              onChange={(e) => write(e.target.value)}
              placeholder="What do you want this agent to do?"
            />
            <details>
              <summary>Review context · {message.length} characters</summary>
              <pre>{message}</pre>
            </details>
            <nav>
              <button
                disabled={!agent || !title || !draft.trim()}
                onClick={async () => {
                  if (
                    await run('studio', {
                      desk: true,
                      op: 'continue',
                      project,
                      title,
                      text: message,
                      id: context.at(-1),
                      team: [agent],
                    })
                  ) {
                    write('');
                    include([]);
                  }
                }}
              >
                Ask {name(agent) || 'selected seat'}
              </button>
              <button
                disabled={!title || !message}
                onClick={() =>
                  run('studio', {
                    desk: true,
                    op: 'saveSession',
                    project,
                    title,
                    text: message,
                    id: context.at(-1),
                  })
                }
              >
                Save local branch
              </button>
              <button
                disabled={!message || message.length > 11000}
                onClick={async () => {
                  const r = await run('studio', { desk: true, op: 'summarize', text: message });
                  if (r && confirm('Replace the draft with this summary?\n' + r.text)) {
                    write(r.text);
                    include([]);
                  }
                }}
              >
                Condense locally
              </button>
              <button
                disabled={!message}
                onClick={() => {
                  pick('');
                  setFlow(title);
                  edit([{ ...fresh(agent), task: message.slice(0, 700) }]);
                  open('Assembly');
                }}
              >
                Start workflow draft · first 700 characters
              </button>
            </nav>
          </article>
        </>
      )}
      {page === 'Assembly' && (
        <>
          <select value={flow} aria-label="Saved plan" onChange={(e) => pick(e.target.value)}>
            <option value="">Choose a saved plan</option>
            {w.flows
              .filter((x) => x.project === project)
              .map((x) => (
                <option key={x.id} value={x.id}>
                  {x.title} · {when(x.at)}
                </option>
              ))}
          </select>
          {f && <div className="dc-next">
            <div><strong>{f.title}</strong>
            <p>{f.steps.filter(s=>s.answer).length} of {f.steps.length} complete</p>
            {next!==undefined && <p>Step {next+1} · {name(f.steps[next].agent)} · {f.steps[next].task}</p>}
            </div>
            {next!==undefined && <button className="dc-go" disabled={h.paused||starting||f.steps.some(s=>s.running)} onClick={()=>go(f)}>
              {starting?'Working…':f.steps[next].error?'Go · Retry step '+(next+1):'Go · Run step '+(next+1)}
            </button>}
          </div>}
          <details key={flow} open={!flow}>
          <summary>{flow?'Create a separate workflow':'Build an assignment'}</summary>
          <article>
            <h3>Build an assignment</h3>
            <p>
              {steps.filter((s) => s.agent.startsWith('local:')).length} local ·{' '}
              {steps.filter((s) => s.agent && !s.agent.startsWith('local:')).length} remote steps ·{' '}
              {view.remaining===null?'Unlimited remote calls':view.remaining+' remote calls left'}
            </p>
            <p>Go saves the plan and runs the first available step after any required approvals. Review each result before continuing.</p>
            <button className="dc-go" disabled={starting||h.paused||!workflow.trim()||steps.some(s=>!s.agent||!s.task.trim())} onClick={()=>go()}>
              {starting?'Working…':'Go · Save and start'}
            </button>
            {(!workflow.trim()||steps.some(s=>!s.agent||!s.task.trim()))&&<p>Enter a title, choose a seat and fill in each instruction to start.</p>}
            <input
              placeholder="Shared goal"
              value={workflow}
              maxLength={200}
              onChange={(e) => setFlow(e.target.value)}
            />
            {steps.map((s, i) => (
              <article key={i}>
                <small>STEP {i + 1}</small>
                <select value={s.agent} onChange={(e) => update(i, { agent: e.target.value })}>
                  {options}
                </select>
                <textarea
                  placeholder="Instructions"
                  value={s.task}
                  maxLength={700}
                  onChange={(e) => update(i, { task: e.target.value })}
                />
                <nav>
                  {steps.slice(0, i).map((_, j) => (
                    <button
                      key={j}
                      aria-pressed={s.needs.includes(j)}
                      onClick={() =>
                        update(i, {
                          needs: s.needs.includes(j) ? s.needs.filter((k) => k !== j) : [...s.needs, j],
                        })
                      }
                    >
                      Needs {j + 1}
                    </button>
                  ))}
                </nav>
                <label>
                  <input
                    type="checkbox"
                    checked={s.condition === 'approved'}
                    onChange={(e) => update(i, { condition: e.target.checked ? 'approved' : 'always' })}
                  />{' '}
                  Require a separate sign-off
                </label>
              </article>
            ))}
            <nav>
              <button disabled={steps.length >= 12} onClick={() => edit([...steps, fresh()])}>
                Add parallel step
              </button>
              <button
                disabled={steps.length >= 12}
                onClick={() => edit([...steps, { ...fresh(), needs: [steps.length - 1] }])}
              >
                Add dependent step
              </button>
              <button disabled={steps.length < 2} onClick={() => edit(steps.slice(0, -1))}>
                Remove last
              </button>
              <button
                onClick={async () => {
                  const saved = await act('flow', { title: workflow, project, steps });
                  if (saved?.id) pick(saved.id);
                }}
              >
                Save plan without running
              </button>
              <button onClick={() => save({ format: 'connecture.workflow.v1', title: workflow, steps })}>
                Export template
              </button>
            </nav>
            <details>
              <summary>Import declarative workflow</summary>
              <textarea
                value={manifest}
                onChange={(e) => preview(e.target.value)}
                placeholder="Paste template JSON"
              />
              <button onClick={() => useTemplate(manifest)}>Load for review</button>
              {issue}
            </details>
          </article>
          </details>
          {f && (
            <>
              <nav>
                {f.stages.map((stage, i) => (
                  <span key={i}>
                    {i ? ' → ' : ''}[{stage.map((j) => j + 1).join(' + ')}]
                  </span>
                ))}
              </nav>
              {f.stages.map((stage, i) => {
                const batch = stage.filter(ready);
                return (
                  <article key={i}>
                    <h3>Stage {i + 1}</h3>
                    {stage.map((index) => {
                      const n = f.steps[index];
                      return (
                        <article key={index}>
                          <b>
                            {index + 1} · {name(n.agent)} ·{' '}
                            {n.answer
                              ? 'Complete'
                              : n.running
                                ? 'Working'
                                : n.error
                                  ? 'Interrupted'
                                  : ready(index)
                                    ? 'Ready'
                                    : 'Waiting'}
                          </b>
                          <p>{n.task}</p>
                          <p>{n.error}</p>
                          {n.answer ? (
                            <>
                              <pre>{n.answer}</pre>
                              <button
                                onClick={() => {
                                  write(n.answer!);
                                  label(f.title.slice(0, 100));
                                  include([]);
                                  open('Switchboard');
                                }}
                              >
                                Continue from result
                              </button>
                            </>
                          ) : (
                            <>
                              <details>
                                <summary>Inspect step prompt</summary>
                                <pre>{stepPrompt(f, n)}</pre>
                              </details>
                              <select
                                value={n.agent}
                                disabled={n.running}
                                onChange={(e) => act('replace', { id: f.id, index, agent: e.target.value })}
                              >
                                {options}
                              </select>
                              {n.condition === 'approved' && !n.approved && (
                                <button
                                  disabled={!n.needs.every((j) => f.steps[j].answer)}
                                  onClick={() => act('approveStep', { id: f.id, index })}
                                >
                                  Sign off
                                </button>
                              )}
                              <button disabled={!ready(index)} onClick={() => execute([index])}>
                                {n.error ? 'Review and retry' : 'Run step'}
                              </button>
                            </>
                          )}
                        </article>
                      );
                    })}
                    {batch.length > 1 && batch.length <= 5 && (
                      <button onClick={() => execute(batch)}>
                        Review and run {batch.length} ready seats in parallel
                      </button>
                    )}
                  </article>
                );
              })}
            </>
          )}
        </>
      )}
      {page === 'Library' && (
        <>
          <article>
            <h3>Local retrieval</h3>
            <input
              value={term}
              placeholder="Search memory, Oracle and project records"
              onChange={(e) => find(e.target.value)}
            />
            <select value={model} onChange={(e) => embed(e.target.value)}>
              <option value="">Keyword</option>
              <option>bge-m3:latest</option>
              <option>nomic-embed-text:latest</option>
            </select>
            <button
              onClick={async () => setHits((await run('studio', { op: 'search', query: term, model })) ?? [])}
            >
              Search across projects
            </button>
            <button onClick={() => run('studio', { op: 'clearIndex' })}>Clear cached vectors</button>
            {hits.map((x, i) => (
              <details key={i}>
                <summary>{x.title}</summary>
                <pre>{x.text}</pre>
                <button
                  onClick={() => {
                    write(x.title + '\n' + x.text);
                    include([]);
                    open('Switchboard');
                  }}
                >
                  Draft from source
                </button>
              </details>
            ))}
          </article>
          <article>
            <h3>Compare saved outputs</h3>
            <div className="cq-rooms">
              {[left, right].map((x, i) => (
                <div key={i}>
                  <select value={x} onChange={(e) => (i ? setRight : setLeft)(e.target.value)}>
                    <option value="">Select output</option>
                    {items.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.title}
                      </option>
                    ))}
                  </select>
                  <pre>{items.find((r) => r.id === x)?.text}</pre>
                </div>
              ))}
            </div>
            <button onClick={() => save(items)}>Export project outputs</button>
          </article>
        </>
      )}
      {page === 'Research' && (
        <>
          <article>
            <h3>Search via local SearXNG · shared across projects</h3>
            <p>
              External search engines receive the queries. Enter up to three public phrases, one per line.
            </p>
            <textarea value={query} onChange={(e) => ask(e.target.value)} />
            <button disabled={h.studio.offline || !query} onClick={() => act('search', { queries: query })}>
              Search and deduplicate
            </button>
          </article>
          {w.research.map((r) => (
            <article key={r.id}>
              <h3>{r.queries.join(' · ')}</h3>
              <p>
                {when(r.at)} · {r.failed} failed queries
              </p>
              {r.sources.map((s, i) => (
                <details key={i}>
                  <summary>
                    [{i + 1}] {s.title}
                  </summary>
                  {s.excerpt}{' '}
                  <a href={s.url} target="_blank" rel="noreferrer">
                    Source
                  </a>
                </details>
              ))}
              {r.report ? (
                <pre>{r.report}</pre>
              ) : (
                <button onClick={() => act('synthesize', { id: r.id })}>Compare sources with Loyal</button>
              )}
              <button onClick={() => save(r)}>Export report</button>
            </article>
          ))}
        </>
      )}
      {page === 'Lab' && (
        <>
          <p>
            Specialist revisions change instructions only. Existing workflows retain their saved instructions.
          </p>
          <button onClick={() => show('Desk')}>Create specialists in Desk</button>
          {h.desk?.profiles.map((p) => (
            <article key={p.id}>
              <h3>
                {p.title} · {name(p.agent)}
              </h3>
              <form
                key={p.brief}
                onSubmit={(e) => {
                  e.preventDefault();
                  act('revise', { id: p.id, brief: new FormData(e.currentTarget).get('brief') });
                }}
              >
                <textarea name="brief" defaultValue={p.brief} maxLength={300} />
                <button>Save revision</button>
              </form>
              {w.versions
                .filter((x) => x.profile === p.id)
                .map((v) => (
                  <details key={v.id}>
                    <summary>{when(v.at)}</summary>
                    <pre>{v.brief}</pre>
                    <button onClick={() => act('revise', { id: p.id, brief: v.brief })}>
                      Restore version
                    </button>
                  </details>
                ))}
            </article>
          ))}
        </>
      )}
      {page === 'Bridge' && (
        <>
          <article>
            <h3>LightBringer · local diagnostics</h3>
            <p>
              Sampling checks ports and services. The optional challenge test also sends one local prompt to
              Loyal.
            </p>
            <button onClick={() => act('check')}>Sample services</button>
            <button onClick={() => act('check', { probe: true })}>Test Loyal reply locally</button>
            {latest?.probe && (
              <p>
                Loyal reply · {latest.probe.ready ? 'Challenge verified' : 'Challenge failed or blocked'} in{' '}
                {latest.probe.ms} ms
              </p>
            )}
            {latest && (
              <>
                <p>
                  {when(latest.at)} · {latest.active} active · {latest.pending} pending reviews
                </p>
                <p>
                  Oracle {latest.oracle ? 'found' : 'missing'} · Loyal{' '}
                  {latest.loyal ? 'healthy' : 'unavailable'} · Search{' '}
                  {latest.search ? 'available' : 'unavailable'}
                </p>
                <p>
                  {latest.gpu.join(' · ')} {latest.pressure}
                </p>
                {latest.native ? (
                  <>
                    <p>
                      Rust Core · {latest.native.revision} · WSL memory {latest.native.ram ?? 'unknown'}%
                    </p>
                    <p>
                      Listening locally ·{' '}
                      {['api', 'client', 'gate', 'search']
                        .filter((x) => latest.native?.[x as 'api' | 'client' | 'gate' | 'search'])
                        .join(', ')}
                    </p>
                  </>
                ) : (
                  <p>Rust Core not built. Basic checks available.</p>
                )}
                <button onClick={() => save(latest)}>Export local receipt</button>
              </>
            )}
          </article>
          {w.checks.slice(1).map((r) => (
            <details key={r.at}>
              <summary>{when(r.at)}</summary>
              <pre>{JSON.stringify(r, null, 2)}</pre>
            </details>
          ))}
        </>
      )}
    </section>
  );
}
