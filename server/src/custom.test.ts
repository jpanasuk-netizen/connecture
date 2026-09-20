import { describe, expect, it } from 'vitest';
import {
  authFieldsFor,
  authHeadersFor,
  authQueryFor,
  credentialFields,
  customStore,
  slugifyId,
  validateCustomConnector,
} from './custom.js';
import type { CustomConnectorDef } from './types.js';

function mcpDef(over: Partial<CustomConnectorDef> = {}): CustomConnectorDef {
  return {
    id: 'remote',
    name: 'Remote MCP',
    description: '',
    category: 'platform',
    kind: 'mcp',
    mcp: { transport: 'streamableHttp', url: 'https://mcp.example.com/mcp' },
    createdAt: '',
    updatedAt: '',
    ...over,
  };
}

function apiDef(over: Partial<CustomConnectorDef> = {}): CustomConnectorDef {
  return {
    id: 'crm',
    name: 'CRM',
    description: '',
    category: 'platform',
    kind: 'api',
    api: { baseUrl: 'https://api.crm.example.com', specUrl: 'https://api.crm.example.com/openapi.json', auth: { scheme: 'bearer' } },
    createdAt: '',
    updatedAt: '',
    ...over,
  };
}

describe('slugifyId', () => {
  it('makes an id safe for tool names', () => {
    expect(slugifyId('My CRM!')).toBe('my_crm');
    expect(slugifyId('   spaced out  ')).toBe('spaced_out');
    expect(slugifyId('///')).toBe('connector');
  });

  it('caps the length', () => {
    expect(slugifyId('a'.repeat(80))).toHaveLength(48);
  });
});

describe('customStore id reservation', () => {
  it('never hands a builtin id to an added connector', () => {
    // A custom `muse` would shadow the builtin in every lookup.
    expect(customStore.isTaken('muse')).toBe(true);
    expect(customStore.isTaken('definitely-not-a-builtin')).toBe(false);
  });
});

describe('validateCustomConnector', () => {
  it('accepts a hosted streamableHttp MCP server', () => {
    expect(validateCustomConnector(mcpDef()).ok).toBe(true);
  });

  it('accepts a stdio MCP server', () => {
    const result = validateCustomConnector(
      mcpDef({ mcp: { transport: 'stdio', command: 'npx', args: ['-y', 'some-server'] } }),
    );
    expect(result.ok).toBe(true);
  });

  it('requires a command for stdio rather than a url', () => {
    const result = validateCustomConnector(
      mcpDef({ mcp: { transport: 'stdio', url: 'https://ignored.example.com' } }),
    );
    expect(result.ok).toBe(false);
    expect(result.errors.join()).toMatch(/mcp\.command is required/);
  });

  it('requires an absolute http(s) url', () => {
    const result = validateCustomConnector(
      mcpDef({ mcp: { transport: 'streamableHttp', url: 'mcp.example.com/mcp' } }),
    );
    expect(result.ok).toBe(false);
    expect(result.errors.join()).toMatch(/must start with http/);
  });

  it('rejects an unknown transport', () => {
    const result = validateCustomConnector(
      mcpDef({ mcp: { transport: 'websocket' as 'stdio', command: 'x' } }),
    );
    expect(result.ok).toBe(false);
  });

  it('needs a base URL and some spec for an API connector', () => {
    expect(validateCustomConnector(apiDef()).ok).toBe(true);
    const bare = validateCustomConnector(apiDef({ api: { baseUrl: 'https://x.example.com', auth: { scheme: 'none' } } }));
    expect(bare.ok).toBe(false);
    expect(bare.errors.join()).toMatch(/provide an OpenAPI spec URL, or paste a spec/);
  });

  it('accepts a pasted spec instead of a URL', () => {
    const result = validateCustomConnector(
      apiDef({
        api: { baseUrl: 'https://x.example.com', spec: { openapi: '3.0.0' }, auth: { scheme: 'none' } },
      }),
    );
    expect(result.ok).toBe(true);
  });

  it('requires a name and a known category', () => {
    expect(validateCustomConnector(mcpDef({ name: '  ' })).ok).toBe(false);
    const bad = validateCustomConnector(mcpDef({ category: 'nonsense' as 'platform' }));
    expect(bad.errors.join()).toMatch(/category must be one of/);
  });

  it('rejects a kind that is neither mcp nor api', () => {
    expect(validateCustomConnector({ name: 'x', kind: 'builtin' as 'mcp' }).ok).toBe(false);
  });
});

describe('credentialFields', () => {
  it('asks for a token only when the MCP server needs one', () => {
    expect(credentialFields(mcpDef())).toEqual([]);
    expect(credentialFields(mcpDef({ mcp: { transport: 'streamableHttp', url: 'https://x.example.com', authHeader: true } })).map((f) => f.key)).toEqual([
      'MCP_TOKEN',
    ]);
  });

  it('follows the API auth scheme', () => {
    expect(credentialFields(apiDef()).map((f) => f.key)).toEqual(['API_TOKEN']);
    expect(
      credentialFields(apiDef({ api: { baseUrl: 'https://x.example.com', auth: { scheme: 'apiKey' } } })).map(
        (f) => f.key,
      ),
    ).toEqual(['API_KEY']);
    expect(
      credentialFields(apiDef({ api: { baseUrl: 'https://x.example.com', auth: { scheme: 'basic' } } })).map(
        (f) => f.key,
      ),
    ).toEqual(['API_USERNAME', 'API_PASSWORD']);
    expect(
      credentialFields(apiDef({ api: { baseUrl: 'https://x.example.com', auth: { scheme: 'none' } } })),
    ).toEqual([]);
  });

  it('honours explicit key names', () => {
    const fields = credentialFields(
      apiDef({ api: { baseUrl: 'https://x.example.com', auth: { scheme: 'bearer' }, tokenKey: 'STRIPE_KEY' } }),
    );
    expect(fields[0].key).toBe('STRIPE_KEY');
    expect(authFieldsFor(apiDef({ api: { baseUrl: 'https://x.example.com', auth: { scheme: 'bearer' }, tokenKey: 'STRIPE_KEY' } }))[0].label).toBe('Access token');
  });
});

describe('authHeadersFor', () => {
  it('sends nothing when no credential is stored', () => {
    expect(authHeadersFor(apiDef(), {})).toEqual({});
  });

  it('builds a bearer header', () => {
    expect(authHeadersFor(apiDef(), { API_TOKEN: 't0ken' })).toEqual({ Authorization: 'Bearer t0ken' });
  });

  it('uses the declared header name for an api key', () => {
    const def = apiDef({
      api: { baseUrl: 'https://x.example.com', auth: { scheme: 'apiKey', name: 'X-Goog-Api-Key' } },
    });
    expect(authHeadersFor(def, { API_KEY: 'k' })).toEqual({ 'X-Goog-Api-Key': 'k' });
  });

  it('keeps a query-string api key out of the headers', () => {
    const def = apiDef({
      api: { baseUrl: 'https://x.example.com', auth: { scheme: 'apiKey', in: 'query', name: 'key' } },
    });
    expect(authHeadersFor(def, { API_KEY: 'k' })).toEqual({});
    expect(authQueryFor(def, { API_KEY: 'k' })).toEqual({ key: 'k' });
  });

  it('base64s basic credentials', () => {
    const def = apiDef({ api: { baseUrl: 'https://x.example.com', auth: { scheme: 'basic' } } });
    expect(authHeadersFor(def, { API_USERNAME: 'alice', API_PASSWORD: 'pw' })).toEqual({
      Authorization: `Basic ${Buffer.from('alice:pw').toString('base64')}`,
    });
  });

  it('merges configured static headers with the auth header', () => {
    const def = mcpDef({
      mcp: {
        transport: 'streamableHttp',
        url: 'https://x.example.com',
        headers: { 'X-Org': 'acme' },
        authHeader: true,
      },
    });
    expect(authHeadersFor(def, { MCP_TOKEN: 'tok' })).toEqual({
      'X-Org': 'acme',
      Authorization: 'Bearer tok',
    });
  });

  it('never appends a query parameter for a non-apiKey scheme', () => {
    expect(authQueryFor(mcpDef(), { MCP_TOKEN: 'tok' })).toEqual({});
  });
});
