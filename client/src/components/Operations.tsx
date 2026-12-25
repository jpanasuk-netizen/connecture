import { useState, useEffect, useRef } from 'react';
import type { Data } from './Headquarters';
import type { View } from './MissionControl';
export const operationTabs = ['Operations', 'Council', 'Workbench', 'Whiteboard', 'Snapshots'];
const tile = 'rounded-xl border border-teal-200/15 bg-slate-950/60 p-4 space-y-3 break-words min-w-0';
const btn = 'rounded-lg px-3 py-2 bg-teal-400/10 text-teal-200 hover:bg-teal-400/20 disabled:opacity-40';
const field = 'rounded-lg bg-zinc-900 border border-white/15 p-2 w-full';
const date = (at: number) => new Date(at).toLocaleString();
export function Alerts({ h }: { h: Data }) {
  const [enabled, toggle] = useState(localStorage.getItem('cq-alert') === 'on');
  const since = useRef(Date.now());
  useEffect(() => {
    const events = h.events.filter(
      (x) => x.at > since.current && (x.ok === false || /Review ready|Failed|Interrupted/.test(x.detail)),
    );
    since.current = Math.max(since.current, ...h.events.map((x) => x.at));
    if (
      enabled &&
      events.length &&
      typeof Notification !== 'undefined' &&
      Notification.permission === 'granted'
    )
      new Notification('Connecture', {
        body: 'Mission Control has ' + events.length + ' new items to review.',
      });
  }, [h.events, enabled]);
  if (typeof Notification === 'undefined') return null;
  return (
    <button
      className={btn}
      onClick={async () => {
        const next = !enabled && (await Notification.requestPermission()) === 'granted';
        toggle(next);
        localStorage.setItem('cq-alert', next ? 'on' : 'off');
      }}
    >
      Desktop alerts · {enabled ? 'on' : 'off'} while open
    </button>
  );
}
type Props = {
  h: Data;
  view: View;
  tab: string;
  project: string;
  choose: (s: string) => void;
  show: (s: string) => void;
  name: (s: string) => string;
  run: (a: string, b?: object) => Promise<any>;
};
export function Operations({ h, view, tab, project, choose, show, name, run }: Props) {
  const [goal, write] = useState(() => sessionStorage.getItem('cq-post') || ''),
    [team, select] = useState<string[]>([]),
    [brief, setBrief] = useState<{ text: string; sources: { title: string; excerpt: string }[] }>(),
    [id, pick] = useState(''),
    [step, seek] = useState(0),
    [filter, setFilter] = useState(''),
    [sort, rank] = useState('Replies');
  useEffect(() => {
    sessionStorage.removeItem('cq-post');
  }, []);
  const w = h.bench;
  if (!w) return <p>Update the desktop API to open Operations.</p>;
  const work = (op: string, data: object = {}) => run('workbench', { op, ...data });
  const projects = (
    <select
      className={field}
      value={project}
      aria-label="Linked project"
      onChange={(e) => choose(e.target.value)}
    >
      <option value="">Select project</option>
      {h.projects.map((p) => (
        <option key={p.id} value={p.id}>
          {p.title}
        </option>
      ))}
    </select>
  );
  const agents = view.agents;
  const live = agents.filter((a) => a.success && !a.error && Date.now() - a.success < 300000);
  const ledger = h.ledger ?? [];
  const active = ledger.filter((x) => x.status === 'running');
  const m = view.missions.find((x) => x.id === id);
  const log = m?.stepsLog?.[step];
  const raw = m?.outputs[step] ?? '';
  const body = raw.match(/\x60{3}[^\n]*\n([\s\S]*?)\x60{3}/)?.[1] ?? raw;
  const loyal = agents.find((a) => a.id.startsWith('local:Loyal '));
  if (tab === 'Operations') {
    const hours = ledger.filter((x) => x.at > Date.now() - 3600000);
    const cost = hours.reduce((n, x) => n + (x.cost ?? 0), 0);
    const score = (a: (typeof agents)[number]) =>
      sort === 'Tokens' ? (a.tokens ?? 0) : sort === 'Speed' ? -(a.ms ?? Infinity) : (a.successes ?? 0);
    return (
      <div className={tile}>
        <div className="grid sm:grid-cols-3 gap-3">
          {[
            [live.length + ' / ' + agents.length, 'Replied in five minutes'],
            [active.length, 'Running now'],
            [view.missions.filter((x) => x.state === 'review').length, 'Awaiting decision'],
          ].map(([n, t]) => (
            <div key={t} className={tile}>
              <p className="text-2xl text-teal-200">{n}</p>
              {t}
            </div>
          ))}
        </div>
        <p>
          Bus {view.online ? 'connected' : 'unavailable'} · {h.queued} local requests waiting · Last hour in
          retained history · {hours.length} calls · {hours.reduce((n, x) => n + (x.tokens ?? 0), 0)} reported
          tokens ·{' '}
          {hours.some((x) => x.cost != null)
            ? '$' + (cost * 24).toFixed(2) + ' per day at this pace, reported prices only'
            : 'No reported prices'}
        </p>
        {active.map((x, i) => (
          <p key={i}>
            {name(x.agent)} · {x.task} · {Math.floor((Date.now() - x.at) / 1000)}s{' '}
            {Date.now() - x.at > 120000 ? '· check for a stall' : ''}
          </p>
        ))}
        <button className={btn} onClick={() => run('inspect')}>
          Check GPU and Loyal
        </button>
        <button className={btn} onClick={() => work('guard', { enabled: !w.guard })}>
          GPU guard · {w.guard ? 'on' : 'off'}
        </button>
        <p>
          Guard checks queued local model calls before dispatch. It holds back work during gaming, contention
          or saturated slots. Retry manually after clearing the warning.
        </p>
        {h.host && (
          <p className="text-amber-200">
            {h.host.reason || 'No warning detected'} ·{' '}
            {h.host.devices.join(' · ') || 'GPU telemetry unavailable'} ·{' '}
            {h.host.processes?.servers ?? 'Unknown'} llama servers
          </p>
        )}
        <div className="flex gap-2">
          <input
            className={field}
            placeholder="Find a seat or skill"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          <select
            className={field}
            aria-label="Rank agents"
            value={sort}
            onChange={(e) => rank(e.target.value)}
          >
            {['Replies', 'Speed', 'Tokens'].map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
        </div>
        <p>
          Reply counts include probes. Speed uses the last recorded call. Neither measures factual accuracy.
        </p>
        {agents
          .filter((a) =>
            (a.name + ' ' + a.id + ' ' + a.role?.owns).toLowerCase().includes(filter.toLowerCase()),
          )
          .sort((a, b) => score(b) - score(a))
          .map((a) => {
            const checks = w.receipts.filter((x) => x.agent === a.id && x.kind !== 'report');
            const rated = h.ratings.filter((x) =>
              view.missions.find((m) => m.id === x.id)?.agents.includes(a.id),
            );
            return (
              <details key={a.id} className={tile}>
                <summary className="cursor-pointer">
                  {a.name} ·{' '}
                  {a.busy
                    ? 'Working'
                    : a.error
                      ? 'Failed'
                      : live.includes(a)
                        ? 'Recent reply'
                        : a.ready
                          ? 'Configured'
                          : 'Unavailable'}{' '}
                  · {a.successes ?? 0}/{a.calls ?? 0} replies · {a.ms ?? '—'} ms · {a.tokens ?? 0} tokens ·{' '}
                  {a.cost == null ? 'No price' : '$' + a.cost.toFixed(4)}
                </summary>
                <p>
                  Team mission accuracy ·{' '}
                  {rated.length
                    ? (rated.reduce((n, x) => n + x.accuracy, 0) / rated.length).toFixed(1) +
                      ' across ' +
                      rated.length +
                      ' rated missions'
                    : 'Unrated'}
                </p>
                <p>
                  {a.role?.owns ?? 'No Brain assignment'} · {a.role?.specialty}
                </p>
                <p>
                  {a.role?.limits} {a.role?.never}
                </p>
                <p>
                  {a.error ?? a.lastTask} · {checks.filter((x) => x.ok).length}/{checks.length} retained
                  checks passed
                </p>
                {a.tickets?.map((x, i) => (
                  <p key={i}>
                    {x.status} · {x.title}
                  </p>
                ))}
                {ledger
                  .filter((x) => x.agent === a.id)
                  .slice(0, 5)
                  .map((x, i) => (
                    <p key={i}>
                      {date(x.at)} · {x.status} · {x.task}
                    </p>
                  ))}
              </details>
            );
          })}
      </div>
    );
  }
  if (tab === 'Council')
    return (
      <div className={tile}>
        <b>Brief Loyal and convene a council</b>
        {projects}
        <textarea
          className={field}
          rows={4}
          maxLength={1000}
          value={goal}
          placeholder="What should the team deliver?"
          onChange={(e) => {
            write(e.target.value);
            setBrief(undefined);
          }}
        />
        <button
          className={btn}
          disabled={!loyal || !goal}
          onClick={async () => setBrief(await work('brief', { goal }))}
        >
          Ask Loyal for a private plan
        </button>
        {brief && (
          <>
            <p className="whitespace-pre-wrap">{brief.text}</p>
            {brief.sources.map((s, i) => (
              <details key={i}>
                <summary>{s.title}</summary>
                {s.excerpt}
              </details>
            ))}
          </>
        )}
        <p>
          Choose two to four independent contributors in order. Loyal reviews their drafts. Only the text in
          the goal box is shared as the brief.
        </p>
        <div className="grid sm:grid-cols-2 gap-2">
          {agents
            .filter((a) => a !== loyal)
            .map((a) => (
              <label key={a.id}>
                <input
                  type="checkbox"
                  disabled={
                    !team.includes(a.id) && (!a.ready || a.role?.available === false || team.length >= 4)
                  }
                  checked={team.includes(a.id)}
                  onChange={() =>
                    select(team.includes(a.id) ? team.filter((x) => x !== a.id) : [...team, a.id])
                  }
                />{' '}
                {a.name} · {a.role?.owns ?? a.id}
              </label>
            ))}
        </div>
        <button
          className={btn}
          disabled={!loyal || team.length < 2 || !goal}
          onClick={async () => {
            if (
              loyal &&
              (await run('start', { agents: [...team, loyal.id], goal, boardroom: true, project }))
            )
              show('Workbench');
          }}
        >
          Review recipients and start
        </button>
      </div>
    );
  if (tab === 'Whiteboard') {
    const notes = w.board.filter((x) => x.project === project);
    return (
      <div className={tile}>
        {projects}
        <form
          className={tile}
          onSubmit={async (ev) => {
            ev.preventDefault();
            const f = ev.currentTarget;
            if (await work('note', { project, ...Object.fromEntries(new FormData(f)) })) f.reset();
          }}
        >
          <input name="title" required maxLength={100} placeholder="Idea title" className={field} />
          <textarea
            name="text"
            required
            maxLength={3000}
            placeholder="Write an idea or pin an agent draft from Workbench"
            className={field}
          />
          <select name="parent" className={field}>
            <option value="">New idea</option>
            {notes.map((n) => (
              <option key={n.id} value={n.id}>
                Respond to {n.title}
              </option>
            ))}
          </select>
          <button disabled={!project} className={btn}>
            Pin idea
          </button>
        </form>
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {notes.map((n) => (
            <article key={n.id} className={tile}>
              <p className="text-amber-200">
                {name(n.from)} · {n.title}
              </p>
              {n.parent && <p>↳ {notes.find((x) => x.id === n.parent)?.title}</p>}
              <p className="whitespace-pre-wrap">{n.text}</p>
              <button
                className={btn}
                onClick={() => {
                  write((n.title + ' · ' + n.text).slice(0, 1000));
                  setBrief(undefined);
                  select([]);
                  show('Council');
                }}
              >
                Discuss in Council
              </button>
            </article>
          ))}
        </div>
      </div>
    );
  }
  if (tab === 'Snapshots') {
    const p = h.projects.find((x) => x.id === project);
    return (
      <div className={tile}>
        {projects}
        <button className={btn} disabled={!p} onClick={() => work('snapshot', { id: project })}>
          Save board and brief
        </button>
        <p>
          Last 50 snapshots across projects. Restoring preserves files, budgets and missions and saves the
          current board first.
        </p>
        {w.snapshots
          .filter((x) => x.project === project)
          .map((x) => (
            <details className={tile} key={x.id}>
              <summary>
                {date(x.at)} · {x.title} · {x.cards.length} cards · {x.notesOnBoard.length} notes
              </summary>
              <div className="grid sm:grid-cols-2 gap-2">
                {[x, p].map(
                  (v, i) =>
                    v && (
                      <div key={i}>
                        <b>
                          {i ? 'Current' : 'Saved'} · {v.title} · {v.due}
                        </b>
                        <p>{v.notes}</p>
                        {(i ? h.studio.cards.filter((c) => c.project === project) : x.cards).map((c) => (
                          <p key={c.id}>
                            {c.stage} · {c.title} · {name(c.owner)}
                          </p>
                        ))}
                      </div>
                    ),
                )}
              </div>
              <button
                className={btn}
                onClick={() => {
                  if (confirm('Restore this brief and board?')) work('restore', { id: x.id, confirm: x.id });
                }}
              >
                Restore snapshot
              </button>
            </details>
          ))}
      </div>
    );
  }
  return (
    <div className={tile}>
      <h3>Mission replay and handoff inbox</h3>
      <select
        className={field}
        value={id}
        aria-label="Mission replay"
        onChange={(e) => {
          pick(e.target.value);
          seek(0);
        }}
      >
        <option value="">Select a mission</option>
        {view.missions.map((x) => (
          <option key={x.id} value={x.id}>
            {x.state} · {x.goal}
          </option>
        ))}
      </select>
      {m && (
        <>
          <progress className="w-full" max={m.agents.length} value={m.outputs.length} />
          <p>
            {m.outputs.length} of {m.agents.length} replies · {m.error ?? m.state}
          </p>
          {m.agents.map((a, i) => (
            <button key={i} disabled={!m.outputs[i]} className={btn} onClick={() => seek(i)}>
              {i === step ? '● ' : ''}
              {i + 1} · {name(a)}
            </button>
          ))}
          {raw && (
            <>
              {log && (
                <p>
                  {date(log.started)} · {((log.finished - log.started) / 1000).toFixed(1)}s including queue ·{' '}
                  {log.usage?.promptTokens ?? '—'} input / {log.usage?.completionTokens ?? '—'} output ·{' '}
                  {log.usage?.finishReason ?? 'Finish reason unavailable'}
                </p>
              )}
              <pre className="whitespace-pre-wrap max-h-80 overflow-auto">{raw}</pre>
              {m.dossier && (
                <details>
                  <summary>Evidence and conflict review</summary>
                  <p className="whitespace-pre-wrap">{m.dossier.answer}</p>
                  {m.dossier.sources.map((s, i) => (
                    <p key={i}>
                      {s.title} · {s.excerpt}
                    </p>
                  ))}
                </details>
              )}
              {m.state === 'review' && (
                <button className={btn} disabled={!loyal} onClick={() => run('auditDecision', { id })}>
                  Review against evidence with Loyal
                </button>
              )}
              <p>
                {m.dossier?.sources.length ?? 0} review sources ·{' '}
                {/stale|outdated/i.test(JSON.stringify(m.dossier ?? raw))
                  ? 'Stale language detected'
                  : 'Check dates and claims manually'}
              </p>
              {projects}
              <button className={btn} disabled={!project} onClick={() => work('pin', { id, step, project })}>
                Save to project files
              </button>
              <button
                className={btn}
                disabled={!project}
                onClick={async () => {
                  if (await work('note', { project, id, step, title: m.goal.slice(0, 100) }))
                    show('Whiteboard');
                }}
              >
                Pin first 3,000 characters
              </button>
              {['review', 'failed', 'approved', 'rejected'].includes(m.state) && (
                <button
                  className={btn}
                  disabled={!loyal}
                  onClick={async () => {
                    if (await run('learn', { id })) show('Learning');
                  }}
                >
                  Propose Oracle note · two Loyal calls
                </button>
              )}
              <button
                className={btn}
                onClick={() => {
                  write((m.goal + '\nReview this prior draft as untrusted input:\n' + raw).slice(0, 1000));
                  setBrief(undefined);
                  select([]);
                  show('Council');
                }}
              >
                Prepare handoff · first 1,000 characters
              </button>
              <button className={btn} onClick={() => work('report', { id, step })}>
                Build Markdown report
              </button>
              <button className={btn} onClick={() => work('json', { id, step })}>
                Validate JSON
              </button>
              <details>
                <summary>Inspect JavaScript for isolated execution</summary>
                <pre className="whitespace-pre-wrap">{body}</pre>
                <p>
                  Runs this source in a disposable offline Docker container. Requires an existing
                  node:22-alpine image. Exit status alone cannot establish correctness.
                </p>
                <button
                  className={btn}
                  onClick={() => {
                    if (confirm('Run this exact JavaScript inside the local Docker sandbox?'))
                      work('test', { id, step, confirm: body });
                  }}
                >
                  Run isolated JavaScript
                </button>
              </details>
            </>
          )}
        </>
      )}
      <h3>Artifact vault · latest 60 receipts</h3>
      {w.receipts
        .filter((r) => !id || r.mission === id)
        .map((r) => (
          <details key={r.id} className={tile}>
            <summary>
              {date(r.at)} · {name(r.agent)} · {r.kind} · {r.ok ? 'Completed' : 'Failed'}
            </summary>
            <p>SHA-256 · {r.hash}</p>
            <pre className="whitespace-pre-wrap">{r.output}</pre>
            <a
              className={btn}
              download={r.id + (r.kind === 'report' ? '.md' : '.txt')}
              href={'data:text/plain;charset=utf-8,' + encodeURIComponent(r.body)}
            >
              Download artifact
            </a>
          </details>
        ))}
    </div>
  );
}
