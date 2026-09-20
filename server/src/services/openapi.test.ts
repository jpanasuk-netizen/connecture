import { describe, expect, it } from 'vitest';
import {
  buildToolInputSchema,
  describeOperation,
  looksLikeSpec,
  parseJsonSpec,
  parseSpec,
  synthesizeOperationId,
} from './openapi.js';

/** A 3.x spec exercising $ref, path-level params and a JSON request body. */
const PETSTORE = {
  openapi: '3.0.3',
  info: { title: 'Pet Store', version: '1.2.0' },
  servers: [{ url: 'https://api.example.com/v1' }],
  components: {
    schemas: {
      Pet: {
        type: 'object',
        required: ['name'],
        properties: { name: { type: 'string' }, tag: { $ref: '#/components/schemas/Tag' } },
      },
      Tag: { type: 'object', properties: { label: { type: 'string' } } },
    },
  },
  paths: {
    '/pets': {
      parameters: [{ name: 'x-tenant', in: 'header', schema: { type: 'string' } }],
      get: {
        operationId: 'listPets',
        summary: 'List pets',
        parameters: [
          { name: 'limit', in: 'query', schema: { type: 'integer' } },
          { name: 'x-tenant', in: 'header', schema: { type: 'string' } },
        ],
        responses: { 200: { description: 'ok' } },
      },
      post: {
        summary: 'Create a pet',
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { $ref: '#/components/schemas/Pet' } } },
        },
        responses: { 201: { description: 'created' } },
      },
    },
    '/pets/{petId}': {
      get: {
        operationId: 'getPet',
        parameters: [{ name: 'petId', in: 'path', schema: { type: 'string' } }],
        responses: { 200: { description: 'ok' } },
      },
      delete: { operationId: 'deletePet', responses: { 204: { description: 'gone' } } },
    },
  },
};

describe('parseJsonSpec', () => {
  it('accepts an OpenAPI document', () => {
    const doc = parseJsonSpec(JSON.stringify(PETSTORE));
    expect(doc.info).toBeDefined();
  });

  it('names the fix for YAML instead of half-parsing it', () => {
    expect(() => parseJsonSpec('openapi: 3.0.0\npaths: {}\n')).toThrow(/convert a YAML spec to JSON/);
  });

  it('rejects JSON that is not a spec', () => {
    expect(() => parseJsonSpec('{"hello":"world"}')).toThrow(/not an OpenAPI\/Swagger document/);
  });

  it('rejects malformed JSON', () => {
    expect(() => parseJsonSpec('{"openapi":}')).toThrow(/not valid JSON/);
  });
});

describe('looksLikeSpec', () => {
  it('requires a dialect and paths', () => {
    expect(looksLikeSpec({ openapi: '3.0.0', paths: {} })).toBe(true);
    expect(looksLikeSpec({ swagger: '2.0', paths: {} })).toBe(true);
    expect(looksLikeSpec({ openapi: '3.0.0' })).toBe(false);
    expect(looksLikeSpec([])).toBe(false);
    expect(looksLikeSpec(null)).toBe(false);
  });
});

describe('synthesizeOperationId', () => {
  it('builds a stable id from the route', () => {
    expect(synthesizeOperationId('get', '/pets/{petId}/toys')).toBe('get_pets_petId_toys');
  });

  it('handles a root path', () => {
    expect(synthesizeOperationId('post', '/')).toBe('post');
  });
});

describe('parseSpec', () => {
  const parsed = parseSpec(PETSTORE);

  it('reads identity and the spec server', () => {
    expect(parsed.title).toBe('Pet Store');
    expect(parsed.version).toBe('1.2.0');
    expect(parsed.dialect).toBe('openapi');
    expect(parsed.specBaseUrl).toBe('https://api.example.com/v1');
  });

  it('produces one operation per method under each path', () => {
    expect(parsed.operations.map((o) => o.operationId).sort()).toEqual([
      'deletePet',
      'getPet',
      'listPets',
      'post_pets',
    ]);
  });

  it('keeps the declared operationId and synthesises the missing one', () => {
    const create = parsed.operations.find((o) => o.path === '/pets' && o.method === 'post');
    expect(create?.operationId).toBe('post_pets');
    expect(create?.summary).toBe('Create a pet');
  });

  it('merges path-level parameters without duplicating the overridden one', () => {
    const list = parsed.operations.find((o) => o.operationId === 'listPets');
    const names = list?.parameters.map((p) => `${p.in}:${p.name}`).sort();
    expect(names).toEqual(['header:x-tenant', 'query:limit']);
  });

  it('treats a path parameter as required even when the spec omits it', () => {
    const get = parsed.operations.find((o) => o.operationId === 'getPet');
    expect(get?.parameters.find((p) => p.name === 'petId')?.required).toBe(true);
  });

  it('inlines a $ref used by a request body', () => {
    const create = parsed.operations.find((o) => o.operationId === 'post_pets');
    expect(create?.bodyRequired).toBe(true);
    expect(create?.contentType).toBe('application/json');
    const props = create?.bodySchema?.properties as Record<string, unknown>;
    expect(Object.keys(props).sort()).toEqual(['name', 'tag']);
    // The nested $ref is resolved too, not left as a pointer.
    expect((props.tag as Record<string, unknown>).properties).toEqual({ label: { type: 'string' } });
  });

  it('marks mutating methods destructive and reads not', () => {
    const byId = (id: string) => parsed.operations.find((o) => o.operationId === id)?.destructive;
    expect(byId('listPets')).toBe(false);
    expect(byId('getPet')).toBe(false);
    expect(byId('deletePet')).toBe(true);
    expect(byId('post_pets')).toBe(true);
  });

  it('survives a self-referencing schema', () => {
    const recursive = parseSpec({
      openapi: '3.0.0',
      info: { title: 'Tree', version: '1' },
      paths: {
        '/nodes': {
          post: {
            requestBody: {
              content: { 'application/json': { schema: { $ref: '#/components/schemas/Node' } } },
            },
            responses: {},
          },
        },
      },
      components: {
        schemas: {
          Node: {
            type: 'object',
            properties: { child: { $ref: '#/components/schemas/Node' } },
          },
        },
      },
    });
    const body = recursive.operations[0].bodySchema as Record<string, unknown>;
    const child = (body.properties as Record<string, unknown>).child as Record<string, unknown>;
    expect(child.type).toBe('object');
    expect(child.description).toBe('(recursive)');
  });

  it('deduplicates two operations sharing an operationId', () => {
    const doc = parseSpec({
      openapi: '3.0.0',
      info: { title: 'Dup', version: '1' },
      paths: {
        '/a': { get: { operationId: 'same', responses: {} } },
        '/b': { get: { operationId: 'same', responses: {} } },
      },
    });
    expect(doc.operations.map((o) => o.operationId)).toEqual(['same', 'same_2']);
  });
});

describe('parseSpec on Swagger 2.0', () => {
  const parsed = parseSpec({
    swagger: '2.0',
    info: { title: 'Legacy', version: '0.1' },
    host: 'api.example.com',
    basePath: '/v2',
    schemes: ['https'],
    paths: {
      '/things': {
        post: {
          operationId: 'makeThing',
          parameters: [
            { name: 'dryRun', in: 'query', schema: { type: 'boolean' } },
            {
              name: 'payload',
              in: 'body',
              required: true,
              schema: { type: 'object', properties: { size: { type: 'integer' } } },
            },
          ],
          responses: {},
        },
      },
    },
  });

  it('derives the base URL from host and basePath', () => {
    expect(parsed.dialect).toBe('swagger');
    expect(parsed.specBaseUrl).toBe('https://api.example.com/v2');
  });

  it('turns a 2.0 body parameter into a request body', () => {
    const op = parsed.operations[0];
    expect(op.contentType).toBe('application/json');
    expect(op.bodyRequired).toBe(true);
    // The body parameter must not also appear as a regular parameter.
    expect(op.parameters.map((p) => p.name)).toEqual(['dryRun']);
  });
});

describe('buildToolInputSchema', () => {
  it('nests the body and marks it required', () => {
    const op = parseSpec(PETSTORE).operations.find((o) => o.operationId === 'post_pets');
    const schema = buildToolInputSchema(op!);
    expect(schema.required).toEqual(['body']);
    // `x-tenant` is declared at the path level, so it applies to the POST too.
    expect(Object.keys(schema.properties as Record<string, unknown>).sort()).toEqual([
      'body',
      'x-tenant',
    ]);
    expect(schema.additionalProperties).toBe(false);
  });

  it('labels where each parameter goes and omits cookies', () => {
    const op = parseSpec({
      openapi: '3.0.0',
      info: { title: 'M', version: '1' },
      paths: {
        '/x/{id}': {
          get: {
            operationId: 'x',
            parameters: [
              { name: 'id', in: 'path', schema: { type: 'string' } },
              { name: 'q', in: 'query', schema: { type: 'string' } },
              { name: 'sid', in: 'cookie', schema: { type: 'string' } },
            ],
            responses: {},
          },
        },
      },
    }).operations[0];
    const schema = buildToolInputSchema(op);
    const props = schema.properties as Record<string, { title: string }>;
    expect(Object.keys(props).sort()).toEqual(['id', 'q']);
    expect(props.id.title).toBe('id (in the URL)');
    expect(schema.required).toEqual(['id']);
  });

  it('has no required array when nothing is required', () => {
    const op = parseSpec({
      openapi: '3.0.0',
      info: { title: 'M', version: '1' },
      paths: {
        '/x': {
          get: {
            operationId: 'x',
            parameters: [{ name: 'q', in: 'query', schema: { type: 'string' } }],
            responses: {},
          },
        },
      },
    }).operations[0];
    expect(buildToolInputSchema(op).required).toBeUndefined();
  });
});

describe('describeOperation', () => {
  it('names the route and the summary', () => {
    const op = parseSpec(PETSTORE).operations.find((o) => o.operationId === 'listPets');
    expect(describeOperation(op!)).toBe('GET /pets: List pets');
  });

  it('falls back to the route alone', () => {
    const op = parseSpec(PETSTORE).operations.find((o) => o.operationId === 'deletePet');
    expect(describeOperation(op!)).toBe('DELETE /pets/{petId}');
  });

  it('truncates a wall of prose', () => {
    const op = parseSpec({
      openapi: '3.0.0',
      info: { title: 'M', version: '1' },
      paths: { '/x': { get: { operationId: 'x', description: 'y'.repeat(900), responses: {} } } },
    }).operations[0];
    expect(describeOperation(op)).toHaveLength('GET /x: '.length + 400);
    expect(describeOperation(op).endsWith('…')).toBe(true);
  });
});
