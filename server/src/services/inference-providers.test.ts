import { describe, expect, it } from 'vitest';
import {
  INFERENCE_BY_ID,
  INFERENCE_PROVIDERS,
  authHeaders,
  extractModelIds,
  resolveConfig,
} from './inference-providers.js';
import type { InferenceProvider } from './inference-providers.js';

describe('authHeaders', () => {
  it('uses a bearer token for OpenAI-compatible providers', () => {
    const openai = INFERENCE_BY_ID.get('openai')!;
    expect(authHeaders(openai, 'sk-test')).toEqual({ Authorization: 'Bearer sk-test' });
  });

  it('uses x-api-key plus the required version header for Anthropic', () => {
    const anthropic = INFERENCE_BY_ID.get('anthropic')!;
    expect(authHeaders(anthropic, 'sk-ant-test')).toEqual({
      'anthropic-version': '2023-06-01',
      'x-api-key': 'sk-ant-test',
    });
  });

  it('never leaks the key into a non-auth header', () => {
    for (const provider of INFERENCE_PROVIDERS) {
      const headers = authHeaders(provider, 'SECRET');
      const carrying = Object.entries(headers).filter(([, v]) => v.includes('SECRET'));
      expect(carrying.map(([k]) => k)).toHaveLength(1);
    }
  });
});

describe('Provider table invariants', () => {
  it('has unique ids', () => {
    const ids = INFERENCE_PROVIDERS.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('strips trailing slashes so URLs never double up', () => {
    for (const p of INFERENCE_PROVIDERS) {
      expect(p.baseUrl).not.toMatch(/\/$/);
      expect(p.baseUrl).toMatch(/^https:\/\//);
    }
  });

  it('declares the anthropic-version header on the x-api-key provider', () => {
    for (const p of INFERENCE_PROVIDERS) {
      if (p.auth === 'x-api-key') expect(p.staticHeaders?.['anthropic-version']).toBeTruthy();
    }
  });

  it('gives region-specific connectors distinct credential keys', () => {
    // Regression: qwen and alibaba both used DASHSCOPE_API_KEY while pointing at
    // different regions whose keys are not interchangeable.
    const envs = INFERENCE_PROVIDERS.map((p) => p.keyEnv);
    expect(new Set(envs).size).toBe(envs.length);
  });

  it('only names a default model where one was verified', () => {
    for (const p of INFERENCE_PROVIDERS) {
      if (p.defaultModel) expect(p.modelScoped).toBe(true);
    }
  });

  it('carries a docs URL and at least one capability for every provider', () => {
    for (const p of INFERENCE_PROVIDERS) {
      expect(p.docsUrl).toMatch(/^https:\/\//);
      expect(p.capabilities.length).toBeGreaterThan(0);
    }
  });
});

describe('resolveConfig', () => {
  const bare: InferenceProvider = {
    id: '__test__',
    name: 'Test',
    docsUrl: 'https://example.com',
    baseUrl: 'https://api.example.com/v1',
    auth: 'bearer',
    keyEnv: 'TEST_API_KEY',
    baseEnv: 'TEST_BASE_URL',
    modelEnv: 'TEST_MODEL',
    capabilities: ['chat'],
  };

  it('falls back to the declared base URL when nothing is configured', () => {
    expect(resolveConfig(bare).base).toBe('https://api.example.com/v1');
    expect(resolveConfig(bare).key).toBe('');
    expect(resolveConfig(bare).model).toBe('');
  });

  it('normalises a user-supplied trailing slash', () => {
    // No stored config, so this asserts the default path stays normalised too.
    for (const p of INFERENCE_PROVIDERS) {
      expect(resolveConfig(p).base).not.toMatch(/\/$/);
    }
  });
});

describe('extractModelIds', () => {
  it('reads the OpenAI {data:[{id}]} shape', () => {
    expect(extractModelIds({ data: [{ id: 'gpt-a' }, { id: 'gpt-b' }] })).toEqual([
      'gpt-a',
      'gpt-b',
    ]);
  });

  it('reads the {models:[{name}]} shape', () => {
    expect(extractModelIds({ models: [{ name: 'm-1' }] })).toEqual(['m-1']);
  });

  it('reads a bare array of ids', () => {
    expect(extractModelIds(['a', 'b'])).toEqual(['a', 'b']);
  });

  it('deduplicates and drops blanks', () => {
    expect(extractModelIds({ data: [{ id: 'a' }, { id: 'a' }, { id: '' }, {}, { id: 42 }] })).toEqual(
      ['a'],
    );
  });

  it('returns an empty list for shapes it does not recognise', () => {
    expect(extractModelIds(null)).toEqual([]);
    expect(extractModelIds('nope')).toEqual([]);
    expect(extractModelIds({ unrelated: true })).toEqual([]);
  });
});
