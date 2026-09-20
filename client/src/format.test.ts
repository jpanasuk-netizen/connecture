import { describe, expect, it } from 'vitest';
import { clock, stampToMs, when } from './format';

/**
 * The bus stamps frames in Unix *seconds*, which is the one detail every reader
 * has to get right. These tests pin the unit rule down so a change to it is a
 * failure here rather than a wall of frames dated 1970.
 */

describe('stampToMs', () => {
  it('reads a bus stamp as seconds', () => {
    expect(stampToMs(1_758_300_000)).toBe(1_758_300_000_000);
  });

  it('passes a millisecond value through unchanged', () => {
    // Defensive: if the bus ever switches units, a millisecond stamp must not be
    // multiplied again into the year 57000.
    expect(stampToMs(1_758_300_000_000)).toBe(1_758_300_000_000);
  });

  it('treats a missing or unusable stamp as no stamp rather than as 1970', () => {
    expect(stampToMs(undefined)).toBeNull();
    expect(stampToMs(null)).toBeNull();
    expect(stampToMs(0)).toBeNull();
    expect(stampToMs(-5)).toBeNull();
    expect(stampToMs('not a number')).toBeNull();
    expect(stampToMs(Number.NaN)).toBeNull();
    expect(stampToMs(Number.POSITIVE_INFINITY)).toBeNull();
  });

  it('accepts a numeric string, since JSON round-trips are not typed', () => {
    expect(stampToMs('1758300000')).toBe(1_758_300_000_000);
  });
});

describe('clock', () => {
  it('is empty when there is no stamp, so a row renders no time at all', () => {
    expect(clock(undefined)).toBe('');
    expect(clock(0)).toBe('');
    expect(clock('nope')).toBe('');
  });

  it('renders the same instant whether the stamp arrives in seconds or ms', () => {
    expect(clock(1_758_300_000)).toBe(clock(1_758_300_000_000));
  });

  it('renders a time, not a date and not the epoch', () => {
    const rendered = clock(1_758_300_000);
    expect(rendered).toMatch(/\d{2}:\d{2}/);
    expect(rendered).not.toContain('1970');
  });
});

describe('when', () => {
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

  it('says so when there is no timestamp at all', () => {
    expect(when(null)).toBe('no timestamp');
    expect(when('')).toBe('no timestamp');
    expect(when('yesterday')).toBe('no timestamp');
  });

  it('rounds to the unit a reader cares about', () => {
    expect(when(ago(0))).toBe('just now');
    expect(when(ago(5))).toBe('5m ago');
    expect(when(ago(59))).toBe('59m ago');
    expect(when(ago(60))).toBe('1h ago');
  });

  it('switches to days only once hours stop being useful', () => {
    expect(when(ago(30 * 60))).toBe('30h ago');
    expect(when(ago(48 * 60))).toBe('2d ago');
    expect(when(ago(5 * 24 * 60))).toBe('5d ago');
  });
});
