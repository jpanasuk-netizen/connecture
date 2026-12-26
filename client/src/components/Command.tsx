import { usePage, HomeLink } from './Navigation';
import { useState, useEffect, useRef } from 'react';
import { debatePrompt, drillPrompt } from '../../../server/src/services/command-prompts';
import type { Data } from './Headquarters';
import type { View } from './MissionControl';
import { reviewTargets } from './approval';
import './command.css';
type Props = {
  busy?: boolean;
  error?: string;
  view: View;
  h: Data;
  name: (s: string) => string;
  show: (s: string) => void;
  run: (s: string, p?: object) => Promise<any>;
};
const stamp = (n: number) => new Date(n).toLocaleString();
const tabs = ['Live', 'Discussion', 'Academy', 'Evidence', 'Replay', 'Approvals'];
export function Command({ h, view, name, run, show, busy, error }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [page, go] = usePage('Command', tabs, 'Live'),
    [seat, pick] = useState(''),
    [team, select] = useState<string[]>([]),
    [goal, write] = useState(''),
    [criteria, setCriteria] = useState(''),
    [task, assign] = useState(''),
    [rubric, define] = useState(''),
    [id, choose] = useState(''),
    [q, filter] = useState(''),
    [other, compare] = useState(''),
    [track, record] = useState<number[][]>([]),
    [monitor, toggle] = useState(false);
  useEffect(() => {
    if (!monitor) return;
    let done = false;
    let timer: number;
    async function sample() {
      try {
        const r = await fetch('/api/missions/host', {
          headers: { 'X-Connecture-Control': '1' },
          signal: AbortSignal.timeout(8000),
        });
        if (!r.ok) throw Error();
        const v = await r.json();
        const [used, total, load] = v.devices[0].split(',').slice(-3).map(Number);
        if (![used, total, load].every(Number.isFinite) || total <= 0) throw Error();
        if (!done) record((x) => [...x.slice(-59), [used, total, load]]);
      } catch {
        if (!done) {
          record([]);
          toggle(false);
        }
        return;
      }
      if (!done) timer = window.setTimeout(sample, 10000);
    }
    void sample();
    return () => {
      done = true;
      clearTimeout(timer);
    };
  }, [monitor]);
  const c = h.command;
  if (!c) return <p>Update Connecture API to open Command.</p>;
  const call = (op: string, v: object = {}) => run('studio', { command: true, op, ...v });
  const send = (op: string, agent: string, confirm: string, v: object) => {
    if (reviewTargets([agent], confirm, 'One advisory reply.')) return call(op, { ...v, agent, confirm });
  };
  const options = (
    <>
      <option value="">Choose agent</option>
      {view.agents.map((a) => (
        <option key={a.id} value={a.id}>
          {a.name} · {a.id}
        </option>
      ))}
    </>
  );
  const ledger = h.ledger ?? [],
    active = ledger.filter((x) => x.status === 'running'),
    recent = view.agents.filter((a) => !a.error && a.success && Date.now() - a.success < 300000);
  const pending = view.missions.filter((m) => m.state === 'review'),
    lessons = h.reviews.filter((x) => x.status === 'pending');
  const mission = view.missions.find((m) => m.id === id);
  const choices = (
    <>
      <option value="">Choose mission</option>
      {view.missions.map((x) => (
        <option key={x.id} value={x.id}>
          {x.goal}
        </option>
      ))}
    </>
  );
  const who = view.agents.find((a) => a.id === seat);
  const gpu = track.at(-1);
  const profiles = ['Gaming', 'Balanced', 'Research', 'Overnight'];
  const screen = (
    <button
      onClick={() =>
        document.fullscreenElement ? document.exitFullscreen() : ref.current?.requestFullscreen?.()
      }
    >
      Full screen
    </button>
  );
  const timeline = [
    ...h.events.map((x) => ({ at: x.at, text: [x.agent, x.detail].join(' ') })),
    ...ledger.map((x) => ({
      at: x.at,
      text: [
        x.agent,
        x.task,
        x.status,
        x.tokens === undefined ? '' : x.tokens + ' tokens',
        x.cost === undefined ? '' : '$' + x.cost,
      ].join(' '),
    })),
    ...(h.bench?.receipts ?? []).map((x) => ({
      at: x.at,
      text: x.agent + ' · ' + x.kind + ' · ' + x.output,
    })),
    ...c.replay.map((x) => ({ at: x.at, text: x.action + ' · ' + x.id })),
  ].sort((a, b) => b.at - a.at);
  return (
    <div className="cmd-center" ref={ref}>
      <header>
        <div>
          <small>LIGHTBRINGER / {view.online ? 'BUS ONLINE' : 'BUS UNAVAILABLE'}</small>
          <h2>Mission Command</h2>
        </div>
        <div className="mc-full-home"><HomeLink/></div>
        {screen}
        <button className="panic" onClick={() => run(h.paused ? 'resume' : 'pause')}>
          {h.paused ? 'Resume' : 'Pause all missions'}
        </button>
      </header>
      {error && <p role="alert">{error}</p>}
      <fieldset disabled={busy} className="cmd-body">
        <nav>
          {tabs.map((t) => (
            <button key={t} aria-pressed={page === t} onClick={() => go(t)}>
              {t}
            </button>
          ))}
        </nav>
        {page === 'Live' && (
          <>
            <div className="cmd-stats">
              {[
                [recent.length + ' / ' + view.agents.length, 'Replied in 5 min', 'Live'],
                [active.length, 'Active calls', 'Replay'],
                [pending.length + lessons.length, 'Awaiting you', 'Approvals'],
                [h.queued, 'Local queue', 'Operations'],
              ].map(([n, t, to]) => (
                <button key={t} onClick={() => (to === 'Operations' ? show('Operations') : go(String(to)))}>
                  <strong>{n}</strong>
                  {t}
                </button>
              ))}
            </div>
            <div className="cmd-grid">
              <article>
                <small>FLEET · SELECT A SEAT</small>
                <div className="cmd-seats">
                  {view.agents.map((a) => (
                    <button key={a.id} onClick={() => pick(a.id)} aria-pressed={seat === a.id}>
                      <i
                        className={
                          a.busy ? 'working' : a.error ? 'failed' : recent.includes(a) ? 'online' : ''
                        }
                      />
                      {a.name}
                    </button>
                  ))}
                </div>
                {who ? (
                  <>
                    <h3>{who.name}</h3>
                    <p>
                      {who.role?.owns ?? 'No role recorded'} · {who.role?.never}
                    </p>
                    <p>
                      {who.error ?? who.lastTask} · {who.tokens ?? 0} reported tokens
                    </p>
                    {who.tickets?.map((x, i) => (
                      <p key={i}>
                        {x.status} · {x.title}
                      </p>
                    ))}
                    {ledger
                      .filter((x) => x.agent === seat)
                      .slice(0, 6)
                      .map((x, i) => (
                        <p key={i}>
                          {stamp(x.at)} · {x.status} · {x.task}
                        </p>
                      ))}
                    <button onClick={() => go('Academy')}>Practice with this seat</button>
                  </>
                ) : (
                  <p>
                    Green means a recent reply, amber means working, red means an error and gray means
                    unverified.
                  </p>
                )}
              </article>
              <article>
                <small>LOCAL ENGINE · {h.profile ?? 'DEFAULT'}</small>
                <h3>
                  {gpu ? gpu[2] + '% GPU · ' + gpu[0] + ' / ' + gpu[1] + ' MiB' : 'GPU monitoring idle'}
                </h3>
                {gpu && (
                  <svg viewBox="0 0 300 100" width="100%">
                    {[0, 1].map((i) => (
                      <polyline
                        key={i}
                        stroke={i ? '#edc671' : '#5eead4'}
                        fill="none"
                        strokeWidth="2"
                        points={track
                          .map((x, j) => j * 5 + ',' + (100 - (i ? (100 * x[0]) / x[1] : x[2])))
                          .join(' ')}
                      />
                    ))}
                  </svg>
                )}
                <button onClick={() => toggle(!monitor)}>
                  {monitor ? 'Stop sampling' : 'Sample GPU every 10 seconds'}
                </button>
                <p>Cyan · GPU load. Gold · memory. Samples require LightBringer telemetry.</p>
                <nav>
                  {profiles.map((profile) => (
                    <button
                      key={profile}
                      aria-pressed={profile === h.profile}
                      onClick={() => run('profile', { profile })}
                    >
                      {profile}
                    </button>
                  ))}
                </nav>
                <p>
                  Gaming holds local inference. Balanced checks contention. Research skips that check.
                  Overnight blocks remote model calls. No profile starts new work.
                </p>
                <button onClick={() => show('#watercooler')}>Watercooler</button>
                <button onClick={() => show('Map')}>Traffic map</button>
              </article>
            </div>
            {active.map((x) => (
              <article key={x.agent}>
                {name(x.agent)} · {x.task} · {Math.floor((Date.now() - x.at) / 1000)}s{' '}
                {Date.now() - x.at > 120000 ? '· Check for stall' : ''}
              </article>
            ))}
            <h3>Running missions</h3>
            {view.missions
              .filter((m) => m.state === 'running')
              .map((m) => (
                <article key={m.id}>
                  {m.goal} · {name(m.agents[m.outputs.length] ?? '')} · {m.outputs.length}/{m.agents.length}{' '}
                  steps
                  <progress max={m.agents.length} value={m.outputs.length} />
                  <button onClick={() => call('stop', { id: m.id })}>Cancel remaining steps</button>
                </article>
              ))}
          </>
        )}
        {page === 'Discussion' && (
          <>
            <article>
              <h3>Structured war room</h3>
              <textarea
                placeholder="Decision to make"
                value={goal}
                maxLength={900}
                onChange={(e) => write(e.target.value)}
              />
              <textarea
                placeholder="Acceptance criteria and required evidence"
                maxLength={500}
                value={criteria}
                onChange={(e) => setCriteria(e.target.value)}
              />
              <div className="cmd-seats">
                {view.agents.map((a) => (
                  <button
                    key={a.id}
                    aria-pressed={team.includes(a.id)}
                    onClick={() =>
                      select(team.includes(a.id) ? team.filter((x) => x !== a.id) : [...team, a.id])
                    }
                  >
                    {a.name}
                  </button>
                ))}
              </div>
              <button
                disabled={team.length < 2 || team.length > 5 || !goal || !criteria}
                onClick={() => call('debate', { team, goal, criteria })}
              >
                Create with 2–5 seats · no calls
              </button>
              <p>
                One request per click. Three turns per participant. The last three excerpts are shared for
                critique.
              </p>
            </article>
            {c.debates.map((d) => (
              <article key={d.id}>
                <h3>{d.goal}</h3>
                <p>{d.criteria}</p>
                {d.turns.map((t, i) => (
                  <details key={i}>
                    <summary>
                      {name(t.from)} · {stamp(t.at)}
                    </summary>
                    <pre>{t.text}</pre>
                  </details>
                ))}
                {d.final ? (
                  <pre>{d.final}</pre>
                ) : (
                  <>
                    <details>
                      <summary>Inspect next prompt</summary>
                      <pre>{debatePrompt(d)}</pre>
                    </details>
                    {d.team.map((a) => (
                      <button
                        disabled={d.turns.filter((t) => t.from === a).length >= 3}
                        key={a}
                        onClick={() => send('turn', a, debatePrompt(d), { id: d.id })}
                      >
                        Ask {name(a)}
                      </button>
                    ))}
                    <button disabled={d.turns.length < 2} onClick={() => call('conclude', { id: d.id })}>
                      Loyal · consolidate for review
                    </button>
                  </>
                )}
              </article>
            ))}
          </>
        )}
        {page === 'Academy' && (
          <>
            <article>
              <h3>Training Academy</h3>
              <select value={seat} onChange={(e) => pick(e.target.value)}>
                {options}
              </select>
              <textarea
                placeholder="Reusable exercise"
                value={task}
                maxLength={1000}
                onChange={(e) => assign(e.target.value)}
              />
              <textarea
                placeholder="How will you score it?"
                value={rubric}
                maxLength={500}
                onChange={(e) => define(e.target.value)}
              />
              <button
                disabled={!seat || !task || !rubric}
                onClick={() => send('drill', seat, drillPrompt(task, rubric), { task, rubric })}
              >
                Run one exercise
              </button>
              <button onClick={() => pick('')}>Show all history</button>
              <h3>Recorded results · best mean score first</h3>
              {view.agents
                .map((a) => {
                  const grades = c.drills.filter((x) => x.agent === a.id && x.grade !== undefined);
                  return {
                    a,
                    n: grades.length,
                    avg: grades.reduce((sum, x) => sum + (x.grade ?? 0), 0) / grades.length,
                  };
                })
                .filter((x) => x.n > 0)
                .sort((a, b) => b.avg - a.avg)
                .map((x) => (
                  <button key={x.a.id} onClick={() => pick(x.a.id)}>
                    {x.a.name} · {x.avg.toFixed(1)}/100 · {x.n} scored
                  </button>
                ))}
            </article>
            {c.drills
              .filter((x) => !seat || x.agent === seat)
              .map((x) => (
                <article key={x.id}>
                  <h3>
                    {name(x.agent)} · {x.grade ?? 'Unscored'}
                  </h3>
                  <p>{x.task}</p>
                  <p>{x.rubric}</p>
                  <pre>{x.answer}</pre>
                  <button
                    onClick={() => {
                      assign(x.task);
                      define(x.rubric);
                      pick(x.agent);
                    }}
                  >
                    Reuse
                  </button>
                  {x.grade === undefined ? (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        const f = new FormData(e.currentTarget);
                        call('grade', {
                          id: x.id,
                          grade: Number(f.get('grade')),
                          correction: f.get('correction'),
                        });
                      }}
                    >
                      <input
                        required
                        name="grade"
                        type="number"
                        min="0"
                        max="100"
                        placeholder="Score 0–100"
                      />
                      <input
                        required
                        name="correction"
                        maxLength={300}
                        placeholder="Correction or instruction to keep"
                      />
                      <button>Record review</button>
                    </form>
                  ) : (
                    <>
                      <p>{x.correction}</p>
                      <button
                        onClick={() =>
                          run('studio', {
                            desk: true,
                            op: 'profile',
                            title: 'Academy · ' + name(x.agent),
                            team: [x.agent],
                            text: x.correction,
                          })
                        }
                      >
                        Save as specialist instructions
                      </button>
                    </>
                  )}
                </article>
              ))}
          </>
        )}
        {page === 'Evidence' && (
          <>
            <article>
              <select value={id} onChange={(e) => choose(e.target.value)}>
                {choices}
              </select>
              {mission && (
                <>
                  <select value={other} onChange={(e) => compare(e.target.value)}>
                    {choices}
                  </select>
                  <div className="cmd-grid">
                    {[mission, view.missions.find((x) => x.id === other)].map(
                      (x, i) => x && <pre key={i}>{x.outputs.at(-1) ?? 'No draft'}</pre>,
                    )}
                  </div>
                  <button
                    disabled={!other || other === id}
                    onClick={() => call('link', { id, needs: other })}
                  >
                    Mark first mission dependent on second
                  </button>
                  <button
                    onClick={() => {
                      write(mission.goal.slice(0, 900));
                      setCriteria(
                        'Compare alternatives against the original. ' +
                          (mission.outputs.at(-1) ?? '').slice(0, 420),
                      );
                      go('Discussion');
                    }}
                  >
                    Branch into discussion
                  </button>
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      const f = new FormData(e.currentTarget);
                      call('claim', { id, ...Object.fromEntries(f) });
                    }}
                  >
                    <input name="claim" required placeholder="Claim" />
                    <input name="source" required placeholder="Source and location" />
                    <input name="expires" type="date" />
                    <select name="status">
                      <option>Unverified</option>
                      <option>Verified</option>
                      <option>Disputed</option>
                    </select>
                    <button>Record evidence</button>
                  </form>
                </>
              )}
            </article>
            <h3>Dependencies · planning only</h3>
            {c.links.map((x) => (
              <article key={x.id + x.needs}>
                {view.missions.find((m) => m.id === x.id)?.goal ?? x.id} ←{' '}
                {view.missions.find((m) => m.id === x.needs)?.goal ?? x.needs} ·{' '}
                {view.missions.find((m) => m.id === x.needs)?.state ?? 'unknown'}{' '}
                <button onClick={() => call('unlink', x)}>Remove</button>
              </article>
            ))}
            {c.claims
              .filter((x) => !id || x.mission === id)
              .map((x, i) => (
                <article key={i}>
                  {x.status} · {x.claim} · {x.source}{' '}
                  {x.expires &&
                    ' · ' +
                      x.expires +
                      (x.expires < new Date().toISOString().slice(0, 10) ? ' · Expired' : '')}
                </article>
              ))}
          </>
        )}
        {page === 'Replay' && (
          <>
            <input
              placeholder="Search recorded activity"
              value={q}
              onChange={(e) => filter(e.target.value)}
            />
            {timeline
              .filter((x) => x.text.toLowerCase().includes(q.toLowerCase()))
              .map((x, i) => (
                <article key={i}>
                  <small>{stamp(x.at)}</small>
                  <p>{x.text}</p>
                </article>
              ))}
          </>
        )}
        {page === 'Approvals' && (
          <>
            <h3>{pending.length + lessons.length} pending reviews</h3>
            {pending.map((m) => (
              <article key={m.id}>
                {m.goal} <button onClick={() => show('Decision Room')}>Review mission</button>
              </article>
            ))}
            {lessons.map((x) => (
              <article key={x.id}>
                {x.proposal.slice(0, 150)}{' '}
                <button onClick={() => show('Learning')}>Review Oracle note</button>
              </article>
            ))}
            {h.tickets
              .filter((x) => x.gate === 'human')
              .map((x, i) => (
                <p key={i}>
                  {x.title} · {x.status}
                </p>
              ))}
          </>
        )}
      </fieldset>
    </div>
  );
}
