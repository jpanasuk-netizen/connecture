/**
 * Test isolation. `store.ts` resolves its state path at module load, so this
 * must run before any import of the store — which is what vitest setupFiles
 * guarantees. Without it a test could read, or worse overwrite, the real
 * credential store in ~/.connecture.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.CONNECTURE_HOME = mkdtempSync(join(tmpdir(), 'connecture-test-'));
