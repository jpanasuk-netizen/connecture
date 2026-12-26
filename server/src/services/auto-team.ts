import { dialogue, dialogueAddress } from './team-dialogue.js';
import { fleetReport } from './fleet-report.js';
import { houseContext, houseIntent, reportRange, type HouseAccess } from './house-context.js';
import { type Missions, InputError, requireInput } from './missions.js';
import { type Role } from './brain-roles.js';
import { LOYAL, recall, webSources, type Source } from './oracle.js';
import { directChat } from './direct-chat.js';

export type Candidate = {
  id: string;
  name: string;
  role?: Role;
  recent?: boolean;
  calls?: number;
  successes?: number;
  ms?: number;
};
const lanes: [RegExp, RegExp][] = [
  [
    /\b(code|debug|implement|fix|build|program|typescript|javascript|python|rust|app|website|software|tests?|bug|api)\b/i,
    /code|coding|engineer|developer|build|kiro|cursor|freebuff|software/i,
  ],
  [/\b(research|compare|investigate|sources|analysis|analyze)\b/i, /research|analysis|cynthia|investigat/i],
  [
    /\b(marketing|sales|leads?|business|seo|proposal|revenue|customer|sell)\b/i,
    /marketing|sales|seo|bizdev|proposal|revenue|growth/i,
  ],
  [
    /\b(write|draft|rewrite|copywriting|article|script|video|content|email|post)\b/i,
    /writing|writer|content|copy|tube|editor|creative/i,
  ],
  [/\b(windows|gpu|wsl|hardware|desktop|ollama|4070)\b/i, /taproot|gaddesk|windows|gpu|local lab/i],
];
export function rankTeam(question: string, candidates: Candidate[]) {
  const tasks = lanes.filter(([q]) => q.test(question));
  const all = /\b(team|fleet|collaborate|specialists?)\b/i.test(question);
  const terms = new Set(
    question
      .toLowerCase()
      .match(/[a-z0-9]{4,}/g)
      ?.filter(
        (t) =>
          ![
            'that',
            'this',
            'with',
            'from',
            'have',
            'what',
            'make',
            'your',
            'please',
            'would',
            'about',
          ].includes(t),
      ),
  );
  return candidates
    .filter((a) => a.role?.available !== false)
    .map((a) => {
      const scope = [a.name, a.id, a.role?.owns, a.role?.specialty].join(' ');
      const named =
        question.toLowerCase().includes('@' + a.id.toLowerCase()) ||
        question.toLowerCase().includes('@' + a.name.toLowerCase());
      const hits = tasks.filter(([, r]) => r.test(scope)).length;
      const overlap = [...terms].filter((t) => scope.toLowerCase().includes(t)).length;
      const fit = Number(named) * 100 + hits * 10 + Math.min(6, overlap * 2);
      const score =
        fit +
        (a.recent ? 2 : 0) +
        ((a.successes || 0) + 1) / ((a.calls || 0) + 2) -
        Math.min(1, (a.ms || 0) / 60000);
      return { a, score, fit };
    })
    .filter(({ a, fit }) => all || fit >= 4 || (tasks.length && a.id.startsWith('api:')))
    .sort((a, b) => b.score - a.score)
    .map((x) => x.a);
}
const quota =
  /^(?:error[: ]+|sorry[, ]+|provider[: ]+|command code[: ]+)?(?:http (?:429|402)|429\b|402\b|insufficient[_ ]quota|(?:you(?:'ve| have)? )?(?:hit|reached|exceeded) (?:your |the )?(?:usage|rate|token|daily|message|request|credit)|(?:out of|no remaining|insufficient) (?:credits|tokens|usage|quota)|(?:usage|rate|token|daily|message|request|credit|quota)[ _-]*(?:limit[ _-]*)?(?:reached|exceeded|exhausted)|too many requests)/i;
export const exhausted = (text: string) => text.length < 550 && quota.test(text.trim());
// Keep cooldowns scoped to this installation. No background probes or retries.
const cooldowns = new WeakMap<Missions, Map<string, number>>();
export async function assist(
  e: Missions,
  models: string[],
  team: Candidate[],
  body: Record<string, unknown>,
  status: (s: string) => void,
  live: () => boolean,
  access?: HouseAccess,
) {
  const { question } = body;
  requireInput(
    typeof question === 'string' && question.trim() && question.length <= 6000,
    'Enter a message up to 6,000 characters.',
  );
  const auto = body.mode === 'auto' && !body.model;
  const epoch = e.epoch;
  const valid = () => live() && e.epoch === epoch && !e.hq.paused;
  const check = () => requireInput(valid(), 'Stopped. No further steps will run.');
  check();
  const intent = houseIntent(question, body.history);
  const privateRequest =
    body.oracle === true ||
    /\b(hermesvault|obsidian|brain\.md|oracle brain|my vault|my brain|our brain|my notes|local only|private|password|api key)\b/i.test(
      question,
    );
  const local = body.model ? models.filter((m) => m === body.model) : [...models];
  const online = () => auto && !privateRequest && !e.studio.offline && e.hq.profile !== 'Overnight';
  const address = dialogueAddress(question);
  if (address && (address.ids.length || !intent?.ask)) {
    requireInput(
      online(),
      'Team contact requires Auto · Team, Use Brain off and online mode. No bots contacted.',
    );
    return dialogue(
      e,
      rankTeam(
        'fleet ' + question,
        team.filter((a) => !a.id.includes(':')),
      ),
      address,
      status,
      valid,
      exhausted,
    );
  }
  if (intent?.ask && (!auto || privateRequest) && !body.oracle) {
    throw new InputError(
      'Local mode cannot contact the team. Select Auto · Team and remove private details.',
    );
  }
  if (intent?.ask && auto && !privateRequest) {
    if (!online())
      return {
        model: 'Connecture',
        answer: 'Bot requests are off in offline or Overnight mode. No bots contacted.',
        sources: [],
        contributors: [],
      };
    return fleetReport(e, team, access, reportRange(intent.days).range, status, valid, exhausted);
  }
  if (
    intent &&
    !intent.report &&
    /\b(connected|available|online|registered|active)\b/i.test(question) &&
    access
  ) {
    const registered = access.connected ? access.registered : [];
    const replied = registered.filter((id) => Date.now() - (e.state.stats[id]?.success ?? 0) < 300000);
    return {
      model: 'Connecture bus',
      contributors: [],
      sources: [],
      answer: access.connected
        ? [
            registered.length +
              ' registered · ' +
              replied.length +
              ' replied to Mission Control in the last 5 minutes',
            'Recent replies — ' + (replied.join(', ') || 'none'),
            'Registered — ' + registered.join(', '),
          ].join('\n\n')
        : 'Bus unavailable. No live roster.',
    };
  }
  let sources: Source[] = [];
  if (intent) status('Checking Brain and local activity');
  const context = intent && houseContext(e, question, intent, access);
  if (context) {
    sources = context.sources;
    status(context.summary);
  } else if (
    body.oracle === true ||
    /\b(hermesvault|oracle brain|my brain|our brain|brain\.md|my vault|my notes)\b/i.test(question)
  ) {
    status('Reading your Brain');
    sources = recall(question).slice(0, 5);
    requireInput(sources.length, 'I couldn’t find that in your Brain. Try a more specific name.');
  }
  const search = question.match(
    /^(?:please )?(?:search (?:the )?(?:web|internet)|web search|look up online)(?: for)?[: ,]+(.+)/i,
  );
  if (search) {
    requireInput(online() && body.web === true, 'Web search is off. Use Auto and a public search phrase.');
    status('Searching the web');
    sources = await webSources(search[1]);
    requireInput(sources.length, 'Search returned no usable results.');
  }
  const drafts: { name: string; answer: string }[] = [];
  const tried = new Set<string>();
  const cooldown = cooldowns.get(e) ?? new Map<string, number>();
  cooldowns.set(e, cooldown);
  const pool = !intent && online() && !search && question.length <= 3200 ? rankTeam(question, team) : [];
  const needed =
    intent?.ask ||
    /\b(team|collaborate|fleet|specialists?)\b/i.test(question) ||
    lanes.filter(([q]) => q.test(question)).length > 1
      ? 2
      : 1;
  let problem = '';
  async function consult(list: Candidate[], goal: number) {
    for (const a of list) {
      check();
      if (!online() || !e.remaining || drafts.length >= goal || tried.size >= 4) break;
      if (
        (cooldown.get(a.id) ?? 0) > Date.now() ||
        tried.has(a.id) ||
        e.busy.has(a.id) ||
        a.role?.available === false
      )
        continue;
      const stats = e.statsFor(a.id);
      if (
        !e.unlimited &&
        (stats.calls >= e.state.limit || (stats.cap && (stats.rate || 0) + (stats.reserved || 0) > stats.cap))
      )
        continue;
      tried.add(a.id);
      status('Asking ' + a.name);
      const prompt = [
        'Advisory draft for Jeremy. Return the requested work here. No tool actions, purchases, publication, sending, account changes or deployments. Do not claim actions were performed.',
        !context && a.role
          ? 'Scope: ' + a.role.owns.slice(0, 200) + ' · Restrictions: ' + a.role.never.slice(0, 250)
          : '',
        question,
      ].join('\n');
      try {
        const answer = await e.call(a.id, prompt, false, undefined, false, valid);
        check();
        if (exhausted(answer)) throw new InputError('Usage limit reached');
        drafts.push({ name: a.name, answer });
        status(a.name + ' replied');
      } catch (err) {
        check();
        problem = err instanceof InputError ? err.message : 'Unavailable';
        cooldown.set(
          a.id,
          Date.now() + (/402|429|limit|quota|budget|credits/i.test(problem) ? 300000 : 60000),
        );
        status(
          a.name +
            ' · ' +
            (/402|429|limit|quota|budget|credits/i.test(problem) ? 'usage unavailable' : 'unavailable') +
            '. Trying another route',
        );
      }
    }
  }
  await consult(pool, needed);
  if (!intent && pool.length && drafts.length < needed && e.remaining && online()) {
    await consult(
      team.filter((a) => a.id.startsWith('api:') || /^(grok|chatgpt|openai|leo|hermes-bot)$/.test(a.id)),
      needed,
    );
  }
  let coverage = '';
  if (context) {
    const replies = drafts.map((x) => x.name).join(', ');
    const poll = tried.size
      ? 'Asked ' + [...tried].join(', ') + '. Replied: ' + (replies || 'none') + '.'
      : !intent?.ask
        ? 'No live poll requested.'
        : !auto || privateRequest
          ? 'Local only. No bots contacted.'
          : !e.remaining || !online()
            ? 'Remote calls disabled or allowance exhausted. No bots contacted.'
            : 'No eligible bus responders. No bots contacted.';
    coverage = [intent?.report ? context.range : '', context.summary, poll].filter(Boolean).join(' · ');
    status(poll);
  }
  const evidence = () => ({
    answer: [
      coverage,
      'Available records only. Missing days do not establish inactivity.',
      ...sources.map((s, i) => '[' + (i + 1) + '] ' + s.title + ' — ' + s.excerpt),
    ].join('\n\n'),
    model: 'Connecture records',
    sources,
    contributors: drafts.map((d) => d.name),
  });
  if (context && (!sources.length || (intent?.report && !context.dated && !drafts.length))) return evidence();
  for (const model of local) {
    check();
    status((model === LOYAL ? 'Loyal' : model) + (drafts.length ? ' is combining replies' : ' is answering'));
    try {
      const data = await directChat(
        e,
        models,
        { model, question, history: body.history },
        sources,
        context ? [] : drafts,
        valid,
        coverage,
      );
      check();
      if (exhausted(data.answer)) throw new InputError('Usage limit reached');
      if (context) {
        const citations = Array.from(data.answer.matchAll(/\[(\d+)\]/g), (m) => Number(m[1]));
        if (
          !citations.length ||
          citations.some((n) => n < 1 || n > sources.length) ||
          /i (?:don.t have|have no|lack) access|i (?:cannot|can.t) access|paste (?:your|the) logs/i.test(
            data.answer,
          )
        )
          return evidence();
        data.answer = coverage + '\n\n' + data.answer;
      }
      return { ...data, model, contributors: drafts.map((d) => d.name) };
    } catch (err) {
      check();
      problem = err instanceof InputError ? err.message : 'Local model unavailable';
      status(model + ' · ' + problem);
    }
  }
  if (context) {
    check();
    return evidence();
  }
  if (!drafts.length && online() && !search && question.length <= 3200) {
    await consult(
      team.filter((a) => a.id.startsWith('api:') || /^(grok|chatgpt|openai|leo|hermes-bot)$/.test(a.id)),
      1,
    );
  }
  check();
  if (drafts.length)
    return {
      answer: drafts.map((d) => (drafts.length > 1 ? d.name + '\n' + d.answer : d.answer)).join('\n\n'),
      model: drafts.map((d) => d.name).join(' + '),
      sources: [],
      contributors: [],
      partial: true,
    };
  throw new InputError(problem || 'No available model. Start Loyal in OfflineAI-Hub and try again.');
}
