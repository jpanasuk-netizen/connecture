import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  captureNote,
  editNote,
  readVault,
  resolveInVault,
  resolveVault,
  searchVault,
} from './vault.js';

/**
 * A vault on disk, because the whole service is about what is on disk: the
 * notes are edited by other agents on other machines, so nothing here is cached
 * and every assertion is about a real file.
 */
let root: string;
const ORIGINAL = process.env.CONNECTURE_VAULT;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'vault-'));
  process.env.CONNECTURE_VAULT = root;
  mkdirSync(join(root, '00-Inbox'), { recursive: true });
  mkdirSync(join(root, '40-Content'), { recursive: true });
  writeFileSync(
    join(root, '40-Content', 'queue.md'),
    '---\nauthor: Leo\ndate: 2026-09-21\nsupports: ["[[machine-room]]"]\n---\n\n# Queue\n\nShip the slideshow pack.\n',
    'utf8',
  );
  writeFileSync(join(root, '00-Inbox', 'old.md'), '# Old\n\nA previous capture.\n', 'utf8');
  writeFileSync(join(root, '40-Content', 'notes.txt'), 'not a note\n', 'utf8');
});

afterEach(() => {
  if (ORIGINAL === undefined) delete process.env.CONNECTURE_VAULT;
  else process.env.CONNECTURE_VAULT = ORIGINAL;
});

const outside = mkdtempSync(join(tmpdir(), 'outside-'));
writeFileSync(join(outside, 'secret.md'), '# not yours\n', 'utf8');

describe('resolving the vault', () => {
  it('takes an explicit root and says where it came from', () => {
    expect(resolveVault()).toEqual({ root, source: 'env' });
  });

  it('expands a ~-prefixed root', () => {
    process.env.CONNECTURE_VAULT = '~/notes';
    expect(resolveVault().root.endsWith('/notes')).toBe(true);
    expect(resolveVault().root.startsWith('~')).toBe(false);
  });
});

describe('paths that leave the vault', () => {
  it('refuses an absolute path', () => {
    expect(() => resolveInVault(root, '/etc/passwd')).toThrow(/vault-relative/);
  });

  it('refuses a Windows-absolute path, which is absolute on the machine that runs Windows', () => {
    expect(() => resolveInVault(root, 'C:\\Users\\someone\\notes.md')).toThrow(/vault-relative/);
  });

  it('refuses traversal, with or without a leading slash', () => {
    expect(() => resolveInVault(root, '../outside/secret.md')).toThrow(/outside the vault/);
    // A leading slash makes it absolute first, which is refused earlier — the
    // caller is told the same thing either way: this is not a vault path.
    expect(() => resolveInVault(root, '/../outside/secret.md')).toThrow(/vault-relative/);
  });

  it('refuses a symlink that points out of the vault', () => {
    symlinkSync(outside, join(root, 'link'));
    expect(() => resolveInVault(root, 'link/secret.md')).toThrow(/leaves the vault through a link/);
  });

  it('accepts a plain relative path, and one that does not exist yet', () => {
    expect(resolveInVault(root, '40-Content/queue.md')).toBe(join(root, '40-Content', 'queue.md'));
    expect(resolveInVault(root, '00-Inbox/new-note.md')).toBe(join(root, '00-Inbox', 'new-note.md'));
  });

  it('requires a path at all', () => {
    expect(() => resolveInVault(root, '')).toThrow(/path is required/);
  });
});

describe('reading', () => {
  it('lists the root as folders and notes, and names the root it used', () => {
    const view = readVault({});
    if (view.kind !== 'folder') throw new Error('expected a folder listing');
    expect(view.root).toBe(root);
    expect(view.rootSource).toBe('env');
    expect(view.folders).toEqual(['00-Inbox', '40-Content']);
    // The root holds folders only, and the vault is markdown throughout.
    expect(view.notes).toEqual([]);
  });

  it('lists a folder, separating notes from everything else', () => {
    const view = readVault({ path: '40-Content' });
    if (view.kind !== 'folder') throw new Error('expected a folder listing');
    expect(view.path).toBe('40-Content');
    expect(view.notes.map((n) => n.name)).toContain('queue.md');
    expect(view.otherFiles).toContain('notes.txt');
  });

  it('returns a note with its frontmatter parsed as well as in place', () => {
    const view = readVault({ path: '40-Content/queue.md' });
    if (view.kind !== 'note') throw new Error('expected a note');
    expect(view.frontmatter).toMatchObject({ author: 'Leo', supports: '["[[machine-room]]"]' });
    expect(view.content).toContain('Ship the slideshow pack.');
  });

  it('treats a path of . as the root', () => {
    expect(readVault({ path: '.' }).kind).toBe('folder');
  });

  it('refuses to read a non-markdown file', () => {
    expect(() => readVault({ path: '40-Content/notes.txt' })).toThrow(/not a markdown note/);
  });
});

describe('searching', () => {
  it('finds the line and reports which note it is in', () => {
    const found = searchVault({ query: 'slideshow' });
    expect(found.matchCount).toBe(1);
    // Line numbers are the note's own, so a caller can cite where it read this.
    expect(found.matches[0]).toMatchObject({ path: '40-Content/queue.md', line: 9 });
    expect(found.matches[0].text).toContain('slideshow');
  });

  it('is case-insensitive and can be narrowed to a folder', () => {
    expect(searchVault({ query: 'SHIP' }).matchCount).toBe(1);
    expect(searchVault({ query: 'capture', folder: '00-Inbox' }).matchCount).toBe(1);
    expect(searchVault({ query: 'capture', folder: '40-Content' }).matchCount).toBe(0);
  });

  it('requires a query', () => {
    expect(() => searchVault({ query: '  ' })).toThrow(/query is required/);
  });
});

describe('capturing', () => {
  it('writes a dated note with edge frontmatter into the inbox', () => {
    const result = captureNote({
      name: 'Slideshow pattern mine',
      body: 'Concept 15 names the sizer.',
      author: 'Muse',
      supports: ['machine-room'],
    });
    expect(result.path).toMatch(/^00-Inbox\/\d{4}-\d{2}-\d{2}-slideshow-pattern-mine\.md$/);

    const written = readFileSync(join(root, result.path), 'utf8');
    expect(written).toContain('author: Muse');
    expect(written).toContain('supports: ["[[machine-room]]"]');
    expect(written).toContain('Concept 15 names the sizer.');
  });

  it('is slugged: punctuation and case do not reach the filename', () => {
    const result = captureNote({ name: 'Ship It: NOW! (v2)', author: 'x' });
    expect(result.path).toContain('ship-it-now-v2.md');
  });

  it('refuses to overwrite an existing note', () => {
    captureNote({ name: 'Same name' });
    expect(() => captureNote({ name: 'Same name' })).toThrow(/already exists/);
  });

  it('refuses a folder outside the vault', () => {
    expect(() => captureNote({ name: 'x', folder: '../outside' })).toThrow(/outside the vault/);
  });

  it('requires a name', () => {
    expect(() => captureNote({ name: '  ' })).toThrow(/name is required/);
  });
});

describe('editing', () => {
  it('appends a section and leaves the previous body intact', () => {
    const result = editNote({ path: '00-Inbox/old.md', text: 'A new thought.', heading: 'Muse, 2026-09-21' });
    expect(result.mode).toBe('append');
    const after = readFileSync(join(root, result.path), 'utf8');
    expect(after).toContain('A previous capture.');
    expect(after).toContain('## Muse, 2026-09-21');
    expect(after).toContain('A new thought.');
    expect(result.bytesAfter).toBeGreaterThan(result.bytesBefore);
  });

  it('replaces the body only when asked for it by name', () => {
    const result = editNote({ path: '00-Inbox/old.md', text: '# New\n', mode: 'replace' });
    expect(result.mode).toBe('replace');
    expect(readFileSync(join(root, result.path), 'utf8')).toBe('# New\n');
  });

  it('refuses a note that does not exist, and one that is not markdown', () => {
    expect(() => editNote({ path: '00-Inbox/missing.md', text: 'x' })).toThrow(/not a note/);
    expect(() => editNote({ path: '40-Content/notes.txt', text: 'x' })).toThrow(/markdown notes only/);
  });

  it('refuses an empty edit rather than writing a blank section', () => {
    expect(() => editNote({ path: '00-Inbox/old.md', text: '   ' })).toThrow(/text is required/);
  });

  it('leaves no temporary file behind', () => {
    editNote({ path: '00-Inbox/old.md', text: 'x' });
    expect(existsSync(join(root, '00-Inbox', `old.md.tmp-${process.pid}`))).toBe(false);
  });
});
