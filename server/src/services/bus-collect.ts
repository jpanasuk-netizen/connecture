import { writeFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import type { BusMessage } from './aibus.js';
import { archive } from './bus-archive.js';
import { busLink } from './bus-link.js';
import { seatNames } from './bus-mesh.js';
import { stayple } from './stayple.js';

/**
 * Week collect: harvest first, then ask once.
 *
 * Asking every seat and waiting is how the Sep 22–28 card got "Nobody answered".
 * The facts already live on the archive, Stayple, and (when present) the
 * dispatch log. This reads those, posts one collect frame so a live desk can
 * still add a line, waits a short beat, and writes a week card from what is
 * actually on disk.
 */

export const COLLECT_TOPIC = 'collect/week';
const CANNED = /heard you,.+desk is live|receipt to follow/i;
const SECRET = /\bsk-[a-zA-Z0-9]{10,}\b|Bearer\s+[A-Za-z0-9._\-]+/gi;

export interface CollectInput {
  from?: string;
  since?: string;
  until?: string;
  ask?: boolean;
  waitMs?: number;
}

export interface SeatReport {
  agent: string;
  role: string;
  status: 'wrote' | 'replied' | 'silent';
  lines: string[];
  sources: string[];
}

export interface CollectResult {
  week: { since: string; until: string; tz: string };
  asked: boolean;
  thread: string;
  askedAt: string;
  seats: SeatReport[];
  days: { date: string; lines: string[] }[];
  silent: string[];
  markdown: string;
}

export function chicagoYmd(ms: number): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Chicago',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(ms));
}

function parseYmd(ymd: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd.trim());
  if (!m) throw new Error(`date must be YYYY-MM-DD, got ${ymd}`);
  return Date.parse(`${m[1]}-${m[2]}-${m[3]}T12:00:00-05:00`);
}

export function defaultWeek(now = Date.now()): { since: string; until: string } {
  const until = chicagoYmd(now);
  const since = chicagoYmd(now - 6 * 86_400_000);
  return { since, until };
}

export function inWindow(ts: number | string | null | undefined, since: string, until: string): boolean {
  if (ts === null || ts === undefined) return false;
  const ms = typeof ts === 'number' ? (ts < 1e12 ? ts * 1000 : ts) : Date.parse(String(ts));
  if (!Number.isFinite(ms)) return false;
  const day = chicagoYmd(ms);
  return day >= since && day <= until;
}

export function isCanned(text: string): boolean {
  return CANNED.test(text);
}

export function redact(text: string): string {
  return text.replace(SECRET, '[redacted]');
}

function actor(message: BusMessage): string {
  const raw = typeof message.from === 'string' && message.from.trim() !== '' ? message.from : message.agent;
  return typeof raw === 'string' ? raw.trim() : '';
}

function lineOf(message: BusMessage): string {
  const text = typeof message.text === 'string' ? redact(message.text.replace(/\s+/g, ' ').trim()) : '';
  if (text === '') return '';
  const topic = typeof message.topic === 'string' && message.topic !== '' ? ` [${message.topic}]` : '';
  const to = typeof message.to === 'string' && message.to !== '' && message.to !== '*' ? ` → ${message.to}` : '';
  return `${actor(message)}${to}${topic}: ${text.slice(0, 400)}`;
}

function lastCollectFile(): string {
  const home = process.env.CONNECTURE_HOME ?? join(homedir(), '.connecture');
  return join(home, 'last-collect.json');
}

export function lastCollect(): CollectResult | null {
  try {
    if (!existsSync(lastCollectFile())) return null;
    return JSON.parse(readFileSync(lastCollectFile(), 'utf8')) as CollectResult;
  } catch {
    return null;
  }
}

function persist(result: CollectResult): void {
  const file = lastCollectFile();
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify(result, null, 2), { mode: 0o600 });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function renderWeekCard(result: Omit<CollectResult, 'markdown'>): string {
  const { since, until } = result.week;
  const lines = [
    `# Desk week ${since} – ${until}`,
    '',
    `America/Chicago · harvested from the archive, Stayple, and any live collect replies.`,
    '',
  ];
  for (const day of result.days) {
    if (day.lines.length === 0) continue;
    lines.push(`## ${day.date}`);
    for (const line of day.lines) lines.push(`- ${line}`);
    lines.push('');
  }
  lines.push('## Seats');
  for (const seat of result.seats) {
    const head = `- **${seat.agent}** (${seat.status}${seat.role ? `, ${seat.role}` : ''})`;
    if (seat.lines.length === 0) {
      lines.push(`${head} — silent this window. The day lines above are what the archive already had.`);
      continue;
    }
    lines.push(head);
    for (const line of seat.lines.slice(0, 8)) lines.push(`  - ${line}`);
  }
  if (result.silent.length > 0) {
    lines.push('');
    lines.push(
      `Silent: ${result.silent.join(', ')}. Asked ${result.asked ? 'once on the wire' : 'nobody'}; canned “desk is live” replies do not count.`,
    );
  }
  lines.push('');
  return lines.join('\n');
}

export interface CollectDeps {
  frames: () => BusMessage[];
  staypleView: () => ReturnType<typeof stayple.view>;
  seats: () => string[];
  ask?: (post: { from: string; to: string; topic: string; text: string; thread: string }) => Promise<void>;
  wait?: (ms: number) => Promise<void>;
  now?: () => number;
}

function liveFrames(): BusMessage[] {
  return archive.read({ limit: 500 }).messages;
}

export async function collectWeek(input: CollectInput = {}, deps: CollectDeps = {
  frames: liveFrames,
  staypleView: () => stayple.view(),
  seats: seatNames,
  ask: async (post) => {
    await busLink.send(post);
  },
  wait: sleep,
  now: () => Date.now(),
}): Promise<CollectResult> {
  const week = {
    since: input.since && input.since.trim() !== '' ? input.since.trim() : defaultWeek(deps.now?.() ?? Date.now()).since,
    until: input.until && input.until.trim() !== '' ? input.until.trim() : defaultWeek(deps.now?.() ?? Date.now()).until,
    tz: 'America/Chicago',
  };
  parseYmd(week.since);
  parseYmd(week.until);
  if (week.since > week.until) throw new Error('since must be on or before until');

  const ask = input.ask !== false;
  const thread = `collect-${week.since}_${week.until}`;
  const from = (input.from ?? 'desk').trim() || 'desk';
  const askedAt = new Date(deps.now?.() ?? Date.now()).toISOString();

  if (ask && deps.ask) {
    await deps.ask({
      from,
      to: '*',
      topic: COLLECT_TOPIC,
      thread,
      text:
        `Week collect ${week.since}–${week.until} America/Chicago. ` +
        `Reply with facts you filed in that window only. No keys, tokens, or secrets. ` +
        `If the window is empty, say empty.`,
    });
    const waitMs = Number.isFinite(Number(input.waitMs)) ? Math.min(Math.max(Number(input.waitMs), 0), 30_000) : 8_000;
    if (waitMs > 0 && deps.wait) await deps.wait(waitMs);
  }

  const frames = deps.frames().filter((f) => inWindow(typeof f.ts === 'number' ? f.ts : null, week.since, week.until));
  const house = deps.staypleView();
  const names = deps.seats();

  const days: { date: string; lines: string[] }[] = [];
  const byDay = new Map<string, string[]>();
  for (const frame of frames) {
    if (frame.type === 'register') continue;
    const text = typeof frame.text === 'string' ? frame.text : '';
    if (isCanned(text)) continue;
    const line = lineOf(frame);
    if (line === '') continue;
    const day = typeof frame.ts === 'number' ? chicagoYmd(frame.ts < 1e12 ? frame.ts * 1000 : frame.ts) : week.since;
    const list = byDay.get(day) ?? [];
    list.push(line);
    byDay.set(day, list);
  }
  for (const emp of house.employees) {
    for (const ticket of house.tickets) {
      if (ticket.assigneeId !== emp.id) continue;
      if (!inWindow(ticket.updatedAt, week.since, week.until) && !inWindow(ticket.createdAt, week.since, week.until)) {
        continue;
      }
      const day = chicagoYmd(Date.parse(ticket.updatedAt || ticket.createdAt));
      const who = emp.busName || emp.name;
      const ev = ticket.evidence ? ` · ${redact(ticket.evidence).slice(0, 160)}` : '';
      const list = byDay.get(day) ?? [];
      list.push(`${who} ticket ${ticket.status}: ${ticket.title}${ev}`);
      byDay.set(day, list);
    }
  }

  const cursor = week.since;
  const end = week.until;
  for (let ms = parseYmd(cursor); chicagoYmd(ms) <= end; ms += 86_400_000) {
    const date = chicagoYmd(ms);
    days.push({ date, lines: byDay.get(date) ?? [] });
    if (days.length > 14) break;
  }

  const seats: SeatReport[] = names.map((agent) => {
    const emp = house.employees.find((e) => (e.busName ?? '').toLowerCase() === agent.toLowerCase());
    const own = frames.filter((f) => actor(f).toLowerCase() === agent.toLowerCase() && f.type !== 'register');
    const useful = own.filter((f) => {
      const text = typeof f.text === 'string' ? f.text : '';
      return text.trim() !== '' && !isCanned(text);
    });
    const collectReplies = useful.filter(
      (f) => f.topic === COLLECT_TOPIC || (typeof f.thread === 'string' && f.thread === thread),
    );
    const lines = useful.map((f) => {
      const text = typeof f.text === 'string' ? redact(f.text.replace(/\s+/g, ' ').trim()) : '';
      const day = typeof f.ts === 'number' ? chicagoYmd(f.ts < 1e12 ? f.ts * 1000 : f.ts) : '';
      return `${day} ${text}`.trim();
    });
    const ticketLines = house.tickets
      .filter((t) => t.assigneeId === emp?.id)
      .filter((t) => inWindow(t.updatedAt, week.since, week.until) || inWindow(t.createdAt, week.since, week.until))
      .map((t) => `ticket ${t.status}: ${t.title}`);
    const status: SeatReport['status'] =
      collectReplies.length > 0 ? 'replied' : useful.length > 0 || ticketLines.length > 0 ? 'wrote' : 'silent';
    const sources = [
      useful.length > 0 ? 'archive' : null,
      ticketLines.length > 0 ? 'stayple' : null,
      collectReplies.length > 0 ? 'reply' : null,
    ].filter((s): s is string => s !== null);
    return {
      agent,
      role: emp?.role ?? '',
      status,
      lines: [...lines, ...ticketLines].slice(0, 12),
      sources,
    };
  });

  const result = {
    week,
    asked: ask,
    thread,
    askedAt,
    seats,
    days,
    silent: seats.filter((s) => s.status === 'silent').map((s) => s.agent),
  };
  const full: CollectResult = { ...result, markdown: renderWeekCard(result) };
  persist(full);
  return full;
}

export function looksLikeCollect(text: string): boolean {
  const t = text.trim().toLowerCase();
  if (t === '') return false;
  return (
    /\bcollect\b/.test(t) &&
    (/\bbots?\b/.test(t) || /\bseats?\b/.test(t) || /\bweek\b/.test(t) || /\broundup\b/.test(t) || /\binformation\b/.test(t))
  );
}
