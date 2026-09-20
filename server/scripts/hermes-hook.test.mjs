import { describe, expect, it } from 'vitest';
import { allowedSenders, buildPrompt } from './hermes-hook.mjs';

describe('allowedSenders', () => {
  it('accepts everyone when unset, which is the documented default', () => {
    expect(allowedSenders(undefined)).toEqual([]);
    expect(allowedSenders('')).toEqual([]);
    expect(allowedSenders('   ')).toEqual([]);
  });

  it('parses a list, trimming and lowercasing so casing cannot smuggle a sender past', () => {
    expect(allowedSenders(' Buffy , leo-muse ,')).toEqual(['buffy', 'leo-muse']);
  });
});

describe('buildPrompt', () => {
  const message = {
    busId: 42,
    from: 'Muse',
    to: 'hermes',
    topic: 'task/x',
    text: 'please summarise the logs',
  };

  it('says who sent it and where it came from', () => {
    const prompt = buildPrompt(message);
    expect(prompt).toContain('bus id 42');
    expect(prompt).toContain('From: Muse');
    expect(prompt).toContain('Topic: task/x');
    expect(prompt).toContain('please summarise the logs');
  });

  it('tells hermes the sender is a claim, not an identity', () => {
    // The bus has no per-agent authentication, so this is worth saying every time.
    expect(buildPrompt(message)).toContain('a claim, not a verified identity');
  });

  it('omits a broadcast recipient, which is not a name worth printing', () => {
    expect(buildPrompt({ ...message, to: '*' })).not.toContain('Addressed to');
    expect(buildPrompt(message)).toContain('Addressed to: hermes');
  });

  it('survives a message with no body or sender', () => {
    const prompt = buildPrompt({ busId: 1 });
    expect(prompt).toContain('From: unknown');
    expect(prompt).toContain('bus id 1');
  });
});
