import { describe, expect, it } from 'vitest';
import {
  collectWeek,
  defaultWeek,
  inWindow,
  isCanned,
  looksLikeCollect,
  redact,
  renderWeekCard,
} from './bus-collect.js';

describe('defaultWeek', () => {
  it('is seven Chicago days ending today', () => {
    expect(defaultWeek(Date.parse('2026-10-01T12:00:00-05:00'))).toEqual({
      since: '2026-09-25',
      until: '2026-10-01',
    });
  });
});

describe('inWindow', () => {
  it('accepts unix seconds inside the Chicago day', () => {
    expect(inWindow(Date.parse('2026-09-27T15:00:00-05:00') / 1000, '2026-09-25', '2026-10-01')).toBe(true);
    expect(inWindow(Date.parse('2026-09-20T15:00:00-05:00') / 1000, '2026-09-25', '2026-10-01')).toBe(false);
  });
});

describe('isCanned / redact / looksLikeCollect', () => {
  it('drops the floor auto-reply', () => {
    expect(isCanned('(Muse) heard you, desk — desk is live. Receipt to follow.')).toBe(true);
    expect(isCanned('Tuesday draft is in the queue. Nothing posted.')).toBe(false);
  });

  it('redacts key-shaped tokens', () => {
    expect(redact('key sk-abcdefghijklmnop stay')).toContain('[redacted]');
  });

  it('recognises a collect ask and ignores ordinary chatter', () => {
    expect(looksLikeCollect('go collect all this information from the bots')).toBe(true);
    expect(looksLikeCollect('collect the week from every seat')).toBe(true);
    expect(looksLikeCollect('hello from muse')).toBe(false);
  });
});

describe('collectWeek', () => {
  it('harvests archive frames and stayple tickets without asking the bus', async () => {
    const result = await collectWeek(
      { since: '2026-09-22', until: '2026-09-28', ask: false },
      {
        frames: () => [
          {
            id: 1,
            from: 'grok',
            to: '*',
            topic: 'status',
            text: 'Tuesday draft is in the queue. Nothing posted.',
            ts: Date.parse('2026-09-23T12:00:00-05:00') / 1000,
          },
          {
            id: 2,
            from: 'Muse',
            to: 'desk',
            text: '(Muse) heard you, desk — desk is live. Receipt to follow.',
            ts: Date.parse('2026-09-24T12:00:00-05:00') / 1000,
          },
        ],
        staypleView: () =>
          ({
            employees: [
              { id: 'e1', name: 'Grok Build', busName: 'grok', role: 'Build', status: 'active' },
              { id: 'e2', name: 'Muse', busName: 'muse', role: 'Video', status: 'active' },
            ],
            tickets: [
              {
                id: 't1',
                title: 'Claymation batch',
                assigneeId: 'e2',
                status: 'done',
                evidence: '6 clips staged',
                createdAt: '2026-09-24T18:00:00.000Z',
                updatedAt: '2026-09-24T18:00:00.000Z',
              },
            ],
            company: { name: 'Stayple' },
            log: [],
            counts: {},
          }) as never,
        seats: () => ['grok', 'muse'],
      },
    );

    expect(result.asked).toBe(false);
    expect(result.seats.find((s) => s.agent === 'grok')?.status).toBe('wrote');
    expect(result.seats.find((s) => s.agent === 'muse')?.status).toBe('wrote');
    expect(result.silent).toEqual([]);
    expect(result.markdown).toContain('Tuesday draft is in the queue');
    expect(result.markdown).toContain('Claymation batch');
    expect(result.markdown).not.toContain('desk is live');
  });

  it('asks once, then counts a real collect reply', async () => {
    const asked: string[] = [];
    const result = await collectWeek(
      { since: '2026-09-22', until: '2026-09-28', ask: true, waitMs: 1 },
      {
        frames: () => [
          {
            from: 'leo',
            to: 'desk',
            topic: 'collect/week',
            thread: 'collect-2026-09-22_2026-09-28',
            text: 'empty',
            ts: Date.parse('2026-09-28T12:00:00-05:00') / 1000,
          },
        ],
        staypleView: () =>
          ({
            employees: [{ id: 'e1', name: 'Leo', busName: 'leo', role: 'Dispatch', status: 'active' }],
            tickets: [],
            company: {},
            log: [],
            counts: {},
          }) as never,
        seats: () => ['leo', 'gaddesk'],
        ask: async (post) => {
          asked.push(post.text);
        },
        wait: async () => undefined,
      },
    );
    expect(asked).toHaveLength(1);
    expect(result.seats.find((s) => s.agent === 'leo')?.status).toBe('replied');
    expect(result.silent).toEqual(['gaddesk']);
    expect(result.markdown).toContain('Silent: gaddesk');
  });
});

describe('renderWeekCard', () => {
  it('writes a week card even when every seat is silent', () => {
    const md = renderWeekCard({
      week: { since: '2026-09-22', until: '2026-09-28', tz: 'America/Chicago' },
      asked: true,
      thread: 't',
      askedAt: '2026-10-01T00:00:00.000Z',
      seats: [{ agent: 'muse', role: 'Video', status: 'silent', lines: [], sources: [] }],
      days: [{ date: '2026-09-22', lines: [] }],
      silent: ['muse'],
    });
    expect(md).toMatch(/^# Desk week 2026-09-22/);
    expect(md).toContain('Silent: muse');
  });
});
