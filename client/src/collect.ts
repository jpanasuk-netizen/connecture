/**
 * Week-collect phrasing and Chicago date defaults.
 *
 * The server is the source of truth for harvest. This only decides whether a
 * compose box is a collect ask, and what week the date fields start on.
 */

export function chicagoYmd(ms = Date.now()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Chicago',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(ms));
}

export function defaultWeek(now = Date.now()): { since: string; until: string } {
  return { since: chicagoYmd(now - 6 * 86_400_000), until: chicagoYmd(now) };
}

export function looksLikeCollect(text: string): boolean {
  const t = text.trim().toLowerCase();
  if (t === '') return false;
  return (
    /\bcollect\b/.test(t) &&
    (/\bbots?\b/.test(t) || /\bseats?\b/.test(t) || /\bweek\b/.test(t) || /\broundup\b/.test(t) || /\binformation\b/.test(t))
  );
}
