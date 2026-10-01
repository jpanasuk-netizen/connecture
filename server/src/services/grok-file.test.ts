import { describe, expect, it } from 'vitest';
import { grokBotName } from './grok-file.js';

describe('grokBotName', () => {
  it('maps the desk seats that live in Grok Bot', () => {
    expect(grokBotName('leo')).toBe('Leo-Bot');
    expect(grokBotName('Leo-Bot')).toBe('Leo-Bot');
    expect(grokBotName('hermes-bot')).toBe('Hermes Bot');
    expect(grokBotName('Grok Build')).toBe('Grok Build');
    expect(grokBotName('eve')).toBe('Eve');
    expect(grokBotName('gemini')).toBeNull();
  });
});
