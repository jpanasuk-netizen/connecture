import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { ConnectorState } from './types.js';

const STATE_DIR = process.env.CONNECTURE_HOME ?? join(homedir(), '.connecture');
const STATE_FILE = join(STATE_DIR, 'state.json');

interface PersistedShape {
  version: number;
  connectors: Record<string, ConnectorState>;
}

const EMPTY: PersistedShape = { version: 1, connectors: {} };

function defaultState(): ConnectorState {
  return { enabled: false, credentials: {}, lastStatus: 'unknown' };
}

export class Store {
  private data: PersistedShape;

  constructor() {
    this.data = this.load();
  }

  private load(): PersistedShape {
    try {
      if (!existsSync(STATE_FILE)) return structuredClone(EMPTY);
      const raw = readFileSync(STATE_FILE, 'utf8');
      const parsed = JSON.parse(raw) as PersistedShape;
      if (!parsed || typeof parsed !== 'object' || !parsed.connectors) {
        return structuredClone(EMPTY);
      }
      // Copy once on load. Subsequent writes persist the independent connector.
      const legacy = parsed.connectors.mimo;
      if (legacy && !parsed.connectors['connecture_bus']) {
        parsed.connectors['connecture_bus'] = {
          ...legacy, credentials: {
            CONNECTURE_BUS_KEY: legacy.credentials?.MIMO_BUS_KEY ?? '',
            CONNECTURE_BUS_URL: legacy.credentials?.MIMO_BUS_URL ?? '',
          },
        };
      }
      return parsed;
    } catch {
      // A corrupt store must never take the server down.
      return structuredClone(EMPTY);
    }
  }

  private persist(): void {
    if (!existsSync(STATE_DIR)) mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
    writeFileSync(STATE_FILE, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    // writeFileSync's mode is subject to umask; enforce it explicitly.
    try {
      chmodSync(STATE_FILE, 0o600);
    } catch {
      /* best effort on filesystems without POSIX perms */
    }
  }

  get(id: string): ConnectorState {
    const existing = this.data.connectors[id];
    if (!existing) return defaultState();
    return {
      ...defaultState(),
      ...existing,
      credentials: { ...(existing.credentials ?? {}) },
    };
  }

  setEnabled(id: string, enabled: boolean): ConnectorState {
    const next = { ...this.get(id), enabled };
    this.data.connectors[id] = next;
    this.persist();
    return next;
  }

  setCredentials(id: string, credentials: Record<string, string>): ConnectorState {
    const current = this.get(id);
    // Merge so an empty field never wipes an existing value.
    const merged: Record<string, string> = { ...current.credentials };
    for (const [k, v] of Object.entries(credentials)) {
      if (v === '') delete merged[k];
      else merged[k] = v;
    }
    const next = { ...current, credentials: merged };
    this.data.connectors[id] = next;
    this.persist();
    return next;
  }

  setStatus(id: string, status: 'ok' | 'error' | 'unknown', message?: string): ConnectorState {
    const next: ConnectorState = {
      ...this.get(id),
      lastStatus: status,
      lastCheckedAt: new Date().toISOString(),
      ...(message !== undefined ? { lastMessage: message } : {}),
    };
    this.data.connectors[id] = next;
    this.persist();
    return next;
  }

  /**
   * Drop one connector's state, including its stored credentials.
   *
   * Used when an added connector is deleted, so removing it also removes the
   * secret it was holding rather than leaving it behind in state.json.
   */
  remove(id: string): boolean {
    if (!(id in this.data.connectors)) return false;
    delete this.data.connectors[id];
    this.persist();
    return true;
  }

  /**
   * Drop state for connectors that are no longer in the registry, so removing a
   * connector does not leave an orphaned entry behind in state.json.
   * Returns the ids that were removed.
   */
  prune(knownIds: readonly string[]): string[] {
    const known = new Set(knownIds);
    const removed: string[] = [];
    for (const id of Object.keys(this.data.connectors)) {
      if (!known.has(id)) {
        removed.push(id);
        delete this.data.connectors[id];
      }
    }
    if (removed.length > 0) this.persist();
    return removed;
  }

  /** Which credential keys are present, without revealing values. */
  credentialKeys(id: string): string[] {
    return Object.keys(this.get(id).credentials).filter((k) => this.get(id).credentials[k] !== '');
  }

  get location(): string {
    return STATE_FILE;
  }
}

export const store = new Store();
