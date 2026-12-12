import { describe, expect, it } from 'vitest';
import server from '../../../server/src/messages/types.ts?raw';
import client from './types.ts?raw';

/**
 * The contract is written once, on the server, and copied here. A copy can rot
 * silently — a field added on one side typechecks perfectly on both — so this
 * is the check that makes "verbatim" a fact rather than an intention.
 */

const MARKER = '// -------------------------------------------------------------- server-only';

/** Everything after the opening doc comment, which is the one part allowed to differ. */
function afterHeader(source: string): string {
  return source.slice(source.indexOf('*/') + 2).trim();
}

describe('the client copy of the messages contract', () => {
  it('matches the server file above its server-only marker', () => {
    const cut = server.indexOf(MARKER);
    expect(cut).toBeGreaterThan(0);
    expect(afterHeader(client)).toBe(afterHeader(server.slice(0, cut)));
  });
});
