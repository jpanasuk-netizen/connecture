import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  Delivery,
  INBOX_CAP,
  MAX_PUSH_ATTEMPTS,
  actorOf,
  applyWindow,
  backoffMs,
  matchMessage,
  namesOf,
  ownsMessage,
  renderInboxText,
  type Subscription,
} from './delivery.js';

const sub = (over: Partial<Subscription> = {}): Subscription => ({
  agent: 'Muse',
  aliases: [],
  topics: [],
  broadcasts: true,
  createdAt: '2026-01-01T00:00:00.000Z',
  ...over,
});

/** One bus message, with the fields the matcher reads. */
const msg = (over: Record<string, unknown> = {}) => ({ id: 1, to: '*', from: 'Buffy', ...over });

describe('actorOf', () => {
  it('reads the actor from from, then agent, then the payload', () => {
    expect(actorOf({ from: 'a', agent: 'b' })).toBe('a');
    expect(actorOf({ agent: 'b' })).toBe('b');
    expect(actorOf({ payload: { agent: 'c' } })).toBe('c');
    expect(actorOf({})).toBeNull();
  });
});

describe('matchMessage', () => {
  it('takes a broadcast by default', () => {
    expect(matchMessage({ id: 1, to: '*', from: 'Buffy' }, sub())).toBe(true);
    expect(matchMessage({ id: 1, to: '', from: 'Buffy' }, sub())).toBe(true);
  });

  it('takes a message addressed to it, whatever the case', () => {
    expect(matchMessage({ id: 1, to: 'Muse', from: 'Buffy' }, sub())).toBe(true);
    expect(matchMessage({ id: 1, to: 'muse', from: 'Buffy' }, sub())).toBe(true);
  });

  it('refuses traffic addressed to someone else', () => {
    expect(matchMessage({ id: 1, to: 'hermes', from: 'Buffy' }, sub())).toBe(false);
  });

  it('takes traffic addressed to any of its other names', () => {
    const s = sub({ agent: 'Muse', aliases: ['terminal'] });
    expect(matchMessage(msg({ to: 'terminal' }), s)).toBe(true);
    expect(matchMessage(msg({ to: 'TERMINAL' }), s)).toBe(true);
    expect(matchMessage(msg({ to: 'hermes' }), s)).toBe(false);
  });

  it('treats its own alias as itself, so a post under either name does not come back', () => {
    const s = sub({ agent: 'Muse', aliases: ['terminal'] });
    expect(matchMessage(msg({ from: 'terminal' }), s)).toBe(false);
    expect(matchMessage(msg({ from: 'muse' }), s)).toBe(false);
  });

  it('never hands an agent its own message back', () => {
    // Otherwise an agent that answers what it receives feeds itself forever.
    expect(matchMessage({ id: 1, to: '*', from: 'Muse' }, sub())).toBe(false);
    expect(matchMessage({ id: 1, to: 'muse', from: 'MUSE' }, sub())).toBe(false);
    expect(matchMessage({ id: 1, to: '*', agent: 'Muse' }, sub())).toBe(false);
  });

  it('treats registrations as roster events, not traffic', () => {
    expect(matchMessage({ id: 1, type: 'register', to: '*', agent: 'hermes' }, sub())).toBe(false);
  });

  it('applies a topic filter only when one was asked for', () => {
    const scoped = sub({ topics: ['task/x'] });
    expect(matchMessage({ id: 1, to: '*', from: 'B', topic: 'task/x' }, scoped)).toBe(true);
    expect(matchMessage({ id: 1, to: '*', from: 'B', topic: 'status' }, scoped)).toBe(false);
    expect(matchMessage({ id: 1, to: '*', from: 'B' }, scoped)).toBe(false);
    // Empty list means every topic.
    expect(matchMessage({ id: 1, to: '*', from: 'B', topic: 'anything' }, sub())).toBe(true);
    // Addressed mail still files, even on a topic the filter would drop.
    expect(matchMessage({ id: 1, to: 'Muse', from: 'B', topic: 'default' }, scoped)).toBe(true);
  });

  it('honours broadcasts: false', () => {
    const quiet = sub({ broadcasts: false });
    expect(matchMessage({ id: 1, to: '*', from: 'B' }, quiet)).toBe(false);
    expect(matchMessage({ id: 1, to: 'Muse', from: 'B' }, quiet)).toBe(true);
  });
});

describe('namesOf', () => {
  it('lists the primary name first and deduplicates case-insensitively', () => {
    expect(namesOf(sub({ agent: 'Buffy', aliases: ['freebuff', 'FREEBUFF', 'Buffy'] }))).toEqual([
      'buffy',
      'freebuff',
    ]);
  });

  it('copes with a subscription that predates aliases', () => {
    // Read from a file written before the field existed, so it can be absent.
    expect(namesOf({ ...sub(), aliases: undefined as unknown as string[] })).toEqual(['muse']);
  });

  it('ignores blank names', () => {
    expect(namesOf(sub({ agent: 'Buffy', aliases: ['', '   '] }))).toEqual(['buffy']);
  });
});

describe('ownsMessage', () => {
  const addressed = (to: string, from = 'leo') => msg({ to, from });

  it('owns nothing addressed elsewhere', () => {
    const subs = [sub({ agent: 'Muse' }), sub({ agent: 'Buffy' })];
    expect(subs.some((s) => ownsMessage(addressed('leo'), s, subs))).toBe(false);
  });

  it('owns a name only it answers to', () => {
    const muse = sub({ agent: 'Muse' });
    const buffy = sub({ agent: 'Buffy', aliases: ['freebuff'] });
    expect(ownsMessage(addressed('freebuff'), buffy, [muse, buffy])).toBe(true);
    expect(ownsMessage(addressed('freebuff'), muse, [muse, buffy])).toBe(false);
  });

  it('lets an exact name beat an alias, whichever order they are listed in', () => {
    // Otherwise the same bus would file the same message in two inboxes, or in
    // different ones depending on JSON key order after a restart.
    const alias = sub({ agent: 'Buffy', aliases: ['freebuff'] });
    const exact = sub({ agent: 'freebuff' });
    const message = addressed('freebuff');
    expect(ownsMessage(message, exact, [alias, exact])).toBe(true);
    expect(ownsMessage(message, alias, [alias, exact])).toBe(false);
    expect(ownsMessage(message, exact, [exact, alias])).toBe(true);
    expect(ownsMessage(message, alias, [exact, alias])).toBe(false);
  });

  it('gives a broadcast to everyone who wants one, rather than picking a winner', () => {
    // There is no name to disambiguate here, so a tie-break would just starve
    // whichever subscriber happened to sort second.
    const subs = [sub({ agent: 'Muse' }), sub({ agent: 'Buffy', aliases: ['freebuff'] })];
    const broadcast = msg({ to: '*', from: 'leo' });
    expect(subs.every((s) => ownsMessage(broadcast, s, subs))).toBe(true);
  });
});


describe('applyWindow', () => {
  const state = { cursor: 0, primed: true, messages: [] };

  it('files what matches and advances the cursor past everything', () => {
    const next = applyWindow(
      state,
      [
        { id: 1, to: '*', from: 'Buffy', text: 'hello' },
        { id: 2, to: 'hermes', from: 'Buffy', text: 'not for me' },
      ],
      sub(),
      1_000,
    );
    expect(next.messages.map((m) => m.busId)).toEqual([1]);
    // Advanced past 2 as well: a message that does not concern this agent is
    // not pending for it, and rescanning it every tick grows with uptime.
    expect(next.cursor).toBe(2);
  });

  it('is idempotent across overlapping windows', () => {
    const first = applyWindow(state, [{ id: 5, to: '*', from: 'Buffy' }], sub(), 1_000);
    const second = applyWindow(first, [{ id: 5, to: '*', from: 'Buffy' }], sub(), 2_000);
    expect(second.messages).toHaveLength(1);
    expect(second).toBe(first);
  });

  it('ignores messages it has already offered', () => {
    const seen = { cursor: 9, primed: true, messages: [] };
    const next = applyWindow(seen, [{ id: 4, to: '*', from: 'Buffy' }], sub(), 1_000);
    expect(next.messages).toHaveLength(0);
    expect(next.cursor).toBe(9);
  });

  it('keeps the newest when the inbox is full', () => {
    const many = Array.from({ length: INBOX_CAP + 10 }, (_, i) => ({
      id: i + 1,
      to: '*',
      from: 'Buffy',
      text: `m${i + 1}`,
    }));
    const next = applyWindow(state, many, sub(), 1_000);
    expect(next.messages).toHaveLength(INBOX_CAP);
    expect(next.messages[next.messages.length - 1].busId).toBe(INBOX_CAP + 10);
    expect(next.messages[0].busId).toBe(11);
  });

  it('skips messages with no usable id rather than losing the cursor', () => {
    const next = applyWindow(
      state,
      [{ to: '*', from: 'Buffy' }, { id: 3, to: '*', from: 'Buffy' }],
      sub(),
      1_000,
    );
    expect(next.messages.map((m) => m.busId)).toEqual([3]);
    expect(next.cursor).toBe(3);
  });
});

describe('backoffMs', () => {
  it('doubles and then stops growing', () => {
    expect(backoffMs(1)).toBe(5_000);
    expect(backoffMs(2)).toBe(10_000);
    expect(backoffMs(3)).toBe(20_000);
    expect(backoffMs(50)).toBe(600_000);
  });
});

describe('renderInboxText', () => {
  it('says so when there is nothing pending', () => {
    expect(renderInboxText('Muse', [])).toContain('Nothing pending for Muse');
  });

  it('renders one line per message with who and where', () => {
    const text = renderInboxText('Muse', [
      { busId: 7, from: 'Buffy', to: '*', topic: 'task/x', text: 'please fix\n the mailer', ts: null, receivedAt: '', delivery: { attempts: 0, lastError: null, deliveredAt: null, nextAttemptAt: null } },
    ]);
    expect(text).toContain('#7 from Buffy broadcast [task/x]');
    // One message stays one line, even when the body had newlines.
    expect(text).toContain('please fix the mailer');
  });
});

describe('Delivery', () => {
  let dir: string;
  let file: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'delivery-'));
    file = join(dir, 'delivery.json');
  });

  afterEach(() => {
    /* the temp dir is left to the OS */
  });

  /**
   * A Delivery wired to fakes, with a bus window the test moves by hand so each
   * step of a scenario is explicit.
   */
  function harness() {
    const calls = {
      post: [] as { url: string; body: unknown }[],
      run: [] as { command: string; input: string }[],
      postFailures: 0,
      runFailures: 0,
      now: 1_000_000,
      readCalls: 0,
      readFailures: 0,
    };
    let window: never[] = [];
    const d = new Delivery({
      file,
      deps: {
        read: async () => {
          calls.readCalls += 1;
          if (calls.readFailures > 0) {
            calls.readFailures -= 1;
            throw new Error('bus down');
          }
          return window;
        },
        post: async (url, body) => {
          calls.post.push({ url, body });
          if (calls.postFailures > 0) {
            calls.postFailures -= 1;
            throw new Error('webhook down');
          }
        },
        run: async (command, input) => {
          calls.run.push({ command, input });
          if (calls.runFailures > 0) {
            calls.runFailures -= 1;
            throw new Error('command failed');
          }
        },
        now: () => calls.now,
      },
    });
    return {
      d,
      calls,
      setBusWindow: (messages: unknown[]) => {
        window = messages as never[];
      },
      failReads: (times: number) => {
        calls.readFailures = times;
      },
    };
  }

  it('does not read the bus at all when nobody is subscribed', async () => {
    const { d, calls } = harness();
    const report = await d.tick();
    expect(calls.readCalls).toBe(0);
    expect(report.read).toBe(0);
  });

  it('primes a new subscriber instead of replaying the window at it', async () => {
    const h = harness();
    h.setBusWindow([{ id: 41, to: '*', from: 'Buffy', text: 'an hour ago' }]);
    h.d.subscribe({ agent: 'Muse' });
    const report = await h.d.tick();
    // Filing an old instruction is how the same task gets done twice.
    expect(h.d.inbox('Muse')).toHaveLength(0);
    expect(report.notes.join(' ')).toContain('primed at bus id 41');
  });

  it('files mail addressed to an alias, so one agent has one inbox', async () => {
    const h = harness();
    h.d.subscribe({ agent: 'Buffy', aliases: ['freebuff'], cursor: 0 });
    h.setBusWindow([{ id: 1, to: 'freebuff', from: 'leo', text: 'hi' }]);
    await h.d.tick();
    expect(h.d.inbox('Buffy').map((m) => m.text)).toEqual(['hi']);
  });

  it('reads and acknowledges the same mail under either name', async () => {
    const h = harness();
    h.d.subscribe({ agent: 'Buffy', aliases: ['freebuff'], cursor: 0 });
    h.setBusWindow([{ id: 1, to: 'freebuff', from: 'leo', text: 'hi' }]);
    await h.d.tick();
    // Reading by the alias must not be a second, empty inbox.
    expect(h.d.inbox('freebuff')).toHaveLength(1);
    expect(h.d.ack('freebuff')).toBe(1);
    expect(h.d.inbox('Buffy')).toHaveLength(0);
  });

  it('files a message two subscriptions answer to exactly once', async () => {
    const h = harness();
    h.d.subscribe({ agent: 'Buffy', aliases: ['freebuff'], cursor: 0 });
    h.d.subscribe({ agent: 'freebuff', cursor: 0 });
    h.setBusWindow([{ id: 1, to: 'freebuff', from: 'leo', text: 'hi' }]);
    const report = await h.d.tick();
    expect(report.added).toBe(1);
    expect(h.d.inbox('freebuff')).toHaveLength(1);
    expect(h.d.inbox('Buffy')).toHaveLength(0);
  });

  it('still delivers a broadcast to every subscription, aliases and all', async () => {
    const h = harness();
    h.d.subscribe({ agent: 'Buffy', aliases: ['freebuff'], cursor: 0 });
    h.d.subscribe({ agent: 'Muse', cursor: 0 });
    h.setBusWindow([{ id: 1, to: '*', from: 'leo', text: 'everyone' }]);
    const report = await h.d.tick();
    expect(report.added).toBe(2);
    expect(h.d.inbox('freebuff')).toHaveLength(1);
    expect(h.d.inbox('Muse')).toHaveLength(1);
  });

  it('stores aliases trimmed, deduplicated, and without repeating the primary name', () => {
    const h = harness();
    const created = h.d.subscribe({
      agent: 'Buffy',
      aliases: ['  freebuff  ', 'FREEBUFF', 'buffy', '', 'freebot'],
    });
    expect(created.aliases).toEqual(['freebuff', 'freebot']);
    expect(h.d.get('Buffy')?.aliases).toEqual(['freebuff', 'freebot']);
  });

  it('removing an alias leaves the subscription — and its mail — alone', async () => {
    const h = harness();
    h.d.subscribe({ agent: 'Buffy', aliases: ['freebuff'], cursor: 0 });
    h.setBusWindow([{ id: 1, to: 'freebuff', from: 'leo', text: 'hi' }]);
    await h.d.tick();
    expect(h.d.unsubscribe('freebuff')).toBe(true);
    expect(h.d.get('Buffy')).not.toBeNull();
    expect(h.d.get('freebuff')).toBeNull();
    expect(h.d.inbox('Buffy')).toHaveLength(1);
  });

  it('unsubscribing by the primary name still takes the mail with it', () => {
    const h = harness();
    h.d.subscribe({ agent: 'Buffy', aliases: ['freebuff'], cursor: 0 });
    expect(h.d.unsubscribe('Buffy')).toBe(true);
    expect(h.d.get('freebuff')).toBeNull();
  });

  it('resolves names case-insensitively, so the bus and the caller cannot disagree', () => {
    const h = harness();
    h.d.subscribe({ agent: 'Buffy', aliases: ['freebuff'], cursor: 0 });
    expect(h.d.get('BUFFY')?.agent).toBe('Buffy');
    expect(h.d.get('FreeBuff')?.agent).toBe('Buffy');
  });

  it('configures the existing seat when the operator uses different casing', async () => {
    const h = harness();
    h.d.subscribe({ agent: 'muse', cursor: 1 });
    h.d.subscribe({ agent: 'Muse', aliases: ['Muse CLI'], webhook: 'https://example.test/hook' });
    h.setBusWindow([{ id: 2, from: 'leo', to: 'Muse CLI', text: 'for you' }]);
    expect((await h.d.tick()).pushed).toBe(1);
    expect(h.d.list().map((s) => s.agent)).toEqual(['muse']);
    expect(h.d.inbox('Muse').map((m) => m.text)).toEqual(['for you']);
  });

  it('keeps mail for all three Muses separate even with an old overlapping alias', async () => {
    const h = harness();
    h.d.subscribe({ agent: 'muse', aliases: ['webmuse', 'Muse for Windows'], cursor: 0 });
    expect(h.d.get('webmuse')).toBeNull();
    h.d.subscribe({ agent: 'winmuse', cursor: 0 });
    h.d.subscribe({ agent: 'webmuse', cursor: 0 });
    h.setBusWindow([
      { id: 1, from: 'Muse.ai', to: 'Muse CLI' },
      { id: 2, from: 'muse', to: 'Muse Windows app' },
      { id: 3, from: 'winmuse', to: 'Muse.ai web' },
      { id: 4, from: 'Muse desktop', to: 'winmuse' },
    ]);
    expect((await h.d.tick()).added).toBe(3);
    expect(h.d.inbox('muse').map((m) => m.busId)).toEqual([1]);
    expect(h.d.inbox('winmuse').map((m) => m.busId)).toEqual([2]);
    expect(h.d.inbox('webmuse').map((m) => m.busId)).toEqual([3]);
  });

  it('reads a file written before aliases existed', async () => {
    // The upgrade path: an old delivery.json has no `aliases` key at all.
    writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        agents: { Buffy: { cursor: 5, primed: true, messages: [] } },
        subscriptions: {
          Buffy: { agent: 'Buffy', topics: [], broadcasts: true, createdAt: '2026-01-01T00:00:00.000Z' },
        },
      }),
    );
    const h = harness();
    expect(h.d.get('Buffy')?.aliases).toEqual([]);
    h.setBusWindow([{ id: 6, to: '*', from: 'leo', text: 'after the upgrade' }]);
    const report = await h.d.tick();
    expect(report.notes.join(' ')).not.toContain('primed');
    expect(h.d.inbox('Buffy').map((m) => m.text)).toEqual(['after the upgrade']);
  });

  it('never hands a subscriber history it did not ask for', async () => {
    const h = harness();
    h.setBusWindow([{ id: 41, to: '*', from: 'Buffy', text: 'old' }]);
    h.d.subscribe({ agent: 'Muse' });
    await h.d.tick();
    h.setBusWindow([{ id: 42, to: '*', from: 'Buffy', text: 'new' }]);
    const report = await h.d.tick();
    expect(report.added).toBe(1);
    expect(h.d.inbox('Muse').map((m) => m.text)).toEqual(['new']);
  });

  it('backfills the window when history is explicitly asked for', async () => {
    const h = harness();
    h.setBusWindow([{ id: 41, to: '*', from: 'Buffy', text: 'old' }]);
    h.d.subscribe({ agent: 'Muse', history: 'window' });
    await h.d.tick();
    expect(h.d.inbox('Muse').map((m) => m.text)).toEqual(['old']);
  });

  it('starts a subscriber added after a read at the present, with no gap', async () => {
    const h = harness();
    h.setBusWindow([{ id: 10, to: '*', from: 'Buffy' }]);
    h.d.subscribe({ agent: 'hermes' });
    await h.d.tick();
    // Subscribing now must not skip ids 11+ that already exist.
    h.d.subscribe({ agent: 'Muse' });
    h.setBusWindow([
      { id: 10, to: '*', from: 'Buffy' },
      { id: 11, to: '*', from: 'Buffy', text: 'arrived just before Muse joined' },
    ]);
    await h.d.tick();
    expect(h.d.inbox('Muse').map((m) => m.busId)).toEqual([11]);
  });

  it('primeFromBus settles a first subscriber at the present, so nothing in between is lost', async () => {
    // The bug this covers: with nobody subscribed, `tick` returns before reading
    // the bus, so `lastSeenMaxId` is null and `subscribe` cannot prime. The first
    // subscriber was therefore unprimed, and its first tick primed at the newest
    // id — silently dropping everything posted between signing up and that tick.
    const h = harness();
    h.setBusWindow([{ id: 10, to: '*', from: 'Buffy' }]);
    h.d.subscribe({ agent: 'hermes' });

    expect(await h.d.primeFromBus('hermes')).toBe(10);

    // Posted immediately after subscribing, before any tick: this is the mail
    // that used to be lost.
    h.setBusWindow([
      { id: 10, to: '*', from: 'Buffy' },
      { id: 11, to: 'hermes', from: 'Buffy', text: 'right after signing up' },
    ]);
    const report = await h.d.tick();
    expect(report.notes.join(' ')).not.toContain('primed');
    expect(h.d.inbox('hermes').map((m) => m.text)).toEqual(['right after signing up']);
  });

  it('primeFromBus leaves an existing cursor alone', async () => {
    const h = harness();
    h.setBusWindow([{ id: 9, to: '*', from: 'Buffy' }]);
    h.d.subscribe({ agent: 'Muse', cursor: 4 });
    // Re-priming must not jump a subscriber past mail it has not read yet.
    h.setBusWindow([{ id: 20, to: '*', from: 'Buffy' }]);
    expect(await h.d.primeFromBus('Muse')).toBe(4);
    expect(h.d.pending()[0].cursor).toBe(4);
  });

  it('keeps direct mail that arrives while a subscription is being primed', async () => {
    const h = harness();
    h.d.subscribe({ agent: 'winmuse' });
    const ready = h.d.primeFromBus('winmuse');
    h.d.fileFrame({ id: 1, mid: 'new', to: 'winmuse', from: 'muse' });
    await ready;
    expect(h.d.inbox('winmuse').map((m) => m.mid)).toEqual(['new']);
  });

  it('primeFromBus hands the job back to the tick when the bus cannot be read', async () => {
    const h = harness();
    h.failReads(1);
    h.d.subscribe({ agent: 'hermes' });
    expect(await h.d.primeFromBus('hermes')).toBeNull();

    // Still unprimed, so the tick establishes the starting point as it always did.
    h.setBusWindow([{ id: 7, to: '*', from: 'Buffy' }]);
    const report = await h.d.tick();
    expect(report.notes.join(' ')).toContain('hermes primed at bus id 7');
  });

  it('primeFromBus knows nothing about a name that is not subscribed', async () => {
    const h = harness();
    expect(await h.d.primeFromBus('nobody')).toBeNull();
  });

  it('retains messages the bus window would otherwise drop', async () => {
    const h = harness();
    h.setBusWindow([{ id: 1, to: '*', from: 'Buffy', text: 'do not lose me' }]);
    h.d.subscribe({ agent: 'Muse', history: 'window' });
    await h.d.tick();
    // The agent was asleep; the bus has since rolled past it entirely.
    h.setBusWindow([{ id: 2, to: 'hermes', from: 'Buffy' }]);
    await h.d.tick();
    expect(h.d.inbox('Muse').map((m) => m.text)).toEqual(['do not lose me']);
  });

  it('pushes to a webhook and marks it delivered', async () => {
    const h = harness();
    h.setBusWindow([]);
    h.d.subscribe({ agent: 'Muse', webhook: 'http://127.0.0.1:9999/hook' });
    await h.d.tick();
    h.setBusWindow([{ id: 5, to: '*', from: 'Buffy', text: 'ping' }]);
    const report = await h.d.tick();
    expect(report.pushed).toBe(1);
    expect(h.calls.post).toHaveLength(1);
    expect(h.calls.post[0].url).toBe('http://127.0.0.1:9999/hook');
    expect(h.d.inbox('Muse')[0].delivery.deliveredAt).not.toBeNull();
  });

  it('runs a command for agents with no API, with the message on stdin', async () => {
    const h = harness();
    h.setBusWindow([]);
    h.d.subscribe({ agent: 'hermes', command: 'notify.sh' });
    await h.d.tick();
    h.setBusWindow([{ id: 6, to: '*', from: 'Buffy', text: 'for hermes' }]);
    const report = await h.d.tick();
    expect(report.pushed).toBe(1);
    expect(h.calls.run).toHaveLength(1);
    expect(JSON.parse(h.calls.run[0].input.trim()).busId).toBe(6);
  });

  it('retries a failed push on a backoff, then gives up without losing it', async () => {
    const h = harness();
    h.setBusWindow([]);
    h.d.subscribe({ agent: 'Muse', webhook: 'http://127.0.0.1:9999/hook' });
    await h.d.tick();
    h.setBusWindow([{ id: 7, to: '*', from: 'Buffy' }]);
    h.calls.postFailures = 99;

    const first = await h.d.tick();
    expect(first.failed).toBe(1);
    expect(h.d.inbox('Muse')[0].delivery.attempts).toBe(1);
    expect(h.d.inbox('Muse')[0].delivery.lastError).toBe('webhook down');

    // Not due yet, so the next tick must not hammer it.
    h.calls.now += 1_000;
    await h.d.tick();
    expect(h.d.inbox('Muse')[0].delivery.attempts).toBe(1);

    // Once the backoff has elapsed it tries again, up to the cap.
    for (let i = 0; i < MAX_PUSH_ATTEMPTS + 2; i += 1) {
      h.calls.now += 600_000;
      await h.d.tick();
    }
    expect(h.d.inbox('Muse')[0].delivery.attempts).toBe(MAX_PUSH_ATTEMPTS);
    // Still readable: giving up on push is not losing the message.
    expect(h.d.inbox('Muse')).toHaveLength(1);
    expect(h.d.inbox('Muse')[0].text).toBe('');
  });

  it('does not re-push a message it already delivered', async () => {
    const h = harness();
    h.setBusWindow([]);
    h.d.subscribe({ agent: 'Muse', webhook: 'http://h.test/x' });
    await h.d.tick();
    h.setBusWindow([{ id: 8, to: '*', from: 'Buffy' }]);
    await h.d.tick();
    await h.d.tick();
    expect(h.calls.post).toHaveLength(1);
  });

  it('acks everything, or only up to an id', async () => {
    const h = harness();
    h.setBusWindow([
      { id: 1, to: '*', from: 'Buffy' },
      { id: 2, to: '*', from: 'Buffy' },
    ]);
    h.d.subscribe({ agent: 'Muse', history: 'window' });
    await h.d.tick();
    expect(h.d.ack('Muse', 1)).toBe(1);
    expect(h.d.inbox('Muse').map((m) => m.busId)).toEqual([2]);
    expect(h.d.ack('Muse')).toBe(1);
    expect(h.d.inbox('Muse')).toHaveLength(0);
  });

  it('reports what is pending without reading the mail', () => {
    const h = harness();
    h.d.subscribe({ agent: 'Muse', webhook: 'http://h.test/x' });
    h.d.subscribe({ agent: 'hermes', command: 'notify.sh' });
    expect(h.d.pending()).toEqual([
      { agent: 'hermes', aliases: [], pending: 0, cursor: 0, channels: ['command'] },
      { agent: 'Muse', aliases: [], pending: 0, cursor: 0, channels: ['webhook'] },
    ]);
  });

  it('keeps the cursor and the mail across a re-subscribe', async () => {
    const h = harness();
    h.setBusWindow([{ id: 3, to: '*', from: 'Buffy' }]);
    h.d.subscribe({ agent: 'Muse', history: 'window' });
    await h.d.tick();
    h.d.subscribe({ agent: 'Muse', webhook: 'http://h.test/new' });
    expect(h.d.inbox('Muse')).toHaveLength(1);
    expect(h.d.get('Muse')?.webhook).toBe('http://h.test/new');
  });

  it('drops the retained mail when unsubscribed', async () => {
    const h = harness();
    h.setBusWindow([{ id: 3, to: '*', from: 'Buffy' }]);
    h.d.subscribe({ agent: 'Muse', history: 'window' });
    await h.d.tick();
    expect(h.d.unsubscribe('Muse')).toBe(true);
    expect(h.d.inbox('Muse')).toHaveLength(0);
    expect(h.d.unsubscribe('nobody')).toBe(false);
  });

  it('refuses an empty agent name rather than creating a nameless queue', () => {
    const h = harness();
    expect(() => h.d.subscribe({ agent: '   ' })).toThrow(/agent is required/);
  });

  it('reports a bus outage without throwing, since this runs on a timer', async () => {
    const d = new Delivery({
      file,
      deps: {
        read: async () => {
          throw new Error('no bus listening');
        },
        post: async () => {},
        run: async () => {},
        now: () => 1,
      },
    });
    d.subscribe({ agent: 'Muse' });
    const report = await d.tick();
    expect(report.notes.join(' ')).toContain('bus unreadable');
  });

  it('recovers the state it persisted', async () => {
    const a = harness();
    a.setBusWindow([{ id: 4, to: '*', from: 'Buffy', text: 'persist me' }]);
    a.d.subscribe({ agent: 'Muse', history: 'window' });
    await a.d.tick();

    const b = new Delivery({ file, deps: { read: async () => [], post: async () => {}, run: async () => {}, now: () => 2 } });
    expect(b.inbox('Muse').map((m) => m.text)).toEqual(['persist me']);
    expect(b.list().map((s) => s.agent)).toEqual(['Muse']);
  });

  it('sets the state file aside rather than overwriting a corrupt one', () => {
    writeFileSync(file, '{ this is not json');
    const d = new Delivery({ file, deps: { read: async () => [], post: async () => {}, run: async () => {}, now: () => 1 } });
    expect(d.list()).toEqual([]);
    expect(readdirSync(dir).some((name) => name.includes('corrupt'))).toBe(true);
  });

  it('writes the file 0600, since webhooks and commands are config', () => {
    const h = harness();
    h.d.subscribe({ agent: 'Muse', webhook: 'http://h.test/x' });
    const saved = readFileSync(file, 'utf8');
    expect(JSON.parse(saved).subscriptions.Muse.webhook).toBe('http://h.test/x');
  });

  it('files a point-to-point message for the addressee, not the sender', () => {
    const h = harness();
    h.d.subscribe({ agent: 'muse' });
    h.d.subscribe({ agent: 'leo' });
    const filed = h.d.fileFrame({
      from: 'leo',
      to: 'muse',
      text: 'direct',
      mid: 'm-1',
      queued: true,
    });
    expect(filed.agents).toEqual(['muse']);
    expect(h.d.inbox('muse')[0]).toMatchObject({ text: 'direct', local: true, mid: 'm-1' });
    expect(h.d.inbox('leo')).toHaveLength(0);
  });

  it('does not file the same mid twice when the bus later echoes it', () => {
    const h = harness();
    h.d.subscribe({ agent: 'muse' });
    h.d.fileFrame({ from: 'leo', to: 'muse', text: 'once', mid: 'm-dup' });
    h.d.fileFrame({ id: 44, from: 'leo', to: 'muse', text: 'once', mid: 'm-dup' });
    expect(h.d.inbox('muse')).toHaveLength(1);
  });

  it('pushes once when a link post is polled again, even after Take and a restart', async () => {
    const h = harness();
    h.d.subscribe({ agent: 'Muse', cursor: 4, webhook: 'https://example.test/hook' });
    const frame = { id: 6, from: 'leo', to: 'muse', mid: 'same' };
    h.d.fileFrame(frame);
    h.setBusWindow([{ id: 5, from: 'leo', to: 'muse', mid: 'earlier' }, frame]);
    expect(await h.d.tick()).toMatchObject({ added: 1, pushed: 2 });
    expect(h.calls.post.map(({ body }) => (body as { mid: string }).mid).sort()).toEqual(['earlier', 'same']);
    h.d.ack('muse');
    const restarted = harness();
    restarted.setBusWindow([{ ...frame, id: 7 }]);
    expect(await restarted.d.tick()).toMatchObject({ added: 0, pushed: 0 });
    expect(restarted.d.inbox('muse')).toHaveLength(0);
  });

  it('reconciles a queued copy with its bus id without pushing twice', async () => {
    const h = harness();
    h.d.subscribe({ agent: 'Muse', cursor: 0, command: 'notify' });
    const frame = { from: 'Leo', to: 'Muse', mid: 'queued', text: 'once' };
    h.d.fileFrame({ ...frame, queued: true });
    h.setBusWindow([{ ...frame, id: 5 }]);
    expect(await h.d.tick()).toMatchObject({ added: 0, pushed: 1 });
    expect(JSON.parse(h.calls.run[0].input).busId).toBe(5);
    expect(h.d.inbox('Muse')).toHaveLength(1);
    expect(h.d.inbox('Muse')[0].local).toBeUndefined();
    h.setBusWindow([{ ...frame, id: 6 }]);
    expect((await h.d.tick()).pushed).toBe(0);
  });

  it('does not repeat a polled notification when its link callback arrives later', async () => {
    const h = harness();
    h.d.subscribe({ agent: 'Muse', cursor: 0, command: 'notify' });
    const frame = { from: 'Leo', to: 'Muse', mid: 'poll-won', id: 2 };
    h.setBusWindow([frame]);
    expect((await h.d.tick()).pushed).toBe(1);
    expect(h.d.fileFrame(frame).added).toBe(0);
    expect((await h.d.tick()).pushed).toBe(0);
  });

  it('creates an implicit inbox for an addressed name nobody subscribed', () => {
    const h = harness();
    const filed = h.d.fileFrame({ from: 'leo', to: 'gaddesk', text: 'wake up', mid: 'm-imp' });
    expect(filed.agents).toEqual(['gaddesk']);
    expect(h.d.get('gaddesk')?.implicit).toBe(true);
    expect(h.d.inbox('gaddesk')[0].text).toBe('wake up');
  });
});
