import { existsSync, readFileSync } from 'node:fs';
import { Router } from 'express';
import { CONNECTOR_BY_ID } from '../registry.js';
import { store } from '../store.js';
import { getConnector, listConnectors, testConnector } from '../services/connectors.js';
import { PASTE_IMPORTERS } from '../services/paste-import.js';

export const connectorsRouter: Router = Router();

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

/** Enable / disable a connector (the GUI's selection toggles). */
connectorsRouter.put('/:id/enabled', (req, res) => {
  const def = CONNECTOR_BY_ID.get(req.params.id);
  if (!def) {
    res.status(404).json({ error: `unknown connector: ${req.params.id}` });
    return;
  }
  const enabled = Boolean((req.body as { enabled?: unknown })?.enabled);
  store.setEnabled(req.params.id, enabled);
  res.json({ connector: getConnector(req.params.id) });
});

/** Save credentials for a connector. Empty strings clear a key. */
connectorsRouter.put('/:id/credentials', (req, res) => {
  const def = CONNECTOR_BY_ID.get(req.params.id);
  if (!def) {
    res.status(404).json({ error: `unknown connector: ${req.params.id}` });
    return;
  }
  const raw = (req.body as { credentials?: Record<string, unknown> })?.credentials ?? {};
  const allowed = new Set(def.auth.fields.map((f) => f.key));
  const credentials: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!allowed.has(key)) continue; // ignore fields this connector does not declare
    credentials[key] = typeof value === 'string' ? value.trim() : String(value ?? '');
  }
  store.setCredentials(req.params.id, credentials);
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
  const def = CONNECTOR_BY_ID.get(req.params.id);
  if (!def) {
    res.status(404).json({ error: `unknown connector: ${req.params.id}` });
    return;
  }
  const result = await testConnector(req.params.id);
  store.setStatus(req.params.id, result.ok ? 'ok' : 'error', result.message);
  res.json({ result, connector: getConnector(req.params.id) });
});

/** Where state lives, for display in the UI. */
connectorsRouter.get('/-/store', (_req, res) => {
  res.json({ location: store.location });
});

