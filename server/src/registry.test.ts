import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CONNECTORS, CONNECTOR_BY_ID, IMPLEMENTED } from './registry.js';
import { INFERENCE_BY_ID } from './services/inference-providers.js';
import { PASTE_IMPORTERS } from './services/paste-import.js';
import { listConnectors } from './services/connectors.js';

/**
 * Categories the client can actually render, read from its own union type.
 * ConnectorGrid groups by CATEGORY_ORDER, so a category the client does not
 * know is silently dropped from the grid — a connector that never appears.
 */
function clientCategories(): Set<string> {
  const source = readFileSync(new URL('../../client/src/types.ts', import.meta.url), 'utf8');
  const union = source.match(/ConnectorCategory\s*=([^;]+);/)?.[1] ?? '';
  return new Set([...union.matchAll(/'([a-z]+)'/g)].map((m) => m[1]));
}

describe('registry shape', () => {
  it('has unique connector ids', () => {
    const ids = CONNECTORS.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(CONNECTOR_BY_ID.size).toBe(ids.length);
  });

  it('gives every connector the essentials', () => {
    for (const c of CONNECTORS) {
      expect(c.id, 'id').toMatch(/^[a-z0-9_]+$/);
      expect(c.name, `${c.id} name`).toBeTruthy();
      expect(c.description, `${c.id} description`).toBeTruthy();
      expect(c.capabilities.length, `${c.id} capabilities`).toBeGreaterThan(0);
    }
  });

  it('only uses categories the client is able to render', () => {
    const known = clientCategories();
    expect(known.size, 'could not read ConnectorCategory from the client').toBeGreaterThan(0);
    for (const c of CONNECTORS) {
      expect(known.has(c.category), `${c.id} would be invisible: category ${c.category}`).toBe(
        true,
      );
    }
  });

  it('does not repeat an auth field key within a connector', () => {
    for (const c of CONNECTORS) {
      const keys = c.auth.fields.map((f) => f.key);
      expect(new Set(keys).size, `${c.id} duplicate field key`).toBe(keys.length);
    }
  });

  it('gives an apiKey connector at least one field to fill in', () => {
    // Not "at least one required": hermes declares apiKey with every field
    // optional, because ~/.hermes/.env is expected to be the usual source and a
    // required field would wrongly pin it to needs-auth.
    for (const c of CONNECTORS) {
      if (c.auth.kind === 'apiKey') {
        expect(c.auth.fields.length, `${c.id} renders a credential form with no fields`).toBeGreaterThan(
          0,
        );
      }
    }
  });

  it('never blocks a none/local connector behind a required credential', () => {
    // Such a connector is supposed to work as found. An optional field is fine
    // (freebuff accepts a token but runs on the CLI's existing session).
    for (const c of CONNECTORS) {
      if (c.auth.kind !== 'none' && c.auth.kind !== 'local') continue;
      const required = c.auth.fields.filter((f) => f.required).map((f) => f.key);
      expect(required, `${c.id} requires credentials but is declared ${c.auth.kind}`).toEqual([]);
    }
  });
});

describe('implemented flags match reality', () => {
  it('only claims connectors that exist', () => {
    for (const id of IMPLEMENTED) {
      expect(CONNECTOR_BY_ID.has(id), `${id} is marked implemented but is not in the registry`).toBe(
        true,
      );
    }
  });

  it('marks every connector that actually has a probe implementation', () => {
    // Regression guard. Twice a connector gained a working probe but was left
    // out of IMPLEMENTED, so the GUI badged it "auth only" while it worked.
    // A probe is either a shared inference provider or a `case` in the switch.
    const source = readFileSync(new URL('./services/connectors.ts', import.meta.url), 'utf8');
    const handled = new Set(
      [...source.matchAll(/case '([a-z0-9_]+)':/g)].map((m) => m[1]),
    );
    for (const id of INFERENCE_BY_ID.keys()) handled.add(id);

    for (const id of handled) {
      expect(IMPLEMENTED.has(id), `${id} has a probe but is not marked implemented`).toBe(true);
    }
  });

  it('reports the same set the registry declares', () => {
    const views = listConnectors();
    expect(views).toHaveLength(CONNECTORS.length);
    expect(new Set(views.filter((v) => v.implemented).map((v) => v.id))).toEqual(
      new Set(IMPLEMENTED),
    );
  });
});

describe('paste importers', () => {
  it('only targets connectors that exist', () => {
    for (const id of Object.keys(PASTE_IMPORTERS)) {
      expect(CONNECTOR_BY_ID.has(id), `importer for unknown connector ${id}`).toBe(true);
    }
  });

  it('wires a declared pasteImportPath to a real importer', () => {
    // Otherwise the GUI renders an import button that cannot do anything.
    for (const c of CONNECTORS) {
      const declared = c.auth.pasteImportPath;
      if (!declared) continue;
      expect(PASTE_IMPORTERS[c.id], `${c.id} declares a paste file but has no importer`).toBeDefined();
      expect(PASTE_IMPORTERS[c.id].path).toBe(declared);
    }
  });

  it('does not offer an importer the connector does not advertise', () => {
    for (const [id, importer] of Object.entries(PASTE_IMPORTERS)) {
      expect(CONNECTOR_BY_ID.get(id)!.auth.pasteImportPath, `${id} importer is unreachable`).toBe(
        importer.path,
      );
    }
  });

  it('returns only keys the connector declares', () => {
    // The route filters too, but a parser emitting a field the form cannot show
    // would silently drop the user's credential.
    const samples: Record<string, string> = {
      'connecture_bus': 'Bus key aibus_abc123\nEndpoint http://127.0.0.1:8787',
      darkbloom: 'sk-db-abc123 https://api.darkbloom.dev/v1',
      cloudflare: 'Account ID 55ea94c97776ee32025441aadbe89322\ntoken cfat_abc123',
    };
    for (const [id, importer] of Object.entries(PASTE_IMPORTERS)) {
      const declared = new Set(CONNECTOR_BY_ID.get(id)!.auth.fields.map((f) => f.key));
      for (const key of Object.keys(importer.parse(samples[id]))) {
        expect(declared.has(key), `${id} parser emits undeclared field ${key}`).toBe(true);
      }
    }
  });

  it('parses a real key out of every sample bundle', () => {
    const samples: Record<string, string> = {
      'connecture_bus': 'Bus key aibus_abc123\nEndpoint http://127.0.0.1:8787',
      darkbloom: 'sk-db-abc123 https://api.darkbloom.dev/v1',
      cloudflare: 'Account ID 55ea94c97776ee32025441aadbe89322\ntoken cfat_abc123',
    };
    for (const [id, importer] of Object.entries(PASTE_IMPORTERS)) {
      expect(Object.keys(importer.parse(samples[id])).length, `${id} parsed nothing`).toBeGreaterThan(
        0,
      );
    }
  });
});
