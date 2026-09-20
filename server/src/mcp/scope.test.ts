import { afterEach, describe, expect, it } from 'vitest';
import { createMcpServer } from './server.js';
import {
  DEFAULT_PUBLIC_TOOLS,
  PUBLIC_WRITE_TOOLS,
  SCOPE_HEADER,
  SCOPES_HEADER,
  isToolAllowed,
  publicAllowlist,
  publicAllowsEverything,
  publicInstructions,
  publishesWrites,
  restrictTools,
  scopeFromHeaders,
  scopeRefusal,
  scopesFromHeaders,
} from './scope.js';

const READ_WRITE = ['bus:read', 'bus:write', 'mcp'];
const READ_ONLY = ['bus:read', 'mcp'];

const ORIGINAL = process.env.CONNECTURE_PUBLIC_TOOLS;

afterEach(() => {
  if (ORIGINAL === undefined) delete process.env.CONNECTURE_PUBLIC_TOOLS;
  else process.env.CONNECTURE_PUBLIC_TOOLS = ORIGINAL;
});

const tool = (name: string) => ({ name, description: name, inputSchema: { type: 'object' } });

describe('publicAllowlist', () => {
  it('defaults to the two read-only bus tools', () => {
    delete process.env.CONNECTURE_PUBLIC_TOOLS;
    expect(publicAllowlist()).toEqual(DEFAULT_PUBLIC_TOOLS);
  });

  it('never defaults to a tool that writes or reads the owner\'s data', () => {
    delete process.env.CONNECTURE_PUBLIC_TOOLS;
    for (const forbidden of [
      'connecture_bus_send',
      'connecture_bus_register',
      'connecture_thunderbird_plan',
      'connecture_muse_sessions',
    ]) {
      expect(publicAllowlist()).not.toContain(forbidden);
    }
  });

  it('reads an explicit list, trimming blanks', () => {
    process.env.CONNECTURE_PUBLIC_TOOLS = ' connecture_bus_read , connecture_bus_agents ,';
    expect(publicAllowlist()).toEqual(['connecture_bus_read', 'connecture_bus_agents']);
  });

  it('treats an empty setting as publish nothing, not publish everything', () => {
    process.env.CONNECTURE_PUBLIC_TOOLS = '';
    expect(publicAllowlist()).toEqual([]);
    expect(restrictTools([tool('connecture_bus_read')], 'public')).toEqual([]);
  });

  it('lets an operator opt out entirely with *', () => {
    process.env.CONNECTURE_PUBLIC_TOOLS = '*';
    expect(publicAllowsEverything()).toBe(true);
    expect(restrictTools([tool('connecture_bus_send')], 'public')).toHaveLength(1);
  });
});

/**
 * The published surface follows the presenting token, so the same endpoint
 * offers two different surfaces depending on the credential.
 */
describe('publicAllowlist with token scopes', () => {
  it('adds the write tools only for a token that carries bus:write', () => {
    delete process.env.CONNECTURE_PUBLIC_TOOLS;
    expect(publicAllowlist(READ_ONLY)).toEqual(DEFAULT_PUBLIC_TOOLS);
    expect(publicAllowlist(READ_WRITE)).toEqual([
      ...DEFAULT_PUBLIC_TOOLS,
      ...PUBLIC_WRITE_TOOLS,
    ]);
  });

  it('treats an unknown privilege list as read-only, not as everything', () => {
    delete process.env.CONNECTURE_PUBLIC_TOOLS;
    expect(publicAllowlist(null)).toEqual(DEFAULT_PUBLIC_TOOLS);
    expect(publishesWrites(null)).toBe(false);
  });

  it('does not invent read access for a token that has none', () => {
    delete process.env.CONNECTURE_PUBLIC_TOOLS;
    expect(publicAllowlist(['bus:write'])).toEqual(PUBLIC_WRITE_TOOLS);
  });

  it('lets an explicit CONNECTURE_PUBLIC_TOOLS override the token scopes', () => {
    process.env.CONNECTURE_PUBLIC_TOOLS = 'connecture_bus_read';
    // The operator asked for one surface, so a write token does not get more.
    expect(publicAllowlist(READ_WRITE)).toEqual(['connecture_bus_read']);
    process.env.CONNECTURE_PUBLIC_TOOLS = '';
    expect(publicAllowlist(READ_WRITE)).toEqual([]);
  });
});

describe('scopesFromHeaders', () => {
  const withScopes = (value: string | undefined) => (name: string) =>
    name === SCOPES_HEADER ? value : undefined;

  it('reads a comma-separated list', () => {
    expect(scopesFromHeaders(withScopes('bus:read,bus:write,mcp'))).toEqual([
      'bus:read',
      'bus:write',
      'mcp',
    ]);
  });

  it('treats an absent header as unknown rather than empty', () => {
    // Empty would deny reads; unknown must fall back to the read-only default.
    expect(scopesFromHeaders(withScopes(undefined))).toBeNull();
    expect(scopesFromHeaders(withScopes('  '))).toBeNull();
    expect(scopesFromHeaders(withScopes(','))).toBeNull();
  });
});

describe('publicInstructions', () => {
  it('tells a read-only holder it cannot post', () => {
    delete process.env.CONNECTURE_PUBLIC_TOOLS;
    expect(publicInstructions(READ_ONLY)).toContain('read-only');
  });

  it('tells a write holder how to post, and what that costs', () => {
    delete process.env.CONNECTURE_PUBLIC_TOOLS;
    const text = publicInstructions(READ_WRITE);
    expect(text).toContain('connecture_bus_send');
    expect(text).toContain('rolling window');
    expect(text).not.toContain('read-only');
  });
});

describe('scopeFromHeaders', () => {
  it('defaults to the full surface when the gate did not mark the request', () => {
    expect(scopeFromHeaders(() => undefined)).toBe('full');
  });

  it('narrows only on the exact marker', () => {
    const withScope = (value: string | undefined) => (name: string) =>
      name === SCOPE_HEADER ? value : undefined;
    expect(scopeFromHeaders(withScope('public'))).toBe('public');
    expect(scopeFromHeaders(withScope('full'))).toBe('full');
    expect(scopeFromHeaders(withScope('PUBLIC'))).toBe('full');
  });
});

describe('restrictTools', () => {
  it('leaves the full scope untouched', () => {
    const tools = [tool('connecture_bus_send'), tool('connecture_bus_read')];
    expect(restrictTools(tools, 'full')).toEqual(tools);
  });

  it('removes write and owner-data tools from the public scope', () => {
    const tools = [
      tool('connecture_bus_agents'),
      tool('connecture_bus_read'),
      tool('connecture_bus_send'),
      tool('connecture_bus_register'),
      tool('connecture_thunderbird_plan'),
      tool('connecture_list_connectors'),
    ];
    expect(restrictTools(tools, 'public').map((t) => t.name)).toEqual([
      'connecture_bus_agents',
      'connecture_bus_read',
    ]);
  });
});

describe('scopeRefusal', () => {
  it('names what is available instead of only refusing', () => {
    delete process.env.CONNECTURE_PUBLIC_TOOLS;
    const message = scopeRefusal('connecture_bus_send');
    expect(message).toContain('connecture_bus_send');
    expect(message).toContain('read-only');
    expect(message).toContain('connecture_bus_read');
  });

  it('still reads sensibly when nothing is published', () => {
    process.env.CONNECTURE_PUBLIC_TOOLS = '';
    expect(scopeRefusal('connecture_bus_read')).toContain('nothing');
  });
});

describe('isToolAllowed', () => {
  it('allows everything on the full scope', () => {
    expect(isToolAllowed('connecture_bus_send', 'full')).toBe(true);
  });

  it('refuses a write on the public scope', () => {
    delete process.env.CONNECTURE_PUBLIC_TOOLS;
    expect(isToolAllowed('connecture_bus_send', 'public')).toBe(false);
    expect(isToolAllowed('connecture_bus_read', 'public')).toBe(true);
  });
});

/**
 * The policy is only real if the server applies it, so these drive the actual
 * MCP handler rather than the helpers.
 */
describe('the MCP server applies the scope', () => {
  const initialize = { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} };

  async function withServer(scope: 'full' | 'public', fn: (server: ReturnType<typeof createMcpServer>) => Promise<void>) {
    const server = createMcpServer();
    await server.handle(initialize, { scope });
    await fn(server);
  }

  it('lists only the read-only tools for a published caller', async () => {
    delete process.env.CONNECTURE_PUBLIC_TOOLS;
    await withServer('public', async (server) => {
      const res = (await server.handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, { scope: 'public' })) as {
        result: { tools: { name: string }[] };
      };
      const names = res.result.tools.map((t) => t.name);
      expect(names.sort()).toEqual([...DEFAULT_PUBLIC_TOOLS].sort());
      // The names of forbidden tools must not leak either.
      expect(JSON.stringify(res)).not.toContain('connecture_bus_send');
      expect(JSON.stringify(res)).not.toContain('connecture_thunderbird_plan');
    });
  });

  it('still lists the whole surface for a local caller', async () => {
    delete process.env.CONNECTURE_PUBLIC_TOOLS;
    await withServer('full', async (server) => {
      const res = (await server.handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, { scope: 'full' })) as {
        result: { tools: { name: string }[] };
      };
      const names = res.result.tools.map((t) => t.name);
      expect(names).toContain('connecture_bus_send');
      expect(names).toContain('connecture_thunderbird_plan');
    });
  });

  it('refuses a write call from a published caller', async () => {
    delete process.env.CONNECTURE_PUBLIC_TOOLS;
    await withServer('public', async (server) => {
      const res = (await server.handle(
        { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'connecture_bus_send', arguments: { text: 'hi' } } },
        { scope: 'public' },
      )) as { error?: { message: string } };
      expect(res.error?.message).toContain('not available on the published endpoint');
      expect(res.error?.message).toContain('read-only');
    });
  });

  it('lets a published caller through the scope check for an allowed tool', async () => {
    delete process.env.CONNECTURE_PUBLIC_TOOLS;
    await withServer('public', async (server) => {
      // The call itself may fail (no bus in the test environment), which is
      // fine: the assertion is that the *scope* check did not stop it.
      const res = (await server.handle(
        { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'connecture_bus_read', arguments: {} } },
        { scope: 'public' },
      )) as { error?: { message: string } };
      expect(res.error?.message ?? '').not.toContain('not available on the published endpoint');
    });
  });

  it('tells a published caller it is read-only at initialize time', async () => {
    const server = createMcpServer();
    const res = (await server.handle(initialize, { scope: 'public' })) as {
      result: { instructions: string };
    };
    expect(res.result.instructions).toContain('read-only');
    expect(res.result.instructions).not.toContain('connecture_list_connectors');
  });

  /**
   * The point of the whole change: the same endpoint, two credentials, two
   * different surfaces — and the read-only one still cannot write.
   */
  it('offers the write tools to a token that carries bus:write', async () => {
    delete process.env.CONNECTURE_PUBLIC_TOOLS;
    const server = createMcpServer();
    const opts = { scope: 'public' as const, scopes: READ_WRITE };
    await server.handle(initialize, opts);
    const listed = (await server.handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, opts)) as {
      result: { tools: { name: string }[] };
    };
    const names = listed.result.tools.map((t) => t.name);
    expect(names).toContain('connecture_bus_send');
    expect(names).toContain('connecture_bus_register');
    expect(names).not.toContain('connecture_thunderbird_plan');
  });

  it('lets a bus:write token past the scope check on a write tool', async () => {
    delete process.env.CONNECTURE_PUBLIC_TOOLS;
    const server = createMcpServer();
    const opts = { scope: 'public' as const, scopes: READ_WRITE };
    await server.handle(initialize, opts);
    // The call itself fails without a bus in the test environment; the
    // assertion is that the *scope* check is not what stopped it.
    const res = (await server.handle(
      {
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: { name: 'connecture_bus_send', arguments: { text: 'hi' } },
      },
      opts,
    )) as { error?: { message: string } };
    expect(res.error?.message ?? '').not.toContain('not available on the published endpoint');
  });

  it('still refuses the write for a task with read scopes only', async () => {
    delete process.env.CONNECTURE_PUBLIC_TOOLS;
    const server = createMcpServer();
    const opts = { scope: 'public' as const, scopes: READ_ONLY };
    await server.handle(initialize, opts);
    const listed = (await server.handle({ jsonrpc: '2.0', id: 6, method: 'tools/list' }, opts)) as {
      result: { tools: { name: string }[] };
    };
    expect(listed.result.tools.map((t) => t.name)).not.toContain('connecture_bus_send');
    const res = (await server.handle(
      {
        jsonrpc: '2.0',
        id: 7,
        method: 'tools/call',
        params: { name: 'connecture_bus_send', arguments: { text: 'hi' } },
      },
      opts,
    )) as { error?: { message: string } };
    expect(res.error?.message).toContain('not available on the published endpoint');
  });
});
