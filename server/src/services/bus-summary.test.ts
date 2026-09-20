import { describe, expect, it } from 'vitest';
import {
  actorOf,
  filterMessages,
  hiddenAgents,
  latestAgents,
  parseBusQuery,
  renderBusText,
  rosterView,
  timestampToMs,
  type BusSummary,
} from './bus-summary.js';
import type { Retirement } from './roster.js';

describe('latestAgents', () => {
  it('collapses repeated registrations to the newest one', () => {
    const result = latestAgents([
      { agent: 'Muse', role: 'agent', model: 'mimo', ts: 100 },
      { agent: 'Muse', role: 'agent', model: 'mimo', ts: 300 },
      { agent: 'MiMo-Desktop', role: 'agent', model: 'mimo', ts: 200 },
    ]);
    expect(result.map((a) => a.agent)).toEqual(['MiMo-Desktop', 'Muse']);
    expect(result.find((a) => a.agent === 'Muse')?.ts).toBe(300);
  });

  it('ignores entries with no usable name rather than showing blanks', () => {
    expect(latestAgents([{ role: 'agent' }, { agent: '' }])).toEqual([]);
  });

  it('is stable when timestamps are missing', () => {
    const result = latestAgents([{ agent: 'a', model: 'x' }, { agent: 'a', model: 'y' }]);
    expect(result).toHaveLength(1);
  });
});

describe('renderBusText', () => {
  const summary: BusSummary = {
    bus: 'hermes-aibus',
    endpoint: 'http://127.0.0.1:3300',
    agents: [{ agent: 'Muse', role: 'agent', model: 'mimo' }],
    messages: [
      { id: 3, type: 'message', from: 'Muse', to: '*', topic: 'task/x', text: 'hello there' },
      { id: 4, type: 'register', from: 'connecture', text: '' },
    ],
  };

  it('names the bus, the agents and the traffic', () => {
    const text = renderBusText(summary);
    expect(text).toContain('Bus: hermes-aibus');
    expect(text).toContain('Downstream: http://127.0.0.1:3300');
    expect(text).toContain('- Muse (agent, mimo)');
    expect(text).toContain('#3 message from Muse broadcast [task/x]');
    expect(text).toContain('hello there');
  });

  it('says so plainly when there is nothing, rather than printing empty sections', () => {
    const text = renderBusText({ bus: 'b', endpoint: null, agents: [], messages: [] });
    expect(text).toContain('(none registered)');
    expect(text).toContain('(nothing on the bus yet)');
    expect(text).not.toContain('Downstream');
  });

  it('keeps a long post from flooding the output', () => {
    const text = renderBusText({
      bus: 'b',
      endpoint: null,
      agents: [],
      messages: [{ id: 9, from: 'x', text: 'y'.repeat(2000) }],
    });
    const line = text.split('\n').find((l) => l.trim().startsWith('y'));
    expect(line?.trim().length).toBeLessThanOrEqual(240);
  });

  it('collapses newlines so one message stays one line', () => {
    const text = renderBusText({
      bus: 'b',
      endpoint: null,
      agents: [],
      messages: [{ id: 1, from: 'x', text: 'first\nsecond' }],
    });
    expect(text).toContain('first second');
  });
});

/**
 * The bus cannot forget a registration, so hiding one is the only mechanism for
 * keeping an abandoned name out of the roster we publish.
 */
describe('hiding names the bus will never forget', () => {
  const roster = [
    { agent: 'Muse', ts: 1 },
    { agent: 'leo', ts: 2 },
    { agent: 'hermes', ts: 3 },
  ];

  it('omits the hidden name', () => {
    expect(latestAgents(roster, { hide: ['leo'] }).map((a) => a.agent)).toEqual(['hermes', 'Muse']);
  });

  it('matches case-insensitively, since names are written both ways', () => {
    expect(latestAgents(roster, { hide: ['HERMES'] }).map((a) => a.agent)).toEqual(['leo', 'Muse']);
  });

  it('hides nothing when given an empty list, rather than falling back to the env', () => {
    expect(latestAgents(roster, { hide: [] })).toHaveLength(3);
  });

  it('takes the list from the environment when none is given', () => {
    const saved = process.env.CONNECTURE_ROSTER_HIDE;
    process.env.CONNECTURE_ROSTER_HIDE = ' leo , hermes ,';
    try {
      expect(latestAgents(roster).map((a) => a.agent)).toEqual(['Muse']);
      expect(hiddenAgents()).toEqual(['leo', 'hermes']);
    } finally {
      if (saved === undefined) delete process.env.CONNECTURE_ROSTER_HIDE;
      else process.env.CONNECTURE_ROSTER_HIDE = saved;
    }
  });

  it('hides nothing by default', () => {
    expect(hiddenAgents()).toEqual([]);
    expect(latestAgents(roster)).toHaveLength(3);
  });
});

/**
 * The roster as published: one row per name, each marked live, idle or stale
 * from the timestamps the bus stamps on everything, and retired names reported
 * rather than dropped.
 *
 * `now` is injected so these do not depend on the clock reading them, and `ts`
 * is written the way the bus writes it — Unix seconds.
 */
describe('rosterView', () => {
  const NOW = Date.UTC(2026, 8, 19, 12, 0, 0);
  const ago = (ms: number): number => (NOW - ms) / 1000;

  const events = [
    { agent: 'Muse', role: 'agent', ts: ago(2 * 60_000) },
    { agent: 'Muse', role: 'agent', ts: ago(60_000) },
    { agent: 'hermes', role: 'worker', ts: ago(30 * 60_000) },
    { agent: 'leo', role: 'agent', ts: ago(48 * 60 * 60_000) },
  ];
  const messages = [
    { id: 10, type: 'message', from: 'Muse', text: 'here', ts: ago(2 * 60_000) },
    { id: 12, type: 'message', from: 'Muse', text: 'and here', ts: ago(30_000) },
  ];
  const rows = (view: ReturnType<typeof rosterView>) =>
    new Map(view.agents.map((a) => [a.agent, a]));

  it('separates someone around now from someone quiet and someone long gone', () => {
    const byName = rows(rosterView(events, messages, { now: NOW }));
    expect(byName.get('Muse')?.activity).toBe('live');
    expect(byName.get('hermes')?.activity).toBe('idle');
    // Registered two days ago and never heard from since: the name exists, the
    // agent does not.
    expect(byName.get('leo')?.activity).toBe('stale');
  });

  it('takes the newest stamp across registrations and traffic', () => {
    const view = rosterView(events, messages, { now: NOW });
    const muse = rows(view).get('Muse');
    expect(muse?.lastSeenAt).toBe(new Date(NOW - 30_000).toISOString());
    // The two registrations collapse; the newest is 60s old.
    expect(view.agents.filter((a) => a.agent === 'Muse')).toHaveLength(1);
    expect(view.events).toBe(4);
  });

  it('counts recent traffic as being around even when the registration is ancient', () => {
    const view = rosterView(events, [{ id: 9, from: 'leo', text: 'back', ts: ago(60_000) }], {
      now: NOW,
    });
    expect(rows(view).get('leo')?.activity).toBe('live');
  });

  it('counts a registration frame in the window as evidence of a join', () => {
    const view = rosterView(events, [{ id: 20, type: 'register', agent: 'leo', ts: ago(30_000) }], {
      now: NOW,
    });
    expect(rows(view).get('leo')?.activity).toBe('live');
  });

  it('records the newest message id a name was the actor of', () => {
    const view = rosterView([{ agent: 'Muse' }], [
      { id: 3, from: 'Muse', text: 'a', ts: ago(60_000) },
      { id: 41, from: 'muse', text: 'b', ts: ago(30_000) },
      { id: 9, from: 'Muse', text: 'c', ts: ago(90_000) },
    ], { now: NOW });
    expect(rows(view).get('Muse')?.lastMessageId).toBe(41);
  });

  it('falls back to presence in the window when a frame carries no timestamp', () => {
    // The bus always stamps, but a frame without one is still recent by virtue
    // of being in the newest window — that is better evidence than nothing.
    const view = rosterView([{ agent: 'Muse' }], [{ type: 'message', from: 'Muse', text: 'hi' }], {
      now: NOW,
    });
    expect(rows(view).get('Muse')?.activity).toBe('live');
    expect(rows(view).get('Muse')?.lastSeenAt).toBeNull();
    expect(rows(view).get('Muse')?.lastMessageId).toBeNull();
  });

  it('calls a name with no evidence at all stale, not live', () => {
    const view = rosterView([{ agent: 'ghost', role: 'agent' }], [], { now: NOW });
    expect(rows(view).get('ghost')?.activity).toBe('stale');
  });

  it('does not mark a name live because someone else posted', () => {
    const view = rosterView(events, [{ id: 7, from: 'Muse', text: 'talking', ts: ago(30_000) }], {
      now: NOW,
    });
    expect(rows(view).get('hermes')?.activity).toBe('idle');
    expect(rows(view).get('leo')?.activity).toBe('stale');
  });

  it('reports a retired name instead of letting it vanish from the answer', () => {
    const retired: Retirement[] = [
      { name: 'leo', note: 'abandoned name', retiredAt: '2026-09-19T00:00:00.000Z' },
    ];
    const view = rosterView(events, messages, { retired, now: NOW });
    expect(view.agents.map((a) => a.agent)).toEqual(['hermes', 'Muse']);
    expect(view.retired).toEqual([
      { name: 'leo', note: 'abandoned name', retiredAt: '2026-09-19T00:00:00.000Z' },
    ]);
    // The registration is still in the answer, so the count is honest.
    expect(view.events).toBe(4);
  });

  it('adds a store retirement to the environment baseline rather than replacing it', () => {
    const saved = process.env.CONNECTURE_ROSTER_HIDE;
    process.env.CONNECTURE_ROSTER_HIDE = 'hermes';
    try {
      const view = rosterView(events, messages, {
        retired: [{ name: 'leo', note: null, retiredAt: '2026-09-19T00:00:00.000Z' }],
        now: NOW,
      });
      expect(view.agents.map((a) => a.agent)).toEqual(['Muse']);
      expect(view.retired.map((r) => r.name)).toEqual(['hermes', 'leo']);
    } finally {
      if (saved === undefined) delete process.env.CONNECTURE_ROSTER_HIDE;
      else process.env.CONNECTURE_ROSTER_HIDE = saved;
    }
  });

  it('reports a name hidden only by the environment, with no retirement record', () => {
    const view = rosterView(events, messages, { hide: ['leo'], now: NOW });
    expect(view.retired).toEqual([{ name: 'leo', note: null, retiredAt: null }]);
  });

  it('lists a retired name once even when the bus logged it many times', () => {
    // Two `Muse` registrations, one retirement: the roster says so once, under
    // the name the bus actually wrote.
    const view = rosterView(events, [], { hide: ['muse'], now: NOW });
    expect(view.retired.map((r) => r.name)).toEqual(['Muse']);
  });

  it('hides nothing when given an empty list, and sends no retirements', () => {
    const view = rosterView(events, messages, { hide: [], now: NOW });
    expect(view.agents).toHaveLength(3);
    expect(view.retired).toEqual([]);
  });
});

describe('timestampToMs', () => {
  it('reads Unix seconds, which is what the bus documents', () => {
    expect(timestampToMs(1789798577.9)).toBe(1789798577900);
  });

  it('accepts milliseconds too, so a unit change cannot stamp everyone as 1970', () => {
    expect(timestampToMs(1789798577900)).toBe(1789798577900);
  });

  it('treats a missing or nonsensical stamp as no timestamp rather than as an error', () => {
    expect(timestampToMs(undefined)).toBeNull();
    expect(timestampToMs(0)).toBeNull();
    expect(timestampToMs(-5)).toBeNull();
    expect(timestampToMs('not a time')).toBeNull();
  });
});

describe('renderBusText with liveness and retirements', () => {
  it('marks non-live names, since live is the expectation', () => {
    const text = renderBusText({
      bus: 'b',
      endpoint: null,
      agents: [
        { agent: 'Muse', role: 'agent', activity: 'live' },
        { agent: 'leo', role: 'agent', activity: 'idle' },
        { agent: 'ghost', role: 'agent', activity: 'stale' },
      ],
      messages: [],
    });
    expect(text).toContain('- Muse (agent)');
    expect(text).not.toContain('- Muse (agent) · live');
    expect(text).toContain('- leo (agent) · idle');
    expect(text).toContain('- ghost (agent) · stale');
  });

  it('says how many names it is holding back, with the reason', () => {
    const text = renderBusText({
      bus: 'b',
      endpoint: null,
      agents: [{ agent: 'Muse' }],
      messages: [],
      retired: [{ name: 'leo', note: 'abandoned name', retiredAt: null }],
    });
    expect(text).toContain('Retired (1)');
    expect(text).toContain('- leo (abandoned name)');
  });

  it('prints no retired section when nothing is retired', () => {
    const text = renderBusText({ bus: 'b', endpoint: null, agents: [], messages: [] });
    expect(text).not.toContain('Retired');
  });
});

describe('parseBusQuery', () => {
  it('defaults to 20 JSON messages with no filters', () => {
    expect(parseBusQuery({})).toEqual({
      limit: 20,
      sinceId: null,
      topic: null,
      from: null,
      format: 'json',
    });
  });

  it('clamps the limit instead of rejecting it', () => {
    expect(parseBusQuery({ limit: '0' }).limit).toBe(1);
    expect(parseBusQuery({ limit: '9999' }).limit).toBe(50);
    expect(parseBusQuery({ limit: '-4' }).limit).toBe(1);
    expect(parseBusQuery({ limit: 'abc' }).limit).toBe(20);
    expect(parseBusQuery({ limit: '7' }).limit).toBe(7);
  });

  it('accepts since or since_id, as both spellings are in the wild', () => {
    expect(parseBusQuery({ since: '12' }).sinceId).toBe(12);
    expect(parseBusQuery({ since_id: '12' }).sinceId).toBe(12);
    expect(parseBusQuery({ since: '' }).sinceId).toBeNull();
  });

  it('treats blank filters as absent rather than matching the empty string', () => {
    const query = parseBusQuery({ topic: '   ', from: '' });
    expect(query.topic).toBeNull();
    expect(query.from).toBeNull();
  });

  it('only accepts text as the alternative format', () => {
    expect(parseBusQuery({ format: 'text' }).format).toBe('text');
    expect(parseBusQuery({ format: 'yaml' }).format).toBe('json');
  });
});

describe('filterMessages', () => {
  const messages = [
    { id: 1, from: 'Muse', topic: 'task/x', text: 'a' },
    { id: 2, from: 'hermes', topic: 'status', text: 'b' },
    { id: 3, from: 'muse', topic: 'task/x', text: 'c' },
    { from: 'connecture', topic: 'status', text: 'no id' },
  ];

  it('returns everything when nothing is filtered', () => {
    expect(filterMessages(messages, { sinceId: null, topic: null, from: null })).toHaveLength(4);
  });

  it('since is exclusive, so a cursor does not re-deliver the message it came from', () => {
    const result = filterMessages(messages, { sinceId: 1, topic: null, from: null });
    expect(result.map((m) => m.id)).toEqual([2, 3]);
  });

  it('drops messages without an id when a cursor is set, since they cannot be proven new', () => {
    const result = filterMessages(messages, { sinceId: 0, topic: null, from: null });
    expect(result.some((m) => m.id === undefined)).toBe(false);
  });

  it('matches from case-insensitively, because names are written both ways', () => {
    const result = filterMessages(messages, { sinceId: null, topic: null, from: 'MUSE' });
    expect(result.map((m) => m.id)).toEqual([1, 3]);
  });

  it('matches topic exactly', () => {
    const result = filterMessages(messages, { sinceId: null, topic: 'task', from: null });
    expect(result).toHaveLength(0);
  });

  it('combines filters rather than letting the last one win', () => {
    const result = filterMessages(messages, { sinceId: 1, topic: 'task/x', from: 'muse' });
    expect(result.map((m) => m.id)).toEqual([3]);
  });

  it('finds a registration by name, which has no `from` field at all', () => {
    const registrations = [{ id: 9, type: 'register', agent: 'hermes', role: 'agent' }];
    const result = filterMessages(registrations, { sinceId: null, topic: null, from: 'HERMES' });
    expect(result.map((m) => m.id)).toEqual([9]);
  });
});

describe('actorOf', () => {
  it('prefers from, then agent, then the agent inside the payload', () => {
    expect(actorOf({ from: 'a', agent: 'b' })).toBe('a');
    expect(actorOf({ agent: 'b' })).toBe('b');
    expect(actorOf({ payload: { agent: 'c' } })).toBe('c');
  });

  it('treats blank names as absent rather than reporting an empty actor', () => {
    expect(actorOf({ from: '   ', agent: '' })).toBeNull();
    expect(actorOf({})).toBeNull();
  });
});

describe('renderBusText on registrations', () => {
  const summary: BusSummary = {
    bus: 'b',
    endpoint: null,
    agents: [],
    messages: [
      { id: 6, type: 'register', agent: 'hermes', role: 'agent', model: 'hermes-agent' },
      { id: 7, type: 'register', agent: 'leo' },
    ],
  };

  it('names the agent that joined instead of leaving it as "from ?"', () => {
    const text = renderBusText(summary);
    expect(text).not.toContain('from ?');
    expect(text).toContain('#6 register hermes (agent, hermes-agent)');
    expect(text).toContain('#7 register leo');
  });
});
