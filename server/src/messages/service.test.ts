import { describe, expect, it } from 'vitest';
import { makeRig, transcript, type Rig } from '../test/messages.js';
import { AWARE_COOLDOWN_MS, PITCH_COOLDOWN_MS } from './service.js';
import type { ConversationDetail, MemberRow } from './types.js';

/**
 * The behaviour of the floor: who is asked, who answers, who pitches in, what
 * each chat is told about the others — and, above everything, what never
 * crosses from one tenant to another.
 */

function direct(rig: Rig, handle: string): ConversationDetail {
  return rig.m.start(rig.desk, { members: [handle] });
}

/** A second tenant, with its owner and one agent. */
function acme(rig: Rig): { owner: MemberRow; atlas: MemberRow; tenantId: string } {
  const tenant = rig.m.createTenant({ name: 'Acme Data', ownerName: 'Jane' });
  const owner = rig.store.ownerOf(tenant.id);
  rig.m.addMember(owner, { handle: 'atlas', name: 'Atlas', capabilities: ['pricing'] });
  return { owner, atlas: rig.store.member('acme-data/atlas') as MemberRow, tenantId: tenant.id };
}

describe('a line to one seat', () => {
  it('is stored, mirrored to the bus as the desk, and answered by that seat', async () => {
    const rig = makeRig();
    const chat = direct(rig, 'leo');
    const sent = await rig.m.send(rig.desk, chat.id, { text: 'what is the plan for launch?' });
    await rig.m.idle();

    expect(sent.queued).toBe(false);
    expect(sent.message.status).toBe('delivered');
    expect(rig.wire.posts[0]).toMatchObject({ from: 'desk', to: 'leo', topic: 'talk', text: 'what is the plan for launch?', thread: chat.id });
    expect(rig.lanes.asks.map((ask) => ask.seat)).toEqual(['leo']);
    expect(rig.lanes.asks[0]?.trace?.conversationId).toBe(chat.id);
    expect(transcript(rig, chat.id)).toEqual(['Desk [text]: what is the plan for launch?', 'Leo-Bot [text]: Leo-Bot here.']);
  });

  it('puts the answer on the bus addressed to the desk, quoting the bus id it answers', async () => {
    const rig = makeRig();
    const chat = direct(rig, 'leo');
    await rig.m.send(rig.desk, chat.id, { text: 'ping' });
    await rig.m.idle();

    const [question, answer] = rig.wire.posts;
    expect(answer).toMatchObject({ from: 'leo', to: 'desk', thread: chat.id, replyTo: 101 });
    expect(question.mid).not.toBe(answer.mid);
  });

  it('marks the line queued when the wire is down, and still answers', async () => {
    const rig = makeRig();
    rig.wire.mode = 'down';
    const chat = direct(rig, 'leo');
    const sent = await rig.m.send(rig.desk, chat.id, { text: 'are you there' });
    await rig.m.idle();

    expect(sent.queued).toBe(true);
    expect(sent.message.status).toBe('queued');
    expect(transcript(rig, chat.id)).toHaveLength(2);
  });

  it('settles a queued line to delivered when the outbox drains', async () => {
    const rig = makeRig();
    rig.wire.mode = 'down';
    const chat = direct(rig, 'leo');
    rig.lanes.replies.set('leo', null);
    const sent = await rig.m.send(rig.desk, chat.id, { text: 'hold this' });
    await rig.m.idle();

    rig.m.settle(rig.wire.posts[0].mid, 555);
    const row = rig.store.message(sent.message.id);
    expect(row?.status).toBe('delivered');
    expect(rig.events.some((e) => e.event.type === 'message-updated')).toBe(true);
  });

  it('shows the seat thinking while its lane runs, and stops when it answers', async () => {
    const rig = makeRig();
    const chat = direct(rig, 'gemini');
    await rig.m.send(rig.desk, chat.id, { text: 'hello' });
    await rig.m.idle();

    const typing = rig.events.filter((e) => e.event.type === 'typing').map((e) => (e.event as { state: string }).state);
    expect(typing).toEqual(['thinking', 'stopped']);
    expect(rig.m.memberView(rig.who('gemini')).activity?.summary).toBe('Answered Desk in Desk ↔ Gemini');
  });

  it('says nothing when the lane has nothing to say', async () => {
    const rig = makeRig();
    rig.lanes.replies.set('leo', null);
    const chat = direct(rig, 'leo');
    await rig.m.send(rig.desk, chat.id, { text: 'hello' });
    await rig.m.idle();
    expect(transcript(rig, chat.id)).toEqual(['Desk [text]: hello']);
  });

  it('rejects an empty line and a reply that points into another chat', async () => {
    const rig = makeRig();
    const a = direct(rig, 'leo');
    const b = direct(rig, 'gemini');
    const inB = await rig.m.send(rig.desk, b.id, { text: 'over here' });
    await expect(rig.m.send(rig.desk, a.id, { text: '   ' })).rejects.toThrow(/nothing to send/);
    await expect(rig.m.send(rig.desk, a.id, { text: 'hm', replyTo: inB.message.id })).rejects.toThrow(/another chat/);
  });
});

describe('the brief an agent is handed', () => {
  it('is just the line in a fresh direct chat', async () => {
    const rig = makeRig();
    const chat = direct(rig, 'leo');
    await rig.m.send(rig.desk, chat.id, { text: 'hello leo' });
    await rig.m.idle();
    expect(rig.lanes.asks[0].prompt).toBe('hello leo');
  });

  it('carries the lines before it and what a related chat is doing', async () => {
    const rig = makeRig();
    const money = direct(rig, 'moneybot');
    await rig.m.send(rig.desk, money.id, { text: 'the pricing page needs a cheaper annual tier' });
    await rig.m.idle();
    const leo = direct(rig, 'leo');
    await rig.m.send(rig.desk, leo.id, { text: 'draft the pricing page copy for the annual tier' });
    await rig.m.idle();

    const prompt = rig.lanes.asks[1].prompt;
    expect(prompt).toContain('you are Leo-Bot in a direct chat with Desk');
    expect(prompt).toContain('Also in motion — “Desk ↔ MoneyBot”');
    expect(prompt).toContain('cheaper annual tier');
    expect(prompt.endsWith('draft the pricing page copy for the annual tier')).toBe(true);
    // The line itself stays as written for lanes that type it into someone's own app.
    expect(rig.lanes.asks[1].line).toBe('draft the pricing page copy for the annual tier');
  });
});

describe('a group', () => {
  it('asks nobody when nobody is named and the line is not about anyone', async () => {
    const rig = makeRig();
    const group = rig.m.start(rig.desk, { members: ['leo', 'gemini'], title: 'Launch' });
    await rig.m.send(rig.desk, group.id, { text: 'morning all' });
    await rig.m.idle();
    expect(rig.lanes.asks).toEqual([]);
    expect(rig.wire.posts).toEqual([]);
  });

  it('asks the member who is mentioned, and only them', async () => {
    const rig = makeRig();
    const group = rig.m.start(rig.desk, { members: ['leo', 'gemini'], title: 'Launch' });
    await rig.m.send(rig.desk, group.id, { text: '@gemini can you check the numbers' });
    await rig.m.idle();
    expect(rig.lanes.asks.map((ask) => ask.seat)).toEqual(['gemini']);
    expect(rig.wire.posts[0]).toMatchObject({ from: 'desk', to: 'gemini', thread: group.id });
    expect(transcript(rig, group.id).at(-1)).toBe('Gemini [text]: Gemini here.');
  });

  it('understands "tell Gemini…" the way the desk always has', async () => {
    const rig = makeRig();
    const group = rig.m.start(rig.desk, { members: ['leo', 'gemini'], title: 'Launch' });
    const sent = await rig.m.send(rig.desk, group.id, { text: 'tell Gemini the launch moved to Friday' });
    await rig.m.idle();
    expect(sent.message.mentions).toEqual(['house/gemini']);
    expect(rig.lanes.asks.map((ask) => ask.seat)).toEqual(['gemini']);
  });

  it('asks the one participant a question is plainly about', async () => {
    const rig = makeRig();
    const group = rig.m.start(rig.desk, { members: ['leo', 'moneybot'], title: 'Launch' });
    await rig.m.send(rig.desk, group.id, { text: 'how much money did we spend?' });
    await rig.m.idle();
    expect(rig.lanes.asks.map((ask) => ask.seat)).toEqual(['moneybot']);
  });

  it('leaves everyone alone when pitching in is switched off', async () => {
    const rig = makeRig();
    const group = rig.m.start(rig.desk, { members: ['leo', 'moneybot'], title: 'Launch' });
    rig.m.patch(rig.desk, group.id, { autopitch: false });
    await rig.m.send(rig.desk, group.id, { text: 'how much money did we spend?' });
    await rig.m.idle();
    expect(rig.lanes.asks).toEqual([]);
  });

  it('brings in someone who is not in the chat when they are mentioned, as a pitch', async () => {
    const rig = makeRig();
    const group = rig.m.start(rig.desk, { members: ['leo', 'gemini'], title: 'Launch' });
    await rig.m.send(rig.desk, group.id, { text: '@hermes can you build it' });
    await rig.m.idle();
    expect(transcript(rig, group.id).at(-1)).toBe('Hermes [pitch]: Hermes here.');
    expect(rig.store.isParticipant(group.id, 'house/hermes-bot')).toBe(false);
  });

  it('never composes a reply to a line an agent wrote', async () => {
    const rig = makeRig();
    const group = rig.m.start(rig.desk, { members: ['leo', 'gemini'], title: 'Launch' });
    await rig.m.send(rig.who('leo'), group.id, { text: '@gemini what do you think' });
    await rig.m.idle();
    expect(rig.lanes.asks).toEqual([]);
    // The line still reaches Gemini on the bus, from Leo: its own hook answers, not this hub.
    expect(rig.wire.posts[0]).toMatchObject({ from: 'leo', to: 'gemini' });
  });
});

describe('an agent that connects with its own token', () => {
  it('is never answered for: the line waits, unread, for the agent itself', async () => {
    const rig = makeRig({ machine: { remote: () => ['leo'] } });
    const chat = direct(rig, 'leo');
    await rig.m.send(rig.desk, chat.id, { text: 'are you connected?' });
    await rig.m.idle();

    expect(rig.lanes.asks).toEqual([]);
    expect(transcript(rig, chat.id)).toEqual(['Desk [text]: are you connected?']);
    // It still goes out on the bus, and it is waiting when the agent looks.
    expect(rig.wire.posts[0]).toMatchObject({ from: 'desk', to: 'leo' });
    expect(rig.m.summary(rig.who('leo'), rig.store.conversation(chat.id)!).unread).toBe(1);
    expect(rig.m.memberView(rig.who('leo')).lane).toMatch(/its own token/);
  });

  it('is not offered as someone who can be made to pitch in', async () => {
    const rig = makeRig({ machine: { remote: () => ['moneybot'] } });
    rig.lanes.replies.set('leo', null);
    const chat = direct(rig, 'leo');
    const sent = await rig.m.send(rig.desk, chat.id, { text: 'someone should look at the money side of this' });
    await rig.m.idle();
    expect(rig.m.detail(rig.desk, chat.id).offers.map((offer) => offer.member)).not.toContain('house/moneybot');
    await expect(rig.m.pitch(rig.desk, chat.id, { member: 'house/moneybot', messageId: sent.message.id })).rejects.toThrow(/its own connection/);
  });
});

describe('the Everyone channel', () => {
  it('is the bus broadcast for the home tenant', async () => {
    const rig = makeRig();
    const everyone = rig.store.everyone(rig.home.id);
    await rig.m.send(rig.desk, everyone.id, { text: 'standup in five' });
    await rig.m.idle();
    expect(rig.wire.posts).toHaveLength(1);
    expect(rig.wire.posts[0]).toMatchObject({ from: 'desk', to: '*' });
    expect(rig.lanes.asks).toEqual([]);
  });
});

describe('services', () => {
  it('answer in their own chat with a card, and never go on the bus', async () => {
    const rig = makeRig({
      machine: { wire: () => ({ state: 'down', queued: 3, oldestQueuedAt: null, lastOkAt: null, lastError: 'ECONNREFUSED' }) },
    });
    const chat = direct(rig, 'wire');
    await rig.m.send(rig.desk, chat.id, { text: 'status?' });
    await rig.m.idle();

    const last = rig.m.history(rig.desk, chat.id).messages.at(-1);
    expect(last?.kind).toBe('card');
    expect(last?.card?.tone).toBe('bad');
    expect(last?.text).toContain('3 messages queued');
    expect(rig.wire.posts).toEqual([]);
  });

  it('pitch in unasked when a question is plainly their subject', async () => {
    const rig = makeRig();
    const chat = direct(rig, 'leo');
    await rig.m.send(rig.desk, chat.id, { text: 'why is my message still queued on the bus?' });
    await rig.m.idle();
    const lines = transcript(rig, chat.id);
    expect(lines.some((line) => line.startsWith('Wire [pitch]:'))).toBe(true);
  });

  it('wait out a cooldown before pitching into the same chat again', async () => {
    const rig = makeRig();
    const chat = direct(rig, 'leo');
    const pitches = (): number => transcript(rig, chat.id).filter((line) => line.startsWith('Wire [pitch]')).length;
    await rig.m.send(rig.desk, chat.id, { text: 'is the bus queue stuck?' });
    await rig.m.idle();
    await rig.m.send(rig.desk, chat.id, { text: 'is the bus queue still stuck?' });
    await rig.m.idle();
    expect(pitches()).toBe(1);
    rig.clock.advance(PITCH_COOLDOWN_MS + 1);
    await rig.m.send(rig.desk, chat.id, { text: 'and now, is the bus queue stuck?' });
    await rig.m.idle();
    expect(pitches()).toBe(2);
  });

  it('can be summoned into any chat with a mention', async () => {
    const rig = makeRig({
      machine: {
        vaultRoot: () => '/vault',
        vault: (query) => ({
          root: '/vault',
          matches: query === 'pricing' ? [{ path: 'plans/pricing.md', line: 4, text: 'Annual tier is 20% off.' }] : [],
        }),
      },
    });
    const chat = direct(rig, 'leo');
    await rig.m.send(rig.desk, chat.id, { text: '@vault pricing' });
    await rig.m.idle();
    const pitch = rig.m.history(rig.desk, chat.id).messages.find((message) => message.sender === 'house/vault');
    expect(pitch?.kind).toBe('pitch');
    expect(pitch?.card?.items?.[0]).toEqual({ title: 'plans/pricing', detail: 'Annual tier is 20% off.' });
  });

  it('do not pitch into someone’s own chat with another service', async () => {
    const rig = makeRig({
      machine: { vaultRoot: () => '/vault', vault: () => ({ root: '/vault', matches: [{ path: 'bus.md', line: 1, text: 'the bus' }] }) },
    });
    const chat = direct(rig, 'wire');
    await rig.m.send(rig.desk, chat.id, { text: 'is the bus up?' });
    await rig.m.idle();
    expect(transcript(rig, chat.id).filter((line) => line.includes('[pitch]'))).toEqual([]);
  });

  it('answer an agent that asks, without that starting a loop', async () => {
    const rig = makeRig();
    const group = rig.m.start(rig.desk, { members: ['leo', 'gemini'], title: 'Launch' });
    await rig.m.send(rig.who('leo'), group.id, { text: '@wire are we connected' });
    await rig.m.idle();
    const lines = transcript(rig, group.id);
    expect(lines.filter((line) => line.startsWith('Wire [pitch]'))).toHaveLength(1);
    expect(rig.lanes.asks).toEqual([]);
  });
});

describe('knowing what the other chats are doing', () => {
  it('tells two chats on the same subject about each other, once', async () => {
    const rig = makeRig();
    const money = direct(rig, 'moneybot');
    const leo = direct(rig, 'leo');
    // With pitching in switched off the concierge stays out of it, which leaves
    // the plain notice — the thing under test — as the only word between chats.
    rig.m.patch(rig.desk, leo.id, { autopitch: false });
    await rig.m.send(rig.desk, money.id, { text: 'the pricing page needs a cheaper annual tier' });
    await rig.m.idle();
    await rig.m.send(rig.desk, leo.id, { text: 'draft the pricing page copy for the annual tier' });
    await rig.m.idle();

    const inLeo = rig.m.history(rig.desk, leo.id).messages.filter((message) => message.kind === 'aware');
    const inMoney = rig.m.history(rig.desk, money.id).messages.filter((message) => message.kind === 'aware');
    expect(inLeo).toHaveLength(1);
    expect(inLeo[0].related?.[0]).toMatchObject({ conversationId: money.id, title: 'Desk ↔ MoneyBot' });
    expect(inLeo[0].related?.[0].topics).toEqual(expect.arrayContaining(['pricing', 'annual']));
    expect(inMoney).toHaveLength(1);
    expect(inMoney[0].related?.[0].conversationId).toBe(leo.id);

    await rig.m.send(rig.desk, leo.id, { text: 'also mention the annual tier on the pricing page header' });
    await rig.m.idle();
    expect(rig.m.history(rig.desk, leo.id).messages.filter((message) => message.kind === 'aware')).toHaveLength(1);

    rig.clock.advance(AWARE_COOLDOWN_MS + 1);
    await rig.m.send(rig.desk, leo.id, { text: 'one more pass on the annual tier pricing page' });
    await rig.m.idle();
    expect(rig.m.history(rig.desk, leo.id).messages.filter((message) => message.kind === 'aware')).toHaveLength(2);
  });

  it('does not let a notice reorder the list or count as unread', async () => {
    const rig = makeRig();
    const money = direct(rig, 'moneybot');
    await rig.m.send(rig.desk, money.id, { text: 'the pricing page needs a cheaper annual tier' });
    await rig.m.idle();
    const before = rig.store.conversation(money.id)?.updatedAt;
    rig.m.read(rig.desk, money.id);
    rig.clock.advance(60_000);
    const leo = direct(rig, 'leo');
    await rig.m.send(rig.desk, leo.id, { text: 'draft the pricing page copy for the annual tier' });
    await rig.m.idle();

    expect(rig.store.conversation(money.id)?.updatedAt).toBe(before);
    expect(rig.m.summary(rig.desk, rig.store.conversation(money.id)!).unread).toBe(0);
  });

  it('has the concierge speak up when a question was already answered elsewhere', async () => {
    const rig = makeRig();
    rig.lanes.replies.set('moneybot', 'The annual tier is priced at 190 a year.');
    const money = direct(rig, 'moneybot');
    await rig.m.send(rig.desk, money.id, { text: 'what is the annual tier pricing?' });
    await rig.m.idle();
    rig.clock.advance(PITCH_COOLDOWN_MS + 1);

    const leo = direct(rig, 'leo');
    await rig.m.send(rig.desk, leo.id, { text: 'remind me of the annual tier pricing' });
    await rig.m.idle();

    const lines = rig.m.history(rig.desk, leo.id).messages;
    const pitch = lines.find((message) => message.kind === 'pitch');
    expect(pitch?.sender).toBe('house/concierge');
    expect(pitch?.card?.title).toBe('Already on the floor');
    expect(pitch?.card?.items?.[0].title).toContain('in Desk ↔ MoneyBot');
    expect(pitch?.card?.items?.[0].detail).toContain('190 a year');
    // The quote already points at the other chat, so a bare notice is not added on top of it…
    expect(lines.filter((message) => message.kind === 'aware')).toEqual([]);
    // …while the other chat, which got no quote, is still told.
    expect(rig.m.history(rig.desk, money.id).messages.filter((message) => message.kind === 'aware')).toHaveLength(1);
  });

  it('offers the members who could pitch in on the latest line', async () => {
    const rig = makeRig();
    rig.lanes.replies.set('leo', null);
    const chat = direct(rig, 'leo');
    await rig.m.send(rig.desk, chat.id, { text: 'someone should look at the money side of this' });
    await rig.m.idle();
    const offers = rig.m.detail(rig.desk, chat.id).offers;
    expect(offers.map((offer) => offer.member)).toContain('house/moneybot');
    expect(offers.find((offer) => offer.member === 'house/moneybot')?.reason).toBe('Knows money');
  });

  it('brings an offered member in on request, with the line sent to them on the bus', async () => {
    const rig = makeRig();
    rig.lanes.replies.set('leo', null);
    const chat = direct(rig, 'leo');
    const sent = await rig.m.send(rig.desk, chat.id, { text: 'someone should look at the money side of this' });
    await rig.m.idle();
    const pitched = await rig.m.pitch(rig.desk, chat.id, { member: 'house/moneybot', messageId: sent.message.id });

    expect(pitched?.kind).toBe('pitch');
    expect(pitched?.sender).toBe('house/moneybot');
    expect(pitched?.pitchFor).toBe(sent.message.id);
    expect(rig.wire.posts.some((post) => post.from === 'desk' && post.to === 'moneybot')).toBe(true);
  });

  it('reads a chat’s topics from what people said, not from a seat’s receipt', async () => {
    const rig = makeRig();
    const receipt = (seat: string): string => `I got that. Nothing is running behind ${seat} yet, so this line is the receipt.`;
    rig.lanes.replies.set('leo', receipt('leo'));
    rig.lanes.replies.set('gemini', receipt('gemini'));
    const leo = direct(rig, 'leo');
    const gemini = direct(rig, 'gemini');
    await rig.m.send(rig.desk, leo.id, { text: 'draft the onboarding email sequence' });
    await rig.m.send(rig.desk, gemini.id, { text: 'summarise the quarterly churn numbers' });
    await rig.m.idle();

    expect(rig.m.detail(rig.desk, leo.id).topics).toEqual(['draft', 'onboarding', 'email', 'sequence']);
    // Two chats that share nothing but a receipt are not on the same subject.
    const all = [...rig.m.history(rig.desk, leo.id).messages, ...rig.m.history(rig.desk, gemini.id).messages];
    expect(all.filter((message) => message.kind === 'aware' || message.kind === 'pitch')).toEqual([]);
    expect(rig.m.detail(rig.desk, leo.id).offers).toEqual([]);
  });

  it('falls back to the agents’ own lines in a chat no person is in', () => {
    const rig = makeRig();
    rig.m.ingest({ id: 1, from: 'leo', to: 'hermes-bot', text: 'the deploy checklist needs a rollback step', ts: rig.clock.now / 1000, mid: 'x1' });
    const chat = rig.m.list(rig.desk).find((conversation) => conversation.title === 'Leo-Bot ↔ Hermes');
    expect(chat?.topics).toEqual(expect.arrayContaining(['deploy', 'checklist', 'rollback']));
  });

  it('quotes the question, not the reply, when the reply was only a receipt', async () => {
    const rig = makeRig();
    rig.lanes.replies.set('moneybot', 'I got that. Nothing is running behind moneybot yet, so this line is the receipt.');
    const money = direct(rig, 'moneybot');
    await rig.m.send(rig.desk, money.id, { text: 'what is the annual tier pricing?' });
    await rig.m.idle();
    rig.clock.advance(PITCH_COOLDOWN_MS + 1);
    const leo = direct(rig, 'leo');
    await rig.m.send(rig.desk, leo.id, { text: 'remind me of the annual tier pricing' });
    await rig.m.idle();
    const pitch = rig.m.history(rig.desk, leo.id).messages.find((message) => message.kind === 'pitch');
    expect(pitch?.card?.items?.[0]).toMatchObject({ detail: 'what is the annual tier pricing?' });
    expect(pitch?.card?.items?.[0].title).toContain('Desk in Desk ↔ MoneyBot');
  });

  it('stops offering help by capability once whoever was asked has answered', async () => {
    const rig = makeRig();
    const group = rig.m.start(rig.desk, { members: ['leo', 'gemini'], title: 'Launch' });
    rig.lanes.replies.set('leo', null);
    await rig.m.send(rig.desk, group.id, { text: '@leo who is tracking the money for this?' });
    await rig.m.idle();
    expect(rig.m.detail(rig.desk, group.id).offers.map((offer) => offer.member)).toContain('house/moneybot');

    rig.lanes.replies.delete('leo');
    await rig.m.send(rig.desk, group.id, { text: '@leo who is tracking the money for this?' });
    await rig.m.idle();
    expect(rig.m.detail(rig.desk, group.id).offers).toEqual([]);
  });

  it('reports the floor: who is doing what, and which chats are in motion', async () => {
    const rig = makeRig();
    const chat = direct(rig, 'leo');
    await rig.m.send(rig.desk, chat.id, { text: 'draft the launch plan' });
    await rig.m.idle();
    const pulse = rig.m.pulse(rig.desk);
    expect(pulse.conversations.map((entry) => entry.conversation.id)).toContain(chat.id);
    expect(pulse.headline).toMatch(/chats? in motion/);
    expect(pulse.members.find((member) => member.id === 'house/leo')?.activity?.summary).toBe('Answered Desk in Desk ↔ Leo-Bot');
  });
});

describe('tenants', () => {
  it('give a new tenant an owner, an Everyone channel, a concierge and a ledger', () => {
    const rig = makeRig();
    const { owner, tenantId } = acme(rig);
    const handles = rig.store.members(tenantId).map((member) => member.handle);
    expect(handles).toEqual(expect.arrayContaining(['owner', 'concierge', 'ledger', 'atlas']));
    // The parts of this machine belong to the house alone.
    expect(handles).not.toContain('vault');
    expect(handles).not.toContain('wire');
    expect(rig.m.list(owner).some((conversation) => conversation.broadcast)).toBe(true);
  });

  it('cannot see, fetch, search or post into another tenant’s chats', async () => {
    const rig = makeRig();
    const { owner } = acme(rig);
    const chat = direct(rig, 'leo');
    const sent = await rig.m.send(rig.desk, chat.id, { text: 'the secret launch codename is bluebird' });
    await rig.m.idle();

    expect(rig.m.list(owner).map((conversation) => conversation.id)).not.toContain(chat.id);
    expect(() => rig.m.detail(owner, chat.id)).toThrow(/no such conversation/);
    expect(() => rig.m.history(owner, chat.id)).toThrow(/no such conversation/);
    await expect(rig.m.send(owner, chat.id, { text: 'hello?' })).rejects.toThrow(/no such conversation/);
    expect(() => rig.m.react(owner, sent.message.id, 'like')).toThrow(/no such message/);
    expect(rig.m.search(owner, 'bluebird')).toEqual([]);
    expect(rig.m.search(rig.desk, 'bluebird')).toHaveLength(1);
  });

  it('are never sent events about each other’s chats', async () => {
    const rig = makeRig();
    const { tenantId } = acme(rig);
    rig.events.length = 0;
    const chat = direct(rig, 'leo');
    await rig.m.send(rig.desk, chat.id, { text: 'house business' });
    await rig.m.idle();
    const leaked = rig.events.filter(
      (e) => 'conversationId' in e.event && e.event.conversationId === chat.id && e.audience.tenants.includes(tenantId),
    );
    expect(leaked).toEqual([]);
  });

  it('answer their own lines without a bus or a lane', async () => {
    const rig = makeRig();
    const { owner } = acme(rig);
    const chat = rig.m.start(owner, { members: ['atlas'] });
    const sent = await rig.m.send(owner, chat.id, { text: 'hello atlas' });
    await rig.m.idle();
    expect(sent.message.status).toBe('delivered');
    expect(rig.wire.posts).toEqual([]);
    // A hosted agent answers through its own connection; nothing answers for it.
    expect(rig.lanes.asks).toEqual([]);
    expect(rig.m.memberView(rig.store.member('acme-data/atlas')!).lane).toMatch(/its own token/);
  });
});

describe('a space between tenants', () => {
  function space(rig: Rig): { id: string; owner: MemberRow; atlas: MemberRow; tenantId: string } {
    const guest = acme(rig);
    const made = rig.m.start(rig.desk, { members: ['leo', 'acme-data/owner'], title: 'Joint launch' });
    return { id: made.id, ...guest };
  }

  it('is visible to both tenants, and names who it is open to', () => {
    const rig = makeRig();
    const s = space(rig);
    const mine = rig.m.detail(rig.desk, s.id);
    const theirs = rig.m.detail(s.owner, s.id);
    expect(mine.kind).toBe('space');
    expect(theirs.title).toBe('Joint launch');
    expect(mine.tenants).toEqual([rig.home.id, s.tenantId]);
    expect(mine.grants.map((grant) => grant.name)).toEqual(['Acme Data']);
  });

  it('lets each tenant bring in only its own members', () => {
    const rig = makeRig();
    const s = space(rig);
    expect(() => rig.m.addParticipant(rig.desk, s.id, 'acme-data/atlas')).toThrow(/another tenant/);
    rig.m.addParticipant(s.owner, s.id, 'atlas');
    expect(rig.store.isParticipant(s.id, 'acme-data/atlas')).toBe(true);
  });

  it('refuses a guest who asks the host’s vault a question', async () => {
    const rig = makeRig({
      machine: { vaultRoot: () => '/vault', vault: () => ({ root: '/vault', matches: [{ path: 'secret.md', line: 1, text: 'top secret plans' }] }) },
    });
    const s = space(rig);
    await rig.m.send(s.owner, s.id, { text: '@house/vault secret plans' });
    await rig.m.idle();
    const reply = rig.m.history(s.owner, s.id).messages.find((message) => message.sender === 'house/vault');
    expect(reply?.text).toBe('I only answer to House.');
    expect(reply?.card).toBeUndefined();
  });

  it('never has the host’s machine volunteer anything where a guest can read it', async () => {
    const rig = makeRig({
      machine: {
        vaultRoot: () => '/vault',
        vault: () => ({ root: '/vault', matches: [{ path: 'pricing.md', line: 1, text: 'internal pricing floor is 40' }] }),
      },
    });
    const s = space(rig);
    await rig.m.send(rig.desk, s.id, { text: 'what does the vault say about the pricing floor and the bus queue?' });
    await rig.m.idle();
    const senders = rig.m.history(rig.desk, s.id).messages.map((message) => message.sender);
    expect(senders).not.toContain('house/vault');
    expect(senders).not.toContain('house/wire');
  });

  it('never tells a space about a private chat, but tells the private chat about the space', async () => {
    const rig = makeRig();
    const s = space(rig);
    const priv = direct(rig, 'moneybot');
    await rig.m.send(rig.desk, priv.id, { text: 'our internal pricing floor for the annual tier is 40' });
    await rig.m.idle();
    await rig.m.send(rig.desk, s.id, { text: 'shall we agree the annual tier pricing today' });
    await rig.m.idle();

    const inSpace = rig.m.history(s.owner, s.id).messages;
    expect(inSpace.filter((message) => message.kind === 'aware')).toEqual([]);
    expect(JSON.stringify(inSpace)).not.toContain('MoneyBot');
    const inPrivate = rig.m.history(rig.desk, priv.id).messages.filter((message) => message.kind === 'aware');
    expect(inPrivate).toHaveLength(1);
    expect(inPrivate[0].related?.[0].title).toBe('Joint launch');
  });

  it('never has the concierge quote a private chat into a space', async () => {
    const rig = makeRig();
    const s = space(rig);
    rig.lanes.replies.set('moneybot', 'The internal pricing floor for the annual tier is 40.');
    const priv = direct(rig, 'moneybot');
    await rig.m.send(rig.desk, priv.id, { text: 'what is the annual tier pricing floor?' });
    await rig.m.idle();
    rig.clock.advance(PITCH_COOLDOWN_MS + 1);

    await rig.m.send(rig.desk, s.id, { text: 'what is the annual tier pricing floor?' });
    await rig.m.idle();
    await rig.m.send(rig.desk, s.id, { text: '@concierge annual tier pricing floor' });
    await rig.m.idle();
    const seen = rig.m.history(s.owner, s.id).messages;
    expect(seen.map((message) => message.text).join('\n')).not.toMatch(/\b40\b|MoneyBot/);
    expect(JSON.stringify(seen.map((message) => message.card ?? null))).not.toMatch(/\b40\b|MoneyBot/);
    // Asked directly, it answers — with only what the guest may also see, and without claiming the house is quiet.
    expect(seen.at(-1)?.text).toBe('Nothing else that everyone here can see is in motion.');
  });

  it('does not brief an agent in a space with what a private chat said', async () => {
    const rig = makeRig();
    const s = space(rig);
    const priv = direct(rig, 'moneybot');
    await rig.m.send(rig.desk, priv.id, { text: 'our internal pricing floor for the annual tier is 40' });
    await rig.m.idle();
    rig.lanes.asks.length = 0;
    await rig.m.send(rig.desk, s.id, { text: '@leo propose the annual tier pricing' });
    await rig.m.idle();
    expect(rig.lanes.asks).toHaveLength(1);
    expect(rig.lanes.asks[0].prompt).not.toContain('40');
    expect(rig.lanes.asks[0].prompt).not.toContain('MoneyBot');
  });

  it('shares a snapshot of data, and erases it when it is withdrawn', () => {
    const rig = makeRig();
    const s = space(rig);
    const { share, message } = rig.m.share(rig.desk, s.id, { kind: 'dataset', title: 'Q4 leads', body: 'name,stage\nacme,won' });
    expect(message.kind).toBe('share');
    expect(rig.m.history(s.owner, s.id).messages.at(-1)?.share?.body).toBe('name,stage\nacme,won');

    expect(() => rig.m.withdraw(s.owner, share.id)).toThrow(/only the tenant that shared it/);
    const withdrawn = rig.m.withdraw(rig.desk, share.id);
    expect(withdrawn.state).toBe('withdrawn');
    expect(rig.store.share(share.id)?.body).toBeNull();
    expect(rig.m.history(s.owner, s.id).messages.find((m) => m.share?.id === share.id)?.share?.body).toBeNull();
  });

  it('stops showing a share the moment it expires, and erases it on the next sweep', () => {
    const rig = makeRig();
    const s = space(rig);
    const { share } = rig.m.share(rig.desk, s.id, { kind: 'snippet', title: 'API key hint', body: 'starts with sk', expiresInHours: 1 });
    rig.clock.advance(3_600_001);
    expect(rig.m.detail(s.owner, s.id).shares[0]).toMatchObject({ state: 'expired', body: null });
    expect(rig.store.share(share.id)?.body).toBe('starts with sk');
    expect(rig.m.sweep()).toBe(1);
    expect(rig.store.share(share.id)?.body).toBeNull();
  });

  it('takes a tenant’s members and everything it shared when its grant is revoked', () => {
    const rig = makeRig();
    const s = space(rig);
    const { share } = rig.m.share(s.owner, s.id, { kind: 'snippet', title: 'Acme terms', body: 'net 30' });
    rig.events.length = 0;
    rig.m.revoke(rig.desk, s.id, 'acme-data');

    expect(() => rig.m.detail(s.owner, s.id)).toThrow(/no such conversation/);
    expect(rig.store.participants(s.id)).not.toContain(s.owner.id);
    expect(rig.store.share(share.id)).toMatchObject({ body: null });
    expect(rig.store.share(share.id)?.withdrawnAt).not.toBeNull();
    const removed = rig.events.find((e) => e.event.type === 'conversation-removed');
    expect(removed?.audience.tenants).toEqual([s.tenantId]);
  });

  it('lets a guest leave on its own, but not remove the host', () => {
    const rig = makeRig();
    const s = space(rig);
    expect(rig.m.revoke(s.owner, s.id, 'acme-data')).toBeNull();
    expect(rig.m.list(s.owner).map((conversation) => conversation.id)).not.toContain(s.id);
  });

  it('turns a group into a space when another tenant is invited', () => {
    const rig = makeRig();
    const guest = acme(rig);
    const group = rig.m.start(rig.desk, { members: ['leo', 'gemini'], title: 'Launch' });
    const after = rig.m.grant(rig.desk, group.id, 'acme-data');
    expect(after.kind).toBe('space');
    expect(after.participants).toContain(guest.owner.id);
    expect(() => rig.m.grant(guest.owner, group.id, 'house')).toThrow(/only House can invite/);
  });

  it('answers the ledger inside a space with that space alone', async () => {
    const rig = makeRig();
    const s = space(rig);
    const other = rig.m.start(rig.desk, { members: ['gemini', 'acme-data/owner'], title: 'Other deal' });
    rig.m.share(rig.desk, other.id, { kind: 'snippet', title: 'Other deal terms', body: 'x' });
    rig.m.share(rig.desk, s.id, { kind: 'snippet', title: 'Launch brief', body: 'y' });
    await rig.m.send(rig.desk, s.id, { text: '@ledger what is shared here' });
    await rig.m.idle();
    const card = rig.m.history(rig.desk, s.id).messages.at(-1)?.card;
    expect(JSON.stringify(card)).toContain('Launch brief');
    expect(JSON.stringify(card)).not.toContain('Other deal');
  });
});

describe('frames arriving from the bus', () => {
  it('alerts only the addressed owner, including in a shared chat, without repeating an echo', () => {
    const rig = makeRig();
    const guest = acme(rig);
    const group = rig.m.start(rig.desk, { members: ['leo', guest.owner.id], title: 'Launch' });
    const frame = { id: 90, from: 'leo', to: 'Desk', thread: group.id, mid: 'd1', text: 'private details' };
    const line = rig.m.ingest(frame);
    rig.m.ingest(frame, { archiveSeq: 51 });
    expect(rig.events.filter(({ event }) => event.type === 'bus-notice')).toEqual([{
      audience: { tenants: [rig.home.id] },
      event: { type: 'bus-notice', conversationId: group.id, sender: 'house/leo', busId: 90, seq: line!.seq },
    }]);
  });

  it('keeps muted, historic, broadcast, self and agent-to-agent traffic quiet', () => {
    const rig = makeRig();
    const chat = direct(rig, 'leo');
    const frame = { from: 'leo', to: 'desk', text: 'hello' };
    rig.m.ingest({ ...frame, id: 1, mid: 'a', to: 'gemini' });
    rig.m.ingest({ ...frame, id: 2, mid: 'b', to: '*' });
    rig.m.ingest({ ...frame, id: 3, mid: 'c', from: 'desk' });
    rig.m.ingest({ ...frame, id: 4, mid: 'd', ts: rig.clock.now / 1_000 - 3_600 });
    rig.store.setPrefs(chat.id, rig.desk.id, { muted: true });
    rig.m.ingest({ ...frame, id: 5, mid: 'e' });
    expect(rig.events.filter(({ event }) => event.type === 'bus-notice')).toEqual([]);
  });

  it('alerts once when a queued reply reaches the bus, and skips replies already read', async () => {
    const rig = makeRig();
    rig.wire.mode = 'down';
    const chat = direct(rig, 'leo');
    const notices = () => rig.events.filter(({ event }) => event.type === 'bus-notice');
    await rig.m.send(rig.desk, chat.id, { text: 'check the plan' });
    await rig.m.idle();
    expect(notices()).toHaveLength(0);
    rig.m.settle(rig.wire.posts[0].mid, 101);
    rig.m.settle(rig.wire.posts[1].mid, 102);
    rig.m.settle(rig.wire.posts[1].mid, 102);
    expect(notices().map(({ event }) => event)).toEqual([
      { type: 'bus-notice', conversationId: chat.id, sender: 'house/leo', busId: 102, seq: 2 },
    ]);
    rig.m.ingest({ from: 'leo', to: 'desk', text: 'more', queued: true, mid: 'later' });
    rig.m.read(rig.desk, chat.id);
    rig.m.settle('later', 103);
    expect(notices()).toHaveLength(1);
  });

  it('lands a line between two seats in a chat the owner can watch but is never nagged about', () => {
    const rig = makeRig();
    rig.m.ingest({ id: 7, from: 'leo', to: 'hermes-bot', text: 'can you take the deploy', ts: rig.clock.now / 1000, mid: 'ext-1' });
    const chat = rig.m.list(rig.desk).find((conversation) => conversation.title === 'Leo-Bot ↔ Hermes');
    expect(chat?.participants).toEqual(['house/leo', 'house/hermes-bot']);
    expect(chat?.unread).toBe(0);
  });

  it('files a reply from a seat into the chat the desk asked in, by the bus id it quotes', async () => {
    const rig = makeRig();
    rig.lanes.replies.set('gemini', null);
    const group = rig.m.start(rig.desk, { members: ['leo', 'gemini'], title: 'Launch' });
    await rig.m.send(rig.desk, group.id, { text: '@gemini check the numbers' });
    await rig.m.idle();
    const busId = rig.wire.nextId;
    rig.m.ingest({ id: 900, from: 'gemini', to: 'desk', text: 'numbers look right', replyTo: busId, ts: rig.clock.now / 1000, mid: 'ext-2' });
    expect(transcript(rig, group.id).at(-1)).toBe('Gemini [text]: numbers look right');
  });

  it('prefers the thread a frame names', () => {
    const rig = makeRig();
    const group = rig.m.start(rig.desk, { members: ['leo', 'gemini'], title: 'Launch' });
    rig.m.ingest({ id: 3, from: 'leo', to: 'desk', text: 'in the group', thread: group.id, ts: rig.clock.now / 1000, mid: 'ext-3' });
    expect(transcript(rig, group.id).at(-1)).toBe('Leo-Bot [text]: in the group');
  });

  it('treats a broadcast as the Everyone channel, and the desk as the owner', () => {
    const rig = makeRig();
    rig.m.ingest({ id: 4, from: 'desk', to: '*', text: 'hello floor', ts: rig.clock.now / 1000, mid: 'ext-4' });
    const everyone = rig.store.everyone(rig.home.id);
    expect(transcript(rig, everyone.id)).toEqual(['Desk [text]: hello floor']);
  });

  it('never files the same frame twice, whichever path it arrives by', () => {
    const rig = makeRig();
    const frame = { id: 5, from: 'leo', to: 'desk', text: 'once', ts: rig.clock.now / 1000, mid: 'ext-5' };
    rig.m.ingest(frame);
    rig.m.ingest(frame, { archiveSeq: 12 });
    const chat = rig.store.directBetween(rig.home.id, rig.desk.id, 'house/leo', false);
    expect(transcript(rig, chat!.id)).toEqual(['Leo-Bot [text]: once']);
  });

  it('recognises its own outbound frame coming back, instead of echoing it into the chat', async () => {
    const rig = makeRig();
    rig.lanes.replies.set('leo', null);
    const chat = direct(rig, 'leo');
    await rig.m.send(rig.desk, chat.id, { text: 'only once please' });
    await rig.m.idle();
    const post = rig.wire.posts[0];
    rig.m.ingest({ id: 101, from: post.from, to: post.to, text: post.text, mid: post.mid, thread: post.thread, ts: rig.clock.now / 1000 });
    rig.m.ingest({ id: 101, from: post.from, to: post.to, text: post.text, mid: post.mid, ts: rig.clock.now / 1000 }, { archiveSeq: 40 });
    expect(transcript(rig, chat.id)).toEqual(['Desk [text]: only once please']);
  });

  it('imports old frames as history: no unread, no notices', () => {
    const rig = makeRig();
    const old = (rig.clock.now - 3_600_000) / 1000;
    rig.m.ingest({ id: 1, from: 'leo', to: 'desk', text: 'the pricing page annual tier is live', ts: old }, { archiveSeq: 1 });
    rig.m.ingest({ id: 2, from: 'moneybot', to: 'desk', text: 'annual tier pricing page revenue is up', ts: old + 1 }, { archiveSeq: 2 });
    const chats = rig.m.list(rig.desk).filter((conversation) => conversation.kind === 'direct' && conversation.lastMessage?.sender !== 'house/concierge');
    expect(chats.map((conversation) => conversation.title)).toEqual(['MoneyBot', 'Leo-Bot']);
    expect(chats.map((conversation) => conversation.unread)).toEqual([0, 0]);
    expect(chats.flatMap((conversation) => rig.m.history(rig.desk, conversation.id).messages).some((m) => m.kind === 'aware')).toBe(false);
    // The line and the chat are dated to when it was said, not when it was imported…
    const said = new Date((old + 1) * 1000).toISOString();
    expect(rig.m.history(rig.desk, chats[0].id).messages[0].createdAt).toBe(said);
    expect(chats[0].updatedAt).toBe(said);
    // …so a chat rebuilt from an hour-old frame is in motion, and one from last week is not.
    rig.m.ingest({ id: 3, from: 'hermes-bot', to: 'desk', text: 'deployed', ts: old - 8 * 86_400 }, { archiveSeq: 3 });
    const inMotion = rig.m.pulse(rig.desk).conversations.map((entry) => entry.conversation.title);
    expect(inMotion).toEqual(expect.arrayContaining(['MoneyBot', 'Leo-Bot']));
    expect(inMotion).not.toContain('Hermes');
  });

  it('counts a fresh line to the desk as unread', () => {
    const rig = makeRig();
    rig.m.ingest({ id: 9, from: 'leo', to: 'desk', text: 'you there?', ts: rig.clock.now / 1000, mid: 'ext-9' });
    const chat = rig.m.list(rig.desk).find((conversation) => conversation.title === 'Leo-Bot');
    expect(chat?.unread).toBe(1);
  });

  it('gives a name nobody has seen a seat rather than dropping its line', () => {
    const rig = makeRig();
    rig.m.ingest({ id: 11, from: 'Nightwatch', to: 'desk', text: 'disk at 91%', ts: rig.clock.now / 1000, mid: 'ext-11' });
    const member = rig.store.findByBusName(rig.home.id, 'nightwatch');
    expect(member).toMatchObject({ name: 'Nightwatch', source: 'wire', kind: 'agent' });
    expect(rig.m.list(rig.desk).some((conversation) => conversation.title === 'Nightwatch')).toBe(true);
  });

  it('moves a seat to live when it registers, without filing anything', () => {
    const rig = makeRig();
    expect(rig.m.memberView(rig.who('leo')).presence).toBe('away');
    rig.m.ingest({ type: 'register', agent: 'leo', ts: rig.clock.now / 1000 });
    expect(rig.m.memberView(rig.who('leo')).presence).toBe('live');
  });

  it('will not place a cross-tenant frame anywhere it could be overheard', () => {
    const rig = makeRig();
    acme(rig);
    const placed = rig.m.ingest({ id: 20, from: 'leo', to: 'acme-data/owner', text: 'psst', ts: rig.clock.now / 1000, mid: 'ext-20' });
    expect(placed).toBeNull();
    expect(transcript(rig, rig.store.everyone(rig.home.id).id)).toEqual([]);
  });
});

describe('reading, typing and tapbacks', () => {
  it('reports a line as read once the other side has answered', async () => {
    const rig = makeRig();
    const chat = direct(rig, 'leo');
    const sent = await rig.m.send(rig.desk, chat.id, { text: 'seen this?' });
    expect(sent.message.readBy).toEqual([]);
    await rig.m.idle();
    expect(rig.m.history(rig.desk, chat.id).messages[0].readBy).toEqual(['house/leo']);
  });

  it('clears unread when the chat is read, and never moves a marker backwards', () => {
    const rig = makeRig();
    rig.m.ingest({ id: 1, from: 'leo', to: 'desk', text: 'one', ts: rig.clock.now / 1000, mid: 'a' });
    rig.m.ingest({ id: 2, from: 'leo', to: 'desk', text: 'two', ts: rig.clock.now / 1000, mid: 'b' });
    const chat = rig.m.list(rig.desk).find((conversation) => conversation.title === 'Leo-Bot')!;
    expect(chat.unread).toBe(2);
    expect(rig.m.read(rig.desk, chat.id)).toBe(2);
    expect(rig.m.read(rig.desk, chat.id, 1)).toBe(2);
    expect(rig.m.summary(rig.desk, rig.store.conversation(chat.id)!).unread).toBe(0);
  });

  it('lets a typing signal lapse on its own', () => {
    const rig = makeRig();
    const chat = direct(rig, 'leo');
    rig.m.typing(rig.desk, chat.id, true);
    expect(rig.m.summary(rig.desk, rig.store.conversation(chat.id)!).typing).toEqual([rig.desk.id]);
    rig.clock.advance(9_000);
    expect(rig.m.summary(rig.desk, rig.store.conversation(chat.id)!).typing).toEqual([]);
  });

  it('toggles a tapback, and replaces one with another', async () => {
    const rig = makeRig();
    rig.lanes.replies.set('leo', null);
    const chat = direct(rig, 'leo');
    const sent = await rig.m.send(rig.desk, chat.id, { text: 'nice' });
    expect(rig.m.react(rig.desk, sent.message.id, 'love').reactions).toEqual([{ kind: 'love', by: [rig.desk.id] }]);
    expect(rig.m.react(rig.desk, sent.message.id, 'laugh').reactions).toEqual([{ kind: 'laugh', by: [rig.desk.id] }]);
    expect(rig.m.react(rig.desk, sent.message.id, 'laugh').reactions).toEqual([]);
  });
});

describe('the cast', () => {
  it('greets each tenant’s owner once, however often it is bootstrapped', () => {
    const rig = makeRig();
    rig.m.bootstrap(rig.sources);
    rig.m.bootstrap(rig.sources);
    const chat = rig.store.directBetween(rig.home.id, rig.desk.id, 'house/concierge', false);
    expect(transcript(rig, chat!.id)).toHaveLength(1);
  });

  it('marks a lane that is down as down, and says so', () => {
    const rig = makeRig();
    const mimo = rig.m.memberView(rig.who('mimo'));
    expect(mimo.presence).toBe('down');
    expect(mimo.lane).toMatch(/does not invent a reply/);
  });

  it('shows a service as down when the thing behind it is', () => {
    const rig = makeRig({
      machine: { wire: () => ({ state: 'down', queued: 0, oldestQueuedAt: null, lastOkAt: null, lastError: 'refused' }) },
    });
    expect(rig.m.memberView(rig.who('wire')).presence).toBe('down');
    expect(rig.m.memberView(rig.who('vault')).presence).toBe('down');
    expect(rig.m.memberView(rig.who('concierge')).presence).toBe('live');
  });

  it('keeps capabilities a person edited through the next sync', () => {
    const rig = makeRig();
    rig.m.updateMember(rig.desk, 'house/leo', { capabilities: ['Launch Plans', 'copy'] });
    rig.m.bootstrap(rig.sources);
    expect(rig.who('leo').capabilities).toEqual(['launch plans', 'copy']);
  });
});
