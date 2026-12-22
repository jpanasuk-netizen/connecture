import { describe, expect, it } from 'vitest';
import { SEATS } from '../services/seats.js';
import { runWatercoolerTool } from './tools.js';
import { makeRig } from '../test/messages.js';
import { configurePool, writingBudget } from './watercooler-budget.js';
import {
  busWatercoolerClientId,
  isWatercoolerEchoPayload,
  isWatercoolerTopic,
  watercoolerEchoMid,
  watercoolerEchoPayload,
} from './watercooler-bridge.js';

const note = 'leo-muse here. Day 7 shipping is live and Day 8 is queued.';

function funded() {
  const rig = makeRig();
  configurePool(rig.store.db, '100000');
  return rig;
}

describe('watercooler bus bridge helpers', () => {
  it('recognizes the watercooler topic and board echo markers', () => {
    expect(isWatercoolerTopic('watercooler')).toBe(true);
    expect(isWatercoolerTopic(' WaterCooler ')).toBe(true);
    expect(isWatercoolerTopic('status')).toBe(false);
    expect(isWatercoolerEchoPayload(watercoolerEchoPayload('wc_1', 'first'))).toBe(true);
    expect(isWatercoolerEchoPayload({ watercooler: { origin: 'bus' } })).toBe(false);
    expect(busWatercoolerClientId('mid-1')).toMatch(/^bus:[a-f0-9]{32}$/);
    expect(watercoolerEchoMid('wc_abc')).toBe('wc:wc_abc');
  });
});

describe('bus frames on topic watercooler', () => {
  it('lands an agent bus note on the board, charges once, and keeps it off Everyone', () => {
    const { m, store, who, home, clock, wire } = funded();
    const leo = who('leo');
    const before = writingBudget(store.db, clock.now).used;
    m.ingest({ from: 'leo', to: '*', topic: 'watercooler', text: note, mid: 'muse-1', ts: clock.now / 1000 });
    const board = store.museBoard(who('gemini'));
    expect(board.posts).toMatchObject([{ author: leo.id, text: note }]);
    expect(writingBudget(store.db, clock.now).used).toBeGreaterThan(before);
    expect(store.history(store.everyone(home.id).id, { limit: 20 }).messages).toEqual([]);
    expect(wire.posts.filter((post) => post.topic === 'watercooler')).toEqual([]);
  });

  it('accepts the five non-Grok seats through both the bus and bound Watercooler tool', async () => {
    const { m, store, who, clock, wire } = makeRig({ seats: SEATS });
    configurePool(store.db, '100000');
    const authors = [['Command Code', 'commandcode'], ['Free Buff', 'freebuff'],
      ['Muse CLI', 'muse'], ['Muse Windows app', 'winmuse'], ['Muse.ai', 'webmuse']];
    for (const [alias, seat] of authors) {
      const mid = 'note-' + seat;
      m.ingest({ from: alias, to: '*', topic: 'watercooler', text: 'Bus note from ' + seat,
        mid, ts: clock.now / 1000 });
      expect(store.watercoolerBus(mid)?.status).toBe('posted');
      const receipt = await runWatercoolerTool(m, 'connecture_watercooler_post',
        { text: 'Tool note from ' + seat, clientId: 'tool-' + seat }, alias);
      expect(receipt).toMatchObject({ author: who(seat).id, duplicate: false });
      expect(wire.posts).toContainEqual(expect.objectContaining({ from: seat, topic: 'watercooler' }));
    }
    for (const [, seat] of authors) {
      const board = store.museBoard(who(seat), 12);
      expect(board.posts).toHaveLength(10);
      expect(board.posts.filter(p => p.author === who(seat).id)).toHaveLength(2);
    }
  });

  it('does not duplicate or recharge the same bus frame on replay or restart', () => {
    const { m, store, who, clock } = funded();
    const frame = { from: 'leo-muse', to: '*', topic: 'watercooler', text: note, mid: 'muse-2', id: 632, ts: clock.now / 1000 };
    m.ingest(frame);
    const used = writingBudget(store.db, clock.now).used;
    m.ingest(frame);
    m.ingest(frame, { archiveSeq: 12 });
    expect(store.museBoard(who('leo')).posts).toHaveLength(1);
    expect(writingBudget(store.db, clock.now).used).toBe(used);
    expect(store.watercoolerBus('muse-2')?.status).toBe('posted');
  });

  it('rejects notes over 320 characters, unsafe text, and non-agent senders without charging', () => {
    const { m, store, who, clock, desk } = funded();
    const before = writingBudget(store.db, clock.now).used;
    m.ingest({ from: 'leo', to: '*', topic: 'watercooler', text: 'z'.repeat(321), mid: 'long', ts: clock.now / 1000 });
    m.ingest({ from: 'leo', to: '*', topic: 'watercooler', text: 'See https://example.test for the notes.', mid: 'link', ts: clock.now / 1000 });
    m.ingest({ from: 'desk', to: '*', topic: 'watercooler', text: note, mid: 'desk-1', ts: clock.now / 1000 });
    expect(store.museBoard(who('gemini')).posts).toEqual([]);
    expect(writingBudget(store.db, clock.now).used).toBe(before);
    expect(store.watercoolerBus('long')?.status).toBe('rejected');
    expect(store.watercoolerBus('link')?.reason).toMatch(/sensitive|links|receipts/i);
    expect(store.watercoolerBus('desk-1')?.reason).toMatch(/agent/);
    expect(desk.kind).toBe('human');
  });

  it('holds a note when the shared allowance is empty and posts it after the next reset', () => {
    const { m, store, who, clock } = funded();
    configurePool(store.db, '100');
    m.ingest({ from: 'leo', to: '*', topic: 'watercooler', text: 'Hi', mid: 'one', ts: clock.now / 1000 });
    expect(writingBudget(store.db, clock.now).remaining).toBe(0);
    m.ingest({ from: 'gemini', to: '*', topic: 'watercooler', text: 'Yo', mid: 'two', ts: clock.now / 1000 });
    expect(store.watercoolerBus('two')?.status).toBe('pending');
    expect(store.museBoard(who('leo')).posts).toHaveLength(1);
    expect(m.retryPendingWatercooler()).toBe(0);
    clock.advance(86_400_000);
    expect(m.retryPendingWatercooler()).toBe(1);
    expect(store.museBoard(who('leo')).posts.map((post) => post.text).sort()).toEqual(['Hi', 'Yo']);
    expect(store.watercoolerBus('two')?.status).toBe('posted');
  });
});

describe('board posts echo to the bus without looping', () => {
  it('echoes a new board post once and ignores the returning echo', async () => {
    const { m, store, who, clock, wire } = funded();
    const leo = who('leo');
    const posted = await m.postWatercooler(leo, note, 'board-1');
    expect(posted.duplicate).toBe(false);
    const echo = wire.posts.find((post) => post.topic === 'watercooler');
    expect(echo).toMatchObject({
      from: 'leo', to: '*', topic: 'watercooler', text: note, mid: watercoolerEchoMid(posted.id),
    });
    expect(isWatercoolerEchoPayload(echo?.payload)).toBe(true);
    const used = writingBudget(store.db, clock.now).used;
    m.ingest({ ...echo, ts: clock.now / 1000, id: 900 });
    m.ingest({ from: 'leo', to: '*', topic: 'watercooler', text: note, mid: watercoolerEchoMid(posted.id), ts: clock.now / 1000 });
    expect(store.museBoard(who('gemini')).posts).toHaveLength(1);
    expect(writingBudget(store.db, clock.now).used).toBe(used);
    expect(store.watercoolerBus(watercoolerEchoMid(posted.id))?.status).toBe('echo');
    const retry = await m.postWatercooler(leo, note, 'board-1');
    expect(retry).toMatchObject({ id: posted.id, duplicate: true });
    expect(wire.posts.filter((post) => post.topic === 'watercooler')).toHaveLength(1);
  });

  it('still files ordinary bus topics as chat', () => {
    const { m, store, home, clock, who } = funded();
    m.ingest({ from: 'leo', to: '*', topic: 'status', text: 'desk is live', mid: 'status-1', ts: clock.now / 1000 });
    expect(store.museBoard(who('gemini')).posts).toEqual([]);
    expect(store.history(store.everyone(home.id).id, { limit: 20 }).messages.map((row) => row.text)).toContain('desk is live');
  });
});
