import { randomUUID } from 'node:crypto';
import { requireInput, InputError, type Missions } from './missions.js';
import { LOYAL } from './oracle.js';
export type Debate = {
  id: string;
  goal: string;
  criteria: string;
  team: string[];
  turns: { from: string; text: string; at: number }[];
  final?: string;
};
type Drill = {
  id: string;
  task: string;
  rubric: string;
  agent: string;
  answer: string;
  at: number;
  grade?: number;
  correction?: string;
};
export type CommandState = {
  links: { id: string; needs: string }[];
  debates: Debate[];
  drills: Drill[];
  claims: { mission: string; claim: string; source: string; status: string; expires: string; at: number }[];
  polls: { post: string; question: string; choices: string[]; votes: { from: string; choice: number }[] }[];
  replay: { at: number; action: string; id: string }[];
};
export function commandState(e: Missions): CommandState {
  return (e.hq.command ??= { links: [], debates: [], drills: [], claims: [], polls: [], replay: [] });
}
const str = (x: unknown, n = 500) => {
  requireInput(typeof x === 'string' && x.trim() && x.length <= n, 'Enter 1–' + n + ' characters');
  return x.trim();
};
export function applyProfile(e: Missions, profile: unknown) {
  requireInput(
    profile === 'Gaming' || profile === 'Balanced' || profile === 'Research' || profile === 'Overnight',
    'Unknown profile',
  );
  e.hq.profile = profile;
  e.hq.gaming = profile === 'Gaming';
  if (e.hq.bench) e.hq.bench.guard = profile !== 'Research';
}
export function command(e: Missions, posts: () => { id: string }[]) {
  const c = commandState(e);
  const locks = new Set<string>();
  return async (b: Record<string, unknown>, known: Map<string, string>) => {
    const { op, id } = b,
      uid = randomUUID();
    const d = c.debates.find((x) => x.id === id);
    const m = e.state.missions.find((x) => x.id === id);
    const a = str(b.agent ?? 'none', 200);
    const send = async (agent: string, text: string, key: string) => {
      requireInput(known.has(agent), 'Seat unavailable');
      requireInput(!locks.has(key), 'Already working');
      requireInput(
        agent.startsWith('local:') || (b.approved === true && b.confirm === text),
        'Review the exact prompt first',
      );
      locks.add(key);
      try {
        return await e.call(agent, text, false);
      } finally {
        locks.delete(key);
      }
    };
    if (op === 'debate') {
      const team = b.team;
      requireInput(
        Array.isArray(team) &&
          team.length >= 2 &&
          team.length <= 5 &&
          new Set(team).size === team.length &&
          team.every((x) => known.has(x)),
        'Choose 2–5 different participants',
      );
      c.debates.unshift({ id: uid, team, goal: str(b.goal, 900), criteria: str(b.criteria, 500), turns: [] });
    } else if (op === 'turn' || op === 'conclude') {
      requireInput(d && !d.final, 'Select an open discussion');
      const final = op === 'conclude';
      const agent = final ? 'local:' + LOYAL : a;
      requireInput(
        final
          ? d.turns.length >= 2
          : d.team.includes(agent) &&
              d.turns.length < d.team.length * 3 &&
              d.turns.filter((x) => x.from === agent).length < 3,
        'Each participant has three turns. Consolidate after two replies.',
      );
      const expected = debatePrompt(d, final);
      const answer = await send(agent, expected, d.id);
      if (final) d.final = answer;
      else d.turns.push({ from: agent, text: answer, at: Date.now() });
    } else if (op === 'drill') {
      const task = str(b.task, 1000),
        rubric = str(b.rubric, 500);
      const answer = await send(a, drillPrompt(task, rubric), 'drill:' + a);
      c.drills.unshift({ task, rubric, agent: a, answer, id: uid, at: Date.now() });
    } else if (op === 'grade') {
      const row = c.drills.find((x) => x.id === id);
      requireInput(
        row &&
          row.grade === undefined &&
          typeof b.grade === 'number' &&
          Number.isInteger(b.grade) &&
          b.grade >= 0 &&
          b.grade <= 100,
        'Score an ungraded drill from 0 to 100',
      );
      row.correction = str(b.correction, 300);
      row.grade = b.grade;
    } else if (op === 'link') {
      requireInput(
        m && typeof b.needs === 'string' && e.state.missions.some((x) => x.id === b.needs),
        'Choose two missions',
      );
      const reachable = new Set([b.needs]);
      for (const current of reachable)
        for (const edge of c.links) if (edge.id === current) reachable.add(edge.needs);
      requireInput(!reachable.has(m.id), 'Dependency would create a cycle');
      if (!c.links.some((x) => x.id === m.id && x.needs === b.needs))
        c.links.push({ id: m.id, needs: b.needs });
    } else if (op === 'unlink') {
      c.links = c.links.filter((x) => x.id !== id || x.needs !== b.needs);
    } else if (op === 'claim') {
      requireInput(
        m && typeof b.status === 'string' && ['Unverified', 'Verified', 'Disputed'].includes(b.status),
        'Choose a mission and evidence status',
      );
      const expires = b.expires ? str(b.expires, 10) : '';
      requireInput(
        !expires || (/^\d{4}-\d\d-\d\d$/.test(expires) && Number.isFinite(Date.parse(expires))),
        'Invalid expiration',
      );
      c.claims.unshift({
        mission: m.id,
        claim: str(b.claim),
        source: str(b.source),
        status: b.status,
        expires,
        at: Date.now(),
      });
    } else if (op === 'poll') {
      requireInput(
        typeof id === 'string' && posts().some((x) => x.id === id) && !c.polls.some((x) => x.post === id),
        'Choose a current post without a poll',
      );
      c.polls.push({
        post: id,
        question: str(b.question, 250),
        choices: ['Yes', 'No', 'Abstain'],
        votes: [],
      });
    } else if (op === 'ballot') {
      const poll = c.polls.find((x) => x.post === id);
      requireInput(
        poll && typeof b.choice === 'number' && Number.isInteger(b.choice) && poll.choices[b.choice],
        'Choose an option',
      );
      poll.votes = [...poll.votes.filter((x) => x.from !== 'Jeremy'), { from: 'Jeremy', choice: b.choice }];
    } else if (op === 'askVote') {
      const poll = c.polls.find((x) => x.post === id);
      requireInput(poll && !poll.votes.some((x) => x.from === a), 'Choose a seat that has not voted');
      const answer = await send(a, ballotPrompt(poll.question), 'vote:' + poll.post + ':' + a);
      const choice = poll.choices.findIndex(
        (x) => x.toLowerCase() === answer.trim().replace(/[.!]$/, '').toLowerCase(),
      );
      requireInput(choice >= 0, 'Reply was not a valid vote. Call recorded.');
      poll.votes.push({ from: a, choice });
    } else if (op === 'stop') {
      requireInput(m?.state === 'running', 'Mission not running');
      e.decide(m.id, 'cancel');
    } else throw new InputError('Unknown command');
    c.replay.unshift({ at: Date.now(), action: String(op), id: typeof id === 'string' ? id : uid });
    c.replay.splice(500);
    e.event('Command · ' + op);
    e.save();
  };
}
export { debatePrompt, drillPrompt } from './command-prompts.js';
import { ballotPrompt, debatePrompt, drillPrompt } from './command-prompts.js';
