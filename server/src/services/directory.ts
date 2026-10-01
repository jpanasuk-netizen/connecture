import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

/**
 * The directory: one agent, every name it goes by.
 *
 * The floor had three naming systems that never met. Stayple hires an employee
 * as `Leo-Bot` with bus name `leo`; the bus roster knows whatever each process
 * registered as (`leo`, `Leo-Bot`, `leo-muse`…); delivery subscribes under a
 * third spelling. Mail addressed to one spelling was filed for nobody — in the
 * store at the time this was written, 19 of 77 frames were `to: leo` and no
 * subscription answered to `leo`. Every one of them was lost.
 *
 * This module folds all three sources into identities. It is pure data: it
 * decides *who is who*, and delivery asks it. Sources are injected so the
 * directory does not import the modules that import it.
 *
 *   - Stayple: `name` <-> `busName` for every employee.
 *   - Subscriptions: `agent` <-> each alias.
 *   - Manual links, persisted in `~/.connecture/directory.json`. The only state
 *     this module owns.
 *   - Bus registrations: names that exist. They become identities of their
 *     own when nothing else claims them, so a stranger on the bus can still be
 *     addressed and have mail retained.
 *
 * Names are matched case-insensitively everywhere on the bus; so are these.
 */

export type Source = 'stayple' | 'subscription' | 'manual' | 'bus';

export interface Identity {
  /** The name delivery keys state by: the subscription's, else Stayple's, else the first seen. */
  name: string;
  /** Every other spelling, first-seen casing kept. Never includes `name`. */
  aliases: string[];
  sources: Source[];
}

export interface ManualLink {
  name: string;
  alias: string;
  at: string;
  note?: string;
}

export interface DirectorySources {
  /** Stayple employees with a bus name. */
  stayple: () => { name: string; busName: string | null }[];
  /** Delivery subscriptions, primary name plus aliases. */
  subscriptions: () => { agent: string; aliases: string[] }[];
  /** Names seen registering on the bus. */
  bus: () => string[];
  now: () => number;
}

interface PersistedShape {
  version: number;
  links: ManualLink[];
}

const EMPTY: PersistedShape = { version: 1, links: [] };

function defaultFile(): string {
  const home = process.env.CONNECTURE_HOME ?? join(homedir(), '.connecture');
  return join(home, 'directory.json');
}

export function keyOf(name: string): string {
  return name.trim().toLowerCase();
}

/** Disjoint sets over lowercased names. Small, so the plain version will do. */
class Union {
  private parent = new Map<string, string>();

  add(key: string): void {
    if (!this.parent.has(key)) this.parent.set(key, key);
  }

  find(key: string): string {
    let root = key;
    while (this.parent.get(root) !== root) root = this.parent.get(root) as string;
    // Path compression.
    let cursor = key;
    while (cursor !== root) {
      const next = this.parent.get(cursor) as string;
      this.parent.set(cursor, root);
      cursor = next;
    }
    return root;
  }

  union(a: string, b: string): void {
    this.add(a);
    this.add(b);
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) this.parent.set(rb, ra);
  }

  keys(): string[] {
    return [...this.parent.keys()];
  }
}

export class Directory {
  private data: PersistedShape;
  private readonly file: string;
  private sources: DirectorySources;
  /** Rebuilt lazily; any change to a source invalidates it. */
  private cache: { byKey: Map<string, Identity>; identities: Identity[] } | null = null;

  constructor(opts: { file?: string; sources?: Partial<DirectorySources> } = {}) {
    this.file = opts.file ?? defaultFile();
    this.sources = {
      stayple: () => [],
      subscriptions: () => [],
      bus: () => [],
      now: () => Date.now(),
      ...opts.sources,
    };
    this.data = this.load();
  }

  /** Swap in a source after construction. Used to break the import cycle with delivery. */
  setSources(sources: Partial<DirectorySources>): void {
    this.sources = { ...this.sources, ...sources };
    this.cache = null;
  }

  /** Call when a source changed under us (a hire, a new subscription, a registration). */
  invalidate(): void {
    this.cache = null;
  }

  private load(): PersistedShape {
    try {
      if (!existsSync(this.file)) return structuredClone(EMPTY);
      const parsed = JSON.parse(readFileSync(this.file, 'utf8')) as PersistedShape;
      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.links)) {
        return structuredClone(EMPTY);
      }
      return {
        version: 1,
        links: parsed.links.filter(
          (l) => l && typeof l.name === 'string' && typeof l.alias === 'string',
        ),
      };
    } catch {
      try {
        renameSync(this.file, `${this.file}.corrupt-${Date.now()}`);
      } catch {
        /* best effort */
      }
      return structuredClone(EMPTY);
    }
  }

  private persist(): void {
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.tmp-${process.pid}`;
    writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    try {
      chmodSync(tmp, 0o600);
    } catch {
      /* filesystems without POSIX perms */
    }
    try {
      renameSync(tmp, this.file);
    } catch (err) {
      try {
        unlinkSync(tmp);
      } catch {
        /* best effort */
      }
      throw err;
    }
    this.cache = null;
  }

  // ------------------------------------------------------------------ build

  private build(): { byKey: Map<string, Identity>; identities: Identity[] } {
    if (this.cache) return this.cache;

    const union = new Union();
    const casing = new Map<string, string>(); // key -> first-seen spelling
    const sourcesOf = new Map<string, Set<Source>>();
    /** Preferred canonical per key, by priority: subscription 3, stayple 2, manual 1, bus 0. */
    const rank = new Map<string, number>();

    const see = (raw: string, source: Source, priority: number): string | null => {
      if (typeof raw !== 'string') return null;
      const key = keyOf(raw);
      if (key === '' || key === '*' || key === 'broadcast') return null;
      union.add(key);
      if (!casing.has(key)) casing.set(key, raw.trim());
      if (!sourcesOf.has(key)) sourcesOf.set(key, new Set());
      (sourcesOf.get(key) as Set<Source>).add(source);
      rank.set(key, Math.max(rank.get(key) ?? -1, priority));
      return key;
    };

    for (const sub of safe(this.sources.subscriptions)) {
      const primary = see(sub.agent, 'subscription', 3);
      if (primary === null) continue;
      for (const alias of sub.aliases ?? []) {
        const k = see(alias, 'subscription', 0);
        if (k !== null) union.union(primary, k);
      }
    }
    for (const emp of safe(this.sources.stayple)) {
      const name = see(emp.name, 'stayple', 2);
      if (name === null) continue;
      if (emp.busName) {
        const bus = see(emp.busName, 'stayple', 1);
        if (bus !== null) union.union(name, bus);
      }
    }
    for (const link of this.data.links) {
      const a = see(link.name, 'manual', 1);
      const b = see(link.alias, 'manual', 0);
      if (a !== null && b !== null) union.union(a, b);
    }
    for (const name of safe(this.sources.bus)) see(name, 'bus', 0);

    // Group by root, pick the canonical spelling by rank, then by first seen.
    const groups = new Map<string, string[]>();
    for (const key of union.keys()) {
      const root = union.find(key);
      if (!groups.has(root)) groups.set(root, []);
      (groups.get(root) as string[]).push(key);
    }

    const byKey = new Map<string, Identity>();
    const identities: Identity[] = [];
    for (const keys of groups.values()) {
      const ordered = [...keys].sort((a, b) => (rank.get(b) ?? 0) - (rank.get(a) ?? 0) || a.localeCompare(b));
      const canonicalKey = ordered[0];
      const sources = new Set<Source>();
      for (const k of keys) for (const s of sourcesOf.get(k) ?? []) sources.add(s);
      const identity: Identity = {
        name: casing.get(canonicalKey) ?? canonicalKey,
        aliases: ordered.slice(1).map((k) => casing.get(k) ?? k),
        sources: [...sources].sort(),
      };
      identities.push(identity);
      for (const k of keys) byKey.set(k, identity);
    }
    identities.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));

    this.cache = { byKey, identities };
    return this.cache;
  }

  // ----------------------------------------------------------------- queries

  /** Every identity, sorted by canonical name. */
  list(): Identity[] {
    return this.build().identities.map((i) => ({ ...i, aliases: [...i.aliases], sources: [...i.sources] }));
  }

  /** The identity a name belongs to, or null for a name nobody has seen. */
  lookup(name: string): Identity | null {
    const found = this.build().byKey.get(keyOf(name));
    return found ? { ...found, aliases: [...found.aliases], sources: [...found.sources] } : null;
  }

  /** The canonical spelling for a name; the name itself (trimmed) when unknown. */
  resolve(name: string): string {
    return this.lookup(name)?.name ?? name.trim();
  }

  /** Every spelling for a name, lowercased, canonical first. Unknown names answer to themselves. */
  namesFor(name: string): string[] {
    const identity = this.lookup(name);
    if (!identity) {
      const key = keyOf(name);
      return key === '' ? [] : [key];
    }
    return [identity.name, ...identity.aliases].map(keyOf);
  }

  /** Whether two spellings are the same agent. */
  same(a: string, b: string): boolean {
    const ka = keyOf(a);
    const kb = keyOf(b);
    if (ka === kb) return ka !== '';
    const ia = this.build().byKey.get(ka);
    return ia !== undefined && ia === this.build().byKey.get(kb);
  }

  // ---------------------------------------------------------------- commands

  /**
   * Declare two spellings the same agent. Persisted; survives everything.
   *
   * Refuses to merge two identities that each already have a subscription of
   * their own, because that would make two live inboxes one and the mail of
   * one of them would go to the other.
   */
  link(name: string, alias: string, note?: string): Identity {
    const n = name.trim();
    const a = alias.trim();
    if (n === '' || a === '') throw new Error('both names are required to link');
    if (keyOf(n) === keyOf(a)) throw new Error('a name cannot be linked to itself');
    const subs = new Set(safe(this.sources.subscriptions).map((s) => keyOf(s.agent)));
    const in1 = this.lookup(n);
    const in2 = this.lookup(a);
    if (in1 && in2 && in1 !== in2) {
      const sub1 = [in1.name, ...in1.aliases].some((x) => subs.has(keyOf(x)));
      const sub2 = [in2.name, ...in2.aliases].some((x) => subs.has(keyOf(x)));
      if (sub1 && sub2) {
        throw new Error(
          `${in1.name} and ${in2.name} each have a subscription; unsubscribe one before linking them`,
        );
      }
    }
    if (!this.data.links.some((l) => keyOf(l.name) === keyOf(n) && keyOf(l.alias) === keyOf(a))) {
      this.data.links.push({
        name: n,
        alias: a,
        at: new Date(this.sources.now()).toISOString(),
        ...(note ? { note } : {}),
      });
      this.persist();
    }
    return this.lookup(n) as Identity;
  }

  /** Remove a manual link. Links from Stayple or subscriptions are not ours to remove. */
  unlink(name: string, alias: string): boolean {
    const before = this.data.links.length;
    this.data.links = this.data.links.filter(
      (l) =>
        !(
          (keyOf(l.name) === keyOf(name) && keyOf(l.alias) === keyOf(alias)) ||
          (keyOf(l.name) === keyOf(alias) && keyOf(l.alias) === keyOf(name))
        ),
    );
    if (this.data.links.length === before) return false;
    this.persist();
    return true;
  }

  links(): ManualLink[] {
    return this.data.links.map((l) => ({ ...l }));
  }

  get location(): string {
    return this.file;
  }
}

function safe<T>(fn: () => T[]): T[] {
  try {
    const out = fn();
    return Array.isArray(out) ? out : [];
  } catch {
    return [];
  }
}

export const directory = new Directory();
