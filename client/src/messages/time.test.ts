import { describe, expect, it } from 'vitest';
import { ago, byteSize, listTime, needsSeparator, separatorLabel, timeLeft } from './time';

const NOW = new Date(2026, 11, 11, 15, 0, 0).getTime();
const at = (daysAgo: number, hour = 14, minute = 14): string => new Date(2026, 11, 11 - daysAgo, hour, minute).toISOString();

describe('the stamp on a chat row', () => {
  it('is a time today, a word yesterday, a weekday this week, then a date', () => {
    expect(listTime(at(0), NOW, 'en-US')).toBe('2:14 PM');
    expect(listTime(at(1), NOW, 'en-US')).toBe('Yesterday');
    expect(listTime(at(3), NOW, 'en-US')).toBe('Tuesday');
    expect(listTime(at(30), NOW, 'en-US')).toBe('11/11/26');
    expect(listTime(null, NOW)).toBe('');
  });
});

describe('the line between two stretches of a thread', () => {
  it('says the day and the time', () => {
    expect(separatorLabel(at(0), NOW, 'en-US')).toBe('Today 2:14 PM');
    expect(separatorLabel(at(1), NOW, 'en-US')).toBe('Yesterday 2:14 PM');
    expect(separatorLabel(at(3), NOW, 'en-US')).toBe('Tuesday 2:14 PM');
  });

  it('appears before the first line and after a pause, not between quick lines', () => {
    expect(needsSeparator(null, at(0))).toBe(true);
    expect(needsSeparator(at(0, 14, 14), at(0, 14, 20))).toBe(false);
    expect(needsSeparator(at(0, 14, 14), at(0, 14, 40))).toBe(true);
  });
});

describe('recency and what is left', () => {
  it('counts back in minutes, hours and days', () => {
    expect(ago(new Date(NOW - 20_000).toISOString(), NOW)).toBe('now');
    expect(ago(new Date(NOW - 4 * 60_000).toISOString(), NOW)).toBe('4m ago');
    expect(ago(new Date(NOW - 3 * 3_600_000).toISOString(), NOW)).toBe('3h ago');
    expect(ago(new Date(NOW - 3 * 86_400_000).toISOString(), NOW)).toBe('3d ago');
  });

  it('says how long a share has left, and nothing once it has passed', () => {
    expect(timeLeft(new Date(NOW + 40 * 60_000).toISOString(), NOW)).toBe('in 40m');
    expect(timeLeft(new Date(NOW + 6 * 86_400_000).toISOString(), NOW)).toBe('in 6d');
    expect(timeLeft(new Date(NOW - 1).toISOString(), NOW)).toBe('');
    expect(timeLeft(null, NOW)).toBe('');
  });

  it('writes a size a person can read', () => {
    expect(byteSize(812)).toBe('812 B');
    expect(byteSize(3481)).toBe('3.4 KB');
    expect(byteSize(1_300_000)).toBe('1.2 MB');
  });
});
