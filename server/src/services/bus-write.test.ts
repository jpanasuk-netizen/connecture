import { describe, expect, it } from 'vitest';
import { parseRegister, parseSend } from './bus-write.js';

describe('parseSend', () => {
  it('accepts the minimum, and leaves the optionals absent', () => {
    const parsed = parseSend({ from: 'Muse', text: 'hello' });
    expect(parsed).toEqual({ ok: true, value: { from: 'Muse', text: 'hello' } });
  });

  it('carries the optionals through when given', () => {
    const parsed = parseSend({ from: 'Muse', text: 'hi', to: 'Buffy', topic: 'task/x' });
    expect(parsed.ok && parsed.value).toEqual({
      from: 'Muse',
      text: 'hi',
      to: 'Buffy',
      topic: 'task/x',
    });
  });

  it('requires a sender and a body', () => {
    expect(parseSend({ text: 'hi' })).toEqual({ ok: false, error: 'from is required' });
    expect(parseSend({ from: 'Muse' })).toEqual({ ok: false, error: 'text is required' });
  });

  it('trims, so `\" Muse\"` is not a second agent', () => {
    const parsed = parseSend({ from: '  Muse  ', text: '  hi  ' });
    expect(parsed.ok && parsed.value).toEqual({ from: 'Muse', text: 'hi' });
  });

  it('refuses an empty required field rather than posting a blank message', () => {
    expect(parseSend({ from: 'Muse', text: '   ' })).toEqual({
      ok: false,
      error: 'text must not be empty',
    });
  });

  it('treats an empty optional as absent, not as an empty value', () => {
    const parsed = parseSend({ from: 'Muse', text: 'hi', to: '  ', topic: '' });
    expect(parsed.ok && parsed.value).toEqual({ from: 'Muse', text: 'hi' });
  });

  it('rejects a non-string where a string belongs', () => {
    expect(parseSend({ from: 42, text: 'hi' })).toEqual({
      ok: false,
      error: 'from must be a string',
    });
  });

  it('caps the body text', () => {
    const long = 'x'.repeat(4001);
    expect(parseSend({ from: 'Muse', text: long })).toEqual({
      ok: false,
      error: 'text must be at most 4000 characters',
    });
    expect(parseSend({ from: 'Muse', text: 'x'.repeat(4000) }).ok).toBe(true);
  });

  it('caps the sender name', () => {
    const parsed = parseSend({ from: 'x'.repeat(65), text: 'hi' });
    expect(parsed.ok).toBe(false);
  });

  it('accepts only positive safe integer reply ids without coercion or truncation', () => {
    expect(parseSend({ from: 'Muse', text: 'hi', replyTo: 7 })).toEqual({
      ok: true,
      value: { from: 'Muse', text: 'hi', replyTo: 7 },
    });
    for (const replyTo of [0, 0.5, 1.5, -1, '7', true, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      expect(parseSend({ from: 'Muse', text: 'hi', replyTo })).toEqual({
        ok: false,
        error: 'replyTo must be a positive bus id',
      });
    }
  });

  it('accepts a payload within the cap', () => {
    const parsed = parseSend({ from: 'Muse', text: 'hi', payload: { ok: true } });
    expect(parsed.ok && parsed.value.payload).toEqual({ ok: true });
  });

  it('refuses a payload that is too large to store', () => {
    const parsed = parseSend({ from: 'Muse', text: 'hi', payload: { blob: 'x'.repeat(9000) } });
    expect(parsed).toEqual({
      ok: false,
      error: 'payload must be at most 8192 bytes of JSON',
    });
  });

  it('refuses a circular payload instead of throwing on it', () => {
    // JSON.stringify throws here, and an escape would turn a bad request into a 500.
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(parseSend({ from: 'Muse', text: 'hi', payload: circular })).toEqual({
      ok: false,
      error: 'payload must be JSON-serialisable',
    });
  });

  it('ignores fields it was not asked for', () => {
    // A caller cannot smuggle its own `ts` or `id` into the stored message.
    const parsed = parseSend({ from: 'Muse', text: 'hi', ts: 1, id: 99, type: 'register' });
    expect(parsed.ok && parsed.value).toEqual({ from: 'Muse', text: 'hi' });
  });
});

describe('parseRegister', () => {
  it('accepts a bare name', () => {
    expect(parseRegister({ name: 'Muse' })).toEqual({ ok: true, value: { name: 'Muse' } });
  });

  it('requires the name', () => {
    expect(parseRegister({})).toEqual({ ok: false, error: 'name is required' });
  });

  it('carries role, model and note when given', () => {
    const parsed = parseRegister({ name: 'Muse', role: 'agent', model: 'mimo', note: 'hello' });
    expect(parsed.ok && parsed.value).toEqual({
      name: 'Muse',
      role: 'agent',
      model: 'mimo',
      note: 'hello',
    });
  });

  it('caps role and note tighter than the name, since neither is an identifier', () => {
    expect(parseRegister({ name: 'Muse', role: 'x'.repeat(33) }).ok).toBe(false);
    expect(parseRegister({ name: 'Muse', note: 'x'.repeat(257) }).ok).toBe(false);
    expect(parseRegister({ name: 'Muse', role: 'x'.repeat(32), note: 'x'.repeat(256) }).ok).toBe(
      true,
    );
  });

  it('ignores a caller-supplied agent or endpoint, which belong to the bus', () => {
    const parsed = parseRegister({ name: 'Muse', agent: 'someone else', endpoint: 'http://evil' });
    expect(parsed.ok && parsed.value).toEqual({ name: 'Muse' });
  });
});
