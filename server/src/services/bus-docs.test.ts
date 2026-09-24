import { describe, expect, it } from 'vitest';
import {
  PUBLIC_BUS_BASE,
  RATE_LIMIT_DEFAULT,
  RATE_WINDOW_SECONDS_DEFAULT,
  connectorBrief,
  docsHtml,
  openApiDocument,
} from './bus-docs.js';

const PUBLIC = 'https://connecture.example.com';

describe('connectorBrief', () => {
  const brief = connectorBrief({ baseUrl: PUBLIC });

  it('is markdown, since the reader is an agent asked to build the connector', () => {
    expect(brief.startsWith('# ')).toBe(true);
    expect(brief).toContain('```json');
  });

  it('spells out both ways to present the token', () => {
    expect(brief).toContain('Authorization: Bearer <token>');
    expect(brief).toContain(`?token=<token>`);
  });

  it('states the base URL up front, so relative paths are unambiguous', () => {
    expect(brief).toContain(`**Base URL:** ${PUBLIC}`);
  });

  it('names every published endpoint a builder has to call', () => {
    for (const path of ['/health', '/agents', '/messages', '']) {
      expect(brief).toContain(`GET ${PUBLIC_BUS_BASE}${path}\``);
    }
  });

  it('documents both writes, since the brief is the whole contract', () => {
    expect(brief).toContain(`POST ${PUBLIC_BUS_BASE}/messages\``);
    expect(brief).toContain(`POST ${PUBLIC_BUS_BASE}/register\``);
    expect(brief).toContain('bus:write');
  });

  it('states plainly that `from` proves nothing about who sent it', () => {
    // A builder that treats `from` as authenticated identity builds the wrong thing.
    expect(brief).toContain('a claim, not an identity');
  });

  it('warns that posting is destructive to older traffic and cannot be undone', () => {
    expect(brief).toContain('no delete');
    expect(brief).toContain('There is no unregister');
  });

  it('separates 401 from 403, because only one is fixed by a new token', () => {
    const errors = brief.slice(brief.indexOf('## Errors'));
    expect(errors).toContain('`403`');
    expect(errors).toContain('`413`');
  });

  it('explains that the MCP surface follows the token scopes', () => {
    // One row per scope, because the surface is the union of what the token
    // carries rather than a read/write pair.
    expect(brief).toContain('| \`bus:read\` |');
    expect(brief).toContain('| \`vault:read\` |');
    expect(brief).toContain('connecture_bus_send');
  });

  it('warns that registration messages have no `from` field', () => {
    // The one shape that silently breaks a naive parser.
    expect(brief).toContain('has no `from`');
    expect(brief).toContain('`agent`');
  });

  it('describes the values the parser must expect', () => {
    expect(brief).toContain('Unix seconds');
    expect(brief).toContain('`since`');
  });

  it('states the read-only boundary and the window limit', () => {
    expect(brief).toContain('405');
    expect(brief).toContain('1–50');
  });

  it('uses the public host in the copy-and-paste examples', () => {
    // A builder copies these verbatim, so a path that only resolves on the
    // owner's machine would be a trap.
    expect(brief).toContain(`${PUBLIC}/bus?format=text`);
    expect(brief).toContain(`${PUBLIC}/bus/agents?token=<token>`);
  });

  it('still produces a usable brief with no base URL', () => {
    const relative = connectorBrief({ baseUrl: null });
    expect(relative).toContain('GET /bus/agents');
    expect(relative).not.toContain('//bus');
  });

  it('does not carry a real secret, only a placeholder', () => {
    expect(brief).toContain('<token>');
    expect(brief).not.toContain('ct_');
  });

  it('states the rate limit, since a builder has to poll rather than loop', () => {
    expect(brief).toContain(`${RATE_LIMIT_DEFAULT} requests per ${RATE_WINDOW_SECONDS_DEFAULT}`);
    expect(brief).toContain('429');
    expect(brief).toContain('Retry-After');
  });

  it('documents one error shape, so a client needs one branch', () => {
    const errors = brief.slice(brief.indexOf('## Errors'));
    expect(errors).toContain('`401`');
    expect(errors).toContain('`429`');
    expect(errors).toContain('`502`');
    expect(brief).toContain('one field, `error`');
  });
});

describe('openApiDocument', () => {
  it('describes the brief without requiring auth, because building starts there', () => {
    const spec = openApiDocument(PUBLIC) as {
      paths: Record<string, unknown>;
      components: { securitySchemes: Record<string, unknown> };
    };
    expect(Object.keys(spec.paths)).toContain(`${PUBLIC_BUS_BASE}/brief`);
    expect(Object.keys(spec.paths)).toContain(`${PUBLIC_BUS_BASE}/openapi.json`.replace('/openapi.json', ''));
    expect(spec.components.securitySchemes).toHaveProperty('busToken');
  });

  it('uses the public host as the server URL', () => {
    const spec = openApiDocument(PUBLIC) as { servers: { url: string }[] };
    expect(spec.servers[0].url).toBe(PUBLIC);
  });

  it('describes every published path, including the descriptive ones', () => {
    const spec = openApiDocument(PUBLIC) as { paths: Record<string, unknown> };
    for (const path of [
      `${PUBLIC_BUS_BASE}`,
      `${PUBLIC_BUS_BASE}/health`,
      `${PUBLIC_BUS_BASE}/agents`,
      `${PUBLIC_BUS_BASE}/messages`,
      `${PUBLIC_BUS_BASE}/brief`,
      `${PUBLIC_BUS_BASE}/docs`,
      `${PUBLIC_BUS_BASE}/openapi.json`,
    ]) {
      expect(spec.paths).toHaveProperty(path);
    }
  });

  it('declares auth per operation, not globally, so reading the spec does not look gated', () => {
    const spec = openApiDocument(PUBLIC) as {
      paths: Record<string, { get: { security: unknown[] } }>;
      security?: unknown;
    };
    // A global optional `security` would make every path ambiguous.
    expect(spec.security).toBeUndefined();
    expect(spec.paths[`${PUBLIC_BUS_BASE}/agents`].get.security).toEqual([{ busToken: [] }]);
    for (const open of ['/brief', '/docs', '/openapi.json']) {
      expect(spec.paths[`${PUBLIC_BUS_BASE}${open}`].get.security).toEqual([]);
    }
  });

  it('only promises a 401 where a token is actually required', () => {
    const spec = openApiDocument(PUBLIC) as {
      paths: Record<string, { get: { responses: Record<string, unknown> } }>;
    };
    expect(spec.paths[`${PUBLIC_BUS_BASE}/brief`].get.responses).not.toHaveProperty('401');
    expect(spec.paths[`${PUBLIC_BUS_BASE}/health`].get.responses).toHaveProperty('401');
  });

  it('declares both write paths, with the scope they need', () => {
    const spec = openApiDocument(PUBLIC) as {
      paths: Record<string, { post?: { security: unknown[]; responses: Record<string, unknown> } }>;
    };
    for (const path of [`${PUBLIC_BUS_BASE}/messages`, `${PUBLIC_BUS_BASE}/register`]) {
      const post = spec.paths[path].post;
      expect(post).toBeDefined();
      expect(post?.security).toEqual([{ busToken: [] }]);
      // A valid token without the scope is 403, which is a different fix from 401.
      expect(post?.responses).toHaveProperty('403');
      expect(post?.responses).toHaveProperty('401');
      expect(post?.responses).toHaveProperty('201');
    }
  });

  it('keeps both methods on a path that serves both, instead of the second overwriting the first', () => {
    const spec = openApiDocument(PUBLIC) as {
      paths: Record<string, { get?: unknown; post?: unknown }>;
    };
    expect(spec.paths[PUBLIC_BUS_BASE].get).toBeDefined();
    expect(spec.paths[PUBLIC_BUS_BASE].post).toBeDefined();
    expect(spec.paths[`${PUBLIC_BUS_BASE}/messages`].get).toBeDefined();
    expect(spec.paths[`${PUBLIC_BUS_BASE}/messages`].post).toBeDefined();
  });

  it('does not promise a 403 on a read, where there is no scope to lack', () => {
    const spec = openApiDocument(PUBLIC) as {
      paths: Record<string, { get: { responses: Record<string, unknown> } }>;
    };
    expect(spec.paths[`${PUBLIC_BUS_BASE}/agents`].get.responses).not.toHaveProperty('403');
  });

  it('describes the write body, since a builder cannot guess the field names', () => {
    const spec = openApiDocument(PUBLIC) as {
      paths: Record<string, { post: { requestBody: { content: Record<string, { example: unknown }> } } }>;
    };
    const body = spec.paths[`${PUBLIC_BUS_BASE}/messages`].post.requestBody;
    expect(body.content['application/json'].example).toHaveProperty('from');
    expect(body.content['application/json'].example).toHaveProperty('text');
  });

  it('names the rate limit and its status code', () => {
    const spec = openApiDocument(PUBLIC) as {
      info: { description: string };
      paths: Record<string, { get: { responses: Record<string, unknown> } }>;
    };
    expect(spec.info.description).toContain(
      `${RATE_LIMIT_DEFAULT} requests per ${RATE_WINDOW_SECONDS_DEFAULT}s`,
    );
    expect(spec.paths[`${PUBLIC_BUS_BASE}`].get.responses).toHaveProperty('429');
  });
});

describe('docsHtml', () => {
  it('links the brief, since that is what a connector builder needs first', () => {
    expect(docsHtml({ baseUrl: PUBLIC })).toContain(`href="${PUBLIC_BUS_BASE}/brief"`);
  });

  it('escapes what it interpolates', () => {
    const html = docsHtml({ baseUrl: 'https://x.test/?a=<script>' });
    expect(html).not.toContain('<script>');
  });

  it('marks which endpoints need a token, instead of making the reader infer it', () => {
    const html = docsHtml({ baseUrl: PUBLIC });
    expect(html).toContain('>open<');
    expect(html).toContain('>token<');
  });

  it('marks the write endpoints as needing the write scope, not just any token', () => {
    const html = docsHtml({ baseUrl: PUBLIC });
    expect(html).toContain('>bus:write<');
    expect(html).toContain(`POST ${PUBLIC_BUS_BASE}/messages`);
  });

  it('states the rate limit', () => {
    expect(docsHtml({ baseUrl: PUBLIC })).toContain(
      `${RATE_LIMIT_DEFAULT} requests per ${RATE_WINDOW_SECONDS_DEFAULT}s`,
    );
  });
});
