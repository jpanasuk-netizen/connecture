import { openDatabase } from '../messages/db.js';
import type { DirectorySources } from '../messages/directory.js';
import type { Audience, HubEvent } from '../messages/hub.js';
import type { LaneAsk } from '../messages/lanes.js';
import { Messages, type MachineReaders, type WirePost } from '../messages/service.js';
import { MessageStore } from '../messages/store.js';
import type { MemberRow, TenantRow } from '../messages/types.js';
import type { SeatSpec } from '../services/seats.js';

/**
 * A whole Messages in memory: a real store on `:memory:`, a clock the test
 * moves, a wire that records what would have left, and lanes that answer with
 * whatever the test says.
 *
 * Everything real is kept real on purpose. The rules worth testing here — who
 * is asked, what crosses a tenant, what is mirrored to the bus — live in the
 * interplay of the store and the service, and a mocked store would agree with
 * any of them.
 */

export const T0 = Date.parse('2026-12-11T15:00:00.000Z');

/** A small house: enough seats to have a pair, a lane that is down, and one with two spellings. */
export const TEST_SEATS: SeatSpec[] = [
  { seat: 'leo', label: 'Leo-Bot', aliases: ['grok bot', 'leo-bot', 'leobot', 'leo'], grokButton: 'Leo-Bot' },
  { seat: 'gemini', label: 'Gemini', aliases: ['gemini spark', 'geminispark', 'gemini'] },
  { seat: 'hermes-bot', label: 'Hermes', aliases: ['hermes bot', 'hermes-bot', 'hermes'], grokButton: 'Hermes Bot' },
  { seat: 'moneybot', label: 'MoneyBot', aliases: ['money bot', 'moneybot'], grokButton: 'MoneyBot' },
  { seat: 'mimo', label: 'Xiaomi MiMo', aliases: ['xiaomi mimo', 'xiaomimimo', 'mimo'] },
];

export interface FakeWire {
  posts: WirePost[];
  /** `down` queues instead of delivering, exactly as the outbox would. */
  mode: 'up' | 'down';
  nextId: number;
}

export interface FakeLanes {
  asks: LaneAsk[];
  /** Per seat: the words that come back, or null for a lane with nothing to say. */
  replies: Map<string, string | null | ((ask: LaneAsk) => string | null)>;
}

export interface Rig {
  m: Messages;
  store: MessageStore;
  clock: { now: number; advance(ms: number): void };
  wire: FakeWire;
  lanes: FakeLanes;
  events: { audience: Audience; event: HubEvent }[];
  home: TenantRow;
  desk: MemberRow;
  /** A member of the home tenant by handle. Throws when there is none, so a typo fails loudly. */
  who(handle: string): MemberRow;
  sources: DirectorySources;
}

export function makeRig(opts: { machine?: Partial<MachineReaders>; seats?: SeatSpec[]; wire?: boolean } = {}): Rig {
  const clock = {
    now: T0,
    advance(ms: number) {
      this.now += ms;
    },
  };
  const now = (): number => clock.now;
  const store = new MessageStore(openDatabase(':memory:'), { now });
  const wire: FakeWire = { posts: [], mode: 'up', nextId: 100 };
  const lanes: FakeLanes = { asks: [], replies: new Map() };
  let minted = 0;
  const m = new Messages({
    store,
    now,
    machine: opts.machine,
    mint: () => `mid-${(minted += 1)}`,
    log: () => undefined,
    wire:
      opts.wire === false
        ? null
        : {
            async send(post) {
              wire.posts.push(post);
              if (wire.mode === 'down') return { delivered: false, queued: true, id: null, mid: post.mid };
              wire.nextId += 1;
              return { delivered: true, queued: false, id: wire.nextId, mid: post.mid };
            },
          },
    lanes: {
      async reply(ask) {
        lanes.asks.push(ask);
        const set = lanes.replies.get(ask.seat);
        if (set === undefined) return `${ask.member.name} here.`;
        return typeof set === 'function' ? set(ask) : set;
      },
    },
  });
  const sources: DirectorySources = {
    seats: () => opts.seats ?? TEST_SEATS,
    employees: () => [],
    roster: async () => [],
    tenantName: () => 'House',
    ownerName: () => 'Desk',
  };
  const home = m.bootstrap(sources);
  const events: Rig['events'] = [];
  m.hub.on('event', (audience: Audience, event: HubEvent) => events.push({ audience, event }));
  return {
    m,
    store,
    clock,
    wire,
    lanes,
    events,
    home,
    desk: store.ownerOf(home.id),
    sources,
    who(handle) {
      const member = store.member(`${home.slug}/${handle}`);
      if (!member) throw new Error(`no member ${home.slug}/${handle} in the test house`);
      return member;
    },
  };
}

/** Every line of a chat as `Sender: text`, which is what most assertions want to read. */
export function transcript(rig: Rig, conversationId: string): string[] {
  return rig.store
    .history(conversationId, { limit: 200 })
    .messages.map((row) => `${rig.store.member(row.sender)?.name ?? row.sender} [${row.kind}]: ${row.text}`);
}
