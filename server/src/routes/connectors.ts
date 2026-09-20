import { existsSync, readFileSync } from 'node:fs';
import { Router } from 'express';
import { CONNECTOR_BY_ID } from '../registry.js';
import { store } from '../store.js';
import {
  clearInventory,
  connectorExists,
  getConnector,
  listConnectors,
  testConnector,
} from '../services/connectors.js';
import { PASTE_IMPORTERS } from '../services/paste-import.js';
import { credentialFields, customStore, validateCustomConnector } from '../custom.js';
import { invalidateApiSpec, specInventory } from '../services/api-connector.js';
import { invalidateMcpHandshake } from '../services/mcp-connector.js';
import { parseJsonSpec } from '../services/openapi.js';
import type { CustomConnectorDef } from '../types.js';

export const connectorsRouter: Router = Router();

/**
 * Drop everything derived from a connector definition.
 *
 * A cached spec or handshake describes the *old* definition, so an edit that
 * forgot this would keep serving tools built from what it used to be.
 */
function invalidateDerived(id: string): void {
  invalidateApiSpec(id);
  invalidateMcpHandshake(id);
  clearInventory(id);
}

/** Credential keys a connector declares, builtin or added. */
function declaredKeys(id: string): Set<string> {
  const builtin = CONNECTOR_BY_ID.get(id);
  if (builtin) return new Set(builtin.auth.fields.map((f) => f.key));
  const custom = customStore.get(id);
  if (custom) return new Set(credentialFields(custom).map((f) => f.key));
  return new Set();
}

/** All connectors, with fresh status. */
connectorsRouter.get('/', (_req, res) => {
  res.json({ connectors: listConnectors() });
});

connectorsRouter.get('/:id', (req, res) => {
  const view = getConnector(req.params.id);
  if (!view) {
    res.status(404).json({ error: `unknown connector: ${req.params.id}` });
    return;
  }
  res.json({ connector: view });
});

/**
 * Add a connector that already exists somewhere: a hosted MCP endpoint, or an
 * API with an OpenAPI document. Stored as data, never compiled in.
 */
connectorsRouter.post('/', (req, res) => {
  const body = (req.body ?? {}) as Partial<CustomConnectorDef> & { enabled?: unknown };
  const { ok, errors } = validateCustomConnector(body);
  if (!ok) {
    res.status(422).json({ error: errors.join('; '), errors });
    return;
  }

  try {
    const def = customStore.create({
      name: String(body.name).trim(),
      description: body.description ? String(body.description) : '',
      category: body.category ?? 'platform',
      kind: body.kind as 'mcp' | 'api',
      ...(body.mcp ? { mcp: body.mcp } : {}),
      ...(body.api ? { api: body.api } : {}),
      ...(body.id ? { id: body.id } : {}),
    });

    // Enabled on arrival. The builtin catalogue is a list of things you might
    // have and must opt into, but adding one of these is already an explicit
    // request for it to work. A caller can still pass enabled: false.
    store.setEnabled(def.id, body.enabled === undefined ? true : Boolean(body.enabled));

    res.status(201).json({ connector: getConnector(def.id), location: customStore.location });
  } catch (err) {
    res.status(422).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

/**
 * Parse a spec without storing anything, so the GUI can show what an API would
 * expose before the user commits to it.
 */
connectorsRouter.post('/preview', async (req, res) => {
  const body = (req.body ?? {}) as {
    baseUrl?: string;
    specUrl?: string;
    spec?: unknown;
  };

  // A pasted document is the case that needs the most help, so parse it here
  // where the error can say what is wrong with it.
  let spec: Record<string, unknown> | undefined;
  if (body.spec !== undefined && body.spec !== null && body.spec !== '') {
    try {
      spec = typeof body.spec === 'string' ? parseJsonSpec(body.spec) : parseJsonSpec(JSON.stringify(body.spec));
    } catch (err) {
      res.status(422).json({ error: err instanceof Error ? err.message : String(err) });
      return;
    }
  }

  if (!spec && !body.specUrl && !body.baseUrl) {
    res.status(422).json({ error: 'give a spec URL, a base URL to discover from, or a pasted document' });
    return;
  }

  try {
    const { parseSpecSource } = await import('../services/openapi.js');
    const { parsed, fetchedFrom, tried } = await parseSpecSource({
      ...(body.specUrl ? { specUrl: body.specUrl } : {}),
      ...(spec ? { spec } : {}),
      ...(body.baseUrl ? { baseUrl: body.baseUrl } : {}),
    });
    res.json({
      specTitle: `${parsed.title} ${parsed.version}`.trim(),
      dialect: parsed.dialect,
      specVersion: parsed.specVersion,
      specBaseUrl: parsed.specBaseUrl,
      fetchedFrom,
      tried,
      operationCount: parsed.operations.length,
      operations: parsed.operations.map((op) => ({
        method: op.method.toUpperCase(),
        path: op.path,
        operationId: op.operationId,
        summary: op.summary,
        destructive: op.destructive,
        deprecated: op.deprecated,
      })),
    });
  } catch (err) {
    res.status(422).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

/** Edit an added connector. Builtins are compiled in and cannot be changed. */
connectorsRouter.put('/:id', (req, res) => {
  const existing = customStore.get(req.params.id);
  if (!existing) {
    res.status(404).json({
      error: CONNECTOR_BY_ID.has(req.params.id)
        ? `${req.params.id} is a builtin connector and cannot be edited`
        : `unknown connector: ${req.params.id}`,
      builtin: CONNECTOR_BY_ID.has(req.params.id),
    });
    return;
  }

  const patch = (req.body ?? {}) as Partial<CustomConnectorDef>;
  const merged: Partial<CustomConnectorDef> = { ...existing, ...patch, id: existing.id };
  const { ok, errors } = validateCustomConnector(merged);
  if (!ok) {
    res.status(422).json({ error: errors.join('; '), errors });
    return;
  }

  try {
    const next = customStore.update(existing.id, {
      name: merged.name,
      description: merged.description ?? '',
      category: merged.category,
      ...(merged.mcp ? { mcp: merged.mcp } : {}),
      ...(merged.api ? { api: merged.api } : {}),
    });
    invalidateDerived(next.id);

    // Credential keys follow the auth scheme. Switching a connector from basic
    // to bearer must not leave the old username stored under a key nothing
    // reads, so drop whatever the new definition no longer declares.
    const allowed = declaredKeys(next.id);
    const dropped = Object.keys(store.get(next.id).credentials).filter((k) => !allowed.has(k));
    if (dropped.length > 0) {
      store.setCredentials(next.id, Object.fromEntries(dropped.map((k) => [k, ''])));
    }

    res.json({ connector: getConnector(next.id), droppedCredentials: dropped });
  } catch (err) {
    res.status(422).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

/** Remove an added connector and the credentials it was holding. */
connectorsRouter.delete('/:id', (req, res) => {
  const { id } = req.params;
  if (CONNECTOR_BY_ID.has(id)) {
    res.status(400).json({ error: `${id} is a builtin connector and cannot be removed` });
    return;
  }
  if (!customStore.remove(id)) {
    res.status(404).json({ error: `unknown connector: ${id}` });
    return;
  }
  invalidateDerived(id);
  store.remove(id);
  res.json({ removed: id });
});

/** Enable / disable a connector (the GUI's selection toggles). */
connectorsRouter.put('/:id/enabled', (req, res) => {
  if (!connectorExists(req.params.id)) {
    res.status(404).json({ error: `unknown connector: ${req.params.id}` });
    return;
  }
  const enabled = Boolean((req.body as { enabled?: unknown })?.enabled);
  store.setEnabled(req.params.id, enabled);
  res.json({ connector: getConnector(req.params.id) });
});

/** Save credentials for a connector. Empty strings clear a key. */
connectorsRouter.put('/:id/credentials', (req, res) => {
  if (!connectorExists(req.params.id)) {
    res.status(404).json({ error: `unknown connector: ${req.params.id}` });
    return;
  }
  const raw = (req.body as { credentials?: Record<string, unknown> })?.credentials ?? {};
  const allowed = declaredKeys(req.params.id);
  const credentials: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!allowed.has(key)) continue; // ignore fields this connector does not declare
    credentials[key] = typeof value === 'string' ? value.trim() : String(value ?? '');
  }
  store.setCredentials(req.params.id, credentials);
  // A credential is part of the connection, so anything derived from it is
  // stale the moment it changes.
  invalidateDerived(req.params.id);
  res.json({ connector: getConnector(req.params.id) });
});

/**
 * Import credentials from a paste file, so nothing has to be retyped.
 * Only a filename is echoed back — never a value.
 */
connectorsRouter.post('/:id/import', (req, res) => {
  const def = CONNECTOR_BY_ID.get(req.params.id);
  if (!def) {
    res.status(404).json({ error: `unknown connector: ${req.params.id}` });
    return;
  }
  const importer = PASTE_IMPORTERS[req.params.id];
  if (!importer) {
    res.status(400).json({ error: `no importer implemented for ${req.params.id}` });
    return;
  }

  const file = String((req.body as { path?: unknown })?.path ?? importer.path);
  if (!existsSync(file)) {
    res.status(404).json({ error: `paste file not found: ${file}` });
    return;
  }

  let parsed: Record<string, string>;
  try {
    parsed = importer.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    return;
  }

  // Only ever accept keys this connector declares.
  const allowed = new Set(def.auth.fields.map((f) => f.key));
  const credentials = Object.fromEntries(
    Object.entries(parsed).filter(([key]) => allowed.has(key)),
  );
  const imported = Object.keys(credentials);
  if (imported.length === 0) {
    res.status(422).json({ error: 'no recognised fields found in that file' });
    return;
  }

  store.setCredentials(req.params.id, credentials);
  res.json({ imported, connector: getConnector(req.params.id) });
});

/** Live probe. */
connectorsRouter.post('/:id/test', async (req, res) => {
  if (!connectorExists(req.params.id)) {
    res.status(404).json({ error: `unknown connector: ${req.params.id}` });
    return;
  }
  const result = await testConnector(req.params.id);
  store.setStatus(req.params.id, result.ok ? 'ok' : 'error', result.message);
  res.json({ result, connector: getConnector(req.params.id) });
});

/** What an added API connector exposes, once its spec has been read. */
connectorsRouter.get('/:id/spec', async (req, res) => {
  const def = customStore.get(req.params.id);
  if (!def) {
    res.status(404).json({ error: `not an added connector: ${req.params.id}` });
    return;
  }
  if (def.kind !== 'api') {
    res.status(400).json({ error: `${def.id} is an MCP connector, not an API connector` });
    return;
  }
  try {
    const inventory = await specInventory(def, { refresh: req.query.refresh === '1' });
    res.json(inventory);
  } catch (err) {
    res.status(422).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

/** Where state lives, for display in the UI. */
connectorsRouter.get('/-/store', (_req, res) => {
  res.json({ location: store.location });
});

