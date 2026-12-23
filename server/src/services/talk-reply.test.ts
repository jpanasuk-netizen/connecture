import { describe, expect, it, vi } from 'vitest';
import { makeRig } from '../test/messages.js';
import { composeReply, deliveryCopies, relayRequest, shouldAnswer, type TalkDeps } from './talk-reply.js';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function deps(fetchImpl: TalkDeps['fetch'], keys: { nvidia?: string } = {}): TalkDeps {
  return {
    nvidiaKey: () => keys.nvidia ?? 'nvidia-key',
    fetch: fetchImpl,
  };
}

describe('relayRequest', () => {
  it('sends the quoted hi to Gemini when Leo is the open chat', () => {
    const relay = relayRequest('leo', 'Send gemini a message, say "hi" and ask him to send one back');
    expect(relay?.seat).toBe('gemini');
    expect(relay?.text.startsWith('hi')).toBe(true);
    expect(relayRequest('gemini', 'hi')).toBeNull();
  });
});

describe('deliveryCopies', () => {
  it('files the line with the sender and the receiver in either direction', () => {
    const toGemini = deliveryCopies('leo', 'Send gemini a message, say "hi"');
    expect(toGemini.map((copy) => copy.seat)).toEqual(['leo', 'gemini']);
    const toLeo = deliveryCopies('gemini', 'Send leo a message, say "hi"');
    expect(toLeo.map((copy) => copy.seat)).toEqual(['gemini', 'leo']);
    expect(toLeo[1]?.text.startsWith('hi')).toBe(true);
  });

  it('hands a line between any two people, and keeps muse cli off muse.ai web', () => {
    expect(deliveryCopies('cursor', 'Tell hermes to say "hi"').map((copy) => copy.seat)).toEqual(['cursor', 'hermes-bot']);
    expect(deliveryCopies('hermes-bot', 'Message cursor, say "hi"').map((copy) => copy.seat)).toEqual(['hermes-bot', 'cursor']);
    expect(deliveryCopies('gemini', 'Send muse cli a message, say "hi"')[1]?.seat).toBe('muse');
    expect(deliveryCopies('muse', 'Send muse.ai web a message, say "hi"')[1]?.seat).toBe('webmuse');
    expect(deliveryCopies('webmuse', 'Ask Muse for Windows to check')[1]?.seat).toBe('winmuse');
    expect(deliveryCopies('winmuse', 'Tell Muse CLI to check')[1]?.seat).toBe('muse');
    expect(deliveryCopies('muse', 'Tell the Muse Windows app to check')[1]?.seat).toBe('winmuse');
    expect(relayRequest('leo', 'Tell @muse-windows to check')?.seat).toBe('winmuse');
    expect(relayRequest('winmuse', 'Tell Muse for Windows to check')).toBeNull();
    expect(relayRequest('webmuse', 'Tell Muse.ai to check')).toBeNull();
    expect(deliveryCopies('leo', 'Tell eve to say "hi"')[1]?.seat).toBe('eve');
    expect(deliveryCopies('cursor', 'Tell btcc desk to say "hi"')[1]?.seat).toBe('btcc-desk');
    expect(deliveryCopies('cursor', 'Tell btcc to say "hi"')[1]?.seat).toBe('btcc');
    expect(relayRequest('leo', 'send everyone a note')).toBeNull();
  });
});
describe('shouldAnswer', () => {
  it('answers a desk text and ignores the reply that comes back', () => {
    expect(shouldAnswer('desk', 'gemini', 'talk')).toBe(true);
    expect(shouldAnswer('Desk', 'leo', 'talk')).toBe(true);
    expect(shouldAnswer('gemini', 'desk', 'talk')).toBe(false);
    expect(shouldAnswer('desk', '*', 'talk')).toBe(false);
    expect(shouldAnswer('desk', 'gemini', 'logs')).toBe(false);
  });
});

describe('composeReply', () => {
  it('routes a desk prompt to Command Code and returns its reply', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(200, { choices: [{ message: { content: 'Hello from Command Code' } }] }),
    );
    const reply = await composeReply('commandcode', 'Say hello', {
      ...deps(fetchImpl),
      commandCodeKey: () => 'test-key',
      commandCodeModel: () => 'test-model',
    });
    expect(reply).toBe('Hello from Command Code');
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://api.commandcode.ai/provider/v1/chat/completions',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          authorization: 'Bearer test-key',
          'CommandCode-Session-Id': expect.stringMatching(/^[\x20-\x7E]{1,256}$/),
        }),
        body: JSON.stringify({ model: 'test-model', messages: [{ role: 'user', content: 'Say hello' }], stream: false }),
      }),
    );
  });

  it('reuses the conversation ID as Command Code session ID', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(200, { choices: [{ message: { content: 'Hello from Command Code' } }] }),
    );
    const { store } = makeRig();
    const talk = {
      ...deps(fetchImpl),
      commandCodeKey: () => 'test-key',
      commandCodeModel: () => 'test-model',
      trace: { journal: store.journal, conversationId: 'c_deskchat' },
    };
    await composeReply('commandcode', 'Say hello', talk);
    await composeReply('commandcode', 'And again', talk);
    expect(fetchImpl.mock.calls.map((call) => {
      const init = (call as unknown[])[1] as { headers?: Record<string, string> } | undefined;
      return init?.headers?.['CommandCode-Session-Id'];
    })).toEqual(['c_deskchat', 'c_deskchat']);
  });

  it('reports a missing Command Code session ID', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(400, { error: { code: 'session_id_required' } }));
    const reply = await composeReply('commandcode', 'hello', {
      ...deps(fetchImpl), commandCodeKey: () => 'test-key', commandCodeModel: () => 'test-model',
    });
    expect(reply).toContain('session ID');
  });

  it('reports a missing key and denied credits without a stand-in reply', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(403, { error: { code: 'upgrade_required' } }));
    const missing = await composeReply('commandcode', 'hello', {
      ...deps(fetchImpl), commandCodeModel: () => 'test-model',
    });
    expect(missing).toContain('COMMANDCODE_API_KEY');
    expect(fetchImpl).not.toHaveBeenCalled();
    const denied = await composeReply('commandcode', 'hello', {
      ...deps(fetchImpl), commandCodeKey: () => 'test-key', commandCodeModel: () => 'test-model',
    });
    expect(denied).toContain('credits');
  });
  it('answers Gemini from the Spark session', async () => {
    const fetchImpl = vi.fn();
    const text = await composeReply('gemini', 'hi', {
      ...deps(fetchImpl),
      sparkSay: async () => 'pong from spark',
    });
    expect(text).toBe('pong from spark');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('does not invent a Gemini reply when Spark is quiet', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(200, { choices: [{ message: { content: 'stand-in' } }] }),
    );
    const text = await composeReply('gemini', 'hi', {
      ...deps(fetchImpl),
      sparkSay: async () => null,
    });
    expect(text.toLowerCase()).toContain('spark');
    expect(text).not.toContain('stand-in');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('answers every other seat, and tells MiMo that the lane is down', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(200, { choices: [{ message: { content: 'here' } }] }),
    );
    const down = await composeReply('mimo', 'hello', deps(fetchImpl));
    expect(down.toLowerCase()).toContain('down');
    const desktop = await composeReply('MiMo-Desktop', 'hello', deps(fetchImpl));
    expect(desktop.toLowerCase()).toContain('down');
    expect(fetchImpl).not.toHaveBeenCalled();
    for (const seat of ['leo', 'hermes-bot', 'cursor', 'muse', 'webmuse', 'grok-build', 'freebuff', 'gaddesk']) {
      const text = await composeReply(seat, 'hello', deps(fetchImpl));
      expect(text.length).toBeGreaterThan(0);
    }
  });

  it('still returns a line when every model is down', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(500, {}));
    const text = await composeReply('cursor', 'hello', deps(fetchImpl, { nvidia: '' }));
    expect(text.length).toBeGreaterThan(0);
    expect(text.toLowerCase()).toContain('cursor');
  });
});
