import { Router } from 'express';
import { directoryAgents, messages } from '../messages/runtime.js';
import { stayple } from '../services/stayple.js';
import {
  SCOPES,
  auditFilePath,
  createToken,
  legacyTokenPath,
  listTokens,
  readAudit,
  revokeToken,
  tokensFilePath,
  type Scope,
} from '../services/tokens.js';

/**
 * Token management.
 *
 * Local only. The gate publishes neither this nor anything else that would let a
 * caller mint credentials for itself — a public endpoint that can hand out
 * access is not an endpoint with access control, it is a formality.
 *
 * The gate reads the same file this writes (mcp-gate.mjs repeats the hash
 * lookup), so a change here takes effect on the next request with no restart.
 */
export const tokensRouter: Router = Router();

function fail(res: { status(c: number): { json(b: unknown): void } }, code: number, message: string) {
  res.status(code).json({ error: message });
}

tokensRouter.get('/', (_req, res) => {
  const home = messages().home().id;
  res.set('Cache-Control', 'private, no-store').json({
    agents: directoryAgents(stayple.view().employees, true).map(member => ({
      address: member.tenantId === home ? member.handle : member.id, name: member.name,
    })),
    scopes: SCOPES,
    tokens: listTokens(),
    audit: readAudit(25),
    files: { tokens: tokensFilePath(), legacy: legacyTokenPath(), audit: auditFilePath() },
  });
});

/**
 * Mint a token.
 *
 * The secret is in the response and nowhere else: it is stored hashed, so this
 * is the only opportunity to copy it. Named tokens can be revoked; the legacy
 * single token cannot, which is the reason to move off it.
 */
tokensRouter.post('/', (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const name = typeof body.name === 'string' ? body.name : '';
  if (name.trim() === '') {
    fail(res, 400, 'name is required — an unnamed token cannot be attributed in the audit log');
    return;
  }
  const scopes = Array.isArray(body.scopes) ? (body.scopes.map(String) as Scope[]) : undefined;
  const agent = typeof body.agent === 'string' && body.agent.trim() !== '' ? body.agent.trim() : null;
  try {
    const { token, record } = createToken({ name, ...(scopes ? { scopes } : {}), agent });
    res.json({
      token,
      record,
      note: 'Shown once. It is stored hashed, so it cannot be shown again — revoke and re-mint instead.',
    });
  } catch (err) {
    fail(res, 400, err instanceof Error ? err.message : String(err));
  }
});

/** Revoke by id. The record stays, so audit lines still resolve to a name. */
tokensRouter.delete('/:id', (req, res) => {
  const id = req.params.id;
  if (id === 'legacy') {
    fail(res, 400, `the legacy token is the mcp-token file, so it cannot be revoked here — delete or rotate ${legacyTokenPath()}`);
    return;
  }
  if (!revokeToken(id)) {
    fail(res, 404, `no live token with id ${id}`);
    return;
  }
  res.json({ ok: true, id, tokens: listTokens() });
});

/** Who has been calling, and what they got. */
tokensRouter.get('/audit', (req, res) => {
  const limit = Number(req.query.limit ?? 100);
  res.json({ entries: readAudit(Number.isFinite(limit) ? limit : 100) });
});
