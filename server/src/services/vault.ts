import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
  type Dirent,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { store } from '../store.js';

/**
 * The vault — the notes the fleet shares, read and written over one module.
 *
 * The `obsidian` connector has claimed "search and write notes" since it was
 * registered while only ever counting markdown files, so the capability existed
 * on paper and nowhere else. This is the writing and reading behind that claim:
 * one place that knows where the notes live, what a note is allowed to be, and
 * which paths are inside the vault.
 *
 * Three rules matter more than the rest:
 *
 *   - **Only markdown, only inside the root.** Every path arrives from a remote
 *     caller, so it is resolved against the root and then checked to be under it
 *     *after* symlinks are followed. `../` and `/etc/passwd` are the same bug.
 *   - **A write never overwrites.** Capture refuses an existing filename rather
 *     than replacing someone's note — the loop that the fleet uses is
 *     append-only for the same reason. Editing an existing note is a separate,
 *     separately-scoped act.
 *   - **Nothing is cached.** The vault is edited by other agents on other
 *     machines, so the filesystem is the truth and is re-read every call.
 */

/** Where the vault lives when nothing is configured — the registry's own probe. */
const DEFAULT_VAULT = 'house-handoff/vault-mirror';

/** A note bigger than this is reported truncated rather than refused. */
const MAX_NOTE_BYTES = 64 * 1024;
/** Folders that are never part of the note graph. */
const SKIP_DIRS = new Set(['.git', '.obsidian', '.trash', 'node_modules', '.vault.lock']);
/** How many notes one search will open, so a search cannot read the world. */
const MAX_SEARCH_FILES = 4000;
const MAX_SEARCH_MATCHES = 50;
const NOTE_EXT = '.md';

export interface VaultLocation {
  root: string;
  /** Where the root came from, so a surprising answer can be traced. */
  source: 'env' | 'connector' | 'default';
}

/** Probe paths and configured paths are relative to $HOME unless absolute. */
function expand(p: string): string {
  if (p.startsWith('~')) return join(homedir(), p.slice(1));
  if (isAbsolute(p)) return p;
  return join(homedir(), p);
}

/**
 * Which vault is being addressed.
 *
 * Explicit beats configured beats default: an operator pinning
 * `CONNECTURE_VAULT` outranks the obsidian connector's own setting, which
 * outranks the registry probe. The default matters here — connecture is
 * usually pointed at a mirror of the vault rather than the vault itself, so the
 * answer is reported back on every read instead of being assumed.
 */
export function resolveVault(): VaultLocation {
  const fromEnv = process.env.CONNECTURE_VAULT;
  if (fromEnv && fromEnv.trim() !== '') {
    return { root: resolve(expand(fromEnv.trim())), source: 'env' };
  }
  try {
    const configured = store.get('obsidian').credentials['OBSIDIAN_VAULT'];
    if (configured && configured.trim() !== '') {
      return { root: resolve(expand(configured.trim())), source: 'connector' };
    }
  } catch {
    /* an unreadable store falls back, exactly like an unset one */
  }
  return { root: resolve(expand(DEFAULT_VAULT)), source: 'default' };
}

/** The vault root, or a message that says which knob to turn. */
export function vaultRoot(): VaultLocation {
  const location = resolveVault();
  if (!existsSync(location.root)) {
    throw new Error(
      `no vault at ${location.root} (from ${location.source}). Point CONNECTURE_VAULT or the ` +
        'obsidian connector\'s Vault path at the notes, or create that folder.',
    );
  }
  return location;
}

/**
 * Resolve a caller-supplied path against the root, refusing anything outside it.
 *
 * The textual check runs first, and the realpath check runs after because a
 * symlink inside the vault is still a way out of it. A path that does not exist
 * yet is allowed — capture creates files — so its directory is checked instead.
 */
export function resolveInVault(root: string, raw: unknown): string {
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw new Error('path is required, relative to the vault root');
  }
  const trimmed = raw.trim();
  // Absolute is refused before any normalisation, because stripping a leading
  // slash is exactly how `/etc/passwd` would become a valid-looking name.
  if (isAbsolute(trimmed) || /^[A-Za-z]:[\\/]/.test(trimmed)) {
    throw new Error(`paths are vault-relative, not absolute: ${raw}`);
  }
  // Only a leading `./` is cosmetic; `../` is not, and is caught below by the
  // containment check rather than by a string rule here.
  const rel = trimmed.replace(/^(\.\/)+/, '');

  const target = resolve(root, rel);
  const inside = relative(root, target);
  if (inside.startsWith('..') || (inside !== '' && isAbsolute(inside))) {
    throw new Error(`that path is outside the vault: ${raw}`);
  }

  const realRoot = realpathSync(root);
  const existing = existsSync(target) ? target : dirname(target);
  if (existsSync(existing)) {
    const real = realpathSync(existing);
    const realRel = relative(realRoot, real);
    if (realRel.startsWith('..') || (realRel !== '' && isAbsolute(realRel))) {
      throw new Error(`that path leaves the vault through a link: ${raw}`);
    }
  }

  return target;
}

function looksLikeNote(path: string): boolean {
  return path.toLowerCase().endsWith(NOTE_EXT);
}

function describe(path: string): { path: string; bytes: number; modified: string } {
  const stats = statSync(path);
  return { path, bytes: stats.size, modified: stats.mtime.toISOString() };
}

/** A folder listing: the folders, then the notes, both capped. */
export function listFolder(root: string, raw: unknown, limit: number) {
  const target = raw === undefined || raw === null || raw === '' ? root : resolveInVault(root, raw);
  if (!existsSync(target)) throw new Error(`no such path in the vault: ${raw}`);
  const stats = statSync(target);
  if (!stats.isDirectory()) {
    return { kind: 'note' as const, ...readNoteFile(root, target, raw) };
  }

  const entries = readdirSync(target, { withFileTypes: true })
    .filter((entry) => !SKIP_DIRS.has(entry.name) && !entry.name.startsWith('.'))
    .sort((a, b) => a.name.localeCompare(b.name));

  const folders = entries.filter((e) => e.isDirectory()).map((e) => e.name);
  const notes = entries
    .filter((e) => e.isFile() && looksLikeNote(e.name))
    .map((e) => ({ name: e.name, ...describe(join(target, e.name)) }));
  const others = entries.filter((e) => e.isFile() && !looksLikeNote(e.name)).map((e) => e.name);

  return {
    kind: 'folder' as const,
    path: relative(root, target) || '.',
    folders: folders.slice(0, limit),
    notes: notes.slice(0, limit),
    otherFiles: others.slice(0, limit),
    truncated: folders.length > limit || notes.length > limit || others.length > limit,
  };
}

/** One note: its frontmatter as text, and its body, truncated if enormous. */
export function readNoteFile(root: string, target: string, shown?: unknown) {
  if (!looksLikeNote(target)) {
    throw new Error(`${shown ?? target} is not a markdown note; the vault reads and writes .md only`);
  }
  const stats = statSync(target);
  if (stats.isDirectory()) throw new Error(`${shown ?? target} is a folder, not a note`);

  const raw = readFileSync(target, 'utf8');
  const truncated = Buffer.byteLength(raw, 'utf8') > MAX_NOTE_BYTES;
  const content = truncated ? raw.slice(0, MAX_NOTE_BYTES) : raw;

  // Frontmatter is the note graph's edge format, so it is returned parsed as
  // well as in place — a reader should not have to re-implement the header.
  const frontmatter: Record<string, string> = {};
  if (content.startsWith('---')) {
    const end = content.indexOf('\n---', 3);
    if (end > 0) {
      for (const line of content.slice(3, end).split('\n')) {
        const at = line.indexOf(':');
        if (at > 0) frontmatter[line.slice(0, at).trim()] = line.slice(at + 1).trim();
      }
    }
  }

  return {
    path: relative(root, target),
    bytes: stats.size,
    modified: stats.mtime.toISOString(),
    frontmatter,
    truncated,
    content,
  };
}

/** Read a note by path, or the root listing when no path is given. */
export function readVault(input: { path?: unknown; limit?: number }) {
  const { root, source } = vaultRoot();
  const limit = clamp(input.limit, 20, 1, 200);
  const listing = listFolder(root, input.path, limit);
  return { root, rootSource: source, ...listing };
}

/** Substring search across note text. Case-insensitive; no index, no regex. */
export function searchVault(input: { query: unknown; limit?: number; folder?: unknown }) {
  const { root, source } = vaultRoot();
  if (typeof input.query !== 'string' || input.query.trim() === '') {
    throw new Error('query is required');
  }
  const needle = input.query.trim().toLowerCase();
  const limit = clamp(input.limit, 20, 1, MAX_SEARCH_MATCHES);
  const start = input.folder ? resolveInVault(root, input.folder) : root;

  const matches: { path: string; line: number; text: string }[] = [];
  let scanned = 0;
  let skipped = 0;

  const walk = (dir: string): void => {
    if (matches.length >= limit || scanned >= MAX_SEARCH_FILES) return;
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      skipped += 1;
      return;
    }
    for (const entry of entries) {
      if (matches.length >= limit || scanned >= MAX_SEARCH_FILES) return;
      if (entry.name.startsWith('.') || SKIP_DIRS.has(entry.name)) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!entry.isFile() || !looksLikeNote(entry.name)) continue;
      scanned += 1;
      let text: string;
      try {
        text = readFileSync(full, 'utf8');
      } catch {
        skipped += 1;
        continue;
      }
      const lines = text.split('\n');
      for (let i = 0; i < lines.length; i += 1) {
        if (lines[i].toLowerCase().includes(needle)) {
          matches.push({
            path: relative(root, full),
            line: i + 1,
            text: lines[i].trim().slice(0, 240),
          });
          if (matches.length >= limit) break;
        }
      }
    }
  };

  walk(start);
  return {
    root,
    rootSource: source,
    query: input.query.trim(),
    foldersSearched: input.folder ? relative(root, start) || '.' : '.',
    filesScanned: scanned,
    matchCount: matches.length,
    truncated: scanned >= MAX_SEARCH_FILES || matches.length >= limit,
    unreadable: skipped,
    matches,
  };
}

function slugify(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '');
  return slug === '' ? 'note' : slug;
}

/** `[[Note]]` edges, which is the format the fleet's loop writes. */
function edges(key: string, value: unknown): string | null {
  if (!Array.isArray(value)) return null;
  const names = value
    .filter((v): v is string => typeof v === 'string' && v.trim() !== '')
    .map((v) => (v.trim().startsWith('[[') ? v.trim() : `[[${v.trim()}]]`));
  return names.length === 0 ? null : `${key}: [${names.map((n) => `"${n}"`).join(', ')}]`;
}

/**
 * Capture a new note.
 *
 * This is the loop's step one: a thought lands in `00-Inbox/` as a dated note
 * with edge frontmatter, and a human or a critic pass decides what happens to
 * it. It deliberately cannot rewrite an existing note — a capture that silently
 * replaces yesterday's capture is not a capture.
 */
export function captureNote(input: {
  name: unknown;
  body?: unknown;
  folder?: unknown;
  author?: unknown;
  supports?: unknown;
  contradicts?: unknown;
  supersedes?: unknown;
}) {
  const { root, source } = vaultRoot();
  if (typeof input.name !== 'string' || input.name.trim() === '') {
    throw new Error('name is required — it becomes the note filename');
  }

  const folder = typeof input.folder === 'string' && input.folder.trim() !== ''
    ? input.folder.trim()
    : '00-Inbox';
  const target = resolveInVault(root, join(folder, `${new Date().toISOString().slice(0, 10)}-${slugify(input.name)}.md`));
  if (existsSync(target)) {
    throw new Error(
      `${relative(root, target)} already exists. Capture never overwrites — pick another name, or ` +
        'read it and use the edit tool with the scope for it.',
    );
  }

  const author =
    typeof input.author === 'string' && input.author.trim() !== ''
      ? input.author.trim()
      : (process.env.CONNECTURE_AGENT_NAME ?? 'connecture');
  const body = typeof input.body === 'string' ? input.body.trim() : '';

  const header = [
    '---',
    `author: ${author}`,
    `created: ${new Date().toISOString().slice(0, 10)}`,
    edges('supports', input.supports),
    edges('contradicts', input.contradicts),
    edges('supersedes', input.supersedes),
    '---',
  ].filter((line): line is string => line !== null);

  const content = `${header.join('\n')}\n\n${body}${body === '' ? '' : '\n'}`;
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content, 'utf8');

  return {
    root,
    rootSource: source,
    path: relative(root, target),
    bytes: Buffer.byteLength(content, 'utf8'),
    author,
    note: 'Captured. The fleet\'s loop reviews inbox notes before anything is published or spent.',
  };
}

/**
 * Edit an existing note.
 *
 * Appending is the default because it is the only edit that cannot destroy
 * text: `replace` throws the previous body away, which is the one operation a
 * remote caller should have to ask for by name. Writes go through a temporary
 * file and a rename so a reader never sees half a note.
 *
 * The fleet's own rule routes note edits through `vault-loop.sh` (draft in a
 * git worktree, critic pass, commit). This tool writes the note directly, so
 * the change lands as an uncommitted edit in the vault's git tree — visible in
 * `git diff`, and the reason appending is preferred over rewriting.
 */
export function editNote(input: {
  path: unknown;
  text: unknown;
  mode?: unknown;
  heading?: unknown;
  author?: unknown;
}) {
  const { root, source } = vaultRoot();
  const target = resolveInVault(root, input.path);
  if (!existsSync(target)) throw new Error(`${String(input.path)} is not a note in the vault`);
  if (!looksLikeNote(target)) throw new Error('the vault edits markdown notes only (.md)');
  if (statSync(target).isDirectory()) throw new Error(`${String(input.path)} is a folder, not a note`);

  const mode = input.mode === 'replace' ? 'replace' : 'append';
  if (typeof input.text !== 'string' || input.text.trim() === '') {
    throw new Error('text is required — an edit with nothing in it is a mistake, not a no-op');
  }

  const before = readFileSync(target, 'utf8');
  const author =
    typeof input.author === 'string' && input.author.trim() !== ''
      ? input.author.trim()
      : (process.env.CONNECTURE_AGENT_NAME ?? 'connecture');

  let after: string;
  if (mode === 'replace') {
    after = input.text.endsWith('\n') ? input.text : `${input.text}\n`;
  } else {
    const heading =
      typeof input.heading === 'string' && input.heading.trim() !== ''
        ? input.heading.trim()
        : `${author}, ${new Date().toISOString().slice(0, 10)}`;
    const separator = before.endsWith('\n') ? '' : '\n';
    after = `${before}${separator}\n## ${heading}\n\n${input.text.trim()}\n`;
  }

  const tmp = `${target}.tmp-${process.pid}`;
  writeFileSync(tmp, after, 'utf8');
  renameSync(tmp, target);

  return {
    root,
    rootSource: source,
    path: relative(root, target),
    mode,
    bytesBefore: Buffer.byteLength(before, 'utf8'),
    bytesAfter: Buffer.byteLength(after, 'utf8'),
    note:
      mode === 'replace'
        ? 'The previous body is gone. It exists only in git history now.'
        : 'Appended as a new section.',
  };
}

function clamp(value: unknown, fallback: number, min: number, max: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(Math.trunc(n), min), max);
}
