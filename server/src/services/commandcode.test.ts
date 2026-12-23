import { describe, expect, it, vi } from 'vitest';
import { commandCodeSay, commandCodeSessionId } from './commandcode.js';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

const PRINTABLE_ASCII = /^[\x20-\x7E]{1,256}$/;

function sessionHeader(fetchImpl: { mock: { calls: unknown[][] } }, index = 0): string {
  const init = fetchImpl.mock.calls[index]?.[1] as { headers?: Record<string, string> } | undefined;
  return init?.headers?.['CommandCode-Session-Id'] ?? '';
}

describe('commandCodeSessionId', () => {
  it('reuses a conversation ID that is already valid printable ASCII', () => {
    expect(commandCodeSessionId('c_m5xabc123')).toBe('c_m5xabc123');
    expect(commandCodeSessionId('  desk-commandcode  ')).toBe('desk-commandcode');
  });

  it('hashes a conversation ID that is too long or not printable ASCII', () => {
    const hashed = commandCodeSessionId(`chat-${'x'.repeat(300)}`);
    expect(hashed).toMatch(/^[0-9a-f]{64}$/);
    expect(commandCodeSessionId('chat-🙂')).toMatch(/^[0-9a-f]{64}$/);
    expect(commandCodeSessionId(`chat-${'x'.repeat(300)}`)).toBe(hashed);
  });

  it('falls back to a UUID when the caller has no conversation ID', () => {
    const first = commandCodeSessionId();
    const second = commandCodeSessionId('   ');
    expect(first).toMatch(PRINTABLE_ASCII);
    expect(second).toMatch(PRINTABLE_ASCII);
    expect(first).not.toBe(second);
  });
});

describe('commandCodeSay', () => {
  it('sends the same CommandCode-Session-Id on every request of a conversation', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(200, { choices: [{ message: { content: 'Hello from Command Code' } }] }),
    );
    const config = { key: 'test-key', model: 'test-model', fetch: fetchImpl, sessionId: 'c_chatone' };
    await commandCodeSay('first', config);
    await commandCodeSay('second', config);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(sessionHeader(fetchImpl, 0)).toBe('c_chatone');
    expect(sessionHeader(fetchImpl, 1)).toBe('c_chatone');
  });

  it('uses a different session ID for a different conversation', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(200, { choices: [{ message: { content: 'ok' } }] }),
    );
    await commandCodeSay('one', { key: 'k', model: 'm', fetch: fetchImpl, sessionId: 'c_one' });
    await commandCodeSay('two', { key: 'k', model: 'm', fetch: fetchImpl, sessionId: 'c_two' });
    expect(sessionHeader(fetchImpl, 0)).toBe('c_one');
    expect(sessionHeader(fetchImpl, 1)).toBe('c_two');
  });

  it('still sends a valid session ID when the caller has no conversation ID', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(200, { choices: [{ message: { content: 'ok' } }] }),
    );
    await commandCodeSay('hello', { key: 'k', model: 'm', fetch: fetchImpl });
    expect(sessionHeader(fetchImpl)).toMatch(PRINTABLE_ASCII);
  });

  it('reports HTTP 400 session_id_required without treating it as a generic failure', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(400, { error: { code: 'session_id_required', message: 'session ID required' } }),
    );
    const reply = await commandCodeSay('hello', { key: 'k', model: 'm', fetch: fetchImpl, sessionId: 'c_one' });
    expect(reply).toContain('session ID');
    expect(reply).not.toContain('HTTP 400');
  });
});
