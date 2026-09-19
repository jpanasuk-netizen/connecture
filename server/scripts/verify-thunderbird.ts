/**
 * Verifies the Thunderbird path end to end **without touching the live profile**.
 *
 * It stages a fresh copy of a local (non-synced) address book into a temp dir,
 * plans the real batches from the real address books, writes the mailing lists
 * into the *copy*, reads them back with the same reader the connector uses, and
 * asserts the counts.
 *
 * Reproducible by construction: every run starts from a clean staging dir, so
 * re-running cannot accumulate lists.
 *
 * Usage: npm run verify:thunderbird -w server
 */
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  collectContacts,
  discoverThunderbird,
  planBatches,
  readBook,
  writeMailingLists,
  WRITE_TARGET_BOOK,
} from '../src/services/thunderbird.js';

let failures = 0;
function check(label: string, actual: unknown, expected: unknown): void {
  const ok = actual === expected;
  if (!ok) failures += 1;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${label}: ${String(actual)}${ok ? '' : ` (expected ${String(expected)})`}`);
}

const discovery = await discoverThunderbird();
if (discovery.profiles.length === 0) {
  console.log('  no Thunderbird profile with an address book found');
  process.exit(1);
}

const profile = discovery.profiles.find((p) => p.isDefault) ?? discovery.profiles[0];
console.log(`profile : ${profile.name}`);
console.log(`root    : ${discovery.root}`);
for (const b of profile.addressBooks) {
  console.log(
    `  book  : ${b.file}  cards=${b.cards} withEmail=${b.withEmail} lists=${b.lists} synced=${b.synced}`,
  );
}

const localBook = profile.addressBooks.find((b) => !b.synced);
if (!localBook) {
  console.log('\nNo non-synced address book available to write into — nothing to verify.');
  process.exit(1);
}
console.log(`target  : ${localBook.file} (local, not synced)`);

// ---- stage a fresh copy so the live profile is never written to -------------
const stage = mkdtempSync(join(tmpdir(), 'connecture-tb-verify-'));
try {
  for (const suffix of ['', '-wal', '-shm']) {
    const src = join(profile.path, `${localBook.file}${suffix}`);
    if (existsSync(src)) copyFileSync(src, join(stage, `${localBook.file}${suffix}`));
  }

  const { contacts, perBook } = await collectContacts(discovery);
  const plan = planBatches(contacts, { batchSize: 499 });

  console.log('\n=== pooled plan (real address books) ===');
  console.log(`  per book      : ${perBook.map((b) => `${b.file}=${b.count}`).join('  ')}`);
  console.log(`  unique valid  : ${plan.totalRecipients}`);
  console.log(`  duplicates    : ${plan.duplicatesRemoved}   invalid: ${plan.invalid.length}`);
  console.log(`  batches       : ${plan.batches.length} at <=${plan.batchSize} recipients`);

  console.log('\n=== writing lists into the staged copy ===');
  const written = await writeMailingLists(
    stage,
    plan.batches.map((b) => ({
      name: b.label,
      nickName: `b${String(b.index).padStart(3, '0')}`,
      recipients: b.recipients,
    })),
    { book: localBook.file },
  );
  console.log(`  lists created : ${written.listsCreated.map((l) => `${l.name}=${l.members}`).join(', ')}`);
  console.log(`  cards created : ${written.cardsCreated}  reused: ${written.cardsReused}`);
  console.log(`  backup        : ${written.backupPath}`);

  console.log('\n=== read back ===');
  const back = await readBook(stage, localBook.file);
  console.log(
    `  cards=${back.cards} contacts=${back.contacts.length} lists=${back.lists} members=${back.listMembers} synced=${back.synced}`,
  );

  console.log('\n=== assertions ===');
  check('lists written', back.lists, plan.batches.length);
  check('list members', back.listMembers, plan.totalRecipients);
  check('contacts written', back.contacts.length, plan.totalRecipients);
  check('staged book still local', back.synced, false);

  // Re-running must reuse cards rather than duplicate them.
  const again = await writeMailingLists(
    stage,
    plan.batches.map((b) => ({ name: `${b.label} r2`, recipients: b.recipients })),
    { book: localBook.file },
  );
  check('second write reuses existing cards', again.cardsCreated, 0);
} finally {
  rmSync(stage, { recursive: true, force: true });
}

console.log(`\nVERDICT: ${failures === 0 ? 'PASS' : `FAIL (${failures})`}`);
process.exit(failures === 0 ? 0 : 1);
