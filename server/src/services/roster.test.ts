import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Roster } from './roster.js';

/**
 * The bus cannot unregister — `DELETE` answers 501 — so the only lever is to
 * stop republishing a name. These cover that lever being durable, reversible,
 * and honest about a name it was never able to delete at the source.
 */

let dir: string;
let file: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'connecture-roster-'));
  file = join(dir, 'roster.json');
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('Roster', () => {
  it('starts with nothing retired', () => {
    const roster = new Roster({ file });
    expect(roster.list()).toEqual([]);
    expect(roster.isRetired('leo')).toBe(false);
  });

  it('retires a name with the reason it was retired', () => {
    const roster = new Roster({ file });
    const record = roster.retire('leo', 'abandoned name');
    expect(record.name).toBe('leo');
    expect(record.note).toBe('abandoned name');
    expect(record.retiredAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(roster.isRetired('leo')).toBe(true);
    expect(roster.names()).toEqual(['leo']);
  });

  it('survives a restart, which the environment variable could not', () => {
    new Roster({ file }).retire('leo', 'gone');
    // A second instance is what a server restart amounts to.
    const reopened = new Roster({ file });
    expect(reopened.isRetired('leo')).toBe(true);
    expect(reopened.list()[0].note).toBe('gone');
  });

  it('keeps the original retirement when a name is retired again', () => {
    const roster = new Roster({ file });
    const first = roster.retire('HermeS', 'first reason');
    const second = roster.retire('hermes', 'second reason');
    expect(second.retiredAt).toBe(first.retiredAt);
    expect(second.note).toBe('second reason');
    // The name is kept as first written, so the record does not churn casing.
    expect(second.name).toBe('HermeS');
    expect(roster.list()).toHaveLength(1);
  });

  it('keeps the existing note when re-retiring without one', () => {
    const roster = new Roster({ file });
    roster.retire('leo', 'abandoned');
    expect(roster.retire('leo').note).toBe('abandoned');
  });

  it('matches names case-insensitively, since the bus writes them both ways', () => {
    const roster = new Roster({ file });
    roster.retire('HermeS');
    expect(roster.isRetired('hermes')).toBe(true);
    expect(roster.isRetired('HERMES')).toBe(true);
    expect(roster.isRetired(' hermes ')).toBe(true);
    expect(roster.isRetired('hermes-agent')).toBe(false);
  });

  it('treats a blank note as no note rather than an empty string', () => {
    const roster = new Roster({ file });
    expect(roster.retire('leo', '   ').note).toBeNull();
  });

  it('refuses to retire nothing', () => {
    const roster = new Roster({ file });
    expect(() => roster.retire('   ')).toThrow(/name is required/);
    expect(roster.list()).toEqual([]);
  });

  it('restores a name, and says so when there was nothing to restore', () => {
    const roster = new Roster({ file });
    roster.retire('leo');
    expect(roster.unretire('LEO')).toBe(true);
    expect(roster.isRetired('leo')).toBe(false);
    // The env var cannot do this without a restart; the store is what makes it
    // a live control.
    expect(roster.unretire('leo')).toBe(false);
  });

  it('sorts the list case-insensitively, so the order does not depend on how names were typed', () => {
    const roster = new Roster({ file });
    roster.retire('Muse');
    roster.retire('alpha');
    roster.retire('Beta');
    expect(roster.names()).toEqual(['alpha', 'Beta', 'Muse']);
  });

  it('writes the file owner-only', () => {
    const roster = new Roster({ file });
    roster.retire('leo', 'secret-ish');
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it('does not leave a temp file behind after a successful write', () => {
    const roster = new Roster({ file });
    roster.retire('leo');
    const leftovers = readdirSync(dir).filter((name) => name.includes('.tmp-'));
    expect(leftovers).toEqual([]);
  });

  it('renames a corrupt file instead of overwriting it, and starts empty', () => {
    writeFileSync(file, '{ this is not json');
    const roster = new Roster({ file });
    expect(roster.list()).toEqual([]);
    const quarantined = readdirSync(dir).filter((name) => name.startsWith('roster.json.corrupt-'));
    expect(quarantined).toHaveLength(1);
    // The unreadable contents are still there for whoever wants to look.
    expect(readFileSync(join(dir, quarantined[0]), 'utf8')).toBe('{ this is not json');
  });

  it('ignores a file whose shape is not a roster rather than trusting it', () => {
    writeFileSync(file, JSON.stringify({ version: 1, retired: 'nope' }));
    expect(new Roster({ file }).list()).toEqual([]);
  });

  it('reports where it stores retirements', () => {
    expect(new Roster({ file }).location).toBe(file);
  });
});
