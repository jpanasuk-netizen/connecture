import { reviewTargets } from './approval';
import Headquarters from './Headquarters';
import { OracleResearch, type OracleState } from './OracleResearch';
import { useEffect, useState, useRef } from 'react';

type Role = {
  seat: string;
  status: string;
  owns: string;
  never: string;
  specialty: string;
  limits: string;
  source: string;
  page: string;
  brief: string;
  available: boolean;
};
function profile(r: Role) {
  return (
    <div className="mt-2 max-w-xl whitespace-pre-wrap break-words text-xs">
      <p className="text-teal-200">
        {r.seat} · {r.status}
      </p>
      <p>Owns · {r.owns}</p>
      <p>{r.specialty}</p>
      <p className="text-amber-200">Never · {r.never}</p>
      {r.limits}
      <p className="text-zinc-400">{[r.source, r.page, r.brief].filter(Boolean).join(' · ')}</p>
    </div>
  );
}
type Agent = {
  certified?:number; registered?:boolean|null;
  tickets?: { title: string; status: string; gate: string }[];
  role?: Role;
  rate?: number;
  cap?: number;
  reserved?: number;
  id: string;
  name: string;
  direct: boolean;
  ready: boolean;
  busy: boolean;
  seen?: number;
  post?: string;
  calls?: number;
  successes?: number;
  tokens?: number;
  cost?: number;
  unpriced?: number;
  ms?: number;
  checked?: number;
  success?: number;
  error?: string;
  lastTask?: string;
};
type Mission = {
  stepsLog?: {
    started: number;
    finished: number;
    usage?: { promptTokens?: number; completionTokens?: number; finishReason?: string };
  }[];
  reason?: string;
  dossier?: { at: number; answer: string; sources: { title: string; excerpt: string; url?: string }[] };
  created?: number;
  boardroom?: boolean;
  id: string;
  goal: string;
  state: string;
  attempts: number;
  agents: string[];
  outputs: string[];
  error?: string;
};
export type View = OracleState & {
  busPort?:string;
  ops?: {
    nightly: boolean;
    listener: boolean;
    last?: string;
    schedulesAllowed?: boolean;
    engineering?: {
      pending: number;
      lastReply?: number;
      id: string;
      registered: boolean | null;
      inbox: boolean;
    }[];
    inboxes: { agent: string; pending: number }[];
    checks: {
      at: number;
      status: string;
      elapsed?: number;
      answer?: string;
      oracle: number;
      web: number;
      sources?: { title: string; url?: string; excerpt: string }[];
    }[];
  };
  priority?: { at: number; answer: string };
  online: boolean;
  unlimited?: boolean;
  remaining: number | null;
  limit: number;
  memory: string;
  agents: Agent[];
  missions: Mission[];
  providers: { id: string; name: string; ready: boolean; enabled: boolean }[];
};
const btn = 'rounded-lg bg-teal-400/10 px-3 py-2 text-teal-200 hover:bg-teal-400/20 disabled:opacity-40';
const field = 'rounded-lg border border-zinc-700 bg-zinc-950 p-2 text-zinc-100';
const stamp = (v?: number | string) => (v ? new Date(v).toLocaleString() : 'Unverified');
const headers = { 'X-Connecture-Control': '1', 'Content-Type': 'application/json' };
async function request(body?: object) {
  const r = await fetch('/api/missions', {
    headers,
    ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
  });
  const data = await r.json();
  if (!r.ok) throw Error(data.error || 'Mission Control unavailable');
  return data;
}
export default function MissionControl() {
  const [view, setView] = useState<View>();
  const [error, setError] = useState(''),
    [goal, setGoal] = useState(''),
    [team, setTeam] = useState<string[]>([]);
  const [share, setShare] = useState(false),
    [pending, setPending] = useState(false);
  const [memory, setMemory] = useState<string>(),
    [limit, setLimit] = useState<number>();
  const [filter, setFilter] = useState('');
  const [preview, setPreview] = useState<string>();
  const [boardroom, setBoardroom] = useState(false);
  const [host, setHost] = useState('');
  async function inspect() {
    setHost('Checking…');
    try {
      const r = await fetch('/api/missions/host', { headers });
      if (!r.ok) throw Error();
      const { devices, occupancy } = await r.json();
      setHost(
        stamp(Date.now()) +
          ' · ' +
          (devices.join(' / ') || 'GPU unavailable') +
          ' · ' +
          (occupancy ? occupancy.busy + '/' + occupancy.total + ' slots busy' : 'Slots unavailable'),
      );
    } catch {
      setHost('Host diagnostics unavailable');
    }
  }
  const seq = useRef(0);
  async function load() {
    const n = ++seq.current;
    try {
      const data = await request();
      if (n === seq.current) setView(data);
    } catch {
      if (n === seq.current) setError('Cannot refresh Mission Control. Check the local server.');
    }
  }
  useEffect(() => {
    void load();
    const timer = setInterval(load, 5000);
    return () => clearInterval(timer);
  }, []);
  async function send(action: string, id?: string, extra?: object) {
    setPending(true);
    setError('');
    try {
      const spec = extra as
        { agents?: string[]; goal?: string; share?: boolean; roles?: unknown } | undefined;
      const prior = view?.missions.find((m) => m.id === id);
      const targets =
        action === 'start'
          ? (spec?.agents ?? [])
          : action === 'retry'
            ? (prior?.agents ?? [])
            : id && ['test', 'reconnect'].includes(action)
              ? [id]
              : [];
      if (
        !reviewTargets(
          targets,
          spec?.goal ?? prior?.goal ?? 'Connection challenge',
          action === 'retry'
            ? 'Resume from checkpoint with saved drafts and any attached notes.'
            : (spec?.share ? 'Shared notes: ' + view?.memory : '') +
                (spec?.roles ? ' Role restrictions included.' : '') +
                ' Selected agents may receive prior drafts.',
        )
      )
        return;
      await request({ action, id, ...extra, approved: true });
      if (action === 'start') {
        setGoal('');
        setPreview(undefined);
        setTeam([]);
        setShare(false);
      }
      await load();
    } catch (e) {
      setError(String(e));
    } finally {
      setPending(false);
    }
  }
  if (!view) return <p role="status">{error || 'Checking the bus…'}</p>;
  const eligible = view.agents.filter(
    (a) =>
      a.ready &&
      !a.busy &&
      (view.unlimited || a.id.startsWith('local:') ||
        ((!a.cap || (a.reserved ?? 0) + (a.rate ?? 0) <= a.cap) && (a.calls ?? 0) < view.limit)),
  );
  const name = (id: string) => view.agents.find((a) => a.id === id)?.name ?? id;
  const fresh = (a: Agent) => !a.error && !!a.success && Date.now() - a.success < 300000;
  const roles = team.map((id) => view.agents.find((a) => a.id === id)?.role);
  const snapshot = JSON.stringify({ team, roles });
  const terms = new Set(
    goal
      .toLowerCase()
      .match(/[a-z0-9]{3,}/g)
      ?.filter(
        (t) =>
          ![
            'the',
            'and',
            'for',
            'with',
            'our',
            'are',
            'this',
            'what',
            'about',
            'from',
            'how',
            'can',
          ].includes(t),
      ),
  );
  function score(a: Agent) {
    const words = new Set(
      [a.name, a.role?.owns, a.role?.specialty]
        .join(' ')
        .toLowerCase()
        .match(/[a-z0-9]{3,}/g),
    );
    const active = new Set(
      a.tickets
        ?.map((t) => t.title)
        .join(' ')
        .toLowerCase()
        .match(/[a-z0-9]{3,}/g),
    );
    return [...terms].reduce((n, t) => n + (words.has(t) ? 1 : 0) + (active.has(t) ? 3 : 0), 0);
  }
  const assignments = view.agents.filter((a) => a.role).sort((a, b) => score(b) - score(a));
  function budget(a: Agent) {
    const rate = prompt(
      'Estimated cents per call for ' + a.name + ' (0 disables estimates)',
      String(a.rate ?? 0),
    );
    if (rate === null) return;
    const cap =
      Number(rate) === 0
        ? '0'
        : prompt(
            'Lifetime cap in cents. Estimates cannot guarantee a provider billing limit.',
            String(a.cap ?? 0),
          );
    if (cap !== null) void send('budget', a.id, { rate: Number(rate), cap: Number(cap) });
  }
  async function testAll() {
    const remote = eligible.filter((a) => !a.id.startsWith('local:')).length;
    if (remote > (view?.remaining ?? (view?.unlimited ? Infinity : 0)))
      return setError(
        'Testing every seat would exceed today’s remaining remote calls. Test individual agents below.',
      );
    if (
      !confirm(
        'Send a challenge to ' +
          eligible.length +
          ' configured agents? This uses ' +
          remote +
          ' remote attempts. Provider charges may apply.',
      )
    )
      return;
    setPending(true);
    setError('');
    try {
      const failed = [];
      for (const a of eligible) {
        try {
          await request({ action: 'test', id: a.id, approved: true });
        } catch {
          failed.push(a.name);
        }
      }
      if (failed.length) setError('Could not start checks for ' + failed.join(', '));
      await load();
    } finally {
      setPending(false);
    }
  }
  return (
    <div className="mc-main space-y-4 text-sm text-zinc-300">
      <header className="mc-status">
        <div>
          <span className={view.online ? "mc-online" : "mc-down"} aria-hidden="true"/>
          <p className="mt-1 text-zinc-400">
            Bus {view.online ? 'connected' : 'unavailable'} · {view.agents.filter(fresh).length} of{' '}
            {view.agents.length} replied in the last 5 minutes
          </p>
        </div>
      </header>
      <Headquarters view={view} refresh={load} />
      {error && <p role="alert" className="text-amber-300">{error}</p>}
      <details className="mc-classic">
        <summary>Advanced mission desk</summary>
        <button className={btn} disabled={pending || !eligible.length} onClick={testAll}>
          Test all agents ({eligible.length})
        </button>
      {view.ops && (
        <section className="wire-panel space-y-3 p-4">
          <h3 className="font-semibold text-white">LightBringer · local operations</h3>
          <details>
            <summary className="cursor-pointer text-teal-200">
              Bus seats · {view.ops.engineering?.filter((e) => e.registered).length} of{' '}
              {view.ops.engineering?.length} registered
            </summary>
            <div className="grid gap-2 py-3 lg:grid-cols-3">
              {view.ops.engineering?.map((e) => (
                <div key={e.id} className="rounded-lg border border-zinc-800 p-3">
                  <b>{name(e.id)}</b>
                  <p>
                    {e.registered === null ? 'Bus unknown' : e.registered ? 'Registered' : 'Unregistered'} ·{' '}
                    {e.inbox ? e.pending + ' pending' : 'Inbox missing'}
                  </p>
                  <p className="text-xs text-zinc-400">Last verified reply · {stamp(e.lastReply)}</p>
                </div>
              ))}
            </div>
          </details>
          {view.ops.engineering?.some((e) => e.registered === false) && (
            <button className={btn} disabled={pending} onClick={() => send('registerEngineering')}>
              Register missing bus seats
            </button>
          )}
          <button className={btn} disabled={pending} onClick={() => send('priority')}>
            Ask Loyal for priorities
          </button>
          <p>
            Local review of up to 15 open tickets and 12 open missions, their latest output, Brain ownership
            and the last check. Leo dispatches. Jeremy approves.
          </p>
          {view.priority && (
            <details open>
              <summary>{stamp(view.priority.at)} · Loyal priority review</summary>
              <p className="whitespace-pre-wrap">{view.priority.answer}</p>
            </details>
          )}
          <p>
            Inbox polling {view.ops.listener ? 'on' : 'off'} · Last poll {stamp(view.ops.last)} ·
            {view.ops.inboxes.map((i) => ' ' + i.agent + ' (' + i.pending + ' pending)').join(' · ')}
          </p>
          <p>
            Inbox delivery does not wake ChatGPT. Oracle reads 00-Shared/BRAIN/BRAIN.md and related notes.
          </p>
          <button className={btn} onClick={inspect}>
            Inspect GPU and Loyal slots
          </button>
          {host && <p>GPU, used MiB, total MiB, utilization % · {host}</p>}
          <p>
            Run the RTX 4070 inference query through SearXNG and ask Loyal to compare results with Oracle.
            Each check uses one call. The last seven runs stay here.
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <button
              className={btn}
              disabled={pending || view.ops.checks[0]?.status === 'Running'}
              onClick={() => send('check')}
            >
              Check Oracle + web + Loyal
            </button>
            {view.ops.schedulesAllowed && (
              <label>
                <input
                  type="checkbox"
                  disabled={pending}
                  checked={view.ops.nightly}
                  onChange={(e) => send('nightly', undefined, { enabled: e.target.checked })}
                />{' '}
                Daily at 3 AM Chicago time
              </label>
            )}
          </div>
          {view.ops.checks.map((c) => (
            <details key={c.at}>
              <summary className="cursor-pointer">
                {stamp(c.at)} · {c.status} · {c.oracle} local / {c.web} web · {c.elapsed ?? '…'} ms
              </summary>
              <p className="whitespace-pre-wrap">{c.answer}</p>
              {c.sources?.map((v, i) => (
                <p className="break-words" key={i}>
                  [{i + 1}] {v.title} {v.url} · {v.excerpt}
                </p>
              ))}
            </details>
          ))}
        </section>
      )}
      <OracleResearch view={view} pending={pending} run={(id, args) => send('research', id, args)} />
      <div className="grid gap-4 lg:grid-cols-2">
        <section className="wire-panel space-y-3 p-4">
          <h3 className="font-semibold text-white">New mission</h3>
          <textarea
            className={field + ' w-full'}
            rows={3}
            maxLength={1000}
            placeholder="What should the team deliver?"
            aria-label="Mission goal"
            value={goal}
            onChange={(e) => setGoal(e.target.value)}
          />
          <label className="block">
            <input type="checkbox" checked={boardroom} onChange={(e) => setBoardroom(e.target.checked)} />{' '}
            Boardroom · 2–4 independent opinions and a final reviewer
          </label>
          <button
            className={btn}
            onClick={() => {
              if (!assignments.length) {
                const fallback = eligible
                  .filter(fresh)
                  .sort(
                    (a, b) =>
                      Number(b.id.startsWith('local:')) - Number(a.id.startsWith('local:')) ||
                      (a.ms ?? Infinity) - (b.ms ?? Infinity),
                  )
                  .slice(0, boardroom ? 3 : 2);
                if (fallback.length < (boardroom ? 3 : 2))
                  return setError('Test more agents first. No Brain assignments available.');
                setError('');
                setTeam(fallback.map((a) => a.id));
                return;
              }
              const pool = eligible.filter((a) => fresh(a) && (a.role?.available ?? !!a.tickets?.length));
              const reviewer =
                pool.find((a) => a.id.startsWith('local:Loyal ')) ?? pool.find((a) => a.id === 'leo');
              const owners = pool
                .filter((a) => a !== reviewer && !a.id.startsWith('local:Loyal ') && score(a) > 0)
                .sort((a, b) => score(b) - score(a) || (a.ms ?? Infinity) - (b.ms ?? Infinity))
                .slice(0, boardroom ? 2 : 1);
              if (!reviewer || owners.length < (boardroom ? 2 : 1))
                return setError(
                  'Need a matching owner for each opinion and a verified Loyal or Leo reviewer. Add goal keywords, test agents or choose manually.',
                );
              const picks = [...owners, reviewer];
              setError('');
              setTeam(picks.map((a) => a.id));
            }}
          >
            Suggest team · Brain owners and priority reviewer
          </button>
          <details>
            <summary className="cursor-pointer">
              Brain assignments · {assignments.length} matched · {view.agents.length - assignments.length}{' '}
              without a role
            </summary>
            <p>Open ticket keywords count triple. Vault status is separate from live activity.</p>
            {assignments.map((a) => (
              <details className="my-2" key={a.id}>
                <summary>
                  {a.name} · {a.role?.available ? 'Assigned' : 'On hold'} · {score(a)} match points
                </summary>
                {profile(a.role!)}
                {view.missions
                  .filter((m) => m.state === 'running' && m.agents[m.outputs.length] === a.id)
                  .map((m) => (
                    <p key={m.id}>Working on {m.goal}</p>
                  ))}
              </details>
            ))}
          </details>
          <p>Choose 2–5 agents in order. The last one reviews the work.</p>
          <div className="flex flex-wrap gap-2">
            {team.map((id, i) => (
              <button key={id} className={btn} onClick={() => setTeam(team.filter((t) => t !== id))}>
                {i + 1}. {name(id)} ×
              </button>
            ))}
          </div>
          <select
            className={field}
            value=""
            aria-label="Add agent"
            disabled={team.length >= 5}
            onChange={(e) => setTeam([...team, e.target.value])}
          >
            <option value="" disabled>
              Add agent…
            </option>
            {eligible
              .filter((a) => !team.includes(a.id))
              .map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
          </select>
          {team.length > 0 && (
            <div>
              {roles.map((r, i) => (
                <div key={team[i]}>{r ? profile(r) : name(team[i]) + ' · no Brain role'}</div>
              ))}
              <label>
                <input
                  type="checkbox"
                  checked={preview === snapshot}
                  disabled={!roles.every((r) => r?.available)}
                  onChange={(e) => setPreview(e.target.checked ? snapshot : undefined)}
                />{' '}
                Include each selected bot’s own role, specialty and restrictions. Bus participants may see
                these details.
              </label>
            </div>
          )}
          <label className="block">
            <input type="checkbox" checked={share} onChange={(e) => setShare(e.target.checked)} /> Include
            saved team notes
          </label>
          <p className="text-xs text-zinc-400">
            Goals and drafts go to selected providers or the shared bus. Charges may apply. Approval records
            your decision locally.
          </p>
          <button
            className={btn}
            disabled={pending || !goal.trim() || team.length < (boardroom ? 3 : 2)}
            onClick={() =>
              send('start', undefined, {
                goal,
                agents: team,
                share,
                boardroom,
                roles: preview === snapshot ? roles : undefined,
              })
            }
          >
            Start mission
          </button>
        </section>
        <section className="wire-panel space-y-3 p-4">
          <h3 className="font-semibold text-white">Team memory & budget</h3>
          {!!view.research?.length && (
            <details>
              <summary className="cursor-pointer">Add research to unsaved notes</summary>
              <p>Review private details before saving or sharing. Notes are limited to 800 characters.</p>
              {view.research
                .filter((r) => !r.evidenceOnly)
                .map((r) => (
                  <button
                    key={r.at}
                    className={btn}
                    onClick={() =>
                      setMemory(((memory ?? view.memory) + '\n' + r.answer).trim().slice(0, 800))
                    }
                  >
                    + {r.question}
                  </button>
                ))}
            </details>
          )}
          <textarea
            rows={4}
            className={field + ' w-full'}
            aria-label="Team notes"
            maxLength={800}
            placeholder="Decisions and context to carry into future missions. Keep secrets out."
            value={memory ?? view.memory}
            onChange={(e) => setMemory(e.target.value)}
          />
          <label className="block">
            {view.unlimited?'Saved lifetime limit (inactive)':'Lifetime calls per remote or bus agent'}{' '}
            <input
              className={field + ' w-24'}
              type="number"
              min={1}
              max={10000}
              value={limit ?? view.limit}
              onChange={(e) => setLimit(Number(e.target.value))}
            />
          </label>
          <p className="text-xs text-zinc-400">
            Includes checks and failed attempts in Mission Control. Costs include reported amounts only.
          </p>
          <button
            className={btn}
            disabled={pending}
            onClick={() =>
              send('settings', undefined, { memory: memory ?? view.memory, limit: limit ?? view.limit })
            }
          >
            Save settings
          </button>
        </section>
      </div>
      {view.missions.map((m) => (
        <details key={m.id} className="wire-panel p-4">
          <summary className="cursor-pointer break-words">
            <b className="mr-3 text-teal-200">
              {m.state} · {m.outputs.length}/{m.agents.length}
            </b>
            {m.boardroom ? 'Boardroom · ' : ''}
            {m.goal} {m.created && stamp(m.created)}
          </summary>
          <button
            className={btn}
            onClick={() => {
              setGoal(m.goal);
              setTeam(m.agents);
              setShare(false);
              setPreview(undefined);
              setBoardroom(!!m.boardroom);
              document.querySelector<HTMLTextAreaElement>('[aria-label="Mission goal"]')?.focus();
            }}
          >
            Load for replay without notes
          </button>
          {m.agents.map((a, i) => (
            <div key={a} className="my-3">
              <b>{name(a)}</b>
              <p className="whitespace-pre-wrap break-words">{m.outputs[i] ?? '—'}</p>
            </div>
          ))}
          <p className="text-amber-300">{m.error}</p>
          {(m.state === 'review'
            ? ['approve', 'reject']
            : m.state === 'failed' && m.attempts < 2
              ? ['retry']
              : m.state === 'running'
                ? ['cancel']
                : []
          ).map((action) => (
            <button
              key={action}
              className={btn + ' mr-2 capitalize'}
              disabled={pending}
              onClick={() => send(action, m.id)}
            >
              {action}
            </button>
          ))}
          {m.state === 'approved' && (
            <button
              className={btn}
              onClick={() =>
                setMemory(((memory ?? view.memory) + '\n' + m.outputs.at(-1)).trim().slice(0, 800))
              }
            >
              Copy final review into notes for editing
            </button>
          )}
        </details>
      ))}
      <section className="wire-panel space-y-3 p-4">
        <h3 className="font-semibold text-white">Add a provider</h3>
        <div className="flex flex-wrap gap-2">
          {view.providers
            .filter((p) => !p.enabled)
            .map((p) =>
              p.ready ? (
                <button key={p.id} className={btn} disabled={pending} onClick={() => send('enable', p.id)}>
                  + {p.name}
                </button>
              ) : (
                <a className={btn} key={p.id} href="#connectors">
                  Configure {p.name} ↗
                </a>
              ),
            )}
        </div>
      </section>
      <section className="wire-panel overflow-auto p-4">
        <input
          className={field}
          placeholder="Find an agent"
          aria-label="Find an agent"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        <p className="my-3 text-xs text-zinc-400">
          Setup indicates local configuration. Bus names are self-reported. Reconnect restores a missing inbox
          and runs a paid check if applicable.
        </p>
        <table className="w-full min-w-[800px] text-left text-xs">
          <thead className="text-zinc-400">
            <tr>
              {[
                'Agent / setup',
                'Last bus activity',
                'Last reply check',
                'Watercooler post',
                'Success / calls',
                'Actions',
              ].map((h) => (
                <th key={h} className="py-3">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {view.agents
              .filter((a) => (a.name + ' ' + a.id).toLowerCase().includes(filter.toLowerCase()))
              .map((a) => (
                <tr key={a.id} className="border-t border-zinc-800">
                  <td className="py-3 pr-2">
                    <b>{a.name}</b>
                    {a.tickets?.map((t, i) => (
                      <p key={i} className="max-w-xs whitespace-normal">
                        {t.status} · {t.title} {t.gate === 'human' ? '· Jeremy approval' : ''}
                      </p>
                    ))}
                    <div>
                      {a.ready
                        ? a.direct
                          ? a.id.startsWith('local:')
                            ? 'Local chat'
                            : 'Direct API'
                          : 'Bus configured'
                        : a.id === 'commandcode'
                          ? 'Check bus, key & model'
                          : 'Setup needed'}
                    </div>
                  </td>
                  <td>{a.direct ? '—' : stamp(a.seen)}</td>
                  <td className="max-w-48 break-words pr-2">
                    <span className={a.error ? 'text-amber-300' : fresh(a) ? 'text-teal-300' : ''}>
                      {a.busy ? 'Waiting…' : a.error || stamp(a.success)}
                    </span>
                    <div>{a.ms != null && a.ms + ' ms'}</div>
                    {a.lastTask && <div>Last task · {a.lastTask}</div>}
                  </td>
                  <td>{a.direct ? '—' : stamp(a.post)}</td>
                  <td>
                    {a.successes ?? 0} / {a.calls ?? 0}
                    <div>{a.tokens ?? 0} tokens</div>
                    {!!a.cost && '$' + a.cost.toFixed(4)} {!!a.unpriced && a.unpriced + ' unpriced'}
                  </td>
                  <td>
                    {a.id.startsWith('local:') ? (
                      <span>Local · unlimited</span>
                    ) : (
                      <button className={btn} disabled={pending || a.busy} onClick={() => budget(a)}>
                        {view.unlimited ? 'Unlimited' : a.cap ? 'Est. ' + (a.reserved ?? 0) + ' / ' + a.cap + '¢' : 'Budget'}
                      </button>
                    )}{' '}
                    <button className={btn} disabled={pending || a.busy} onClick={() => send('test', a.id)}>
                      Test
                    </button>{' '}
                    {!a.direct && (
                      <button
                        className={btn}
                        disabled={pending || a.busy}
                        onClick={() => send('reconnect', a.id)}
                      >
                        Reconnect
                      </button>
                    )}
                  </td>
                </tr>
              ))}
          </tbody>
        </table>
      </section>
      </details>
    </div>
  );
}
