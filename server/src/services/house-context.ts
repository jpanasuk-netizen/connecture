import type { Database } from '../messages/db.js';
import { redact } from '../messages/redact.js';
import type { BusMessage } from './aibus.js';
import { archive } from './bus-archive.js';
import { chicagoYmd, isCanned } from './bus-collect.js';
import type { Missions } from './missions.js';
import { hasOracle, recall, type Source } from './oracle.js';
import { stayple } from './stayple.js';

const hub = /\bhouse[\s_-]*hub\b/i;
const staff = /\b(bots?|agents?|team|fleet|seats?|specialists?)\b/i;
const activity =
  /\b(progress|what (?:they|you|everyone) did|work history|work on|been working|updates?|status|reports?|activity|accomplish\w*|done|doing|working on|worked on|happened|going on|changed|shipped|completed|blockers?|standup|recap|summary|summarize|briefing)\b/i;

export function houseIntent(text: string, history?: unknown) {
  const last = Array.isArray(history) ? history.at(-2) : undefined;
  const previous =
    last?.role === 'user' &&
    typeof last.content === 'string' &&
    staff.test(last.content) &&
    activity.test(last.content)
      ? last.content
      : '';
  if (
    previous &&
    /^(?:please )?(?:re-?ask|ask (?:them|everyone|all)|poll (?:them|everyone|all)|try again$|check again$|retry$)\b/i.test(
      text.trim(),
    ) &&
    !/\b(?:don't|do not|without|never)\b/i.test(text)
  ) {
    text = 'Ask the bots for a work report ' + text + ' ' + previous.slice(0, 6000);
  }
  if (/^(?:please )?(?:search (?:the )?(?:web|internet)|web search|look up online)\b/i.test(text)) return;
  const specific = hub.test(text);
  const retrospective =
    /\bwhat did (?:all |the |our |my |connected )*(?:bots?|agents?|team|fleet|they|everyone) (?:do|work on|finish)\b/i.test(
      text,
    );
  const workReport = activity.test(text) || retrospective || /\bup to\b/i.test(text);
  const currentWork =
    /\b(?:what (?:are|have|did|has|is)|what.s|how (?:are|is)|what have)\b/i.test(text) &&
    /\b(doing|working on|worked on|done|progress|accomplished|up to|going on|do|finish|shipped)\b/i.test(
      text,
    );
  const ask =
    staff.test(text) &&
    (currentWork ||
      /\b(re-?ask|ask|poll|query|contact|consult|talk to|reach out to|gather from|collect from|check with|get .*from|have .*report|use (?:all |the |my |our |connected )*(?:bots?|agents?|team|fleet))\b/i.test(
        text,
      )) &&
    !/\b(don.t|dont|do not|without|never|no)\s+(ask|poll|contact|query|consult|call|send|messag|reach|use|talk|check|bots?)/i.test(
      text,
    );
  const report =
    (specific && (ask || workReport)) ||
    (workReport &&
      (staff.test(text) ||
        /\b(we|our progress|my progress|connecture|stayple|watercooler|missions?|projects?|tickets?|the house|lightbringer|what.s going on)\b/i.test(
          text,
        )));
  const roster =
    staff.test(text) &&
    /\b(connected|registered|available|roster|online|active|who|responsibilities|roles|list|access|owns)\b/i.test(
      text,
    );
  if (
    !report &&
    !roster &&
    !/\b(canon\.md|fleet\.md|our gates|approval gates|our lab|hermesvault|my obsidian)\b/i.test(text)
  )
    return;
  const window = text
    .match(/\b(\d{1,3}|one|two|three|seven|ten|fourteen|thirty)[ -]+days?\b/i)?.[1]
    ?.toLowerCase();
  const names: Record<string, number> = {
    one: 1,
    two: 2,
    three: 3,
    seven: 7,
    ten: 10,
    fourteen: 14,
    thirty: 30,
  };
  const days = window ? (names[window] ?? Math.max(1, Number(window))) : /\btoday\b/i.test(text) ? 1 : 7;
  const survey =
    ask &&
    report &&
    (currentWork ||
      specific ||
      /\b(progress|work history|work reports?|status|activities|activity|updates?|standup|recap|what (?:they|you) did|working on|worked on|accomplish\w*|what .{0,35}done|what did)\b/i.test(
        text,
      ));
  return { specific, report, ask: survey, days };
}

export type HouseIntent = NonNullable<ReturnType<typeof houseIntent>>;
export type HouseAccess = { db: Database; frames: BusMessage[]; registered: string[]; connected: boolean };
const clean = (s: string) => redact(s).replace(/\s+/g, ' ').trim().slice(0, 420);

export function reportRange(days: number, now = Date.now()) {
  const until = chicagoYmd(now);
  const since = new Date(Date.parse(until + 'T00:00:00Z') - (days - 1) * 86400000).toISOString().slice(0, 10);
  return { since, range: since + ' through ' + until + ' (Chicago)' };
}
export function houseContext(
  e: Missions,
  question: string,
  intent: HouseIntent,
  access?: HouseAccess,
  now = Date.now(),
) {
  // Subtract calendar dates, not local hours across a DST boundary.
  const { since, range } = reportRange(intent.days, now);
  const sources: Source[] = [];
  const notes: string[] = [];
  const rows: { at: number; title: string; excerpt: string }[] = [];
  const seen = new Set<string>();
  function add(stamp: number | string | undefined, title: string, text: string) {
    const at = typeof stamp === 'string' ? Date.parse(stamp) : stamp && stamp < 1e12 ? stamp * 1000 : stamp;
    if (
      !at ||
      !Number.isFinite(at) ||
      at > now ||
      at < Date.parse(since + 'T00:00:00Z') ||
      chicagoYmd(at) < since
    )
      return;

    const excerpt = clean(text);
    if (!excerpt || seen.has(excerpt)) return;
    seen.add(excerpt);
    rows.push({ at, title: chicagoYmd(at) + ' · ' + clean(title), excerpt });
  }
  try {
    if (hasOracle()) {
      const query = intent.specific ? 'House Hub HouseHub house-hub projects fleet' : question;
      const hits = recall(query).slice(0, 3);
      for (const s of hits)
        sources.push({ title: 'Brain · ' + s.title, excerpt: redact(s.excerpt).slice(0, 1400) });
      notes.push(hits.length + ' Brain passages');
    } else notes.push('Brain unavailable');
  } catch {
    notes.push('Brain read failed');
  }
  if (access) {
    const names = access.registered;
    notes.push(access.connected ? names.length + ' registered seats' : 'Live bus unavailable or unchecked');
    if (access.connected)
      sources.push({
        title: 'Bus roster · current registration only',
        excerpt: redact(names.join(', ')) || 'No seats listed',
      });
  }
  if (intent.report) {
    for (const m of e.state.missions) {
      const project = e.hq.projects.find((p) => p.id === m.project)?.title ?? '';
      add(
        m.finished ?? m.created,
        'Mission ' + m.id + ' · ' + project,
        m.state + ' · ' + m.goal + ' · ' + (m.outputs.at(-1) ?? m.error ?? ''),
      );
    }
    for (const f of e.hq.world?.flows ?? [])
      for (const step of f.steps) {
        if (step.completed)
          add(
            step.completed,
            'Workflow · ' + step.agent,
            f.title + ' · ' + step.task + ' · ' + (step.answer ?? ''),
          );
      }
    for (const event of e.hq.events) add(event.at, 'HQ · ' + (event.agent ?? 'event'), event.detail);
    if (access) {
      try {
        const house = stayple.view();
        for (const t of house.tickets) {
          const owner = house.employees.find((x) => x.id === t.assigneeId);
          add(
            t.updatedAt,
            'Ticket ' + t.id + ' · ' + (owner?.name ?? 'unassigned'),
            t.title + ' · ' + t.status + ' · ' + (t.evidence ?? 'no receipt'),
          );
        }
      } catch {
        notes.push('Ticket history unavailable');
      }
      try {
        const posts = access.db
          .prepare(
            `SELECT p.id,p.text,p.created_at,m.handle FROM watercooler_posts p
          JOIN members m ON p.author=m.id AND p.tenant_id=m.tenant_id JOIN tenants t ON t.id=p.tenant_id
          WHERE t.home=1 AND p.created_at>=? ORDER BY p.created_at DESC LIMIT 500`,
          )
          .all(since) as { id: string; text: string; created_at: string; handle: string }[];
        for (const p of posts) add(p.created_at, 'Watercooler @' + p.handle + ' · ' + p.id, p.text);
      } catch {
        notes.push('Watercooler unavailable');
      }
      let frames = access.frames;
      try {
        frames = frames.concat(archive.read({ limit: 500 }).messages);
      } catch {
        notes.push('Bus archive unavailable');
      }
      for (const f of frames) {
        const author = f.from ?? f.agent;
        if (!author || author === 'desk' || f.type === 'register' || !f.text || isCanned(f.text)) continue;
        if (f.to && f.to !== '*' && f.to !== 'desk') continue;
        add(f.ts, 'Bus #' + (f.id ?? '?') + ' · ' + author + ' ' + (f.topic ?? ''), f.text);
      }
    }
    const selected = rows.sort((a, b) => b.at - a.at);
    // Give every represented day one slot before filling with more recent items.
    const days = new Map<string, (typeof rows)[number]>();
    for (const r of selected) if (!days.has(chicagoYmd(r.at))) days.set(chicagoYmd(r.at), r);
    const sample = [...new Set([...days.values(), ...selected])].slice(0, 14);
    for (const { title, excerpt } of sample) sources.push({ title, excerpt });
    notes.push(
      sample.length +
        ' dated records from ' +
        new Set(sample.map((r) => chicagoYmd(r.at))).size +
        ' of ' +
        intent.days +
        ' days',
    );
  }
  return { sources, range, summary: notes.join(' · '), dated: rows.length };
}
