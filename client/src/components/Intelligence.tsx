import { useState } from 'react';
import type { Data } from './Headquarters';
import type { View } from './MissionControl';
import type { graph } from '../../../server/src/services/continuity';
import { stepPrompt } from '../../../server/src/services/step-prompt';
type Item = { id: string; title: string; text: string };
export const tools = ['Chief of staff', 'Strategy', 'Replay', 'Universe', 'Foundry', 'Resources', 'Packages'];
type Props = {
  view: View;
  h: Data;
  page: string;
  project: string;
  run: (a: string, p: object) => Promise<any>;
  name: (id: string) => string;
  items: Item[];
  send: (s: string) => void;
  assembly: (id?: string) => void;
  save: (x: unknown) => void;
};
const date = (x: number) => new Date(x).toLocaleString();
export function Intelligence({ view, h, page, project, run, name, items, send, assembly, save }: Props) {
  const [title, label] = useState(''),
    [body, write] = useState(''),
    [source, cite] = useState(''),
    [job, chooseJob] = useState('Brief'),
    [oracle, include] = useState(true),
    [report, result] = useState(''),
    [goal, aim] = useState(''),
    [team, select] = useState(['', '', '', '']),
    [category, group] = useState('research'),
    [plan, pick] = useState(''),
    [cursor, seek] = useState(0),
    [angle, rotate] = useState(0),
    [notes, index] = useState<ReturnType<typeof graph>>([]),
    [focus, inspect] = useState(''),
    [artifact, choose] = useState(''),
    [code, setCode] = useState(''),
    [verdict, judge] = useState(''),
    [mode, setMode] = useState('Court');
  const w = h.world!,
    d = h.desk;
  const op = (op: string, x: object = {}) => run('studio', { bridge: true, op, project, ...x });
  const desk = (op: string, x: object = {}) => run('studio', { desk: true, op, project, ...x });
  const rules = (w.rules ?? []).filter((r) => r.project === project);
  const existing = rules.find((x) => x.title.toLowerCase() === title.trim().toLowerCase());
  const ratings = (d?.ratings ?? [])
    .filter((x) => x.category === category.trim().toLowerCase())
    .sort((a, b) => b.elo - a.elo);
  const output = items.find((x) => x.id === artifact);
  const flows = w.flows.filter((x) => x.project === project);
  const f = flows.find((x) => x.id === plan) ?? flows[0];
  const history = f?.history ?? [],
    frame = history[cursor];
  const options = (
    <>
      <option value="">Select seat</option>
      {view.agents.map((a) => (
        <option key={a.id} value={a.id}>
          {a.name} · {a.id}
        </option>
      ))}
    </>
  );
  const seats = team.slice(0, mode === 'Blind duel' ? 2 : mode === 'War games' ? 4 : 3);
  const ready = goal.trim() && seats.every(Boolean) && new Set(seats).size === seats.length;
  const tasks =
    mode === 'War games'
      ? [
          'Team A · Make the strongest case with evidence.',
          'Team B · Make the strongest case with evidence.',
          ...Array(2).fill(
            'Critique your teammate’s work, then produce a final answer with evidence. Do not identify yourself or your team.',
          ),
        ]
      : mode === 'Meeting'
        ? [
            'Propose a concrete plan.',
            'Respond to the proposal with risks and alternatives.',
            'Write minutes, decisions still needed and owners.',
          ]
        : [
            'Independently argue for the strongest solution with evidence.',
            'Independently challenge the premise. Show risks and counterexamples.',
            'Judge both submissions. Flag unsupported claims and propose a verdict for Jeremy.',
          ];
  const remote = seats.filter((x) => x && !x.startsWith('local:'));
  if (page === 'Chief of staff')
    return (
      <>
        <article>
          <h3>Jeremy Mode · approved project guidance</h3>
          <p>
            Saved locally. Choose a rule to copy into a draft. Revocation removes the rule from this list.
            Earlier copies remain in their destinations.
          </p>
          {rules.map((r) => (
            <details key={r.id}>
              <summary>
                {r.title} · {r.source} · {date(r.at)}
              </summary>
              <pre>{r.text}</pre>
              <nav>
                <button
                  onClick={() => {
                    write(r.text);
                    label(r.title);
                    cite(r.source);
                  }}
                >
                  Edit
                </button>
                <button onClick={() => send(r.title + '\n' + r.text)}>Use in Switchboard</button>
                <button
                  onClick={() => {
                    if (confirm('Revoke ' + r.title + '?')) op('revoke', { id: r.id });
                  }}
                >
                  Revoke
                </button>
              </nav>
            </details>
          ))}
          <input
            placeholder="Guidance title"
            value={title}
            maxLength={90}
            onChange={(e) => label(e.target.value)}
          />
          <select
            value=""
            onChange={(e) => {
              const x = items.find((v) => v.id === e.target.value);
              if (x) {
                write(x.text);
                cite(x.title.slice(0, 150));
              }
            }}
          >
            <option value="">Bring in a saved result</option>
            {items.map((x) => (
              <option key={x.id} value={x.id}>
                {x.title}
              </option>
            ))}
          </select>
          <textarea
            placeholder="Guidance or material for Loyal"
            value={body}
            onChange={(e) => write(e.target.value)}
          />
          <input placeholder="Source" value={source} maxLength={150} onChange={(e) => cite(e.target.value)} />
          {existing && <pre>Current guidance · {existing.text}</pre>}
          <button
            disabled={!title.trim() || !body.trim() || body.length > 900}
            onClick={async () => {
              if (await op('remember', { id: existing?.id, title, text: body, source })) {
                write('');
                label('');
                cite('');
              }
            }}
          >
            {existing ? 'Approve replacement' : 'Approve guidance'} · {body.length}/900
          </button>
        </article>
        <article>
          <h3>Loyal · local review</h3>
          <select value={job} onChange={(e) => chooseJob(e.target.value)}>
            {[
              'Brief',
              'Fact check',
              'Contradictions',
              'Retrospective',
              'Compress',
              'Duplicate check',
              'Performance',
            ].map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
          <label>
            <input type="checkbox" checked={oracle} onChange={(e) => include(e.target.checked)} /> Retrieve
            Oracle evidence
          </label>
          <nav>
            <button onClick={() => write(rules.map((x) => x.title + ' · ' + x.text).join('\n'))}>
              Load project rules
            </button>
            <button onClick={() => write(JSON.stringify(d?.ratings ?? []))}>Load ratings</button>
            <button
              disabled={!body.trim() || body.length > 7000}
              onClick={async () => {
                const r = await op('advisor', { job, text: body, oracle });
                if (r) result(r.answer + '\n' + r.evidence.map((x: string[]) => x.join(' · ')).join('\n'));
              }}
            >
              Run once and save · {body.length}/7000
            </button>
          </nav>
          <pre>{report}</pre>
        </article>
      </>
    );
  if (page === 'Strategy')
    return (
      <>
        <article>
          <h3>Meeting room</h3>
          {flows
            .filter((x) => x.finalists && x.steps.every((n) => n.answer))
            .map((x) => (
              <article key={x.id}>
                <h3>{x.title} · team finals</h3>
                <p>Names are hidden here until voting. Assembly and Replay contain the full record.</p>
                {x.finalists!.map((j, k) => (
                  <article key={j}>
                    <small>
                      Submission {k + 1}{' '}
                      {x.verdict && [x.steps[j - 2], x.steps[j]].map((n) => name(n.agent)).join(' + ')}
                    </small>
                    <pre>{x.steps[j].answer}</pre>
                    {!x.verdict && (
                      <button
                        onClick={() => op('verdict', { id: x.id, text: 'Submission ' + (k + 1) + ' won' })}
                      >
                        Choose submission {k + 1}
                      </button>
                    )}
                  </article>
                ))}
                {x.verdict?.text}
              </article>
            ))}
          <nav>
            {['Court', 'Meeting', 'War games', 'Blind duel'].map((x) => (
              <button aria-pressed={mode === x} key={x} onClick={() => setMode(x)}>
                {x}
              </button>
            ))}
          </nav>
          <textarea
            value={goal}
            placeholder="Decision or question"
            maxLength={200}
            onChange={(e) => aim(e.target.value)}
          />
          {seats.map((a, i) => (
            <div key={i}>
              <select
                aria-label={'Seat ' + (i + 1)}
                value={a}
                onChange={(e) => select(team.map((v, j) => (i === j ? e.target.value : v)))}
              >
                {options}
              </select>{' '}
              {mode === 'Blind duel' ? 'Independent answer' : tasks[i]}
            </div>
          ))}
          <p>
            {remote.length} remote attempts if fully run ·{' '}
            {seats.filter((a) => a.startsWith('local:')).length} local · {view.remaining === null?'Unlimited remote calls':view.remaining+' remote calls remaining'}
          </p>
          {mode === 'Blind duel' ? (
            <button
              disabled={!ready || !category.trim()}
              onClick={() => desk('arena', { team: seats, title: category, text: goal })}
            >
              Run blind duel
            </button>
          ) : (
            <button
              disabled={!ready}
              onClick={async () => {
                const saved = await op('flow', {
                  match: mode === 'War games',
                  title: goal,
                  steps: tasks.map((task, i) => ({
                    task,
                    agent: team[i],
                    needs:
                      mode === 'War games'
                        ? i < 2
                          ? []
                          : [i - 2]
                        : i === 2
                          ? [0, 1]
                          : i === 1 && mode === 'Meeting'
                            ? [0]
                            : [],
                    condition: i >= 2 ? 'approved' : 'always',
                  })),
                });
                if (saved) assembly(saved.id);
              }}
            >
              Save plan for Assembly
            </button>
          )}
        </article>
        <article>
          <h3>Agent performance · fleet ratings</h3>
          <input maxLength={50} value={category} onChange={(e) => group(e.target.value)} />
          {ratings.length === 0 && <p>No judged rounds for this category.</p>}
          {ratings.map((r) => (
            <p key={r.agent}>
              {name(r.agent)} · Elo {r.elo} · {r.wins} wins / {r.games} games
            </p>
          ))}
          {(d?.rounds ?? [])
            .filter((x) => x.project === project)
            .map((r) => (
              <details key={r.id}>
                <summary>
                  {r.category} · {r.prompt}
                </summary>
                {r.answers.map((a, i) => (
                  <article key={i}>
                    <small>{r.score === undefined ? 'Candidate ' + (i + 1) : name(r.team[i])}</small>
                    <pre>{a}</pre>
                  </article>
                ))}
                {r.score === undefined ? (
                  <nav>
                    {[1, 0.5, 0].map((score, i) => (
                      <button key={i} onClick={() => desk('vote', { id: r.id, score })}>
                        {['First', 'Tie', 'Second'][i]}
                      </button>
                    ))}
                  </nav>
                ) : (
                  <p>{r.score === 0.5 ? 'Tie' : name(r.team[r.score === 1 ? 0 : 1]) + ' won'}</p>
                )}
              </details>
            ))}
        </article>
      </>
    );
  if (page === 'Replay') {
    const pending = f?.steps.filter((x) => !x.answer) ?? [],
      remote = pending.filter((x) => !x.agent.startsWith('local:'));
    const p = h.projects.find((x) => x.id === project);
    const budget = Math.min(
      view.remaining ?? Infinity,
      view.unlimited || p?.remoteLimit === undefined ? Infinity : p.remoteLimit - (p.remoteUsed ?? 0),
    );
    return (
      <article>
        <h3>Recorded missions</h3>
        {view.missions
          .filter((m) => h.missions.some((x) => x.id === m.id && (x.project ?? '') === project))
          .map((m) => (
            <details key={m.id}>
              <summary>
                {m.goal} · {m.state}
              </summary>
              {m.outputs.map((a, i) => {
                const log = m.stepsLog?.[i];
                return (
                  <article key={i}>
                    <small>
                      {i + 1} · {name(m.agents[i] ?? '')} {log && date(log.started)}
                    </small>
                    {log && (
                      <p>
                        {log.finished - log.started} ms · {log.usage?.promptTokens ?? '?'} in ·{' '}
                        {log.usage?.completionTokens ?? '?'} out
                      </p>
                    )}
                    <pre>{a}</pre>
                    <button onClick={() => send([m.goal, ...m.outputs.slice(0, i + 1)].join('\n\n'))}>
                      Continue from here in Switchboard
                    </button>
                  </article>
                );
              })}
            </details>
          ))}
        <h3>Workflow replay & simulation</h3>
        {!f ? (
          <p>Save an Assembly plan first.</p>
        ) : (
          <>
            <select
              value={f.id}
              onChange={(e) => {
                pick(e.target.value);
                seek(0);
                judge('');
              }}
            >
              {flows.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.title} · {date(x.at)}
                </option>
              ))}
            </select>
            {f.origin && <p>Forked from {flows.find((x) => x.id === f.origin)?.title}</p>}
            <p>
              Remaining · {remote.length} remote · {pending.length - remote.length} local · ~
              {Math.ceil(pending.reduce((s, n) => s + stepPrompt(f, n).length, 0) / 4)} input tokens before
              future answers. Retries and output excluded.
            </p>
            {remote.length > budget && <b>Remote allowance insufficient.</b>}
            {f.stages.map((wave, i) => (
              <article key={i}>
                <small>Stage {i + 1}</small>
                <p>{wave.map((j) => name(f.steps[j].agent) + (f.steps[j].answer ? ' ✓' : '')).join(' · ')}</p>
                {wave.filter((j) => f.steps[j].agent.startsWith('local:')).length > 1 && (
                  <p>Local GPU requests queue sequentially.</p>
                )}
                <button
                  disabled={f.stages
                    .slice(0, i)
                    .flat()
                    .some((j) => !f.steps[j].answer)}
                  onClick={async () => {
                    const fork = await op('fork', { id: f.id, count: i });
                    if (fork) assembly(fork.id);
                  }}
                >
                  Fork before stage {i + 1}
                </button>
              </article>
            ))}
            <button onClick={() => assembly(f.id)}>Open plan</button>
            {frame && (
              <>
                <h3>
                  Attempt {cursor + 1} / {history.length}
                </h3>
                <input
                  type="range"
                  min={0}
                  max={history.length - 1}
                  value={cursor}
                  onChange={(e) => seek(+e.target.value)}
                />
                <p>
                  {name(frame.agent)} · {date(frame.at)} ·{' '}
                  {frame.end ? frame.end - frame.at + ' ms' : 'No finish recorded'} ·{' '}
                  {frame.tokens ?? 'Unknown'} tokens
                </p>
                <pre>{frame.prompt}</pre>
                <pre>{frame.error || frame.answer}</pre>
              </>
            )}
            {f.verdict ? (
              <pre>Jeremy’s verdict · {f.verdict.text}</pre>
            ) : (
              <>
                <textarea
                  maxLength={1600}
                  placeholder="Final human decision"
                  value={verdict}
                  onChange={(e) => judge(e.target.value)}
                />
                <button
                  disabled={!verdict.trim() || pending.length > 0}
                  onClick={() => op('verdict', { id: f.id, text: verdict })}
                >
                  Record verdict
                </button>
              </>
            )}
          </>
        )}
      </article>
    );
  }
  if (page === 'Resources')
    return (
      <>
        <article>
          <h3>{h.meter?.day} · reported usage</h3>
          <p>
            {h.meter?.localTokens ?? 0} local tokens · {h.meter?.tokens ?? 0} remote tokens ·{' '}
            {h.meter?.missing ?? 0} missing usage records · {h.queued} queued
          </p>
          <button onClick={() => op('check')}>Sample GPU and services</button>
          {w.checks.map((x) => (
            <details key={x.at}>
              <summary>
                {date(x.at)} · {x.pressure || 'No pressure flag'} · {x.active} active
              </summary>
              {x.gpu.map((s) => (
                <p key={s}>{s} · GPU, used MiB, total MiB, utilization %</p>
              ))}
            </details>
          ))}
        </article>
        <article>
          <h3>Seat activity</h3>
          {view.agents
            .slice()
            .sort((a, b) => (b.tokens ?? 0) - (a.tokens ?? 0))
            .map((a) => (
              <details key={a.id}>
                <summary>
                  {a.name} · {a.busy ? 'Working' : a.ready ? 'Configured' : 'Unavailable'} ·{' '}
                  {a.tokens ?? 'Unknown'} tokens
                </summary>
                {(h.ledger ?? [])
                  .filter((l) => l.agent === a.id)
                  .map((l, i) => (
                    <p key={i}>
                      {date(l.at)} · {l.task} · {l.status} · {l.tokens ?? '?'} tokens
                    </p>
                  ))}
              </details>
            ))}
        </article>
      </>
    );
  if (page === 'Foundry')
    return (
      <article>
        <h3>Saved outputs · private preview</h3>
        <select value={artifact} onChange={(e) => choose(e.target.value)}>
          <option value="">Select artifact</option>
          {items.map((x) => (
            <option key={x.id} value={x.id}>
              {x.title}
            </option>
          ))}
        </select>
        {output && (
          <>
            <pre>{output.text}</pre>
            <button onClick={() => send(output.text)}>Create revision in Switchboard</button>
            <button onClick={() => save(output)}>Export</button>
            <details>
              <summary>Basic HTML preview · formatting tags only</summary>
              <iframe
                title="Static preview"
                sandbox=""
                referrerPolicy="no-referrer"
                srcDoc={
                  "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none';style-src 'unsafe-inline';img-src data:;base-uri 'none';form-action 'none'\">" +
                  staticMarkup(output.text.replace(/^\x60{3}html|\x60{3}$/g, ''))
                }
              />
            </details>
          </>
        )}
      </article>
    );
  if (page === 'Packages') {
    const presets = [
      {
        title: 'Evidence editor',
        brief: 'List claims, citations, contradictions and evidence gaps. Never invent sources.',
      },
      {
        title: 'Release reviewer',
        brief: 'Review the change, test coverage, human gates and rollback path. Report risks only.',
      },
      ...(d?.profiles ?? []),
    ];
    const load = () => {
      try {
        const x = JSON.parse(code);
        if (
          x.format !== 'connecture.specialist.v1' ||
          typeof x.title !== 'string' ||
          typeof x.brief !== 'string' ||
          !x.title.trim() ||
          !x.brief.trim() ||
          x.title.length > 100 ||
          x.brief.length > 300 ||
          Object.keys(x).length !== 3
        )
          throw Error();
        return x;
      } catch {
        return null;
      }
    };
    const pkg = load();
    return (
      <article>
        <h3>Local specialist catalog</h3>
        <p>Instruction packages only. Review before cloning. No code execution or automatic calls.</p>
        {presets.map((p, i) => (
          <button
            key={i}
            onClick={() =>
              setCode(
                JSON.stringify(
                  { format: 'connecture.specialist.v1', title: p.title, brief: p.brief },
                  null,
                  2,
                ),
              )
            }
          >
            {p.title}
          </button>
        ))}
        <textarea
          placeholder="Paste specialist JSON"
          value={code}
          onChange={(e) => setCode(e.target.value)}
        />
        {code && !pkg && <p>Invalid specialist package</p>}
        <select value={team[0]} onChange={(e) => select([e.target.value, '', '', ''])}>
          {options}
        </select>
        {pkg && (
          <>
            <pre>{pkg.brief}</pre>
            <button onClick={() => save(pkg)}>Export</button>
            <button
              disabled={!team[0]}
              onClick={() => desk('profile', { title: pkg.title, text: pkg.brief, team: [team[0]] })}
            >
              Clone to seat
            </button>
            <button onClick={() => send(pkg.brief)}>Draft with instructions</button>
          </>
        )}
      </article>
    );
  }
  return (
    <Universe
      {...{ h, view, notes, focus, angle, inspect, rotate }}
      load={async () => index((await desk('graph')) || [])}
    />
  );
}
function Universe({
  h,
  view,
  notes,
  focus,
  angle,
  inspect,
  rotate,
  load,
}: {
  h: Data;
  view: View;
  notes: ReturnType<typeof graph>;
  focus: string;
  angle: number;
  inspect: (s: string) => void;
  rotate: (n: number) => void;
  load: () => void;
}) {
  const nodes = [
    ...notes.map((x) => ({
      id: 'n' + x.name,
      label: x.name,
      links: x.links.map((t) => 'n' + t),
      text: x.lines.map((l) => (l.flag ? '⚠ ' : '') + l.line + ' · ' + l.text).join('\n'),
    })),
    ...h.projects.map((p) => ({ id: 'p' + p.id, label: p.title, links: [] as string[], text: p.notes })),
    ...(h.docs ?? []).map((p) => ({
      id: 'd' + p.id,
      label: p.title,
      links: ['p' + p.project],
      text: 'Indexed document',
    })),
    ...view.agents.map((a) => ({
      id: 'a' + a.id,
      label: a.name,
      links: a.role ? ['nFLEET'] : [],
      text: a.role?.owns ?? a.id,
    })),
    ...(h.desk?.sessions ?? []).map((x) => ({
      id: 's' + x.id,
      label: x.title,
      links: ['p' + x.project, 'a' + x.agent, 's' + x.parent],
      text: x.text,
    })),
    ...(h.world?.flows ?? []).map((f) => ({
      id: 'f' + f.id,
      label: f.title,
      links: ['p' + f.project, ...f.steps.map((n) => 'a' + n.agent)],
      text: f.verdict?.text ?? f.steps.map((n) => n.task).join('\n'),
    })),
  ].slice(0, 240);
  const current = nodes.find((n) => n.id === focus) ?? nodes[0];
  const points = nodes.map((n, i) => {
    const y = 1 - (2 * i + 1) / nodes.length,
      r = Math.sqrt(1 - y * y),
      t = i * 2.39996 + angle / 57.296,
      z = Math.cos(t) * r,
      k = 1 / (1.8 - 0.45 * z);
    return { ...n, x: 300 + 290 * r * Math.sin(t) * k, y: 195 + 285 * y * k, z };
  });
  const byId = new Map(points.map((p) => [p.id, p]));
  return (
    <article>
      <h3>Knowledge universe · first 240 records</h3>
      <button onClick={load}>Load Oracle references</button>
      <label>
        {' '}
        Rotate{' '}
        <input type="range" min={0} max={360} value={angle} onChange={(e) => rotate(+e.target.value)} />
      </label>
      <select value={current?.id ?? ''} onChange={(e) => inspect(e.target.value)}>
        {nodes.map((n) => (
          <option key={n.id} value={n.id}>
            {n.label}
          </option>
        ))}
      </select>
      <svg viewBox="0 0 600 390" width="100%" aria-label="Knowledge relationships">
        {points.map((p) =>
          p.links.map((id, i) => {
            const q = byId.get(id);
            if (!q) return null;
            return (
              <line
                key={p.id + i}
                x1={p.x}
                y1={p.y}
                x2={q.x}
                y2={q.y}
                stroke={p.id === current.id || q.id === current.id ? '#efbd70' : '#24445c'}
              />
            );
          }),
        )}
        {points
          .sort((a, b) => a.z - b.z)
          .map((p) => (
            <g key={p.id} onClick={() => inspect(p.id)} style={{ cursor: 'pointer' }}>
              <title>{p.label}</title>
              <circle
                cx={p.x}
                cy={p.y}
                r={p.id === current.id ? 10 : 5 + p.z * 2}
                fill={p.id === current.id ? '#ffce86' : p.id.startsWith('a') ? '#7fe8ff' : '#a597ef'}
              />
              {(p.id === current.id || points.length < 14) && (
                <text x={p.x + 10} y={p.y} fill="white" fontSize="11">
                  {p.label.slice(0, 19)}
                </text>
              )}
            </g>
          ))}
      </svg>
      {current && (
        <>
          <h3>{current.label}</h3>
          <nav>
            {nodes
              .filter((n) => n.links.includes(current.id) || current.links.includes(n.id))
              .map((n) => (
                <button key={n.id} onClick={() => inspect(n.id)}>
                  {n.label}
                </button>
              ))}
          </nav>
          <pre>{current.text}</pre>
        </>
      )}
    </article>
  );
}
export function staticMarkup(text: string) {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replace(
      /&lt;(\/?(?:h[1-6]|div|section|article|p|ul|ol|li|table|thead|tbody|tr|th|td|strong|b|i|em|pre|code|br|hr|blockquote))&gt;/gi,
      '<$1>',
    );
}
