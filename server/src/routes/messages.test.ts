import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mount, type RouteHarness } from '../test/http.js';
import { makeRig, type Rig } from '../test/messages.js';
import { createMessagesRouter } from './messages.js';

/**
 * Messages over HTTP: the status codes, the one error shape, and the two
 * places isolation has to hold on the wire — a fetch by id, and the stream.
 * What the lines do once stored is covered in `messages/service.test.ts`.
 */

let rig: Rig;
let h: RouteHarness;

beforeEach(async () => {
  rig = makeRig();
  h = await mount('/api/messages', createMessagesRouter(rig.m));
});

afterEach(async () => {
  await rig.m.idle();
  await h.close();
});

/** Open the stream for a tenant and collect its events until `stop` is called. */
async function listen(tenant: string): Promise<{ events: { type: string; data: Record<string, unknown> }[]; stop: () => void }> {
  const abort = new AbortController();
  const res = await fetch(`${h.url}/stream?tenant=${tenant}`, { signal: abort.signal });
  const events: { type: string; data: Record<string, unknown> }[] = [];
  const reader = (res.body as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  void (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        buffer += decoder.decode(value, { stream: true });
        let cut = buffer.indexOf('\n\n');
        while (cut !== -1) {
          const block = buffer.slice(0, cut);
          buffer = buffer.slice(cut + 2);
          const type = /^event: (.+)$/m.exec(block)?.[1] ?? '';
          const data = /^data: (.+)$/m.exec(block)?.[1] ?? '{}';
          events.push({ type, data: JSON.parse(data) as Record<string, unknown> });
          cut = buffer.indexOf('\n\n');
        }
      }
    } catch {
      /* aborted */
    }
  })();
  // The hello is written before the handler returns, so waiting for it means the stream is subscribed.
  for (let i = 0; i < 100 && events.length === 0; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
  return { events, stop: () => abort.abort() };
}

async function settle(): Promise<void> {
  await rig.m.idle();
  await new Promise((resolve) => setTimeout(resolve, 30));
}

describe('tenants and members', () => {
  it('lists the home tenant and names it', async () => {
    const { status, body } = await h.get('/tenants');
    expect(status).toBe(200);
    expect(body.home).toBe('t_house');
    expect(body.tenants).toEqual([expect.objectContaining({ slug: 'house', home: true, owner: 'house/desk' })]);
  });

  it('creates a tenant, and refuses a second one by the same name', async () => {
    const made = await h.post('/tenants', { name: 'Acme Data', ownerName: 'Jane' });
    expect(made.status).toBe(201);
    expect(made.body.tenant).toMatchObject({ slug: 'acme-data', home: false, owner: 'acme-data/owner' });
    const again = await h.post('/tenants', { name: 'Acme Data' });
    expect(again.status).toBe(409);
    expect(again.body).toEqual({ error: 'a tenant called "acme-data" already exists' });
    expect((await h.post('/tenants', { name: '  ' })).status).toBe(400);
  });

  it('answers 404 for a tenant that does not exist', async () => {
    const { status, body } = await h.get('/conversations?tenant=nowhere');
    expect(status).toBe(404);
    expect(body.error).toBe('no such tenant: nowhere');
  });

  it('returns one tenant’s members, or everyone’s for the operator', async () => {
    await h.post('/tenants', { name: 'Acme Data' });
    const own = await h.get('/members?tenant=acme-data');
    expect(own.body.members.map((member: { id: string }) => member.id).sort()).toEqual([
      'acme-data/concierge',
      'acme-data/ledger',
      'acme-data/owner',
    ]);
    const all = await h.get('/members?tenant=acme-data&all=1');
    expect(all.body.members.some((member: { id: string }) => member.id === 'house/leo')).toBe(true);
  });

  it('updates a member addressed by an id with a slash in it', async () => {
    const { status, body } = await h.patch(`/members/${encodeURIComponent('house/leo')}`, { capabilities: ['launch'] });
    expect(status).toBe(200);
    expect(body.member).toMatchObject({ id: 'house/leo', capabilities: ['launch'] });
    const other = await h.patch(`/members/${encodeURIComponent('house/leo')}?tenant=house`, { name: '' });
    expect(other.status).toBe(400);
  });

  it('will not let one tenant edit another’s member', async () => {
    await h.post('/tenants', { name: 'Acme Data' });
    const { status } = await h.patch(`/members/${encodeURIComponent('house/leo')}?tenant=acme-data`, { name: 'Mine now' });
    expect(status).toBe(404);
  });
});

describe('conversations', () => {
  it('creates a channel, pages activity, and coordinates a thread by message id', async () => {
    const made = await h.post('/channels', { name: 'Release', members: ['leo'] });
    expect(made.status).toBe(201);
    const channel = made.body.conversation;
    expect(channel).toMatchObject({ channel: 'release', title: '#release' });
    expect((await h.post('/channels', { name: '#release' })).status).toBe(409);
    const { message: root } = await rig.m.send(rig.who('leo'), channel.id, { text: '@desk pick a time' });
    const { message: second } = await rig.m.send(rig.who('leo'), channel.id, { text: '@desk choose a name' });
    const latest = (await h.get('/inbox?limit=1')).body;
    expect(latest).toMatchObject({ hasMore: true, items: [{ message: { id: second.id }, reason: 'mention' }] });
    const before = (await h.get('/inbox?limit=1&before=' + latest.items[0].cursor)).body;
    expect(before.items[0].message.id).toBe(root.id);
    expect((await h.post('/messages/' + second.id + '/ack', {})).body.ok).toBe(true);
    expect((await h.get('/inbox?limit=1')).body.items[0].message.id).toBe(root.id);
    const send = () => h.post('/conversations/' + channel.id + '/messages', {
      replyTo: root.id, text: 'Tomorrow at noon', clientId: 'local-1',
    });
    const reply = (await send()).body.message;
    expect((await send()).body.message.id).toBe(reply.id);
    const claim = '/messages/' + reply.id + '/claim';
    expect((await h.post(claim, { action: 'claim' })).body.message).toMatchObject({
      id: root.id, claim: { owner: rig.desk.id, state: 'claimed' },
    });
    expect((await h.get('/claims')).body.claims[0].message.id).toBe(root.id);
    expect((await h.get('/messages/' + reply.id + '/thread')).body).toMatchObject({
      root: { id: root.id, replyCount: 2 },
      replies: [{ id: reply.id }, { sender: 'house/leo', replyTo: reply.id, threadRoot: root.id }], hasMore: false,
    });
    await h.post('/tenants', { name: 'Studio' });
    expect((await h.get('/messages/' + reply.id + '/thread?tenant=studio')).status).toBe(404);
    expect((await h.post(claim + '?tenant=studio', { action: 'complete' })).status).toBe(404);
    expect((await h.get('/claims?tenant=studio')).body.claims).toEqual([]);
    expect((await h.post(claim, { action: 'complete' })).body.message.claim.state).toBe('done');
    expect((await h.get('/claims')).body.claims).toEqual([]);
  });

  it('starts a direct chat, reuses it, and lists it', async () => {
    const first = await h.post('/conversations', { members: ['leo'] });
    expect(first.status).toBe(201);
    expect(first.body.conversation).toMatchObject({ kind: 'direct', title: 'Leo-Bot', participants: ['house/desk', 'house/leo'] });
    const second = await h.post('/conversations', { members: ['house/leo'] });
    expect(second.body.conversation.id).toBe(first.body.conversation.id);
    const list = await h.get('/conversations');
    expect(list.body.conversations.map((c: { id: string }) => c.id)).toContain(first.body.conversation.id);
  });

  it('answers 201 for a line that went out and 202 for one the wire is holding', async () => {
    const chat = (await h.post('/conversations', { members: ['leo'] })).body.conversation;
    const sent = await h.post(`/conversations/${chat.id}/messages`, { text: 'hello' });
    expect(sent.status).toBe(201);
    expect(sent.body.message).toMatchObject({ text: 'hello', sender: 'house/desk', status: 'delivered', seq: 1 });
    rig.wire.mode = 'down';
    const held = await h.post(`/conversations/${chat.id}/messages`, { text: 'still there?' });
    expect(held.status).toBe(202);
    expect(held.body.message.status).toBe('queued');
  });

  it('refuses an empty line with the one error shape', async () => {
    const chat = (await h.post('/conversations', { members: ['leo'] })).body.conversation;
    const { status, body } = await h.post(`/conversations/${chat.id}/messages`, { text: '' });
    expect(status).toBe(400);
    expect(body).toEqual({ error: 'there is nothing to send' });
  });

  it('pages history backwards by sequence number', async () => {
    const chat = (await h.post('/conversations', { members: ['wire'] })).body.conversation;
    for (const text of ['one', 'two', 'three']) await h.post(`/conversations/${chat.id}/messages`, { text });
    await settle();
    const newest = await h.get(`/conversations/${chat.id}/messages?limit=2`);
    expect(newest.body.hasMore).toBe(true);
    expect(newest.body.messages).toHaveLength(2);
    const older = await h.get(`/conversations/${chat.id}/messages?limit=10&before=${newest.body.messages[0].seq}`);
    expect(older.body.hasMore).toBe(false);
    expect(older.body.messages.at(-1).seq).toBe(newest.body.messages[0].seq - 1);
  });

  it('pins and mutes for the viewer, and returns the whole conversation', async () => {
    const chat = (await h.post('/conversations', { members: ['leo'] })).body.conversation;
    const { status, body } = await h.patch(`/conversations/${chat.id}`, { pinned: true, muted: true });
    expect(status).toBe(200);
    expect(body.conversation).toMatchObject({ pinned: true, muted: true });
    expect(Array.isArray(body.conversation.members)).toBe(true);
  });

  it('marks read, signals typing, and toggles a tapback', async () => {
    const chat = (await h.post('/conversations', { members: ['wire'] })).body.conversation;
    const sent = await h.post(`/conversations/${chat.id}/messages`, { text: 'status' });
    await settle();
    expect((await h.post(`/conversations/${chat.id}/read`, {})).body).toEqual({ ok: true, seq: 2 });
    expect((await h.post(`/conversations/${chat.id}/typing`, { typing: true })).body).toEqual({ ok: true });
    const on = await h.post(`/messages/${sent.body.message.id}/reactions`, { kind: 'love' });
    expect(on.body.message.reactions).toEqual([{ kind: 'love', by: ['house/desk'] }]);
    const off = await h.post(`/messages/${sent.body.message.id}/reactions`, { kind: 'love' });
    expect(off.body.message.reactions).toEqual([]);
    expect((await h.post(`/messages/${sent.body.message.id}/reactions`, { kind: 'shrug' })).status).toBe(400);
  });

  it('reports the floor and searches it', async () => {
    const chat = (await h.post('/conversations', { members: ['leo'] })).body.conversation;
    await h.post(`/conversations/${chat.id}/messages`, { text: 'the codename is bluebird' });
    await settle();
    const pulse = await h.get('/pulse');
    expect(pulse.body.pulse.conversations.map((entry: { conversation: { id: string } }) => entry.conversation.id)).toContain(chat.id);
    const found = await h.get('/search?q=bluebird');
    expect(found.body.results[0]).toMatchObject({ conversationId: chat.id, title: 'Leo-Bot' });
  });
});

describe('isolation over HTTP', () => {
  it('answers 404, not 403, for another tenant’s chat, so an id cannot be probed', async () => {
    await h.post('/tenants', { name: 'Acme Data' });
    const chat = (await h.post('/conversations', { members: ['leo'] })).body.conversation;
    const sent = await h.post(`/conversations/${chat.id}/messages`, { text: 'house only' });
    await settle();
    for (const path of [`/conversations/${chat.id}`, `/conversations/${chat.id}/messages`]) {
      const { status, body } = await h.get(`${path}?tenant=acme-data`);
      expect(status).toBe(404);
      expect(body).toEqual({ error: 'no such conversation' });
    }
    expect((await h.post(`/conversations/${chat.id}/messages?tenant=acme-data`, { text: 'hi' })).status).toBe(404);
    expect((await h.post(`/messages/${sent.body.message.id}/reactions?tenant=acme-data`, { kind: 'like' })).status).toBe(404);
    expect((await h.get('/search?tenant=acme-data&q=house')).body.results).toEqual([]);
  });

  it('opens a space to a guest, shares into it, and takes it all back on revoke', async () => {
    await h.post('/tenants', { name: 'Acme Data' });
    const space = (await h.post('/conversations', { members: ['leo', 'acme-data/owner'], title: 'Joint' })).body.conversation;
    expect(space.kind).toBe('space');
    expect((await h.get(`/conversations/${space.id}?tenant=acme-data`)).status).toBe(200);

    const shared = await h.post(`/conversations/${space.id}/shares`, { kind: 'snippet', title: 'Terms', body: 'net 30', expiresInHours: 24 });
    expect(shared.status).toBe(201);
    expect(shared.body.share).toMatchObject({ state: 'active', body: 'net 30', ownerTenant: 't_house' });
    expect((await h.del(`/shares/${shared.body.share.id}?tenant=acme-data`)).status).toBe(403);

    const revoked = await h.del(`/conversations/${space.id}/grants/acme-data`);
    expect(revoked.status).toBe(200);
    expect((await h.get(`/conversations/${space.id}?tenant=acme-data`)).status).toBe(404);
  });

  it('answers the vault search only for the tenant whose machine this is', async () => {
    await h.post('/tenants', { name: 'Acme Data' });
    expect((await h.get('/vault?tenant=acme-data&q=plans')).body).toEqual({ hits: [], root: null });
  });
});

describe('the stream', () => {
  it('greets with the viewer, then sends each line and the changed chat', async () => {
    const house = await listen('house');
    expect(house.events[0]).toMatchObject({ type: 'hello', data: { tenantId: 't_house', viewer: 'house/desk' } });
    const chat = (await h.post('/conversations', { members: ['wire'] })).body.conversation;
    await h.post(`/conversations/${chat.id}/messages`, { text: 'status' });
    await settle();
    house.stop();

    const types = house.events.map((event) => event.type);
    expect(types).toEqual(expect.arrayContaining(['message', 'conversation', 'typing', 'activity']));
    const lines = house.events.filter((event) => event.type === 'message').map((event) => (event.data.message as { sender: string }).sender);
    expect(lines).toEqual(['house/desk', 'house/wire']);
    const summary = house.events.filter((event) => event.type === 'conversation').at(-1)?.data.conversation as { title: string };
    expect(summary.title).toBe('Wire');
  });

  it('never tells a tenant about a chat it cannot see', async () => {
    await h.post('/tenants', { name: 'Acme Data' });
    const acme = await listen('acme-data');
    const chat = (await h.post('/conversations', { members: ['leo'] })).body.conversation;
    await h.post(`/conversations/${chat.id}/messages`, { text: 'house business' });
    await settle();
    acme.stop();
    const about = acme.events.filter((event) => JSON.stringify(event.data).includes(chat.id));
    expect(about).toEqual([]);
  });

  it('counts the owner as here while their stream is open', async () => {
    const before = (await h.get('/members')).body.members.find((m: { id: string }) => m.id === 'house/desk');
    expect(before.presence).toBe('away');
    const house = await listen('house');
    const during = (await h.get('/members')).body.members.find((m: { id: string }) => m.id === 'house/desk');
    expect(during.presence).toBe('live');
    house.stop();
  });
});
