import { useState } from 'react';
import type { Data } from './Headquarters';
import type { View } from './MissionControl';
type Props = {
  view: View;
  h: Data;
  run: (action: string, p: object) => Promise<any>;
  project: string;
  name: (s: string) => string;
  choose: (v: string) => void;
};
type Review = {
  head: string;
  target: string;
  clean: boolean;
  paths: string[];
  image: string;
  diff: string;
  preview: string;
};
export function Forge({ h, view, run, project, name, choose }: Props) {
  const [title, label] = useState(''),
    [agent, seat] = useState(''),
    [id, pick] = useState(''),
    [patch, write] = useState(''),
    [command, edit] = useState('node --test'),
    [auto, enable] = useState(false),
    [check, review] = useState<Review>(),
    [goal, ask] = useState('');
  const jobs = (h.forge?.jobs ?? []).filter((j) => j.project === project);
  const job = jobs.find((j) => j.id === id);
  const op = (op: string, p: object = {}) =>
    run('studio', { forge: true, op, id, project, head: check?.head, ...p });
  const inspect = async (key: string) => {
    review(undefined);
    pick(key);
    if (key) {
      const v = await op('inspect', { id: key });
      review(v);
      return v;
    }
  };
  const change = async (opName: 'merge' | 'rollback') => {
    if (!check) return;
    const confirm = prompt(
      'Type the integration revision to ' +
        opName +
        ' on forge/integration. Main and running services stay unchanged.\n' +
        check.target,
    );
    if (confirm === check.target && (await op(opName, { target: check.target, confirm }))) await inspect(id);
  };
  const outputs = [
    ...(h.desk?.sessions ?? [])
      .filter((s) => s.project === project)
      .map((s) => ({ title: s.title, text: s.text })),
    ...(h.world?.flows ?? [])
      .filter((f) => f.project === project)
      .flatMap((f) =>
        f.steps
          .filter((s) => s.answer)
          .map((s) => ({ title: f.title + ' · ' + name(s.agent), text: s.answer! })),
      ),
  ];
  const right = check?.diff
      .split('\n')
      .filter((l) => !l.startsWith('-'))
      .join('\n'),
    left = check?.diff
      .split('\n')
      .filter((l) => !l.startsWith('+'))
      .join('\n');
  return (
    <section className="cq-world">
      <header>
        <div>
          <small>LOCAL DEVELOPMENT</small>
          <h2>Forge</h2>
        </div>
        <select
          aria-label="Forge project"
          value={project}
          onChange={(e) => {
            choose(e.target.value);
            pick('');
            review(undefined);
            write('');
            enable(false);
            ask('');
          }}
        >
          <option value="">Unassigned</option>
          {h.projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.title}
            </option>
          ))}
        </select>
      </header>
      <article>
        <h3>New workspace</h3>
        <p>Separate branch and worktree for this checkout. Creating one sends no prompts.</p>
        <input
          placeholder="Assignment title"
          value={title}
          maxLength={150}
          onChange={(e) => label(e.target.value)}
        />
        <nav>
          <select aria-label="Workspace owner" value={agent} onChange={(e) => seat(e.target.value)}>
            <option value="">Choose a seat</option>
            {view.agents.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
          <button
            disabled={!title.trim() || !agent}
            onClick={async () => {
              const j = await op('create', { agent, title });
              if (j) {
                write('');
                enable(false);
                ask('');
                label('');
                await inspect(j.id);
              }
            }}
          >
            Create branch
          </button>
        </nav>
      </article>
      <nav>
        <select
          aria-label="Worktree"
          value={id}
          onChange={(e) => {
            write('');
            enable(false);
            ask('');
            void inspect(e.target.value);
          }}
        >
          <option value="">Open workspace</option>
          {jobs.map((j) => (
            <option key={j.id} value={j.id}>
              {j.title} · {name(j.agent)} · {j.tip.slice(0, 8)}
            </option>
          ))}
        </select>
        {job && <button onClick={() => inspect(id)}>Refresh diff</button>}
      </nav>
      {job && (
        <>
          <article>
            <small>forge/{job.id}</small>
            <h3>
              {job.title} · {name(job.agent)}
            </h3>
            <p>
              Base {job.base.slice(0, 10)} → {job.tip.slice(0, 10)} ·{' '}
              {job.reverted
                ? 'Rolled back'
                : job.merged
                  ? 'Integrated'
                  : check?.clean
                    ? 'No merge conflict detected'
                    : 'Review required'}
            </p>
            {!job.merged && (
              <>
                <textarea
                  placeholder="Describe the change. Include only the source context you want to share."
                  value={goal}
                  onChange={(e) => ask(e.target.value)}
                />
                <button
                  disabled={!goal.trim()}
                  onClick={async () => {
                    const text = 'Return a unified git diff only. No commands or external actions.\n' + goal;
                    const r = await run('studio', {
                      desk: true,
                      op: 'continue',
                      project,
                      title: job.title.slice(0, 90),
                      team: [job.agent],
                      text,
                    });
                    if (r) ask('');
                  }}
                >
                  Request patch · saved to Switchboard
                </button>
                <nav>
                  <select
                    value=""
                    aria-label="Import result"
                    onChange={(e) => {
                      if (e.target.value !== '')
                        write(
                          outputs[+e.target.value].text.replace(/^\x60{3}(diff|patch)?\s*|\x60{3}\s*$/g, ''),
                        );
                    }}
                  >
                    <option value="">Load saved result</option>
                    {outputs.map((x, i) => (
                      <option key={i} value={i}>
                        {x.title}
                      </option>
                    ))}
                  </select>
                </nav>
                <textarea
                  value={patch}
                  maxLength={200000}
                  placeholder="Review or paste unified diff"
                  onChange={(e) => write(e.target.value)}
                />
                <label>
                  <input type="checkbox" checked={auto} onChange={(e) => enable(e.target.checked)} /> Run the
                  sandbox check after applying · {command}
                </label>
                <button
                  disabled={
                    !check || !patch.trim() || job.run?.status === 'running' || (auto && !command.trim())
                  }
                  onClick={async () => {
                    if (
                      confirm(
                        'Apply this diff and commit on this private branch?' +
                          (auto ? '\nRun in the sandbox after committing: ' + command : ''),
                      ) &&
                      (await op('patch', { patch }))
                    ) {
                      write('');
                      enable(false);
                      const snapshot = await inspect(id);
                      if (auto && snapshot?.head) await op('run', { head: snapshot.head, command });
                    }
                  }}
                >
                  Apply and commit to workspace
                </button>
              </>
            )}
          </article>
          {check && (
            <>
              <article>
                <h3>Changes · {check.paths.length} paths</h3>
                <p>{check.paths.join(' · ')}</p>
                <div className="cq-rooms">
                  <div>
                    <small>BEFORE · HUNKS</small>
                    <pre>{left}</pre>
                  </div>
                  <div>
                    <small>AFTER · HUNKS</small>
                    <pre>{right}</pre>
                  </div>
                </div>
                {check.preview && (
                  <details>
                    <summary>Preview first changed HTML page · static</summary>
                    <iframe
                      title="Workspace preview"
                      sandbox=""
                      referrerPolicy="no-referrer"
                      srcDoc={safePreview(check.preview)}
                    />
                  </details>
                )}
              </article>
              <article>
                <h3>Sandbox terminal</h3>
                <p>
                  {check.image} · local Docker image required · no network or host mounts · temporary
                  filesystem · two minutes. Command and output are recorded. Keep secrets out.
                </p>
                <textarea value={command} onChange={(e) => edit(e.target.value)} maxLength={1500} />
                <button
                  disabled={!command.trim() || job.run?.status === 'running' || h.paused}
                  onClick={() => {
                    if (confirm('Execute in disposable container?\n' + command)) op('run', { command });
                  }}
                >
                  Run check
                </button>
                {job.run && (
                  <>
                    <p>
                      {job.run.sha.slice(0, 8)} · {job.run.status}
                    </p>
                    <pre>{job.run.command + '\n' + job.run.out}</pre>
                  </>
                )}
              </article>
              <article>
                <h3>Local integration</h3>
                <p>
                  Review target {check.target}. A passing command confirms its exit code only. Verify its
                  output before merging.
                </p>
                {job.merged ? (
                  <button
                    disabled={!!job.reverted || job.merged !== check.target}
                    onClick={() => change('rollback')}
                  >
                    Roll back latest integration
                  </button>
                ) : (
                  <button
                    disabled={
                      !check.clean ||
                      job.run?.status !== 'passed' ||
                      job.run.sha !== job.tip ||
                      job.tip === job.base
                    }
                    onClick={() => change('merge')}
                  >
                    Merge to forge/integration
                  </button>
                )}
              </article>
            </>
          )}
        </>
      )}
    </section>
  );
}
export function safePreview(html: string) {
  const out = new DOMParser().parseFromString(
    '<body>' +
      html.replace(
        /<(?!\/?(?:h[1-6]|p|div|article|section|main|span|ul|li|ol|strong|em|header|footer|nav|aside|button|pre|code|table|tr|td|th|br|hr|style)\s*>)/gi,
        '&lt;',
      ),
    'text/html',
  );
  return (
    "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none';style-src 'unsafe-inline';base-uri 'none';form-action 'none'\">" +
    out.body.innerHTML
  );
}
