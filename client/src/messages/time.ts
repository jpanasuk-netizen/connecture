/**
 * Times the way a messaging app shows them.
 *
 * A chat list and a thread want different things from the same stamp: the list
 * wants the coarsest label that still orders the rows ("2:14 PM", "Yesterday",
 * "Monday", a date), and the thread wants a separator only where the talk
 * actually paused. Both are here so the two views cannot disagree about what
 * "yesterday" means.
 *
 * Every function takes `now` instead of reading the clock, which is what lets
 * the tests pin a moment, and takes an optional `locale` for the same reason —
 * the UI passes none and gets the reader's own.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** A pause longer than this gets a time separator in the thread. */
export const SEPARATOR_GAP_MS = 15 * MINUTE;

/**
 * Newer ICU puts a narrow no-break space before AM/PM and older ICU a plain
 * one, so the same code renders two different strings depending on the runtime.
 * One plain space keeps the output the same everywhere.
 */
function plain(text: string): string {
  return text.replace(/[\u202f\u00a0]/g, ' ');
}

function parse(iso: string | null | undefined): Date | null {
  if (!iso) return null;
  const at = new Date(iso);
  return Number.isFinite(at.getTime()) ? at : null;
}

function startOfDay(at: Date): number {
  return new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime();
}

/**
 * Calendar days between two instants, by local date: 0 is today, 1 yesterday.
 * Rounded because a day that crosses a clock change is 23 or 25 hours long.
 */
export function daysApart(at: Date, now: Date): number {
  return Math.round((startOfDay(now) - startOfDay(at)) / DAY);
}

/** "2:14 PM". */
export function clockTime(at: Date, locale?: string): string {
  return plain(at.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' }));
}

/** The right-hand stamp of a chat row: a time today, then a word, then a date. */
export function listTime(iso: string | null | undefined, now: number, locale?: string): string {
  const at = parse(iso);
  if (!at) return '';
  const days = daysApart(at, new Date(now));
  if (days <= 0) return clockTime(at, locale);
  if (days === 1) return 'Yesterday';
  if (days < 7) return at.toLocaleDateString(locale, { weekday: 'long' });
  return plain(at.toLocaleDateString(locale, { year: '2-digit', month: 'numeric', day: 'numeric' }));
}

/** The centred line between two stretches of a thread: "Today 2:14 PM". */
export function separatorLabel(iso: string, now: number, locale?: string): string {
  const at = parse(iso);
  if (!at) return '';
  const today = new Date(now);
  const days = daysApart(at, today);
  const time = clockTime(at, locale);
  if (days <= 0) return `Today ${time}`;
  if (days === 1) return `Yesterday ${time}`;
  if (days < 7) return `${at.toLocaleDateString(locale, { weekday: 'long' })} ${time}`;
  const sameYear = at.getFullYear() === today.getFullYear();
  const date = at.toLocaleDateString(
    locale,
    sameYear
      ? { weekday: 'short', month: 'short', day: 'numeric' }
      : { month: 'short', day: 'numeric', year: 'numeric' },
  );
  return plain(`${date} at ${time}`);
}

/** True when the thread paused long enough between two lines to say when. The first line always does. */
export function needsSeparator(previousIso: string | null, iso: string): boolean {
  const at = parse(iso);
  if (!at) return false;
  const before = parse(previousIso);
  if (!before) return true;
  return at.getTime() - before.getTime() > SEPARATOR_GAP_MS;
}

/** "now", "4m ago", "3h ago", "2d ago" — for things that are about recency, not the clock. */
export function ago(iso: string | null | undefined, now: number): string {
  const at = parse(iso);
  if (!at) return '';
  const elapsed = now - at.getTime();
  if (elapsed < MINUTE) return 'now';
  if (elapsed < HOUR) return `${Math.floor(elapsed / MINUTE)}m ago`;
  if (elapsed < 2 * DAY) return `${Math.floor(elapsed / HOUR)}h ago`;
  return `${Math.floor(elapsed / DAY)}d ago`;
}

/** How long a share has left: "in 40m", "in 3h", "in 6d". Empty once it has passed. */
export function timeLeft(iso: string | null | undefined, now: number): string {
  const at = parse(iso);
  if (!at) return '';
  const left = at.getTime() - now;
  if (left <= 0) return '';
  if (left < HOUR) return `in ${Math.max(1, Math.round(left / MINUTE))}m`;
  if (left < 2 * DAY) return `in ${Math.round(left / HOUR)}h`;
  return `in ${Math.round(left / DAY)}d`;
}

/** A size a person can read: "812 B", "3.4 KB", "1.2 MB". */
export function byteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
