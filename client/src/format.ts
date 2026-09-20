/**
 * Time formatting for the bus views.
 *
 * The bus stamps every frame with `ts` in Unix seconds (a float), which is not
 * what `Date` wants, and it is the only timestamp the frames carry. Every reader
 * that shows a time goes through here rather than re-deriving the unit, so a
 * unit change is one place to fix instead of several.
 */

/**
 * A bus stamp as milliseconds.
 *
 * Values far above the seconds range are already milliseconds, so accepting both
 * costs nothing and cannot mislabel a frame if the bus's unit ever changes.
 */
export function stampToMs(ts: unknown): number | null {
  const value = Number(ts);
  if (!Number.isFinite(value) || value <= 0) return null;
  return value > 1e11 ? value : value * 1000;
}

/** Clock time, which is what a log line wants. Empty when there is no stamp. */
export function clock(ts: unknown): string {
  const ms = stampToMs(ts);
  if (ms === null) return '';
  return new Date(ms).toLocaleTimeString(undefined, { hour12: false });
}

/** How long ago, which is what "is this agent still around" wants. */
export function when(iso: string | null): string {
  if (iso === null) return 'no timestamp';
  const at = new Date(iso).getTime();
  if (!Number.isFinite(at)) return 'no timestamp';
  const minutes = Math.round((Date.now() - at) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}
