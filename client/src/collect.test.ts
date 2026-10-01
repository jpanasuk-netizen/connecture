import { describe, expect, it } from 'vitest';
import { defaultWeek, looksLikeCollect } from './collect';

describe('looksLikeCollect', () => {
  it('recognises the weekly roundup ask', () => {
    expect(looksLikeCollect('go collect all this information from the bots')).toBe(true);
    expect(looksLikeCollect('collect the week from every seat')).toBe(true);
    expect(looksLikeCollect('weekly roundup collect')).toBe(true);
  });

  it('ignores ordinary chatter', () => {
    expect(looksLikeCollect('hello from muse')).toBe(false);
    expect(looksLikeCollect('collect stamps')).toBe(false);
  });
});

describe('defaultWeek', () => {
  it('is seven Chicago days ending today', () => {
    expect(defaultWeek(Date.parse('2026-10-01T12:00:00-05:00'))).toEqual({
      since: '2026-09-25',
      until: '2026-10-01',
    });
  });
});
