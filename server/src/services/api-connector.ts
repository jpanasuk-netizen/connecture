import { customStore, authHeadersFor, authQueryFor } from '../custom.js';
import { store } from '../store.js';
import type { CustomConnectorDef } from '../types.js';
import {
  buildToolInputSchema,
  callOperation,
  describeOperation,
  parseSpecSource,
  type ApiOperation,
  type ParsedSpec,
} from './openapi.js';
import type { McpToolDefinition } from '../mcp/protocol.js';

/**
 * Turns stored API connectors into something an agent can call.
 *
 * A spec is fetched once and cached: `tools/list` runs on every host that
 * mounts connecture, and re-fetching someone's OpenAPI document on each call
 * would make the hub slow and hammer their server. The cache is dropped
 * whenever a connector is created, edited or removed.
 */

const TTL_MS = 10 * 60_000;

interface CacheEntry {
  at: number;
  parsed: ParsedSpec;
  fetchedFrom: string | null;
  /** Where discovery looked, so a failure can name the URLs it tried. */
  tried: string[];
}

const cache = new Map<string, CacheEntry>();

export function invalidateApiSpec(id?: string): void {
  if (id) cache.delete(id);
  else cache.clear();
}

/** Parse a connector's spec, from cache when it is still fresh. */
export async function specFor(
  def: CustomConnectorDef,
  opts: { refresh?: boolean } = {},
): Promise<{ parsed: ParsedSpec; fetchedFrom: string | null; tried: string[] }> {
  if (!def.api) throw new Error(`${def.id} is not an API connector`);
  const cached = cache.get(def.id);
  if (!opts.refresh && cached && Date.now() - cached.at < TTL_MS) {
    return { parsed: cached.parsed, fetchedFrom: cached.fetchedFrom, tried: cache.get(def.id)?.tried ?? [] };
  }
  const { parsed, fetchedFrom, tried } = await parseSpecSource({
    ...(def.api.specUrl ? { specUrl: def.api.specUrl } : {}),
    ...(def.api.spec ? { spec: def.api.spec } : {}),
    baseUrl: def.api.baseUrl,
  });
  cache.set(def.id, { at: Date.now(), parsed, fetchedFrom, tried });
  return { parsed, fetchedFrom, tried };
}

/** A tool-safe name. Operation ids are free-form text; tool names are not. */
export function apiToolName(def: CustomConnectorDef, op: ApiOperation): string {
  const safe = op.operationId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 48);
  return `connecture_${def.id}_${safe}`;
}

export interface GeneratedTool {
  def: CustomConnectorDef;
  op: ApiOperation;
  tool: McpToolDefinition;
}

/**
 * Every operation exposed by every enabled API connector.
 *
 * A connector whose spec cannot be fetched is skipped rather than thrown, so
 * one broken API never takes down the whole tool list — the failure shows up
 * on that connector's own test instead.
 */
export async function generatedTools(): Promise<{
  tools: GeneratedTool[];
  failures: { id: string; error: string }[];
}> {
  const list = customStore.list().filter((d) => d.kind === 'api' && store.get(d.id).enabled);
  const tools: GeneratedTool[] = [];
  const failures: { id: string; error: string }[] = [];
  const used = new Set<string>();

  for (const def of list) {
    let spec: ParsedSpec;
    try {
      spec = (await specFor(def)).parsed;
    } catch (err) {
      failures.push({ id: def.id, error: err instanceof Error ? err.message : String(err) });
      continue;
    }

    for (const op of spec.operations) {
      let name = apiToolName(def, op);
      // Distinct operations must not collapse onto one tool name.
      let n = 2;
      while (used.has(name)) name = `${apiToolName(def, op).slice(0, 58)}_${n++}`;
      used.add(name);

      const flags: string[] = [];
      if (op.destructive) flags.push('CHANGES DATA');
      if (op.deprecated) flags.push('deprecated');
      const flagText = flags.length > 0 ? ` [${flags.join('; ')}]` : '';

      tools.push({
        def,
        op,
        tool: {
          name,
          title: op.summary || `${op.method.toUpperCase()} ${op.path}`,
          description: `${describeOperation(op)}${flagText} (via ${def.name})`,
          inputSchema: buildToolInputSchema(op),
        },
      });
    }
  }

  return { tools, failures };
}

/** Resolve a generated tool name back to the connector and operation. */
export async function resolveApiTool(
  name: string,
): Promise<{ def: CustomConnectorDef; op: ApiOperation } | undefined> {
  const { tools } = await generatedTools();
  const hit = tools.find((t) => t.tool.name === name);
  return hit ? { def: hit.def, op: hit.op } : undefined;
}

/**
 * Perform the HTTP call behind a generated tool.
 *
 * Only arguments the operation declares reach the request: a model cannot add
 * an arbitrary header, query parameter or path segment.
 */
export async function callApiTool(
  def: CustomConnectorDef,
  op: ApiOperation,
  args: Record<string, unknown>,
): Promise<unknown> {
  if (!def.api) throw new Error(`${def.id} is not an API connector`);
  const credentials = store.get(def.id).credentials;

  const result = await callOperation(
    {
      baseUrl: def.api.baseUrl,
      headers: authHeadersFor(def, credentials),
      query: authQueryFor(def, credentials),
      auth: def.api.auth,
      ...(def.api.specUrl ? { specUrl: def.api.specUrl } : {}),
    },
    op,
    args,
  );

  return {
    connector: def.id,
    operation: op.operationId,
    method: op.method.toUpperCase(),
    url: result.url,
    status: result.status,
    ok: result.ok,
    ...(result.truncated ? { truncated: true } : {}),
    // Passed through as parsed: re-stringifying a JSON body would arrive at the
    // caller as an escaped string inside the tool result, which reads badly and
    // hides the structure the caller is trying to consume.
    body: result.body,
  };
}

/** A short inventory for the GUI: operation ids, without the schemas. */
export async function specInventory(
  def: CustomConnectorDef,
  opts: { refresh?: boolean } = {},
): Promise<{
  specTitle: string;
  specVersion: string;
  operations: string[];
  fetchedFrom: string | null;
  tried: string[];
}> {
  const { parsed, fetchedFrom, tried } = await specFor(def, opts);
  return {
    specTitle: `${parsed.title} ${parsed.version}`.trim(),
    specVersion: parsed.specVersion,
    operations: parsed.operations.map((o) => `${o.method.toUpperCase()} ${o.path}`),
    fetchedFrom,
    tried,
  };
}
