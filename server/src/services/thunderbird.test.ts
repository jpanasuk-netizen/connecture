import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { planBatches, writeMailingLists, type TbContact } from './thunderbird.js';

/** `n` distinct, well-formed contacts. */
function makeContacts(n: number, domain = 'example.com'): TbContact[] {
  return Array.from({ length: n }, (_, i) => ({
    email: `user${i}@${domain}`,
    name: `User ${i}`,
  }));
}

type Plan = ReturnType<typeof planBatches>;
const allEmails = (plan: Plan) =>
  plan.batches.flatMap((b) => b.recipients.map((r) => r.email));

describe('planBatches — sizing', () => {
  it('fits a 339-address list into a single batch inside the Gmail daily cap', () => {
    const plan = planBatches(makeContacts(339));
    expect(plan.totalRecipients).toBe(339);
    expect(plan.batchSize).toBe(499);
    expect(plan.batches).toHaveLength(1);
    expect(plan.batches[0].count).toBe(339);
    expect(plan.overDailyCap).toBe(0);
    expect(plan.daysNeeded).toBe(1);
  });

  it('chunks past the per-message limit', () => {
    const plan = planBatches(makeContacts(1200));
    expect(plan.batches.map((b) => b.count)).toEqual([499, 499, 202]);
    expect(plan.batches.map((b) => b.index)).toEqual([1, 2, 3]);
    expect(plan.batches.map((b) => b.label)).toEqual([
      'Batch 001 (499)',
      'Batch 002 (499)',
      'Batch 003 (202)',
    ]);
  });

  it('reports how many days the whole list costs, and what exceeds today', () => {
    const plan = planBatches(makeContacts(1200));
    expect(plan.daysNeeded).toBe(3); // ceil(1200 / 500)
    expect(plan.overDailyCap).toBe(700);
    expect(plan.warnings.join(' ')).toMatch(/3 days/);
  });

  it('uses the Workspace daily cap when asked for it', () => {
    const plan = planBatches(makeContacts(1200), { provider: 'google_workspace' });
    expect(plan.daysNeeded).toBe(1);
    expect(plan.overDailyCap).toBe(0);
  });

  it('never builds a batch larger than the provider per-message limit', () => {
    const plan = planBatches(makeContacts(1200), { batchSize: 5000 });
    expect(plan.batchSize).toBe(500);
    expect(plan.batches.map((b) => b.count)).toEqual([500, 500, 200]);
  });

  it('refuses a batch size below 1 rather than looping forever', () => {
    const plan = planBatches(makeContacts(3), { batchSize: 0 });
    expect(plan.batchSize).toBe(1);
    expect(plan.batches).toHaveLength(3);
  });

  it('handles NaN and negative batch sizes without producing nonsense', () => {
    for (const bad of [Number.NaN, -5]) {
      const plan = planBatches(makeContacts(2), { batchSize: bad });
      expect(plan.batchSize).toBeGreaterThanOrEqual(1);
      expect(allEmails(plan)).toHaveLength(2);
    }
  });

  it('is empty-safe', () => {
    const plan = planBatches([]);
    expect(plan.totalRecipients).toBe(0);
    expect(plan.batches).toEqual([]);
    expect(plan.daysNeeded).toBe(1);
  });
});

describe('planBatches — recipient hygiene', () => {
  it('drops duplicate addresses case-insensitively', () => {
    const plan = planBatches([
      { email: 'A@Example.com', name: 'A' },
      { email: 'a@example.com', name: 'A again' },
      { email: 'b@example.com', name: 'B' },
    ]);
    expect(plan.found).toBe(3);
    expect(plan.duplicatesRemoved).toBe(1);
    expect(plan.totalRecipients).toBe(2);
  });

  it('separates malformed addresses instead of silently sending them', () => {
    const plan = planBatches([
      ...makeContacts(2),
      { email: 'not-an-email', name: 'Broken' },
      { email: 'no@tld', name: 'Broken too' },
    ]);
    expect(plan.invalid.map((i) => i.value)).toEqual(['not-an-email', 'no@tld']);
    expect(plan.totalRecipients).toBe(2);
  });

  it('does not count invalid addresses as valid', () => {
    // Regression: `valid` was computed as unique + invalid, which reported
    // malformed addresses as valid.
    const plan = planBatches([...makeContacts(2), { email: 'not-an-email', name: 'X' }]);
    expect(plan.invalid).toHaveLength(1);
    expect(plan.valid).toBe(plan.totalRecipients);
    expect(plan.valid).toBe(2);
  });

  it('skips blank addresses without calling them invalid', () => {
    const plan = planBatches([...makeContacts(1), { email: '   ', name: 'Blank' }]);
    expect(plan.totalRecipients).toBe(1);
    expect(plan.invalid).toHaveLength(0);
  });

  it('accounts for every input: found = unique + duplicates + invalid', () => {
    const plan = planBatches([
      ...makeContacts(5),
      { email: 'user0@example.com', name: 'dup' },
      { email: 'broken@', name: 'bad' },
    ]);
    expect(plan.found).toBe(7);
    expect(plan.totalRecipients + plan.duplicatesRemoved + plan.invalid.length).toBe(plan.found);
  });
});

describe('planBatches — batch integrity', () => {
  it('loses and repeats no recipient across batches', () => {
    const plan = planBatches(makeContacts(1200));
    const sent = allEmails(plan);
    expect(sent).toHaveLength(1200);
    expect(new Set(sent).size).toBe(1200);
    expect(sent).toEqual(makeContacts(1200).map((c) => c.email));
  });

  it('always warns about BCC, and about splitting only when it splits', () => {
    const one = planBatches(makeContacts(339)).warnings.join(' ');
    expect(one).toMatch(/BCC/);
    expect(one).not.toMatch(/need \d+ messages/);

    const split = planBatches(makeContacts(1200)).warnings.join(' ');
    expect(split).toMatch(/1200 recipients need 3 messages/);
  });
});

// ------------------------------------------------------- writing lists safely

/**
 * These exercise the real SQLite path against a throwaway profile, because the
 * interesting behaviour is the guard around Thunderbird being open — which a
 * mocked database would not tell us anything about.
 */
describe('writeMailingLists and the open-profile guard', () => {
  const home = mkdtempSync(join(tmpdir(), 'connecture-tb-home-'));
  const profile = mkdtempSync(join(tmpdir(), 'connecture-tb-profile-'));
  const book = 'abook.sqlite';
  process.env.CONNECTURE_HOME = home;

  beforeAll(async () => {
    const { DatabaseSync } = (await import('node:sqlite')) as unknown as {
      DatabaseSync: new (path: string) => {
        exec(sql: string): void;
        close(): void;
      };
    };
    const db = new DatabaseSync(join(profile, book));
    db.exec(`
      CREATE TABLE properties (card TEXT, name TEXT, value TEXT);
      CREATE TABLE lists (uid TEXT PRIMARY KEY, name TEXT, nickName TEXT, description TEXT);
      CREATE TABLE list_cards (list TEXT, card TEXT, PRIMARY KEY(list, card));
    `);
    db.close();
  });

  afterAll(() => {
    rmSync(home, { recursive: true, force: true });
    rmSync(profile, { recursive: true, force: true });
  });

  const groups = [
    { name: 'Batch 001', nickName: 'b001', recipients: [{ email: 'a@example.com', name: 'A' }] },
  ];

  it('refuses while Thunderbird is open, and says how to proceed', async () => {
    writeFileSync(join(profile, 'parent.lock'), '');
    await expect(writeMailingLists(profile, groups)).rejects.toThrow(
      /Thunderbird is running.*allowWhileRunning/s,
    );
    rmSync(join(profile, 'parent.lock'), { force: true });
  });

  it('writes when the caller accepts the risk, and flags it in the warnings', async () => {
    writeFileSync(join(profile, 'parent.lock'), '');
    try {
      const result = await writeMailingLists(profile, groups, { allowWhileRunning: true });
      expect(result.listsCreated).toEqual([{ name: 'Batch 001', members: 1 }]);
      expect(result.cardsCreated).toBe(1);
      expect(result.warnings.join(' ')).toMatch(/Thunderbird was open/);
      expect(result.warnings.join(' ')).toMatch(/Restart Thunderbird/);
    } finally {
      rmSync(join(profile, 'parent.lock'), { force: true });
    }
  });

  it('always tells the caller to restart Thunderbird to see the lists', async () => {
    const result = await writeMailingLists(profile, [
      { name: 'Batch 002', nickName: 'b002', recipients: [{ email: 'b@example.com', name: 'B' }] },
    ]);
    expect(result.warnings.join(' ')).toMatch(/Restart Thunderbird to see 1 new list/);
  });

  it('reuses a card that already exists instead of duplicating the contact', async () => {
    const result = await writeMailingLists(profile, [
      { name: 'Batch 003', nickName: 'b003', recipients: [{ email: 'a@example.com', name: 'A' }] },
    ]);
    expect(result.cardsCreated).toBe(0);
    expect(result.cardsReused).toBe(1);
  });

  it('takes a backup before writing, under the configured home', async () => {
    const result = await writeMailingLists(profile, [
      { name: 'Batch 004', nickName: 'b004', recipients: [{ email: 'c@example.com', name: 'C' }] },
    ]);
    expect(result.backupPath.startsWith(home)).toBe(true);
    expect(existsSync(join(result.backupPath, book))).toBe(true);
  });
});
