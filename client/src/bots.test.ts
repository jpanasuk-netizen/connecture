import { describe, expect, it } from 'vitest';
import {
  conversation,
  deskBots,
  foldRoster,
  inThread,
  initials,
  lastLine,
  mergePending,
  receiptFor,
  parseDeskHash,
  agentTree,
  systemRail,
  withGrokCast,
  withTalkSeats,
} from './bots';
import type { BusMessage, BusRoster, MeshView, StaypleView } from './types';

function frame(over: Partial<BusMessage> = {}): BusMessage {
  return { id: 1, from: 'desk', to: 'hermes-bot', text: 'hello', ts: 1_700_000_000, ...over };
}

describe('parseDeskHash', () => {
  it('opens the lobby when the hash is empty', () => {
    expect(parseDeskHash('')).toEqual({ tab: 'bots', bot: null });
    expect(parseDeskHash('#bots')).toEqual({ tab: 'bots', bot: null });
  });

  it('keeps a bot name, including one with a plus', () => {
    expect(parseDeskHash('#bots/annie%2B%2B')).toEqual({ tab: 'bots', bot: 'annie++' });
  });

  it('leaves house tabs alone', () => {
    expect(parseDeskHash('#bus')).toEqual({ tab: 'bus', bot: null });
  });
});

describe('inThread', () => {
  it('keeps the line between the desk and this bot, and the bot speaking to the room', () => {
    expect(inThread(frame(), 'hermes-bot')).toBe(true);
    expect(inThread(frame({ from: 'hermes-bot', to: 'desk', text: 'on it' }), 'hermes-bot')).toBe(true);
    expect(inThread(frame({ from: 'hermes-bot', to: '*', text: 'up' }), 'hermes-bot')).toBe(true);
  });

  it('keeps a copy in the sender chat and the receiver chat', () => {
    const sent = frame({ from: 'hermes-bot', to: 'muse', text: 'later' });
    expect(inThread(sent, 'hermes-bot')).toBe(true);
    expect(inThread(sent, 'muse')).toBe(true);
    expect(inThread(sent, 'leo')).toBe(false);
    expect(inThread(frame({ type: 'register', from: 'hermes-bot', text: 'joined' }), 'hermes-bot')).toBe(false);
    expect(inThread(frame({ text: '   ' }), 'hermes-bot')).toBe(false);
  });
});

describe('conversation', () => {
  it('orders the thread and collapses the archive copy of a live frame', () => {
    const older = frame({ id: 2, ts: 20, text: 'second' });
    const newer = frame({ id: 3, from: 'hermes-bot', to: 'desk', ts: 30, text: 'third' });
    const first = frame({ id: 1, ts: 10, text: 'first' });
    const lines = conversation([older, first, newer, { ...newer }], 'hermes-bot');
    expect(lines.map((line) => line.text)).toEqual(['first', 'second', 'third']);
  });
});

describe('mergePending', () => {
  it('holds a send until the bus echoes it, then shows that echo once', () => {
    const pending = frame({ id: undefined, text: 'ship it', ts: 50 });
    expect(mergePending([], [pending], 'hermes-bot').map((line) => line.text)).toEqual(['ship it']);
    const echoed = frame({ id: 9, text: 'ship it', ts: 51 });
    expect(mergePending([echoed], [pending], 'hermes-bot')).toHaveLength(1);
  });
});

describe('lastLine', () => {
  it('uses the newest line in this chat', () => {
    expect(
      lastLine(
        [frame({ id: 1, ts: 1, text: 'old' }), frame({ id: 2, ts: 2, from: 'hermes-bot', to: 'desk', text: 'new' })],
        'hermes-bot',
      ),
    ).toBe('new');
  });
});

describe('initials', () => {
  it('takes two letters from a two-word name', () => {
    expect(initials('Grok Build')).toBe('GB');
    expect(initials('Leo-Bot')).toBe('LB');
  });
});

describe('deskBots', () => {
  it('puts a live seat ahead of a quiet one and skips parked employees', () => {
    const stayple = {
      employees: [
        {
          id: 'quiet',
          name: 'Quiet',
          harness: 'hermes',
          role: 'Ops',
          department: 'Ops',
          busName: 'quiet',
          reportsTo: null,
          status: 'active',
          hiredAt: '',
          notes: '',
        },
        {
          id: 'gone',
          name: 'Gone',
          harness: 'hermes',
          role: 'Ops',
          department: 'Ops',
          busName: 'gone',
          reportsTo: null,
          status: 'parked',
          hiredAt: '',
          notes: '',
        },
        {
          id: 'live',
          name: 'Live',
          harness: 'grok',
          role: 'Build',
          department: 'Engineering',
          busName: 'live',
          reportsTo: null,
          status: 'active',
          hiredAt: '',
          notes: '',
        },
      ],
      wire: {
        source: 'archive',
        liveWindowMs: 1,
        seats: [
          { employeeId: 'quiet', busName: 'quiet', pulse: 'silent', lastSeenAt: null, listening: false },
          { employeeId: 'live', busName: 'live', pulse: 'live', lastSeenAt: null, listening: true },
        ],
      },
    } as StaypleView;
    const mesh = { seats: [] } as unknown as MeshView;
    expect(deskBots(stayple, mesh).map((bot) => bot.name)).toEqual(['Live', 'Quiet']);
  });
});

describe('agentTree', () => {
  it('nests a seat under the boss, and a missing boss stays at the top', () => {
    const bots = deskBots(
      {
        employees: [
          emp('leo', 'Leo-Bot', 'leo', null),
          emp('her', 'Hermes', 'hermes-bot', 'leo'),
          emp('grok', 'Grok Build', 'grok-build', 'her'),
          emp('orphan', 'Muse', 'muse', 'missing'),
        ],
        wire: { source: 'archive', liveWindowMs: 1, seats: [] },
      } as unknown as StaypleView,
      { seats: [] } as unknown as MeshView,
    );
    const tree = agentTree(bots);
    const leo = tree.find((node) => node.bot.name === 'Leo-Bot');
    expect(leo?.children.map((node) => node.bot.name)).toEqual(['Hermes']);
    expect(leo?.children[0]?.children.map((node) => node.bot.name)).toEqual(['Grok Build']);
    expect(tree.map((node) => node.bot.name)).toContain('Muse');
  });
});

describe('systemRail', () => {
  it('keeps the systems and files each seat under the one it belongs to', () => {
    const bots = deskBots(
      {
        employees: [
          emp('leo', 'Leo-Bot', 'leo', null),
          emp('her', 'Hermes', 'hermes-bot', 'leo'),
          emp('gb', 'Grok Build', 'grok-build', 'her'),
          emp('fb', 'FreeBuff', 'freebuff', 'leo'),
          emp('gd', 'GadDesk', 'gaddesk', 'fb'),
          emp('cy', 'Cynthia-Res', 'cynthia-res', 'leo'),
          emp('an', 'Annie++', 'annie++', 'tp'),
          emp('tp', 'TapRoot', 'taproot', 'leo'),
          emp('cu', 'Cursor', 'cursor', null),
          emp('mu', 'Muse', 'muse', 'cy'),
          emp('web', 'webmuse', 'webmuse', null),
          emp('mi', 'MiMo', 'mimo', 'cy'),
        ],
        wire: { source: 'archive', liveWindowMs: 1, seats: [] },
      } as unknown as StaypleView,
      { seats: [] } as unknown as MeshView,
    );
    const rail = systemRail(bots);
    expect(rail.map((header) => header.label)).toEqual([
      'grokbot - leo',
      'GrokBuild',
      'Hermes',
      'Freebuff',
      'Cursor',
      'Gemini',
      'Command Code',
      'Muse for Windows',
      'Muse CLI',
      'Muse.ai web',
      'Xiaomi MiMo',
    ]);
    const leo = rail.find((header) => header.id === 'leo');
    expect(leo?.children.map((child) => child.name)).toEqual(
      expect.arrayContaining(['Cynthia-Res', 'TapRoot', 'Annie++']),
    );
    expect(leo?.children.map((child) => child.name)).not.toContain('Hermes');
    expect(leo?.children.map((child) => child.name)).not.toContain('Grok Build');
    expect(leo?.children.map((child) => child.name)).not.toContain('Muse');
    expect(leo?.children.map((child) => child.name)).not.toContain('MiMo');
    expect(rail.find((header) => header.id === 'muse')?.busName).toBe('muse');
    expect(rail.find((header) => header.id === 'muse')?.children.map((child) => child.busName)).not.toContain(
      'webmuse',
    );
    expect(rail.find((header) => header.id === 'muse-web')?.busName).toBe('webmuse');
    expect(rail.find((header) => header.id === 'mimo')?.busName).toBe('mimo');
    expect(rail.find((header) => header.id === 'freebuff')?.children.map((child) => child.name)).toEqual([]);
    expect(leo?.children.map((child) => child.name)).toContain('GadDesk');
    expect(rail.find((header) => header.id === 'cursor')?.busName).toBe('cursor');
    expect(rail.find((header) => header.id === 'gemini')?.children).toEqual([]);
  });

  it('gives Cursor, Gemini, and all three Muses someone to talk to when the bus has no seat', () => {
    const rail = systemRail(withTalkSeats([]));
    expect(rail.find((header) => header.id === 'cursor')?.bot?.name).toBe('Cursor');
    expect(rail.find((header) => header.id === 'cursor')?.busName).toBe('cursor');
    expect(rail.find((header) => header.id === 'gemini')?.bot?.name).toBe('Gemini');
    expect(rail.find((header) => header.id === 'commandcode')?.bot?.name).toBe('Command Code');
    expect(rail.find((header) => header.id === 'muse-windows')?.bot).toMatchObject({ name: 'Muse for Windows', busName: 'winmuse' });
    expect(rail.find((header) => header.id === 'muse')?.bot).toMatchObject({ name: 'Muse CLI', busName: 'muse' });
    expect(rail.find((header) => header.id === 'muse-web')?.bot?.name).toBe('Muse.ai web');
    expect(rail.find((header) => header.id === 'muse-web')?.busName).toBe('webmuse');
    expect(rail.find((header) => header.id === 'hermes')?.bot).toBeNull();
    const again = systemRail(withTalkSeats(rail.flatMap((header) => (header.bot ? [header.bot] : []))));
    expect(again.filter((header) => header.busName === 'cursor')).toHaveLength(1);
  });

  it('keeps every grok bot on the desk, including the quiet ones', () => {
    const rail = systemRail(withGrokCast([]));
    const names = rail.flatMap((header) => [header.bot?.name, ...header.children.map((child) => child.name)]);
    for (const name of [
      'Leo-Bot',
      'Hermes Bot',
      'SEO Bot',
      'BTCC',
      'BizDevIdeaBot',
      'thetubebot',
      'Annie++',
      'Headshot',
      'Eve',
      'GadDesk',
      'OpsLog',
      'TapRoot',
      'Cynthia-Res',
      'ProposalCloser',
      'FreeModelsBot',
      'localbiz2pitch',
      'MoneyBot',
      'Grok Build',
      'CorrectionBot',
      'FreeBuff',
      'BTCC desk',
      'Scratch lab',
    ]) {
      expect(names).toContain(name);
    }
    const leo = rail.find((header) => header.id === 'leo');
    expect(leo?.bot?.name).toBe('Leo-Bot');
    expect(leo?.children.map((child) => child.name)).toContain('Eve');
    expect(leo?.children.map((child) => child.name)).toContain('Scratch lab');
    expect(leo?.children.map((child) => child.name)).not.toContain('Hermes Bot');
    expect(leo?.children.map((child) => child.name)).not.toContain('Grok Build');
    expect(leo?.children.map((child) => child.name)).not.toContain('FreeBuff');
    expect(rail.find((header) => header.id === 'freebuff')?.children).toEqual([]);
    expect(rail.find((header) => header.id === 'hermes')?.bot?.name).toBe('Hermes Bot');
    expect(rail.find((header) => header.id === 'grok-build')?.bot?.name).toBe('Grok Build');
    const again = systemRail(withGrokCast(rail.flatMap((header) => [header.bot, ...header.children].filter((bot) => bot !== null))));
    expect(again.flatMap((header) => [header.bot?.name, ...header.children.map((child) => child.name)]).filter((name) => name === 'Eve')).toHaveLength(1);
  });
});

describe('foldRoster', () => {
  function row(agent: string, activity: 'live' | 'idle' | 'stale'): BusRoster['agents'][number] {
    return { agent, activity, lastSeenAt: null, lastMessageId: null };
  }

  it('keeps each Muse on its own row and in its own thread across alternate spellings', () => {
    const roster = {
      bus: 'hermes-aibus', endpoint: null, retired: [], events: 3,
      agents: [row('Muse Windows app', 'live'), row('Muse CLI', 'idle'), row('Muse.ai', 'live')],
    } satisfies BusRoster;
    const bots = foldRoster(withTalkSeats([]), roster);
    expect(bots.filter((bot) => bot.harness === 'muse').map((bot) => bot.busName).sort()).toEqual(['muse', 'webmuse', 'winmuse']);
    const frames = roster.agents.map((a, id) => ({ id, to: a.agent, from: 'desk', text: 'hello' }));
    expect(conversation(frames, 'winmuse')).toEqual([frames[0]]);
    expect(conversation(frames, 'muse')).toEqual([frames[1]]);
    expect(conversation(frames, 'webmuse')).toEqual([frames[2]]);
  });

  it('keeps a live bus name the company file missed, and leaves a stale registration off the rail', () => {
    const house = deskBots(
      {
        employees: [emp('her', 'Hermes', 'hermes-bot', null)],
        wire: {
          source: 'archive',
          liveWindowMs: 1,
          seats: [
            { employeeId: 'her', busName: 'hermes-bot', pulse: 'silent', lastSeenAt: null, listening: false },
          ],
        },
      } as unknown as StaypleView,
      { seats: [] } as unknown as MeshView,
    );
    const roster = {
      bus: 'hermes-aibus',
      endpoint: null,
      retired: [],
      events: 3,
      agents: [row('hermes-bot', 'live'), row('cursor', 'live'), row('ghost', 'stale'), row('desk', 'live')],
    } satisfies BusRoster;
    const folded = foldRoster(house, roster);
    expect(folded.find((bot) => bot.busName === 'hermes-bot')?.pulse).toBe('live');
    expect(folded.map((bot) => bot.busName)).toContain('cursor');
    expect(folded.map((bot) => bot.busName)).not.toContain('ghost');
    expect(folded.map((bot) => bot.busName)).not.toContain('desk');
    const rail = systemRail(folded);
    expect(rail.find((header) => header.id === 'cursor')?.busName).toBe('cursor');
    expect(rail.find((header) => header.id === 'hermes')?.children.map((child) => child.busName)).not.toContain(
      'cursor',
    );
  });

  it('files a live webmuse registration under Muse.ai web', () => {
    const roster = {
      bus: 'hermes-aibus',
      endpoint: null,
      retired: [],
      events: 2,
      agents: [row('muse', 'idle'), row('webmuse', 'live')],
    } satisfies BusRoster;
    const rail = systemRail(foldRoster([], roster));
    expect(rail.find((header) => header.id === 'muse')?.busName).toBe('muse');
    expect(rail.find((header) => header.id === 'muse-web')?.busName).toBe('webmuse');
    expect(rail.find((header) => header.id === 'muse')?.children.map((child) => child.busName)).not.toContain(
      'webmuse',
    );
  });

  it('puts a stale registration under its system and skips an alias and a stranger', () => {
    const house = deskBots(
      {
        employees: [
          emp('leo', 'Leo-Bot', 'leo', null),
          emp('gb', 'Grok Build', 'grok-build', null),
          emp('mi', 'MiMo', 'mimo', null),
        ],
        wire: { source: 'archive', liveWindowMs: 1, seats: [] },
      } as unknown as StaypleView,
      { seats: [] } as unknown as MeshView,
    );
    const roster = {
      bus: 'hermes-aibus',
      endpoint: null,
      retired: [],
      events: 4,
      agents: [row('Leo-Bot', 'stale'), row('grok', 'stale'), row('MiMo-Desktop', 'stale'), row('devin', 'stale')],
    } satisfies BusRoster;
    const rail = systemRail(foldRoster(house, roster));
    expect(rail.find((header) => header.id === 'leo')?.children.map((child) => child.busName)).not.toContain('Leo-Bot');
    expect(rail.find((header) => header.id === 'grok-build')?.children.map((child) => child.busName)).toEqual(['grok']);
    expect(rail.find((header) => header.id === 'mimo')?.children.map((child) => child.busName)).toEqual([
      'MiMo-Desktop',
    ]);
    expect(rail.some((header) => header.children.some((child) => child.busName === 'devin'))).toBe(false);
  });
});

describe('receiptFor', () => {
  it('returns the reply that cites this message id from the addressed seat', () => {
    const original = frame({ id: 10, from: 'desk', to: 'hermes-bot', text: 'hi' });
    const ack = frame({ id: 11, from: 'hermes-bot', to: 'desk', replyTo: 10, text: 'on it' });
    expect(receiptFor(original, [original, ack])).toBe(ack);
  });
  it('ignores replies from the wrong seat or to a broadcast', () => {
    const original = frame({ id: 12, from: 'desk', to: 'hermes-bot', text: 'hi' });
    const wrong = frame({ id: 13, from: 'muse', to: 'desk', replyTo: 12, text: 'nope' });
    expect(receiptFor(original, [original, wrong])).toBeUndefined();
  });
});

function emp(id: string, name: string, busName: string, reportsTo: string | null) {
  return {
    id,
    name,
    harness: 'hermes',
    role: 'Seat',
    department: 'Ops',
    busName,
    reportsTo,
    status: 'active',
    hiredAt: '',
    notes: '',
  };
}
