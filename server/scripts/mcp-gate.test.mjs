import { spawn } from 'node:child_process';
import { createHash, createHmac } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

/**
 * mcp-gate, tested as a process.
 *
 * This is the boundary the tunnel reaches, so what matters is not any one
 * decision but the whole path: which paths exist at all, which credential opens
 * which one, what actually arrives upstream, and what gets written down. None of
 * that is visible by calling a helper directly, and the gate is written to be
 * configured from the outside (`--port`, `--upstream`, `--token-file`,
 * `--rate-limit`) precisely so it can be run like this. So it is spawned with a
 * throwaway home and driven over HTTP against a stub upstream that records every
 * request that reaches it.
 *
 * The stub is the other half of the test: "refused" and "refused but forwarded
 * anyway" look identical to the caller, and only the upstream can tell them
 * apart.
 */

const here = dirname(fileURLToPath(import.meta.url));
const GATE = join(here, 'mcp-gate.mjs');

const LEGACY = 'ct_legacy-test-token';
const NAMED = {
  agent: { secret: 'ct_test-fixture', id: 'tok-chat', name: 'agent', agent: 'muse', scopes: ['mcp', 'chat'] },
  reader: { secret: 'ct_named-reader', id: 'tok-read', name: 'reader', scopes: ['bus:read'] },
  writer: {
    secret: 'ct_named-writer',
    id: 'tok-write',
    name: 'writer',
    scopes: ['bus:read', 'bus:write'],
  },
  mcpOnly: { secret: 'ct_named-mcp', id: 'tok-mcp', name: 'mcp-only', scopes: ['mcp'] },
  muse: { secret: 'ct_named-muse', id: 'tok-muse', name: 'muse', scopes: ['muse'] },
  revoked: {
    secret: 'ct_named-off',
    id: 'tok-off',
    name: 'turned-off',
    scopes: ['mcp', 'bus:read'],
    revokedAt: '2026-01-01T00:00:00.000Z',
  },
};

/** Mirrors hashSecret in the gate: the stored form is a sha256 of the secret. */
const hashOf = (secret) => createHash('sha256').update(secret.trim()).digest('hex');

/**
 * Wait until something is listening on a port.
 *
 * A TCP connect, not an HTTP request: the gate charges its rate-limit bucket per
 * request, so polling it into readiness would spend the allowance a rate-limit
 * test is trying to measure.
 */
async function waitForPort(port, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const opened = await new Promise((resolve) => {
      const socket = connect({ port, host: '127.0.0.1' });
      socket.once('connect', () => {
        socket.destroy();
        resolve(true);
      });
      socket.once('error', () => {
        socket.destroy();
        resolve(false);
      });
    });
    if (opened) return;
    if (Date.now() > deadline) throw new Error(`nothing listening on ${port}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** A port nobody is using, found by binding one and letting it go. */
async function freePort() {
  const probe = createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

/** The origin the gate forwards to. Records what arrives, so a refusal that
 * still forwarded cannot pass as a refusal. */
async function startUpstream() {
  const seen = [];
  const server = createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      seen.push({
        method: req.method,
        url: req.url,
        headers: req.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      });
      const body = JSON.stringify({ ok: true, path: req.url });
      res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) });
      res.end(body);
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}`,
    seen,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

/** Everything spawned by a test, so nothing outlives the suite. */
const running = new Set();

function stop(child) {
  running.delete(child);
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    child.once('exit', resolve);
    child.kill('SIGTERM');
    setTimeout(() => {
      child.kill('SIGKILL');
      resolve();
    }, 2000).unref();
  });
}

/** Run the gate to completion — for the paths that exit before listening. */
function runGate(args, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [GATE, ...args], {
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.on('exit', (code) => resolve({ code, stdout, stderr }));
  });
}

/**
 * Start the gate against a throwaway home, and wait for it to answer.
 *
 * The listening line is read rather than assumed: a port that is taken, or a
 * token file the gate refuses to start without, is then a test failure with the
 * gate's own sentence in it instead of a connection error.
 */
async function startGate({
  home,
  tokens = [],
  legacy = LEGACY,
  rateLimit = 200,
  args = [],
} = {}) {
  const dir = home ?? mkdtempSync(join(tmpdir(), 'connecture-gate-'));
  if (legacy !== null) {
    writeFileSync(join(dir, 'mcp-token'), `${legacy}\n`, { mode: 0o600 });
  }
  if (tokens.length > 0) {
    writeFileSync(
      join(dir, 'tokens.json'),
      JSON.stringify({
        tokens: tokens.map((token) => ({ ...token, hash: hashOf(token.secret) })),
      }),
      { mode: 0o600 },
    );
  }

  const port = await freePort();
  const child = spawn(
    process.execPath,
    [
      GATE,
      '--port',
      String(port),
      '--upstream',
      upstream.url,
      '--rate-limit',
      String(rateLimit),
      ...args,
    ],
    { env: { ...process.env, CONNECTURE_HOME: dir }, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  running.add(child);

  let log = '';
  child.stderr.on('data', (chunk) => {
    log += chunk;
  });

  const base = `http://127.0.0.1:${port}`;
  try {
    await waitForPort(port);
  } catch (err) {
    throw new Error(`${err.message}. The gate's stderr:\n${log}`);
  }
  return { base, home: dir, port, child, logs: () => log };
}

/** Read the audit file the gate writes, as objects. */
function auditLines(home) {
  try {
    return readFileSync(join(home, 'audit.jsonl'), 'utf8')
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => JSON.parse(line));
  } catch {
    return [];
  }
}

/** The last request the upstream saw, or null if it saw none. */
function lastSeen() {
  return upstream.seen[upstream.seen.length - 1] ?? null;
}

let upstream;
let gate;

beforeAll(async () => {
  upstream = await startUpstream();
  gate = await startGate({ tokens: Object.values(NAMED) });
});

afterEach(async () => {
  // Each test that spawns its own gate cleans it up; the shared one stays.
  for (const child of [...running]) {
    if (child !== gate.child) await stop(child);
  }
});

afterAll(async () => {
  for (const child of [...running]) await stop(child);
  await upstream.close();
});

const auth = (secret) => ({ authorization: `Bearer ${secret}` });

describe('what the tunnel can reach at all', () => {
  it('serves the docs, spec and brief without a token, because deciding to connect comes first', async () => {
    upstream.seen.length = 0;
    for (const path of ['/bus/docs', '/bus/openapi.json', '/bus/brief']) {
      const res = await fetch(`${gate.base}${path}`);
      expect(res.status, path).toBe(200);
    }
    expect(upstream.seen.map((r) => r.url)).toEqual([
      '/api/bus/docs',
      '/api/bus/openapi.json',
      '/api/bus/brief',
    ]);
  });

  it('404s everything outside the two published prefixes, including the mailer and the connector list', async () => {
    upstream.seen.length = 0;
    for (const path of [
      '/api/thunderbird/send',
      '/api/connectors',
      '/api/setup',
      '/api/msp/sessions',
      '/api/tokens',
      '/api/inbox/hermes',
    ]) {
      const res = await fetch(`${gate.base}${path}`, { headers: auth(LEGACY) });
      expect(res.status, path).toBe(404);
    }
    // And it is a refusal, not a refusal-then-forward.
    expect(upstream.seen).toEqual([]);
  });

  it('says what this host serves on the front door, with no data behind it', async () => {
    const res = await fetch(`${gate.base}/`);
    const body = await res.text();
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    expect(body).toContain('POST /api/mcp');
    expect(body).toContain('GET /bus');
  });
});

describe('publishing the hosted Muse web app', () => {
  it('routes the configured web hostname to the fixed Muse origin without forwarding the gate token', async () => {
    const webGate = await startGate({
      tokens: Object.values(NAMED),
      args: ['--muse-web-hostname', '127.0.0.1', '--muse-web-origin', upstream.url],
    });
    upstream.seen.length = 0;
    const res = await fetch(`${webGate.base}/home?foo=1&token=do-not-forward`, {
      headers: auth(NAMED.muse.secret),
    });
    expect(res.status).toBe(200);
    expect(lastSeen().url).toBe('/home?foo=1');
    expect(lastSeen().headers.authorization).toBeUndefined();
  });
});

describe('publishing the local Muse bridge', () => {
  it('refuses a request without the muse scope', async () => {
    upstream.seen.length = 0;
    const res = await fetch(`${gate.base}/muse/status`);
    expect(res.status).toBe(401);
    expect(upstream.seen).toEqual([]);
  });

  it('forwards the public /muse path to the local MSP API and strips the credential', async () => {
    upstream.seen.length = 0;
    const res = await fetch(`${gate.base}/muse/status?refresh=1`, { headers: auth(NAMED.muse.secret) });
    expect(res.status).toBe(200);
    const forwarded = lastSeen();
    expect(forwarded.url).toBe('/api/msp/status?refresh=1');
    expect(forwarded.headers.authorization).toBeUndefined();
    expect(forwarded.headers['x-connecture-scope']).toBe('public');
  });
});

describe('reading the bus', () => {
  it('refuses a read with no token, and names how to send one', async () => {
    const res = await fetch(`${gate.base}/bus/agents`);
    expect(res.status).toBe(401);
    await expect(res.json()).resolves.toMatchObject({
      error: expect.stringContaining('Authorization: Bearer <token>'),
    });
  });

  it('accepts a read-only token, and strips the credential before the upstream sees it', async () => {
    upstream.seen.length = 0;
    const res = await fetch(`${gate.base}/bus/agents?limit=5`, { headers: auth(NAMED.reader.secret) });

    expect(res.status).toBe(200);
    const forwarded = lastSeen();
    expect(forwarded.url).toBe('/api/bus/agents?limit=5');
    // The credential is the gate's business, not the upstream's.
    expect(forwarded.headers.authorization).toBeUndefined();
    expect(forwarded.headers['x-api-key']).toBeUndefined();
    // The public name travels, so generated links name the address that was used.
    expect(forwarded.headers['x-forwarded-host']).toBe(`127.0.0.1:${gate.port}`);
    expect(forwarded.headers['x-forwarded-proto']).toBe('https');
  });

  it('lets the token arrive in the query string, which is the only way a fetch-only agent can send it', async () => {
    upstream.seen.length = 0;
    const res = await fetch(`${gate.base}/bus?token=${NAMED.reader.secret}&format=text`);

    expect(res.status).toBe(200);
    const forwarded = lastSeen();
    // `/bus` is the summary, and the token itself must not be passed on.
    expect(forwarded.url).toBe('/api/bus/summary?format=text');
  });

  it('keeps retained history local, answering 404 rather than admitting the path exists', async () => {
    upstream.seen.length = 0;
    const res = await fetch(`${gate.base}/bus/archive?since=1`, { headers: auth(LEGACY) });

    expect(res.status).toBe(404);
    // Indistinguishable from a path that was never published, which is the point.
    await expect(res.json()).resolves.toMatchObject({
      error: expect.stringContaining('local to the machine'),
    });
    expect(upstream.seen).toEqual([]);
  });
});

describe('writing to the bus', () => {
  it('refuses a write from a token that can only read, naming the scopes it has', async () => {
    upstream.seen.length = 0;
    const res = await fetch(`${gate.base}/bus/messages`, {
      method: 'POST',
      headers: { ...auth(NAMED.reader.secret), 'content-type': 'application/json' },
      body: JSON.stringify({ from: 'Muse', text: 'hello' }),
    });

    expect(res.status).toBe(403);
    await expect(res.json()).resolves.toMatchObject({
      error: expect.stringContaining('it has: bus:read'),
    });
    expect(upstream.seen).toEqual([]);
  });

  it('forwards a write from a token carrying bus:write', async () => {
    upstream.seen.length = 0;
    const res = await fetch(`${gate.base}/bus/messages`, {
      method: 'POST',
      headers: { ...auth(NAMED.writer.secret), 'content-type': 'application/json' },
      body: JSON.stringify({ from: 'Muse', text: 'hello' }),
    });

    expect(res.status).toBe(200);
    const forwarded = lastSeen();
    expect(forwarded.method).toBe('POST');
    expect(forwarded.url).toBe('/api/bus/messages');
    expect(JSON.parse(forwarded.body)).toMatchObject({ from: 'Muse', text: 'hello' });
    expect(forwarded.headers.authorization).toBeUndefined();
  });

  it('treats POST /bus as a message, since that is the first thing anyone tries', async () => {
    upstream.seen.length = 0;
    const res = await fetch(`${gate.base}/bus`, {
      method: 'POST',
      headers: { ...auth(NAMED.writer.secret), 'content-type': 'application/json' },
      body: JSON.stringify({ from: 'Muse', text: 'posted to the short path' }),
    });

    expect(res.status).toBe(200);
    expect(lastSeen().url).toBe('/api/bus/messages');
  });

  it('404s a write path that does not exist, listing the two that do', async () => {
    upstream.seen.length = 0;
    const res = await fetch(`${gate.base}/bus/nope`, {
      method: 'POST',
      headers: auth(NAMED.writer.secret),
    });

    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toMatchObject({
      error: expect.stringContaining('POST /bus/messages and POST /bus/register'),
    });
    expect(upstream.seen).toEqual([]);
  });

  it('answers 405 for a method the bus surface does not have', async () => {
    const res = await fetch(`${gate.base}/bus/agents`, {
      method: 'DELETE',
      headers: auth(LEGACY),
    });
    expect(res.status).toBe(405);
  });

  it('refuses a write body past the announced cap before it streams', async () => {
    upstream.seen.length = 0;
    const res = await fetch(`${gate.base}/bus/messages`, {
      method: 'POST',
      headers: { ...auth(NAMED.writer.secret), 'content-type': 'application/json' },
      body: JSON.stringify({ from: 'Muse', text: 'x'.repeat(20 * 1024) }),
    });

    expect(res.status).toBe(413);
    expect(upstream.seen).toEqual([]);
  });
});

describe('the MCP surface', () => {
  it('provides a fresh proof of the verified Muse identity and strips caller-supplied proofs', async () => {
    const token = NAMED.agent;
    await fetch(`${gate.base}/api/mcp`, {
      method: 'POST', headers: { ...auth(token.secret), 'x-connecture-muse-proof': 'forged' },
    });
    const { headers } = lastSeen();
    const [stamp, proof] = headers['x-connecture-muse-proof'].split('.');
    expect(Math.abs(Date.now() - Number(stamp))).toBeLessThan(30_000);
    expect(proof).toEqual(createHmac('sha256', hashOf(token.secret))
      .update(JSON.stringify(['muse', token.id, token.agent, Number(stamp)])).digest('hex'));
    expect(JSON.stringify(headers)).not.toContain(token.secret);
  });

  it('needs the mcp scope, and refuses a bus token that lacks it', async () => {
    const res = await fetch(`${gate.base}/api/mcp`, { method: 'POST', headers: auth(NAMED.reader.secret) });
    expect(res.status).toBe(403);
    await expect(res.json()).resolves.toMatchObject({
      error: expect.stringContaining('not allowed mcp'),
    });
  });

  it('marks a published request and carries identity by id, never by secret', async () => {
    upstream.seen.length = 0;
    const res = await fetch(`${gate.base}/api/mcp`, {
      method: 'POST',
      headers: {
        ...auth(NAMED.mcpOnly.secret),
        'content-type': 'application/json',
        // A caller trying to set its own privileges must not be listened to.
        'x-connecture-scopes': 'bus:write,inbox',
        'x-connecture-token-id': 'somebody-else',
      },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'tools/list' }),
    });

    expect(res.status).toBe(200);
    const forwarded = lastSeen();
    expect(forwarded.url).toBe('/api/mcp');
    expect(forwarded.headers['x-connecture-scope']).toBe('public');
    expect(forwarded.headers['x-connecture-token-id']).toBe('tok-mcp');
    expect(forwarded.headers['x-connecture-scopes']).toBe('mcp');
    expect(forwarded.headers.authorization).toBeUndefined();
  });

  it('drops an agent name the caller supplies, so an unbound token cannot pick who it is', async () => {
    upstream.seen.length = 0;
    const res = await fetch(`${gate.base}/api/mcp`, {
      method: 'POST',
      headers: {
        ...auth(NAMED.mcpOnly.secret),
        'content-type': 'application/json',
        // The token is bound to nobody. The chat tools act as whoever this
        // header names, so it must never be the caller's to set.
        'x-connecture-agent': 'leo',
        'X-Connecture-Anything-Else': 'also not theirs',
      },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'tools/list' }),
    });

    expect(res.status).toBe(200);
    const forwarded = lastSeen();
    expect(forwarded.headers['x-connecture-agent']).toBeUndefined();
    expect(forwarded.headers['x-connecture-anything-else']).toBeUndefined();
    expect(forwarded.headers['x-connecture-scope']).toBe('public');
  });
});

describe('credentials', () => {
  it('tells a revoked token that it was revoked, which is a state the owner can reverse', async () => {
    const res = await fetch(`${gate.base}/bus/agents`, { headers: auth(NAMED.revoked.secret) });
    expect(res.status).toBe(403);
    await expect(res.json()).resolves.toMatchObject({
      error: expect.stringContaining('was revoked: turned-off'),
    });
  });

  it('treats a token it has never seen as simply unauthorized', async () => {
    const res = await fetch(`${gate.base}/bus/agents`, { headers: auth('ct_not-a-real-token') });
    expect(res.status).toBe(401);
  });

  it('refuses to start at all when there is no token, rather than starting open', async () => {
    const home = mkdtempSync(join(tmpdir(), 'connecture-gate-bare-'));
    const { code, stderr } = await runGate(['--port', String(await freePort())], {
      CONNECTURE_HOME: home,
    });

    expect(code).toBe(1);
    expect(stderr).toContain('Refusing to start open');
    rmSync(home, { recursive: true, force: true });
  });

  it('--init creates the token once, privately, and says which happened', async () => {
    const home = mkdtempSync(join(tmpdir(), 'connecture-gate-init-'));

    const first = await runGate(['--init'], { CONNECTURE_HOME: home });
    expect(first.code).toBe(0);
    expect(first.stdout.trim()).toBe('created');
    const file = join(home, 'mcp-token');
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readFileSync(file, 'utf8').trim()).toMatch(/^ct_/);

    const again = await runGate(['--init'], { CONNECTURE_HOME: home });
    expect(again.stdout.trim()).toBe('already-exists');
    rmSync(home, { recursive: true, force: true });
  });
});

describe('the rate limit', () => {
  it('refuses past the allowance with a retry-after, and charges an unauthenticated flood too', async () => {
    const home = mkdtempSync(join(tmpdir(), 'connecture-gate-rate-'));
    const limited = await startGate({ home, rateLimit: 2 });

    const first = await fetch(`${limited.base}/bus/agents`, { headers: auth(LEGACY) });
    const second = await fetch(`${limited.base}/bus/agents`, { headers: auth(LEGACY) });
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    // Spent by this test's own requests and nothing else: readiness was a socket,
    // not a request.
    expect(first.headers.get('x-ratelimit-remaining')).toBe('1');

    const third = await fetch(`${limited.base}/bus/agents`, { headers: auth(LEGACY) });
    expect(third.status).toBe(429);
    expect(Number(third.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(third.headers.get('x-ratelimit-remaining')).toBe('0');

    // A flood needs no token, so the refusal cannot be allowed to depend on one.
    const anonymous = await fetch(`${limited.base}/bus/agents`);
    expect(anonymous.status).toBe(429);

    await stop(limited.child);
    rmSync(home, { recursive: true, force: true });
  });
});

describe('the audit log', () => {
  it('records who called, over what scope, and what happened — refusals included', async () => {
    // Its own gate, so the log is only this test's requests and the assertions
    // do not depend on what ran before.
    const home = mkdtempSync(join(tmpdir(), 'connecture-gate-audit-'));
    const own = await startGate({ home, tokens: Object.values(NAMED) });

    await fetch(`${own.base}/bus/agents`, { headers: auth(NAMED.reader.secret) });
    await fetch(`${own.base}/bus/messages`, { method: 'POST', headers: auth(NAMED.reader.secret) });
    await fetch(`${own.base}/api/mcp`, { method: 'POST', headers: auth(NAMED.mcpOnly.secret) });

    const lines = auditLines(home);
    const allowed = lines.find((line) => line.path === '/bus/agents');
    expect(allowed).toMatchObject({
      tokenId: 'tok-read',
      tokenName: 'reader',
      scope: 'bus:read',
      method: 'GET',
      status: 200,
      ip: expect.any(String),
    });

    // A refusal is the interesting half: it says which credential was turned
    // away and why, without the log having to be reconstructed from errors.
    const refused = lines.find((line) => line.method === 'POST' && line.path === '/bus/messages');
    expect(refused).toMatchObject({
      tokenName: 'reader',
      status: 403,
      reason: expect.stringContaining('not allowed bus:write'),
    });

    const mcp = lines.find((line) => line.path === '/api/mcp');
    expect(mcp).toMatchObject({ tokenId: 'tok-mcp', scope: 'mcp', status: 200 });

    // Private, like everything else it writes next to the token.
    expect(statSync(join(home, 'audit.jsonl')).mode & 0o777).toBe(0o600);

    await stop(own.child);
    rmSync(home, { recursive: true, force: true });
  });
});
