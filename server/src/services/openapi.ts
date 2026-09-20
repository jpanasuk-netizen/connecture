import type { ApiAuthSpec } from '../types.js';

/**
 * OpenAPI → callable operations.
 *
 * The point of the whole exercise is to turn a documented API into tools an
 * agent can call without anyone hand-writing a wrapper: read the spec, expose
 * each operation with a JSON Schema for its inputs, and build the request at
 * call time.
 *
 * JSON specs only. YAML is extremely common for OpenAPI, but this project has
 * no YAML dependency and adding one is a decision for its owner, not a detail
 * to slip in — a YAML document produces a clear error naming the fix instead of
 * a half-parsed spec.
 */

export interface ApiParameter {
  name: string;
  in: 'path' | 'query' | 'header' | 'cookie';
  required: boolean;
  description?: string;
  schema?: Record<string, unknown>;
}

export interface ApiOperation {
  /** Stable identity for the operation; falls back to method+path when absent. */
  operationId: string;
  method: 'get' | 'post' | 'put' | 'patch' | 'delete' | 'head' | 'options' | 'trace';
  path: string;
  summary: string;
  description: string;
  deprecated: boolean;
  parameters: ApiParameter[];
  bodySchema?: Record<string, unknown>;
  bodyRequired: boolean;
  contentType?: string;
  /**
   * `path` when the operation must not be invoked without a human in the loop
   * seeing it. Derived from the method, not from the spec's prose.
   */
  destructive: boolean;
}

export interface ParsedSpec {
  title: string;
  version: string;
  /** `openapi` for 3.x, `swagger` for 2.0 — the source key, kept verbatim. */
  dialect: string;
  specVersion: string;
  /** The spec's own server URL, informational: the connector's baseUrl wins. */
  specBaseUrl: string | null;
  operations: ApiOperation[];
}

const METHODS = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options', 'trace'] as const;
type Method = (typeof METHODS)[number];

/** Paths whose operations can change or destroy data. */
function isDestructive(method: Method): boolean {
  return method !== 'get' && method !== 'head' && method !== 'options';
}

/** Candidate locations for a spec, in the order most servers actually use. */
export const SPEC_CANDIDATES = [
  '/openapi.json',
  '/swagger.json',
  '/.well-known/openapi.json',
  '/api/openapi.json',
  '/api-docs',
  '/v3/api-docs',
  '/docs/openapi.json',
];

function trimSlash(url: string): string {
  return url.replace(/\/+$/, '');
}

/** A spec is JSON we can use if it declares a dialect and has paths. */
export function looksLikeSpec(doc: unknown): doc is Record<string, unknown> {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return false;
  const d = doc as Record<string, unknown>;
  return (typeof d.openapi === 'string' || typeof d.swagger === 'string') && typeof d.paths === 'object';
}

export function parseJsonSpec(text: string): Record<string, unknown> {
  const trimmed = text.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) {
    throw new Error(
      'that does not look like a JSON OpenAPI document — convert a YAML spec to JSON, or point at the JSON endpoint (commonly /openapi.json)',
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    throw new Error(`spec is not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!looksLikeSpec(parsed)) {
    throw new Error('that JSON is not an OpenAPI/Swagger document (no `openapi` or `swagger` key, or no `paths`)');
  }
  return parsed;
}

/** Resolve a local `#/...` JSON pointer. Remote refs are left alone. */
function resolvePointer(doc: Record<string, unknown>, ref: string): unknown {
  if (!ref.startsWith('#/')) return undefined; // remote refs are out of scope
  let node: unknown = doc;
  for (const rawPart of ref.slice(2).split('/')) {
    const part = rawPart.replace(/~1/g, '/').replace(/~0/g, '~');
    if (!node || typeof node !== 'object') return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return node;
}

/**
 * Inline `$ref`s, with a depth cap and a cycle guard.
 *
 * A recursive schema (a tree node referencing itself) is normal in real specs,
 * so hitting one is not an error — it becomes an opaque object rather than an
 * infinite expansion.
 */
function deref(
  node: unknown,
  doc: Record<string, unknown>,
  depth = 0,
  seen: Set<string> = new Set(),
): Record<string, unknown> | undefined {
  if (!node || typeof node !== 'object') return undefined;
  const obj = node as Record<string, unknown>;

  const ref = obj['$ref'];
  if (typeof ref === 'string') {
    if (seen.has(ref) || depth > 8) return { type: 'object', description: '(recursive)' };
    const target = resolvePointer(doc, ref);
    if (!target) return { type: 'object', description: `(unresolved ${ref})` };
    const nextSeen = new Set(seen);
    nextSeen.add(ref);
    const inlined = deref(target, doc, depth + 1, nextSeen) ?? {};
    // Siblings of $ref are ignored by the spec, but descriptions are useful.
    if (typeof obj.description === 'string' && !inlined.description) {
      inlined.description = obj.description;
    }
    return inlined;
  }

  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (key === 'properties' && value && typeof value === 'object') {
      const props: Record<string, unknown> = {};
      for (const [name, schema] of Object.entries(value as Record<string, unknown>)) {
        props[name] = deref(schema, doc, depth + 1, seen) ?? {};
      }
      out.properties = props;
    } else if (key === 'items') {
      out.items = deref(value, doc, depth + 1, seen) ?? {};
    } else if ((key === 'allOf' || key === 'anyOf' || key === 'oneOf') && Array.isArray(value)) {
      // Flatten allOf (the common "extend a base schema" idiom) and keep the
      // others as a union of inlined members.
      const members = value.map((v) => deref(v, doc, depth + 1, seen) ?? {});
      if (key === 'allOf') {
        const merged: Record<string, unknown> = { type: 'object', properties: {}, required: [] };
        for (const m of members) {
          Object.assign(merged.properties as Record<string, unknown>, (m.properties as Record<string, unknown>) ?? {});
          const req = (m.required as string[] | undefined) ?? [];
          (merged.required as string[]).push(...req);
        }
        out.type = merged.type;
        out.properties = merged.properties;
        if ((merged.required as string[]).length > 0) out.required = merged.required;
      } else {
        out[key] = members;
      }
    } else if (key === 'additionalProperties' && value && typeof value === 'object') {
      out[key] = deref(value, doc, depth + 1, seen) ?? {};
    } else {
      out[key] = value;
    }
  }
  return out;
}

function asParameters(node: unknown, doc: Record<string, unknown>): ApiParameter[] {
  if (!Array.isArray(node)) return [];
  const out: ApiParameter[] = [];
  for (const raw of node) {
    const p = deref(raw, doc);
    if (!p || typeof p.name !== 'string' || typeof p.in !== 'string') continue;
    if (!['path', 'query', 'header', 'cookie'].includes(p.in)) continue;
    const schema = deref(p.schema ?? { type: 'string' }, doc) ?? { type: 'string' };
    out.push({
      name: p.name,
      in: p.in as ApiParameter['in'],
      // Path params are required by definition even if the spec forgets.
      required: p.required === true || p.in === 'path',
      ...(typeof p.description === 'string' ? { description: p.description } : {}),
      schema,
    });
  }
  return out;
}

/** A stable operation id, synthesised from the route when the spec omits one. */
export function synthesizeOperationId(method: string, path: string): string {
  const parts = path
    .split('/')
    .filter(Boolean)
    .map((seg) => seg.replace(/[{}]/g, '').replace(/[^A-Za-z0-9]+/g, '_'))
    .filter(Boolean);
  return [method.toLowerCase(), ...parts].join('_') || method.toLowerCase();
}

export function parseSpec(doc: Record<string, unknown>): ParsedSpec {
  const isV2 = typeof doc.swagger === 'string';
  const dialect = isV2 ? 'swagger' : 'openapi';
  const specVersion = String(isV2 ? doc.swagger : doc.openapi);

  const info = (doc.info ?? {}) as Record<string, unknown>;
  const title = typeof info.title === 'string' && info.title ? info.title : 'Untitled API';
  const version = typeof info.version === 'string' ? info.version : 'unknown';

  // Informational only: the connector's own baseUrl is authoritative for calls,
  // because a spec's server list is often relative or a placeholder.
  let specBaseUrl: string | null = null;
  if (isV2) {
    const host = typeof doc.host === 'string' ? doc.host : '';
    const basePath = typeof doc.basePath === 'string' ? doc.basePath : '';
    const scheme = Array.isArray(doc.schemes) && typeof doc.schemes[0] === 'string' ? doc.schemes[0] : 'https';
    if (host) specBaseUrl = `${scheme}://${host}${basePath}`;
  } else if (Array.isArray(doc.servers) && doc.servers.length > 0) {
    const first = doc.servers[0] as Record<string, unknown>;
    if (typeof first?.url === 'string') specBaseUrl = first.url;
  }

  const operations: ApiOperation[] = [];
  const paths = (doc.paths ?? {}) as Record<string, Record<string, unknown>>;
  const seenIds = new Set<string>();

  for (const [path, item] of Object.entries(paths)) {
    if (!item || typeof item !== 'object') continue;
    const pathLevelParams = asParameters(item.parameters, doc);

    for (const method of METHODS) {
      const raw = item[method];
      if (!raw || typeof raw !== 'object') continue;
      const op = raw as Record<string, unknown>;

      // Operation parameters override path-level ones with the same name+in.
      const opParams = asParameters(op.parameters, doc);
      const merged = new Map<string, ApiParameter>();
      for (const p of pathLevelParams) merged.set(`${p.in}:${p.name}`, p);
      for (const p of opParams) merged.set(`${p.in}:${p.name}`, p);

      let operationId =
        typeof op.operationId === 'string' && op.operationId.trim()
          ? op.operationId.trim()
          : synthesizeOperationId(method, path);
      // Two operations can share an operationId in the wild; tool names cannot.
      if (seenIds.has(operationId)) {
        let n = 2;
        while (seenIds.has(`${operationId}_${n}`)) n += 1;
        operationId = `${operationId}_${n}`;
      }
      seenIds.add(operationId);

      // Request body: 3.x `requestBody`, 2.0 a `body` parameter.
      let bodySchema: Record<string, unknown> | undefined;
      let contentType: string | undefined;
      let bodyRequired = false;

      if (!isV2 && op.requestBody && typeof op.requestBody === 'object') {
        const rb = deref(op.requestBody, doc) ?? {};
        const content = (rb.content ?? {}) as Record<string, Record<string, unknown>>;
        const preferred = content['application/json'] ? 'application/json' : Object.keys(content)[0];
        if (preferred) {
          contentType = preferred;
          const media = content[preferred] ?? {};
          bodySchema = deref(media.schema, doc) ?? { type: 'object' };
        }
        bodyRequired = rb.required === true;
      } else {
        const rawBody = Array.isArray(op.parameters)
          ? (op.parameters as unknown[])
              .map((p) => deref(p, doc))
              .find((p) => p && (p as Record<string, unknown>).in === 'body')
          : undefined;
        if (rawBody) {
          bodySchema = deref((rawBody as Record<string, unknown>).schema, doc) ?? { type: 'object' };
          contentType = 'application/json';
          bodyRequired = (rawBody as Record<string, unknown>).required === true;
        }
      }

      operations.push({
        operationId,
        method,
        path,
        summary: typeof op.summary === 'string' ? op.summary : '',
        description: typeof op.description === 'string' ? op.description : '',
        deprecated: op.deprecated === true,
        parameters: [...merged.values()],
        ...(bodySchema ? { bodySchema } : {}),
        bodyRequired,
        ...(contentType ? { contentType } : {}),
        destructive: isDestructive(method),
      });
    }
  }

  return { title, version, dialect, specVersion, specBaseUrl, operations };
}

/**
 * The JSON Schema an agent fills in to call this operation.
 *
 * The body is nested under `body` rather than merged into the top level: a
 * body property called `limit` and a query parameter called `limit` would
 * otherwise silently collide.
 */
export function buildToolInputSchema(op: ApiOperation): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  const required: string[] = [];

  for (const p of op.parameters) {
    if (p.in === 'cookie') continue; // browsers own cookies; we do not send them
    const schema = { ...(p.schema ?? { type: 'string' }) };
    if (p.description && !schema.description) schema.description = p.description;
    const label = p.in === 'path' ? `${p.name} (in the URL)` : p.in === 'header' ? `${p.name} (header)` : p.name;
    properties[p.name] = { ...schema, title: label };
    if (p.required) required.push(p.name);
  }

  if (op.bodySchema) {
    const body = { ...op.bodySchema };
    if (!body.description) {
      body.description = op.contentType === 'application/json' ? 'JSON request body' : `Request body (${op.contentType})`;
    }
    properties.body = body;
    if (op.bodyRequired) required.push('body');
  }

  return {
    type: 'object',
    properties,
    ...(required.length > 0 ? { required } : {}),
    additionalProperties: false,
  };
}

/** One line an agent can act on, for the tool list. */
export function describeOperation(op: ApiOperation): string {
  const text = [op.summary, op.description].filter(Boolean).join(' — ');
  // Cap the prose at 400 characters including the ellipsis, so one verbose
  // spec cannot crowd out every other tool's description.
  const trimmed = text.length > 400 ? `${text.slice(0, 399)}…` : text;
  const where = `${op.method.toUpperCase()} ${op.path}`;
  return trimmed ? `${where}: ${trimmed}` : where;
}

// --------------------------------------------------------------- discovery

async function fetchJson(url: string, timeoutMs: number): Promise<unknown> {
  const res = await fetch(url, {
    headers: { accept: 'application/json, application/vnd.oai.openapi+json' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const text = await res.text();
  return JSON.parse(text);
}

export interface SpecSource {
  /** An explicit spec URL, if the user supplied one. */
  specUrl?: string;
  /** A pasted document, which skips the network entirely. */
  spec?: Record<string, unknown>;
  baseUrl?: string;
}

/**
 * Fetch a spec from an explicit URL, from the base URL, or by trying the
 * conventional locations. Discovery is what makes "paste a base URL" work.
 */
export async function loadSpec(
  source: SpecSource,
  timeoutMs = 15_000,
): Promise<{ doc: Record<string, unknown>; fetchedFrom: string | null; tried: string[] }> {
  if (source.spec && looksLikeSpec(source.spec)) {
    return { doc: source.spec, fetchedFrom: null, tried: [] };
  }

  const tried: string[] = [];
  const candidates = source.specUrl
    ? [source.specUrl]
    : source.baseUrl
      ? SPEC_CANDIDATES.map((p) => `${trimSlash(source.baseUrl as string)}${p}`)
      : [];

  if (candidates.length === 0) throw new Error('no spec URL, no pasted spec, and no base URL to discover from');

  const failures: string[] = [];
  for (const url of candidates) {
    tried.push(url);
    try {
      const doc = await fetchJson(url, timeoutMs);
      if (looksLikeSpec(doc)) return { doc, fetchedFrom: url, tried };
      failures.push(`${url}: not an OpenAPI document`);
    } catch (err) {
      failures.push(`${url}: ${err instanceof Error ? err.message : String(err)}`);
    }
    // An explicit URL is the only candidate, so do not keep trying others.
    if (source.specUrl) break;
  }

  throw new Error(
    `no OpenAPI document found. Tried: ${failures.join('; ')}. ` +
      'Give the exact spec URL, or paste the document.',
  );
}

export function parseSpecSource(source: SpecSource): Promise<{ parsed: ParsedSpec; fetchedFrom: string | null; tried: string[] }> {
  return loadSpec(source).then(({ doc, fetchedFrom, tried }) => ({
    parsed: parseSpec(doc),
    fetchedFrom,
    tried,
  }));
}

// ------------------------------------------------------------------ calling

export interface ApiCallContext {
  baseUrl: string;
  headers: Record<string, string>;
  /** Extra query parameters (an API key carried in the query string). */
  query?: Record<string, string>;
  auth: ApiAuthSpec;
  /** Path to the spec's own docs, for error messages. */
  specUrl?: string;
}

export interface ApiCallResult {
  status: number;
  ok: boolean;
  contentType: string;
  /** Response body, parsed when JSON and truncated when large. */
  body: unknown;
  truncated: boolean;
  url: string;
}

const RESPONSE_BUDGET = 40_000;

function truncate(text: string): { text: string; truncated: boolean } {
  if (text.length <= RESPONSE_BUDGET) return { text, truncated: false };
  return { text: `${text.slice(0, RESPONSE_BUDGET)}\n…(truncated)`, truncated: true };
}

/**
 * Build and send the request for one operation.
 *
 * Path parameters are substituted (and percent-encoded); query and header
 * parameters are applied; a JSON `body` is serialised. Anything the agent
 * supplied that the operation does not declare is ignored rather than sent, so
 * a model cannot smuggle arbitrary headers or paths into the request.
 */
export async function callOperation(
  ctx: ApiCallContext,
  op: ApiOperation,
  args: Record<string, unknown>,
  timeoutMs = 60_000,
): Promise<ApiCallResult> {
  let path = op.path;

  for (const p of op.parameters) {
    if (p.in !== 'path') continue;
    const value = args[p.name];
    if (value === undefined || value === null || value === '') {
      throw new Error(`missing required path parameter: ${p.name}`);
    }
    path = path.replace(`{${p.name}}`, encodeURIComponent(String(value)));
  }
  if (/\{[^}]+\}/.test(path)) {
    throw new Error(`unresolved path parameter in ${op.path} — need ${path.match(/\{([^}]+)\}/g)?.join(', ')}`);
  }

  const url = new URL(trimSlash(ctx.baseUrl) + (path.startsWith('/') ? path : `/${path}`));

  for (const p of op.parameters) {
    if (p.in !== 'query') continue;
    const value = args[p.name];
    if (value === undefined || value === null || value === '') continue;
    url.searchParams.set(p.name, String(value));
  }
  for (const [key, value] of Object.entries(ctx.query ?? {})) url.searchParams.set(key, value);

  const headers: Record<string, string> = { accept: 'application/json, */*', ...ctx.headers };
  for (const p of op.parameters) {
    if (p.in !== 'header') continue;
    const value = args[p.name];
    if (value === undefined || value === null || value === '') continue;
    headers[p.name.toLowerCase()] = String(value);
  }

  let body: string | undefined;
  if (op.bodySchema && args.body !== undefined) {
    if (op.contentType === 'application/json' || !op.contentType) {
      body = typeof args.body === 'string' ? args.body : JSON.stringify(args.body);
      headers['content-type'] = 'application/json';
    } else {
      throw new Error(`only application/json request bodies are supported, not ${op.contentType}`);
    }
  }

  const res = await fetch(url, {
    method: op.method.toUpperCase(),
    headers,
    ...(body !== undefined ? { body } : {}),
    signal: AbortSignal.timeout(timeoutMs),
  });

  const text = await res.text();
  const { text: trimmed, truncated } = truncate(text);
  const contentType = res.headers.get('content-type') ?? '';

  let parsed: unknown = trimmed;
  if (contentType.includes('json') || trimmed.trimStart().startsWith('{') || trimmed.trimStart().startsWith('[')) {
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      /* not JSON after all; the raw text is the honest answer */
    }
  }

  return {
    status: res.status,
    ok: res.ok,
    contentType,
    body: parsed,
    truncated,
    url: url.toString(),
  };
}
