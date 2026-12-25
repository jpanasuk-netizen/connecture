import { randomUUID, createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import type { Database } from '../messages/db.js';
import { InputError, requireInput, type Missions } from './missions.js';
import { hasOracle, recall } from './oracle.js';
import { brainRoles } from './brain-roles.js';
import type { Card } from './studio-data.js';

export type Receipt = {
  id: string;
  at: number;
  mission: string;
  step: number;
  agent: string;
  kind: string;
  ok: boolean;
  output: string;
  body: string;
  hash: string;
};
type Note = { id: string; project: string; title: string; text: string; from: string; parent?: string };
type Snapshot = {
  id: string;
  at: number;
  project: string;
  title: string;
  notes: string;
  due: string;
  cards: Card[];
  notesOnBoard: Note[];
};
export type Bench = { receipts: Receipt[]; snapshots: Snapshot[]; guard: boolean; board: Note[] };
export function bench(e: Missions): Bench {
  return (e.hq.bench ??= { receipts: [], snapshots: [], guard: false, board: [] });
}
const image = 'node:22-alpine';
export function runTests(body: string): Promise<{ ok: boolean; output: string }> {
  const name = 'connecture-check-' + randomUUID();
  return new Promise((resolve) => {
    const child = execFile(
      '/usr/bin/docker',
      [
        '--host=unix:///var/run/docker.sock',
        'run',
        '--rm',
        '--pull=never',
        '--name',
        name,
        '--network=none',
        '--read-only',
        '--user=65534:65534',
        '--cap-drop=ALL',
        '--security-opt=no-new-privileges',
        '--pids-limit=32',
        '--memory=192m',
        '--cpus=0.5',
        '--log-driver=none',
        '-i',
        '--entrypoint=node',
        image,
        '--input-type=module',
        '-',
      ],
      { timeout: 15000, maxBuffer: 65536 },
      (err, out, stderr) => {
        if (err)
          execFile(
            '/usr/bin/docker',
            ['--host=unix:///var/run/docker.sock', 'rm', '-f', name],
            { timeout: 4000 },
            () => {},
          );
        resolve({
          ok: !err,
          output: (
            (err ? 'Process failed or Docker/image unavailable. ' : 'Process exited zero. ') +
            out +
            stderr
          ).slice(0, 4000),
        });
      },
    );
    child.stdin?.on('error', () => {});
    child.stdin?.end(body);
  });
}
export function workbench(db: Database, e: Missions, loyal: (prompt: string) => Promise<string>) {
  const w = bench(e);
  let running = false;
  const capture = (id: string) => {
    const p = e.hq.projects.find((x) => x.id === id);
    requireInput(p, 'Select a project');
    const snapshot = {
      id: randomUUID(),
      at: Date.now(),
      project: id,
      title: p.title,
      notes: p.notes,
      due: p.due,
      notesOnBoard: structuredClone(w.board.filter((n) => n.project === id)),
      cards: structuredClone(e.studio.cards.filter((c) => c.project === id)),
    };
    w.snapshots.unshift(snapshot);
    w.snapshots.splice(50);
    return p;
  };
  return async (b: Record<string, unknown>) => {
    const { op, id } = b;
    if (op === 'guard') {
      w.guard = b.enabled === true;
      return;
    }
    if (op === 'snapshot') {
      capture(String(id));
      return;
    }
    if (op === 'restore') {
      const snap = w.snapshots.find((x) => x.id === id);
      requireInput(snap && b.confirm === id, 'Confirm the selected snapshot');
      const project = capture(snap.project);
      Object.assign(project, { title: snap.title, notes: snap.notes, due: snap.due });
      w.board = [...w.board.filter((n) => n.project !== snap.project), ...structuredClone(snap.notesOnBoard)];
      e.studio.cards = [
        ...e.studio.cards.filter((c) => c.project !== snap.project),
        ...structuredClone(snap.cards),
      ];
      return;
    }
    if (op === 'note') {
      requireInput(
        typeof b.project === 'string' && e.hq.projects.some((x) => x.id === b.project),
        'Choose a project',
      );
      const mission = e.state.missions.find((x) => x.id === id);
      const ix = Number(b.step);
      const text = mission ? mission.outputs[ix] : b.text;
      requireInput(
        typeof text === 'string' &&
          text.trim() &&
          typeof b.title === 'string' &&
          b.title.trim() &&
          b.title.length <= 100,
        'Enter a title and note',
      );
      const parent = w.board.find((n) => n.id === b.parent && n.project === b.project)?.id;
      w.board.push({
        id: randomUUID(),
        project: b.project,
        title: b.title,
        text: text.slice(0, 3000),
        from: mission ? mission.agents[ix] : 'Jeremy',
        parent,
      });
      return;
    }
    if (op === 'brief') {
      requireInput(typeof b.goal === 'string' && b.goal.trim() && b.goal.length <= 1000, 'Enter a goal');
      const sources = hasOracle() ? recall(b.goal).slice(0, 5) : [];
      const seats = [...brainRoles()]
        .filter(([, v]) => v.available)
        .map(([key, v]) => [key, v.owns.slice(0, 90)]);
      const text = await loyal(
        'Draft an assignment plan only. Cite supplied sources, flag stale context and list checks and human gates. Use only listed seats. ' +
          JSON.stringify({ goal: b.goal, seats, sources }).slice(0, 8500),
      );
      return { text, sources };
    }
    const m = e.state.missions.find((x) => x.id === id);
    const step = Number(b.step);
    requireInput(m && Number.isInteger(step) && m.outputs[step], 'Choose a completed step');
    const raw = m.outputs[step];
    if (op === 'pin') {
      const p = e.hq.projects.find((x) => x.id === b.project);
      requireInput(p, 'Choose a project');
      db.prepare('INSERT INTO hq_docs(id,project,title,body) VALUES(?,?,?,?)').run(
        randomUUID(),
        p.id,
        m.agents[step] + ' · ' + m.goal.slice(0, 100),
        raw,
      );
      return;
    }
    requireInput(!e.hq.paused && !running, 'Checks paused or busy');
    const body = raw.match(/\x60{3}[^\n]*\n([\s\S]*?)\x60{3}/)?.[1] ?? raw;
    const kind = String(op);
    const r: Receipt = {
      id: randomUUID(),
      at: Date.now(),
      step,
      mission: m.id,
      agent: m.agents[step],
      kind,
      body,
      hash: createHash('sha256').update(body).digest('hex'),
      ok: true,
      output: '',
    };
    running = true;
    try {
      if (op === 'json') {
        try {
          r.output = JSON.stringify(JSON.parse(body), null, 2).slice(0, 4000);
        } catch {
          r.ok = false;
          r.output = 'Invalid JSON';
        }
      } else if (op === 'test') {
        requireInput(b.confirm === body, 'Review the exact source before running');
        Object.assign(r, await runTests(body));
      } else if (op === 'report') {
        r.body = [
          '# ' + m.goal,
          ...m.outputs.map((x, i) => '## ' + (i + 1) + ' · ' + m.agents[i] + '\n\n' + x),
          '## Evidence',
          ...(m.dossier?.sources ?? []).map((x) => x.title + ' · ' + x.excerpt),
          '## Decision',
          m.state,
          m.reason ?? '',
        ].join('\n\n');
        r.hash = createHash('sha256').update(r.body).digest('hex');
        r.output =
          'Compiled ' + m.outputs.length + ' drafts and ' + (m.dossier?.sources.length ?? 0) + ' references.';
      } else throw new InputError('Unknown check');
      w.receipts.unshift(r);
      w.receipts.splice(60);
      e.event('Workbench · ' + kind + ' · ' + m.goal.slice(0, 100), r.agent, Date.now() - r.at, r.ok);
    } finally {
      running = false;
    }
  };
}
