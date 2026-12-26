import { usePage } from './Navigation';
import { Capture } from './Capture';
import { useState } from 'react';
import type { Data } from './Headquarters';
import type { View } from './MissionControl';
import type { ConnectorView } from '../types';
import { api } from '../api';

const box = 'rounded-xl border border-slate-700 bg-slate-950/60 p-4 space-y-3 break-words min-w-0';
const btn =
  'rounded-lg bg-cyan-300/10 px-3 py-2 text-cyan-100 hover:bg-cyan-300/20 aria-pressed:bg-cyan-200 aria-pressed:text-black disabled:opacity-40';
const field = 'w-full rounded-lg border border-white/15 bg-zinc-950 px-3 py-2';
const pages = [
  'Sessions',
  'Brain',
  'Factory',
  'Arena',
  'Studio',
  'Dock',
  'Specialists',
  'Company',
  'Timeline',
];
const when = (n: number) => new Date(n).toLocaleString();
type Props = {
  view: View;
  h: Data;
  project: string;
  choose: (p: string) => void;
  show: (p: string) => void;
  name: (a: string) => string;
  run: (action: string, p: object) => Promise<any>;
};
type Graph = {
  name: string;
  path: string;
  links: string[];
  lines: { line: number; text: string; flag: boolean }[];
}[];
type Dispatch = (op: string, data?: object) => Promise<any>;
function download(name: string, text: string) {
  const link = document.createElement('a');
  link.download = name;
  link.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 3000);
}
function Brain({ act, append }: { act: Dispatch; append: (text: string) => void }) {
  const [graph, set] = useState<Graph>([]),
    [picked, pick] = useState('BRAIN'),
    [q, search] = useState(''),
    [flags, only] = useState(false);
  const node = graph.find((x) => x.name === picked);
  const xy = (i: number) => [
    350 + 235 * Math.cos((2 * Math.PI * i) / graph.length),
    170 + 120 * Math.sin((2 * Math.PI * i) / graph.length),
  ];
  return (
    <div className={box}>
      <button className={btn} onClick={async () => set((await act('graph')) ?? [])}>
        Read Oracle graph
      </button>
      <p>
        Read-only · eight core Brain files · edges indicate explicit note references. Amber flags mark review
        language, not a verified contradiction.
      </p>
      {node && (
        <>
          <svg className="w-full max-h-96" viewBox="0 0 700 340">
            {graph.flatMap((n, i) =>
              n.links.map((l) => {
                const j = graph.findIndex((x) => x.name === l);
                return j < 0 ? null : (
                  <line
                    key={n.name + l}
                    x1={xy(i)[0]}
                    y1={xy(i)[1]}
                    x2={xy(j)[0]}
                    y2={xy(j)[1]}
                    stroke={n === node || l === picked ? '#22d3ee' : '#374151'}
                    strokeWidth={2}
                  />
                );
              }),
            )}
            {graph.map((n, i) => (
              <g
                key={n.name}
                transform={'translate(' + xy(i).join(' ') + ')'}
                role="button"
                tabIndex={0}
                className="cursor-pointer"
                onKeyDown={(e) => {
                  if (e.key === 'Enter') pick(n.name);
                }}
                onClick={() => pick(n.name)}
              >
                <rect
                  x="-89"
                  y="-17"
                  width="178"
                  height="34"
                  rx="12"
                  fill={n === node ? '#155e75' : '#0f172a'}
                  stroke={n.lines.some((l) => l.flag) ? '#fbbf24' : '#0891b2'}
                />
                <text textAnchor="middle" y="4" fontSize="12" fill="white">
                  {n.name}
                </text>
              </g>
            ))}
          </svg>
          <b>{node.path} · first 500 nonempty lines</b>
          <input
            className={field}
            placeholder="Filter selected note"
            value={q}
            onChange={(e) => search(e.target.value)}
          />
          <label>
            <input type="checkbox" checked={flags} onChange={() => only(!flags)} /> Review flags only
          </label>
          <div className="max-h-96 overflow-auto">
            {node.lines
              .filter((l) => (!flags || l.flag) && l.text.toLowerCase().includes(q.toLowerCase()))
              .map((l) => (
                <p className={l.flag ? 'text-amber-200 py-1' : 'py-1'} key={l.line}>
                  <button className={btn} onClick={() => append(node.path + ':' + l.line + ' · ' + l.text)}>
                    + {l.line}
                  </button>{' '}
                  {l.text}
                </p>
              ))}
          </div>
        </>
      )}
    </div>
  );
}
function Studio({ act }: { act: Dispatch }) {
  const [files, set] = useState<string[]>([]),
    [sha, head] = useState(''),
    [path, pick] = useState('draft.html'),
    [base, original] = useState(''),
    [text, edit] = useState(''),
    [preview, render] = useState(false);
  const before = base.split('\n'),
    after = text.split('\n');
  const changes = Array.from({ length: Math.max(before.length, after.length) }, (_, i) => i).filter(
    (i) => before[i] !== after[i],
  );
  function patch(from: string, to: string) {
    const rows = (value: string) => (value === '' ? [] : value.replace(/\n$/, '').split('\n'));
    const emit = (value: string, prefix: string) => [
      ...rows(value).map((x) => prefix + x),
      ...(value && !value.endsWith('\n') ? ['\\ No newline at end of file'] : []),
    ];
    const range = (value: string) => (value ? '1,' + rows(value).length : '0,0');
    return [
      '--- a/' + path,
      '+++ b/' + path,
      '@@ -' + range(from) + ' +' + range(to) + ' @@',
      ...emit(from, '-'),
      ...emit(to, '+'),
      '',
    ].join('\n');
  }
  function replace(path: string, body: string) {
    if (text !== base && !confirm('Discard unsaved edits?')) return;
    pick(path);
    edit(body);
    original(body);
    render(false);
  }
  return (
    <div className={box}>
      <button
        className={btn}
        onClick={async () => {
          const r = await act('repo');
          if (r) {
            set(r.files);
            head(r.sha);
          }
        }}
      >
        Browse local Git HEAD
      </button>
      <button className={btn} onClick={() => replace('draft.html', '')}>
        New HTML
      </button>
      {sha && (
        <>
          <a
            className={btn}
            target="_blank"
            rel="noreferrer"
            href={'https://github.com/jpanasuk-netizen/connecture/tree/' + sha}
          >
            GitHub · {sha.slice(0, 8)}
          </a>
          <select
            className={field}
            value={path}
            onChange={async (e) => {
              const r = await act('repo', { path: e.target.value });
              if (r) {
                head(r.sha);
                replace(r.path, r.body);
              }
            }}
          >
            <option value="draft.html" disabled>
              Choose source
            </option>
            {files.map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
        </>
      )}
      <p>
        Draft only · {path} · {changes.length} changed line positions
      </p>
      <textarea
        className={field + ' font-mono'}
        rows={14}
        spellCheck={false}
        value={text}
        onChange={(e) => edit(e.target.value)}
      />
      <button className={btn} onClick={() => download(path.split('/').pop() || 'draft.txt', text)}>
        Export draft
      </button>
      <button className={btn} onClick={() => download('original-' + path.split('/').pop(), base)}>
        Export original
      </button>
      {path !== 'draft.html' && base !== text && (
        <>
          <button className={btn} onClick={() => download('change.patch', patch(base, text))}>
            Export patch
          </button>
          <button className={btn} onClick={() => download('rollback.patch', patch(text, base))}>
            Export rollback
          </button>
        </>
      )}
      <button
        className={btn}
        onClick={() => {
          if (confirm('Revert edits?')) edit(base);
        }}
      >
        Revert
      </button>
      <button className={btn} onClick={() => render(!preview)}>
        Toggle static HTML preview
      </button>
      {preview && (
        <iframe
          title="Static preview"
          className="bg-white w-full h-96"
          sandbox=""
          referrerPolicy="no-referrer"
          srcDoc={
            '<meta http-equiv="Content-Security-Policy" content="default-src &apos;none&apos;; style-src &apos;unsafe-inline&apos;; img-src data:; base-uri &apos;none&apos;; form-action &apos;none&apos;">' +
            text.replace(/<meta\b[^>]*>/gi, '')
          }
        />
      )}
      <div className="max-h-80 overflow-auto font-mono">
        {changes.slice(0, 200).map((i) => (
          <div key={i}>
            <p className="text-red-300">
              {i + 1} − {before[i]}
            </p>
            <p className="text-teal-200">
              {i + 1} + {after[i]}
            </p>
          </div>
        ))}
      </div>
    </div>
  );
}
function Dock({ view, h }: { view: View; h: Data }) {
  const [items, list] = useState<ConnectorView[]>([]),
    [error, fail] = useState(''),
    [log, add] = useState<string[]>([]);
  return (
    <div className={box}>
      <p>
        Bus · {view.online ? 'connected' : 'offline'} · Oracle · {view.oracle ? 'connected' : 'unavailable'} ·{' '}
        {view.searchProvider} · {view.web ? 'available' : 'unavailable'}
      </p>
      <p>Local chat · {view.local.join(', ') || 'None'}</p>
      <button
        className={btn}
        onClick={async () => {
          try {
            list((await api.listConnectors()).connectors);
            fail('');
          } catch {
            fail('Connector inventory unavailable');
          }
        }}
      >
        Refresh connector inventory
      </button>
      <a href="#connectors" className={btn}>
        Manage permissions
      </a>
      <p>{error}</p>
      {log.map((x, i) => (
        <p key={i}>{x}</p>
      ))}
      {items.map((x) => (
        <details className={box} key={x.id}>
          <summary>
            {x.name} · {x.state.enabled ? 'enabled' : 'disabled'} · {x.state.lastStatus ?? 'untested'}
          </summary>
          <p>{x.description}</p>
          <p>{x.capabilities.join(' · ')}</p>
          <p>
            {x.state.lastCheckedAt} {x.state.lastMessage}
          </p>
          <button
            disabled={!x.state.enabled || !x.implemented || h.studio.offline || h.paused}
            className={btn}
            onClick={async () => {
              if (!confirm('Test ' + x.name + '? This may contact the configured service.')) return;
              try {
                const r = await api.testConnector(x.id);
                add((old) => [when(Date.now()) + ' · ' + x.name + ' · ' + r.result.message, ...old]);
                list((old) => old.map((y) => (y.id === x.id ? r.connector : y)));
              } catch {
                fail('Check failed');
              }
            }}
          >
            Test connection
          </button>
        </details>
      ))}
    </div>
  );
}
export function Continuity({ h, view, run, name, project, choose, show }: Props) {
  const [page, open] = usePage('Desk', pages, 'Sessions'),
    [title, label] = useState(''),
    [text, write] = useState(''),
    [id, pick] = useState(''),
    [target, send] = useState(''),
    [q, search] = useState(''),
    [category, specialty] = useState('Research'),
    [prompt, ask] = useState(''),
    [challenge, setChallenge] = useState(''),
    [pair, duel] = useState(['', '']),
    [steps, change] = useState([
      { agent: '', task: 'Draft a plan' },
      { agent: '', task: 'Challenge assumptions and verify sources' },
    ]),
    [workflow, saveAs] = useState(''),
    [profile, alias] = useState(''),
    [brief, describe] = useState(''),
    [warning, warn] = useState('');
  const d = h.desk;
  if (!d) return <p>Refresh after updating the desktop API.</p>;
  const act: Dispatch = (op, data = {}) => run('studio', { op, desk: true, project, ...data });
  const options = (
    <>
      <option value="">Choose seat</option>
      {view.agents.map((a) => (
        <option key={a.id} value={a.id}>
          {a.name} · {a.id}
          {!a.ready ? ' · unavailable' : ''}
        </option>
      ))}
    </>
  );
  const p = h.projects.find((x) => x.id === project);
  const unit = d.units.find((x) => x.project === project);
  const entries = d.entries.filter((x) => x.project === project);
  const dollars = (cents: number) =>
    (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
  const sessions = d.sessions.filter((x) => x.project === project);
  const missions = view.missions.filter(
    (m) => (h.missions.find((x) => x.id === m.id)?.project ?? '') === project,
  );
  function append(s: string) {
    write((v) => [v, s].filter(Boolean).join('\n\n'));
    open('Sessions');
  }
  function load(t: string, s: string, key = '') {
    if (text && text !== s && !confirm('Replace the current handoff draft?')) return;
    label(t.slice(0, 100));
    write(s);
    pick(key);
    open('Sessions');
  }
  const draft = { id, text, title };
  const matched = (x: string) => x.toLowerCase().includes(q.toLowerCase());
  const lookup = (
    <input
      className={field}
      value={q}
      placeholder="Filter by title, agent or content"
      onChange={(e) => search(e.target.value)}
    />
  );
  const events = [
    ...sessions.map((s) => ({ at: s.at, title: s.title, text: s.text, id: s.id })),
    ...missions.map((m) => ({
      at: m.created ?? 0,
      title: m.state + ' · ' + m.goal,
      text: [...m.outputs.map((o, i) => name(m.agents[i]) + ' · ' + o), m.reason].join('\n'),
      id: '',
    })),
    ...h.studio.history
      .filter((x) => x.project === project)
      .map((x) => ({ at: x.at, title: 'Board', text: x.text, id: '' })),
    ...h.studio.rooms
      .filter((r) => (r.project ?? '') === project)
      .flatMap((r) =>
        r.posts.map((x) => ({ at: x.at, title: r.title + ' · ' + x.from, text: x.text, id: '' })),
      ),
  ]
    .sort((a, b) => b.at - a.at)
    .filter((x) => matched(x.title + ' ' + x.text));
  return (
    <div className={box}>
      <div className="flex flex-wrap gap-2">
        {pages.map((x) => (
          <button key={x} className={btn} aria-pressed={page === x} onClick={() => open(x)}>
            {x}
          </button>
        ))}
      </div>
      <select
        className={field}
        aria-label="Desk project"
        value={project}
        onChange={(e) => {
          if (
            (text || prompt || challenge) &&
            !confirm('Switch projects and clear unsaved session and assignment text?')
          )
            return;
          choose(e.target.value);
          write('');
          label('');
          pick('');
          ask('');
          setChallenge('');
          warn('');
          search('');
        }}
      >
        <option value="">Unassigned work</option>
        {h.projects.map((x) => (
          <option key={x.id} value={x.id}>
            {x.title}
          </option>
        ))}
      </select>
      <p className="text-xs text-zinc-400">
        Sessions and timeline follow the selected project. Templates, profiles, rankings, Brain, connectors
        and repository are shared on this desktop.
      </p>
      {page === 'Sessions' && (
        <>
          <h3>Continue with another AI</h3>
          <input
            className={field}
            value={title}
            placeholder="Session title"
            maxLength={100}
            onChange={(e) => label(e.target.value)}
          />
          <textarea
            className={field}
            value={text}
            rows={10}
            placeholder="Paste a transcript, instructions, source URL, code, decisions or unfinished work"
            onChange={(e) => write(e.target.value)}
          />
          <p>
            {text.length.toLocaleString()} characters · Only this text goes to the selected seat. External
            tools and bus agents may retain it.
          </p>
          <div className="flex flex-wrap gap-2">
            <button className={btn} onClick={() => load('', '')}>
              New
            </button>
            <button className={btn} disabled={!title || !text} onClick={() => act('saveSession', draft)}>
              Save checkpoint
            </button>
            <button
              className={btn}
              disabled={!text}
              onClick={() => download('handoff.md', '# ' + title + '\n\n' + text)}
            >
              Export handoff
            </button>
            <button
              className={btn}
              disabled={!text || text.length > 11000}
              onClick={async () => {
                const r = await act('summarize', { text });
                if (r && confirm('Use this local summary instead?\n' + r.text)) write(r.text);
              }}
            >
              Condense with Loyal
            </button>
            {p && (
              <button className={btn} onClick={() => append(p.title + '\n' + p.notes)}>
                Add project brief
              </button>
            )}
          </div>
          <Capture key={project} project={project} append={append} />
          <select
            value={target}
            className={field}
            aria-label="Handoff recipient"
            onChange={(e) => send(e.target.value)}
          >
            {options}
          </select>
          <button
            className={btn}
            disabled={!target || !title || !text}
            onClick={() => act('continue', { ...draft, team: [target] })}
          >
            Continue with {name(target) || 'selected seat'}
          </button>
          <details>
            <summary>Add existing material</summary>
            {missions.map((m) => (
              <button
                className={btn}
                key={m.id}
                onClick={() =>
                  append(
                    [
                      m.goal,
                      ...m.outputs.map((o, i) => name(m.agents[i]) + ' · ' + o),
                      m.reason,
                      m.dossier?.answer,
                      ...(m.dossier?.sources ?? []).map((x) => x.title + ' ' + x.excerpt),
                    ]
                      .filter(Boolean)
                      .join('\n'),
                  )
                }
              >
                {m.goal}
              </button>
            ))}
            {h.docs
              .filter((x) => x.project === project)
              .map((x) => (
                <button
                  className={btn}
                  key={x.id}
                  onClick={async () => {
                    const rows = await run('studio', { op: 'read', id: x.id });
                    if (rows) append(x.title + '\n' + rows[0].text);
                  }}
                >
                  {x.title}
                </button>
              ))}
            {view.research.map((r, i) => (
              <button
                className={btn}
                key={i}
                onClick={() =>
                  append(
                    [
                      r.question,
                      r.answer,
                      ...r.sources.map((x) => x.title + ' ' + (x.url ?? x.excerpt)),
                    ].join('\n'),
                  )
                }
              >
                Research · {r.question}
              </button>
            ))}
          </details>
          {lookup}
          {sessions
            .filter((s) => matched(s.title + s.text))
            .map((s) => (
              <details className={box} key={s.id}>
                <summary>
                  {s.title} · {when(s.at)} · {s.agent ? name(s.agent) : 'Jeremy'}
                </summary>
                <pre className="whitespace-pre-wrap">{s.text}</pre>
                <button className={btn} onClick={() => load(s.title, s.text, s.id)}>
                  Resume
                </button>
                {s.parent && (
                  <button
                    className={btn}
                    onClick={() => {
                      const prior = sessions.find((x) => x.id === s.parent);
                      if (prior) load(prior.title, prior.text + '\n\n' + s.text, s.id);
                    }}
                  >
                    Include prior checkpoint
                  </button>
                )}
              </details>
            ))}
        </>
      )}
      {page === 'Brain' && <Brain act={act} append={append} />}
      <div hidden={page !== 'Studio'}>
        <Studio act={act} />
      </div>
      {page === 'Dock' && <Dock view={view} h={h} />}
      {page === 'Specialists' && (
        <>
          <p>Reusable instructions for existing seats. Profiles grant no new tools or access.</p>
          <input
            className={field}
            placeholder="Specialist name"
            value={profile}
            onChange={(e) => alias(e.target.value)}
          />
          <select className={field} value={target} onChange={(e) => send(e.target.value)}>
            {options}
          </select>
          <textarea
            className={field}
            placeholder="Responsibilities, boundaries and deliverable"
            maxLength={300}
            value={brief}
            onChange={(e) => describe(e.target.value)}
          />
          <button
            className={btn}
            onClick={() => act('profile', { title: profile, team: [target], text: brief })}
          >
            Save specialist
          </button>
          <input
            aria-label="Import profile"
            type="file"
            accept=".json"
            onChange={async (e) => {
              const f = e.target.files?.[0];
              if (!f) return;
              try {
                if (f.size > 5000) throw Error();
                const x = JSON.parse(await f.text());
                if (![x.title, x.agent, x.brief].every((v) => typeof v === 'string')) throw Error();
                alias(x.title);
                describe(x.brief);
                send(x.agent);
              } catch {
                alert('Invalid specialist definition');
              }
            }}
          />
          {d.profiles.map((s) => (
            <div key={s.id} className={box}>
              <b>
                {s.title} · {name(s.agent)}
              </b>
              <p>{s.brief}</p>
              <button
                className={btn}
                onClick={() => {
                  alias(s.title);
                  send(s.agent);
                  describe(s.brief);
                }}
              >
                Clone
              </button>
              <button className={btn} onClick={() => download('specialist.json', JSON.stringify(s, null, 2))}>
                Export
              </button>
              <button
                className={btn}
                onClick={() => {
                  send(s.agent);
                  append(s.brief);
                }}
              >
                Prepare test
              </button>
            </div>
          ))}
        </>
      )}
      {page === 'Factory' && (
        <>
          <input
            className={field}
            placeholder="Workflow name"
            value={workflow}
            onChange={(e) => saveAs(e.target.value)}
          />
          {steps.map((s, i) => (
            <div key={i} className={box}>
              <b>Step {i + 1}</b>
              <select
                className={field}
                aria-label={'Step ' + (i + 1)}
                value={s.agent}
                onChange={(e) => change(steps.map((x) => (x === s ? { ...x, agent: e.target.value } : x)))}
              >
                {options}
              </select>
              {d.profiles.map((a) => (
                <button
                  key={a.id}
                  className={btn}
                  onClick={() => change(steps.map((x) => (x === s ? { agent: a.agent, task: a.brief } : x)))}
                >
                  {a.title}
                </button>
              ))}
              <textarea
                className={field}
                maxLength={300}
                value={s.task}
                onChange={(e) => change(steps.map((x) => (x === s ? { ...x, task: e.target.value } : x)))}
              />
              <button
                className={btn}
                disabled={!i}
                onClick={() => {
                  const next = steps.slice();
                  next.splice(i, 1);
                  next.splice(i - 1, 0, s);
                  change(next);
                }}
              >
                Move up
              </button>
              <button
                className={btn}
                disabled={steps.length <= 2}
                onClick={() => change(steps.filter((x) => x !== s))}
              >
                Remove
              </button>
            </div>
          ))}
          <button
            className={btn}
            disabled={steps.length >= 5}
            onClick={() => change([...steps, { agent: '', task: '' }])}
          >
            Add step
          </button>
          <button
            className={btn}
            onClick={() =>
              act('template', {
                title: workflow,
                team: steps.map((x) => x.agent),
                tasks: steps.map((x) => x.task),
              })
            }
          >
            Save template
          </button>
          {d.templates.map((t) => (
            <button
              className={btn}
              key={t.id}
              onClick={() => {
                saveAs(t.title);
                change(t.team.map((a, i) => ({ agent: a, task: t.tasks[i] })));
              }}
            >
              Load · {t.title}
            </button>
          ))}
          <textarea
            className={field}
            maxLength={1000}
            value={prompt}
            placeholder="Mission goal"
            onChange={(e) => ask(e.target.value)}
          />
          <button
            className={btn}
            disabled={!prompt || steps.some((x) => !x.agent || !x.task.trim())}
            onClick={async () => {
              if (
                await run('start', {
                  goal: prompt,
                  project,
                  agents: steps.map((x) => x.agent),
                  tasks: steps.map((x) => x.task),
                })
              )
                show('Workbench');
            }}
          >
            Review and launch · {steps.filter((x) => !x.agent.startsWith('local:')).length} remote steps
          </button>
        </>
      )}
      {page === 'Arena' && (
        <>
          <p>
            Compare two independent responses. The vote hides labels until scored. Agent output and activity
            logs may reveal identity. Elo starts at 1500 per specialty.
          </p>
          <input
            className={field}
            placeholder="Specialty"
            maxLength={50}
            value={category}
            onChange={(e) => specialty(e.target.value)}
          />
          {pair.map((x, i) => (
            <select
              key={i}
              className={field}
              aria-label={'Seat ' + (i + 1)}
              value={x}
              onChange={(e) => duel(pair.map((v, j) => (i === j ? e.target.value : v)))}
            >
              {options}
            </select>
          ))}
          <textarea
            className={field}
            maxLength={1000}
            value={challenge}
            placeholder="Same challenge for both seats"
            onChange={(e) => setChallenge(e.target.value)}
          />
          <button
            className={btn}
            disabled={!pair[0] || !pair[1] || pair[0] === pair[1] || !challenge}
            onClick={() => act('arena', { team: pair, text: challenge, title: category })}
          >
            Run one matchup
          </button>
          {d.ratings
            .slice()
            .sort((a, b) => b.elo - a.elo)
            .filter((x) => x.category === category.trim().toLowerCase())
            .map((x, i) => (
              <p key={x.agent}>
                #{i + 1} · {name(x.agent)} · {x.elo} Elo · {x.wins} wins / {x.games} matches
              </p>
            ))}
          {d.rounds
            .filter((r) => r.project === project)
            .map((r) => (
              <div className={box} key={r.id}>
                <b>
                  {r.category} · {r.prompt}
                </b>
                <div className="grid md:grid-cols-2 gap-2">
                  {r.answers.map((a, i) => (
                    <div key={i} className={box}>
                      <b>{r.score === undefined ? 'AB'[i] : name(r.team[i]) + ' · ' + r.ms[i] + 'ms'}</b>
                      <p className="whitespace-pre-wrap">{a}</p>
                    </div>
                  ))}
                </div>
                {r.score === undefined ? (
                  ['A wins', 'Tie', 'B wins'].map((x, i) => (
                    <button
                      key={x}
                      className={btn}
                      onClick={() => act('vote', { id: r.id, score: 1 - i / 2 })}
                    >
                      {x}
                    </button>
                  ))
                ) : (
                  <p>{r.score === 0.5 ? 'Tie' : 'Winner · ' + name(r.team[r.score === 1 ? 0 : 1])}</p>
                )}
              </div>
            ))}
        </>
      )}
      {page === 'Company' && (
        <div className={box}>
          {p ? (
            <>
              <h3>{p.title} · Jeremy retains final approval</h3>
              <p>
                Project roster for planning. This does not grant access, create accounts, or dispatch
                assignments.
              </p>
              <form
                key={project}
                className={box}
                onSubmit={(e) => {
                  e.preventDefault();
                  const f = new FormData(e.currentTarget);
                  void act('unit', { team: f.getAll('agent'), text: f.get('mandate') });
                }}
              >
                <textarea
                  name="mandate"
                  required
                  maxLength={1000}
                  className={field}
                  defaultValue={unit?.mandate ?? p.notes}
                  placeholder="Company mandate"
                />
                <div className="grid md:grid-cols-2 gap-2">
                  {view.agents.map((a) => (
                    <label key={a.id}>
                      <input
                        name="agent"
                        type="checkbox"
                        value={a.id}
                        defaultChecked={unit?.team.includes(a.id)}
                      />{' '}
                      {a.name} · {a.role?.owns ?? a.id}
                    </label>
                  ))}
                </div>
                <button className={btn}>Save team without dispatch</button>
              </form>
              {unit && (
                <button
                  className={btn}
                  onClick={() =>
                    append(p.title + ' · ' + unit.mandate + '\nTeam · ' + unit.team.map(name).join(', '))
                  }
                >
                  Add company context to handoff
                </button>
              )}
              <p>
                Recorded revenue{' '}
                {dollars(entries.filter((x) => x.cents > 0).reduce((s, x) => s + x.cents, 0))} · expenses{' '}
                {dollars(-entries.filter((x) => x.cents < 0).reduce((s, x) => s + x.cents, 0))} · net{' '}
                {dollars(entries.reduce((s, x) => s + x.cents, 0))}
              </p>
              <form
                className={box}
                onSubmit={async (e) => {
                  e.preventDefault();
                  const f = e.currentTarget;
                  const data = new FormData(f);
                  if (
                    await act('entry', {
                      title: data.get('receipt'),
                      cents: Math.round(Number(data.get('amount')) * 100),
                    })
                  )
                    f.reset();
                }}
              >
                <input
                  className={field}
                  name="receipt"
                  placeholder="Unique receipt reference"
                  required
                  maxLength={200}
                />
                <input
                  className={field}
                  name="amount"
                  type="number"
                  step=".01"
                  required
                  placeholder="USD · negative for expenses"
                />
                <button className={btn}>Record only</button>
              </form>
              {entries.map((x) => (
                <p key={x.receipt}>
                  {when(x.at)} · {x.receipt} · {dollars(x.cents)}
                </p>
              ))}
            </>
          ) : (
            <button className={btn} onClick={() => show('Projects')}>
              Create a project or select one above
            </button>
          )}
        </div>
      )}
      {page === 'Timeline' && (
        <>
          {lookup}
          <button className={btn} onClick={() => download('timeline.json', JSON.stringify(events, null, 2))}>
            Export filtered history
          </button>
          <button
            className={btn}
            disabled={!events.length}
            onClick={async () => {
              const r = await act('summarize', { text: JSON.stringify(events.slice(0, 20)).slice(0, 10000) });
              if (r) warn(r.text);
            }}
          >
            Ask Loyal · latest 20 matches, 10k characters
          </button>
          <p className="whitespace-pre-wrap">{warning}</p>
          {events.map((x, i) => (
            <details key={i}>
              <summary>
                {when(x.at)} · {x.title}
              </summary>
              <p className="whitespace-pre-wrap">{x.text}</p>
              <button className={btn} onClick={() => load(x.title, x.text, x.id)}>
                Continue
              </button>
            </details>
          ))}
        </>
      )}
    </div>
  );
}
