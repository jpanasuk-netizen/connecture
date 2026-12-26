import { redact } from '../messages/redact.js';
import { isCanned } from './bus-collect.js';
import { InputError, type Missions } from './missions.js';
import type { Candidate } from './auto-team.js';
import type { HouseAccess } from './house-context.js';
import type { Source } from './oracle.js';
import { retiredSeat } from './seats.js';

// A survey has no winning answer. Keep each respondent's own words, including
// negative answers, and build the delivery counts outside model generation.
export async function fleetReport(
  e: Missions,
  team: Candidate[],
  access: HouseAccess | undefined,
  range: string,
  status: (s: string) => void,
  valid: () => boolean,
  exhausted: (s: string) => boolean,
) {
  const prompt = [
    'Work history request from Jeremy. Reply here only. No external actions or secrets.',
    'What did you personally work on across ALL projects during ' + range + '?',
    'Use your own existing session history and work records. Include dates, project names, work completed, ongoing work, blockers and receipts where available.',
    'If you have no records or cannot see your history, say so explicitly. Never invent work. Keep the reply under 3000 characters.',
  ].join('\n');
  const candidates = new Map(team.map((a) => [a.id, a]));
  const registered = [...new Set(access?.registered ?? team.map((a) => a.id))];
  const skip: string[] = [],
    failed: string[] = [],
    received: string[] = [],
    attempts: string[] = [];
  const sources: Source[] = [];
  const responders = registered.map((id) => candidates.get(id)).filter((a): a is Candidate => !!a);
  responders.sort((a, b) => Number(!!b.recent) - Number(!!a.recent));
  for (const id of registered) if (!candidates.has(id)) skip.push(id + ' (no eligible route)');
  const report = async (a: Candidate) => {
    if (!valid()) throw new InputError('Stopped. No further steps will run.');
    const id = a.id;
    const reason =
      id.includes(':') ||
      retiredSeat(id) ||
      (a.role?.available === false && /paused|retired|inactive/i.test(a.role.status))
        ? 'inactive or unsupported'
        : e.busy.has(id)
          ? 'busy'
          : !e.remaining
            ? 'remote limit or offline'
            : '';
    if (reason) {
      skip.push(id + ' (' + reason + ')');
      return;
    }
    const stats = e.statsFor(id);
    if (
      !e.unlimited &&
      (stats.calls >= e.state.limit || (stats.cap && (stats.reserved ?? 0) + (stats.rate ?? 0) > stats.cap))
    ) {
      skip.push(id + ' (seat limit)');
      return;
    }
    attempts.push(id);
    status(
      'Requesting work history from ' +
        a.name +
        ' · ' +
        attempts.length +
        ' of ' +
        registered.length +
        ' registered',
    );
    try {
      const answer = await e.call(id, prompt, false, undefined, false, valid, undefined, { valid, status });
      if (exhausted(answer)) throw new InputError('usage unavailable');
      if (
        isCanned(answer) ||
        /automated receipt|nothing is running behind|no work result is verified|^\s*(?:ready|ok|ack|received)[.!\s]*$/i.test(
          answer,
        )
      )
        throw new InputError('receipt only');
      received.push(id);
      sources.push({ title: 'Self-report · ' + a.name + ' (' + id + ')', excerpt: redact(answer).trim() });
      status(a.name + ' replied · ' + received.length + ' replies');
    } catch (err) {
      if (!valid()) throw new InputError('Stopped. No further steps will run.');
      const problem = err instanceof InputError ? redact(err.message).slice(0, 140) : 'unavailable';
      failed.push(id + ' (' + problem + ')');
      status(a.name + ' · ' + problem);
    }
  };
  await Promise.all(responders.map(report));
  if (!valid()) throw new InputError('Stopped. No further steps will run.');
  const totals =
    registered.length +
    ' registered · ' +
    attempts.length +
    ' attempted · ' +
    received.length +
    ' replies · ' +
    skip.length +
    ' skipped';
  status(totals);
  return {
    model: 'Connecture · bot reports',
    contributors: received,
    sources,
    answer: [
      'Team work history · ' + range,
      totals,
      ...sources.map((s, i) => '[' + (i + 1) + '] ' + s.title + '\n' + s.excerpt),
      !received.length
        ? 'No matching bot responses. Work history is unknown.'
        : 'These are the bots’ own replies. Dates and claims are self-reported.',
      failed.length ? 'No usable reply — ' + failed.join(', ') : '',
      skip.length ? 'Skipped — ' + skip.join(', ') : '',
      access && !access.connected ? 'The bus roster is unavailable.' : '',
    ]
      .filter(Boolean)
      .join('\n\n'),
  };
}
