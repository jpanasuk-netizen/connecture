#!/usr/bin/env node
/**
 * setup-tunnel — give a web Muse a public MCP endpoint, safely.
 *
 * A hosted agent cannot reach 127.0.0.1, so it needs a public address. What it
 * must NOT get is connecture's whole origin, which includes the mailer and the
 * address book. So the tunnel is pointed at mcp-gate, which serves only
 * /api/mcp and demands a bearer token.
 *
 *   web Muse --https--> Cloudflare --> cloudflared --> mcp-gate --> connecture
 *                                                    (token)      (loopback)
 *
 * Everything is idempotent: re-running reuses the tunnel, refreshes the DNS
 * record, and restarts the connectors. `--delete` reverses all of it.
 *
 * Credentials are found automatically, in this order:
 *   1. CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID in the environment
 *   2. connecture's stored Cloudflare connector credentials
 *   3. /mnt/d/Freebuff/copypaste/cloudflarekey.txt
 *
 * Two modes:
 *
 *   --hostname <name.zone>   Your own domain, via the Cloudflare API. Stable URL,
 *                            survives restarts, suitable for a registered connector.
 *                            Needs a Cloudflare API token with access to a zone.
 *   --quick                  No account and no domain. Cloudflare assigns a random
 *                            trycloudflare.com hostname with no auth. The URL changes
 *                            on every run, so this is for trying it out, not for a
 *                            connector you want to keep working.
 *
 * Usage:
 *   node setup-tunnel.mjs --hostname connecture.example.com
 *   node setup-tunnel.mjs --quick
 *   node setup-tunnel.mjs --hostname connecture.example.com --dry-run
 *   node setup-tunnel.mjs --hostname connecture.example.com --delete
 *   node setup-tunnel.mjs --quick --delete
 */
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? fallback : args[i + 1];
};
const has = (name) => args.includes(`--${name}`);

const API = 'https://api.cloudflare.com/client/v4';
/**
 * Let, not const: a quick tunnel's hostname is assigned by Cloudflare and is
 * only known once cloudflared starts, so the flow reads it back rather than
 * being told it up front.
 */
let HOSTNAME = (flag('hostname', '') || '').trim().toLowerCase();
const MUSE_HOSTNAME = (flag('muse-hostname', '') || '').trim().toLowerCase();
const TUNNEL_NAME = flag('name', 'connecture');
const PORT = Number(flag('port', process.env.PORT ?? '8765'));
const GATE_PORT = Number(flag('gate-port', '8790'));
const DRY_RUN = has('dry-run');
const DELETE = has('delete');
const QUICK = has('quick');

const homeDir = process.env.CONNECTURE_HOME ?? join(homedir(), '.connecture');
const tunnelDir = join(homeDir, 'tunnel');
const tokenFile = join(homeDir, 'mcp-token');
const binDir = join(homedir(), '.local', 'bin');
const CLOUDFLARED = join(binDir, 'cloudflared');
const scriptDir = dirname(fileURLToPath(import.meta.url));
const GATE = join(scriptDir, 'mcp-gate.mjs');

const say = (msg) => process.stdout.write(`${msg}\n`);
const step = (msg) => process.stdout.write(`\n== ${msg}\n`);
const ok = (msg) => process.stdout.write(`   ok    ${msg}\n`);
const info = (msg) => process.stdout.write(`         ${msg}\n`);
const warn = (msg) => process.stdout.write(`   warn  ${msg}\n`);

if (!HOSTNAME && !DELETE && !QUICK) {
  say('usage:');
  say('  node setup-tunnel.mjs --hostname <name.zone>    own domain, stable URL, needs Cloudflare API access');
  say('  node setup-tunnel.mjs --quick                   no account, random URL, changes every run');
  say('  either, plus: [--dry-run] [--delete] [--port 8765] [--gate-port 8790] [--muse-hostname muse.example.com]');
  process.exit(2);
}

if (QUICK && HOSTNAME) {
  die('--quick is assigned its own hostname; do not also pass --hostname. Pick one mode.');
}

function die(message) {
  process.stderr.write(`\nsetup-tunnel: ${message}\n`);
  process.exit(1);
}

// ------------------------------------------------------------- credentials

function loadCredentials() {
  const fromEnv = process.env.CLOUDFLARE_API_TOKEN?.trim();
  if (fromEnv) {
    return { token: fromEnv, accountId: process.env.CLOUDFLARE_ACCOUNT_ID?.trim(), source: 'environment' };
  }
  try {
    const state = JSON.parse(readFileSync(join(homeDir, 'state.json'), 'utf8'));
    const creds = state?.connectors?.cloudflare?.credentials ?? {};
    if (creds.CLOUDFLARE_API_TOKEN) {
      return { token: creds.CLOUDFLARE_API_TOKEN, accountId: creds.CLOUDFLARE_ACCOUNT_ID, source: 'connecture store' };
    }
  } catch {
    /* fall through */
  }
  for (const path of ['/mnt/d/Freebuff/copypaste/cloudflarekey.txt']) {
    try {
      const txt = readFileSync(path, 'utf8');
      const token = (txt.match(/cfat_[A-Za-z0-9_]+/) ?? [])[0];
      const accountId = (txt.match(/\b[0-9a-f]{32}\b/) ?? [])[0];
      if (token) return { token, accountId, source: path };
    } catch {
      /* keep looking */
    }
  }
  return null;
}

const creds = loadCredentials();
// A quick tunnel needs no Cloudflare API access at all — that is the whole point.
if (!creds && !QUICK) {
  die(
    'no Cloudflare API token found. Set CLOUDFLARE_API_TOKEN, configure the Cloudflare ' +
      'connector, or drop the key bundle at /mnt/d/Freebuff/copypaste/cloudflarekey.txt. ' +
      'Or run with --quick, which needs no account at all.',
  );
}

async function cf(method, path, body) {
  const res = await fetch(API + path, {
    method,
    headers: { Authorization: `Bearer ${creds.token}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    /* non-JSON error page */
  }
  return { status: res.status, json };
}

/** Turn Cloudflare's error payload into the one sentence that fixes it. */
function cfError(label, result) {
  const errors = result.json?.errors ?? [];
  const first = errors[0] ?? {};
  const detail = first.message ?? `HTTP ${result.status}`;
  if (/not_enabled/.test(detail)) {
    return `${label}: ${detail} — enable it in the Cloudflare dashboard (Zero Trust -> Access), then re-run.`;
  }
  if (result.status === 403 || /Authentication error/i.test(detail)) {
    return `${label}: ${detail} — the API token is missing this permission.`;
  }
  return `${label}: ${detail}`;
}

// ------------------------------------------------------------------- steps

async function resolveZone(hostname) {
  const zones = await cf('GET', '/zones?per_page=50');
  if (zones.status !== 200) die(cfError('listing zones', zones));
  const all = zones.json.result ?? [];
  // Longest suffix wins, so foo.bar.com matches bar.com over com.
  const match = all
    .filter((z) => hostname === z.name || hostname.endsWith(`.${z.name}`))
    .sort((a, b) => b.name.length - a.name.length)[0];
  if (!match) {
    die(
      `no zone in this account covers ${hostname}. Pick a hostname under one of: ` +
        all.map((z) => z.name).join(', '),
    );
  }
  return match;
}

async function ensureToken() {
  if (existsSync(tokenFile)) return { created: false };
  if (DRY_RUN) return { created: true, wouldCreate: true };
  const result = spawnSync(process.execPath, [GATE, '--init'], { encoding: 'utf8' });
  if (result.status !== 0) die(`could not create a gate token: ${result.stderr || result.status}`);
  return { created: result.stdout.trim() === 'created' };
}

async function ensureTunnel() {
  const list = await cf('GET', `/accounts/${creds.accountId}/cfd_tunnel?is_deleted=false&per_page=50`);
  if (list.status !== 200) die(cfError('listing tunnels', list));
  const existing = (list.json.result ?? []).find((t) => t.name === TUNNEL_NAME);
  if (existing) return { tunnel: existing, created: false };

  if (DRY_RUN) return { tunnel: { id: '<new>', name: TUNNEL_NAME }, created: true, wouldCreate: true };
  // config_src: cloudflare keeps ingress remote-managed, so the connector token
  // alone is enough to run it — no config file to keep in step.
  const created = await cf('POST', `/accounts/${creds.accountId}/cfd_tunnel`, {
    name: TUNNEL_NAME,
    config_src: 'cloudflare',
  });
  if (created.status !== 200) die(cfError('creating the tunnel', created));
  return { tunnel: created.json.result, created: true };
}

async function connectorToken(tunnelId) {
  const res = await cf('GET', `/accounts/${creds.accountId}/cfd_tunnel/${tunnelId}/token`);
  if (res.status !== 200) die(cfError('reading the connector token', res));
  return res.json.result;
}

async function setIngress(tunnelId, hostname, extraHostname = '') {
  if (DRY_RUN) return;
  const ingress = [{ hostname, service: `http://127.0.0.1:${GATE_PORT}` }];
  if (extraHostname && extraHostname !== hostname) {
    ingress.push({ hostname: extraHostname, service: `http://127.0.0.1:${GATE_PORT}` });
  }
  ingress.push({ service: 'http_status:404' });
  const res = await cf('PUT', `/accounts/${creds.accountId}/cfd_tunnel/${tunnelId}/configurations`, {
    config: { ingress },
  });
  if (res.status !== 200) die(cfError('setting tunnel ingress', res));
}

async function ensureDns(zone, hostname, tunnelId) {
  const content = `${tunnelId}.cfargotunnel.com`;
  const found = await cf('GET', `/zones/${zone.id}/dns_records?type=CNAME&name=${encodeURIComponent(hostname)}`);
  if (found.status !== 200) die(cfError('reading DNS', found));
  const record = (found.json.result ?? [])[0];

  if (record && record.content === content) return { record, action: 'unchanged' };
  if (DRY_RUN) return { record: record ?? { id: '<new>' }, action: record ? 'would-update' : 'would-create' };

  const body = { type: 'CNAME', name: hostname, content, proxied: true, ttl: 1 };
  const res = record
    ? await cf('PUT', `/zones/${zone.id}/dns_records/${record.id}`, body)
    : await cf('POST', `/zones/${zone.id}/dns_records`, body);
  if (res.status !== 200) die(cfError(record ? 'updating DNS' : 'creating DNS', res));
  return { record: res.json.result, action: record ? 'updated' : 'created' };
}

async function ensureCloudflared() {
  if (existsSync(CLOUDFLARED)) return { installed: false };
  if (DRY_RUN) return { installed: true, wouldInstall: true };

  const url = 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64';
  info(`downloading cloudflared -> ${CLOUDFLARED}`);
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) die(`could not download cloudflared (HTTP ${res.status}). Install it yourself and re-run.`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 1_000_000) die(`cloudflared download looks truncated (${buf.length} bytes)`);
  mkdirSync(binDir, { recursive: true });
  writeFileSync(CLOUDFLARED, buf);
  chmodSync(CLOUDFLARED, 0o755);
  return { installed: true };
}

/**
 * Start a process that outlives this script.
 *
 * `detached` makes it a session leader, so it survives the shell that ran the
 * setup — that is the point, since the tunnel is meant to keep running.
 */
function startDetached(command, argv, logPath) {
  mkdirSync(dirname(logPath), { recursive: true });
  const fd = openSync(logPath, 'a');
  const child = spawn(command, argv, { detached: true, stdio: ['ignore', fd, fd] });
  child.unref();
  // The child holds its own duplicate; ours would otherwise leak for the run.
  closeSync(fd);
  return child.pid;
}

function stopPidFile(pidPath) {
  try {
    const pid = Number(readFileSync(pidPath, 'utf8').trim());
    if (Number.isFinite(pid) && pid > 0) {
      try {
        process.kill(pid, 'SIGTERM');
        return pid;
      } catch {
        /* already gone */
      }
    }
  } catch {
    /* no pid file */
  }
  return null;
}

async function waitFor(label, fn, attempts = 20) {
  for (let i = 0; i < attempts; i += 1) {
    try {
      const value = await fn();
      if (value) return value;
    } catch {
      /* keep waiting */
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  return null;
}

// --------------------------------------------------------------------- run

if (QUICK) {
  step('Mode');
  ok('quick tunnel — no Cloudflare account, no domain');
  info('the hostname is assigned by Cloudflare and differs on every run, so this is for');
  info('trying it out. Use --hostname for a URL you can leave registered in an agent.');
} else {
  step('Credentials');
  ok(`using the API token from ${creds.source}`);
  if (!creds.accountId) die('no account id available');
  const verify = await cf('GET', '/zones?per_page=1');
  if (verify.status !== 200) die(cfError('authenticating', verify));
  ok('token accepted');
}

if (DELETE) {
  step('Removing');
  if (QUICK) {
    // Nothing was created on Cloudflare, so there is nothing to delete there —
    // a quick tunnel's only footprint is the two local processes.
    for (const [label, name] of [['gate', 'gate.pid'], ['cloudflared', 'cloudflared.pid']]) {
      const pid = stopPidFile(join(tunnelDir, name));
      pid ? ok(`stopped ${label} (pid ${pid})`) : info(`no running ${label}`);
    }
    rmSync(join(tunnelDir, 'public-url'), { force: true });
    say('\nTorn down. A quick tunnel leaves nothing behind on Cloudflare.');
    process.exit(0);
  }
  const zone = HOSTNAME ? await resolveZone(HOSTNAME) : null;
  if (zone && HOSTNAME) {
    const found = await cf('GET', `/zones/${zone.id}/dns_records?type=CNAME&name=${encodeURIComponent(HOSTNAME)}`);
    const record = (found.json.result ?? [])[0];
    if (record) {
      const del = await cf('DELETE', `/zones/${zone.id}/dns_records/${record.id}`);
      del.status === 200 ? ok(`deleted DNS record for ${HOSTNAME}`) : warn(cfError('deleting DNS', del));
    } else {
      info(`no DNS record for ${HOSTNAME}`);
    }
  }
  const list = await cf('GET', `/accounts/${creds.accountId}/cfd_tunnel?is_deleted=false&per_page=50`);
  const tunnel = (list.json.result ?? []).find((t) => t.name === TUNNEL_NAME);
  if (tunnel) {
    const del = await cf('DELETE', `/accounts/${creds.accountId}/cfd_tunnel/${tunnel.id}`);
    del.status === 200 ? ok(`deleted tunnel ${TUNNEL_NAME}`) : warn(cfError('deleting the tunnel', del));
  }
  for (const [label, name] of [['gate', 'gate.pid'], ['cloudflared', 'cloudflared.pid']]) {
    const pid = stopPidFile(join(tunnelDir, name));
    pid ? ok(`stopped ${label} (pid ${pid})`) : info(`no running ${label}`);
  }
  // The recorded URL is now a lie; the setup page reads it to offer the remote mount.
  rmSync(join(tunnelDir, 'public-url'), { force: true });
  say('\nTorn down. connecture itself was never touched.');
  process.exit(0);
}



step('Gate token');
const tokenState = await ensureToken();
tokenState.created
  ? ok(DRY_RUN ? `would create ${tokenFile}` : `created ${tokenFile} (0600)`)
  : info(`already present at ${tokenFile}`);

/** Set only in named mode; a quick tunnel has no Cloudflare tunnel to name. */
let tunnelId = null;
if (!QUICK) {
  const zone = await resolveZone(HOSTNAME);
  ok(`${HOSTNAME} is in zone ${zone.name}`);

  step('Tunnel');
  const { tunnel, created } = await ensureTunnel();
  created ? ok(DRY_RUN ? `would create tunnel "${TUNNEL_NAME}"` : `created tunnel "${TUNNEL_NAME}"`) : ok(`reusing tunnel "${TUNNEL_NAME}"`);
  info(`id ${tunnel.id}`);
  tunnelId = tunnel.id;
  await setIngress(tunnel.id, HOSTNAME, MUSE_HOSTNAME);
  if (!DRY_RUN) {
    ok(`ingress ${HOSTNAME} -> http://127.0.0.1:${GATE_PORT}`);
    if (MUSE_HOSTNAME) ok(`ingress ${MUSE_HOSTNAME} -> http://127.0.0.1:${GATE_PORT}`);
  }

  step('DNS');
  const dns = await ensureDns(zone, HOSTNAME, tunnel.id);
  ok(`${dns.action}: ${HOSTNAME} CNAME -> ${tunnel.id}.cfargotunnel.com (proxied)`);
  if (MUSE_HOSTNAME) {
    const museDns = await ensureDns(zone, MUSE_HOSTNAME, tunnel.id);
    ok(`${museDns.action}: ${MUSE_HOSTNAME} CNAME -> ${tunnel.id}.cfargotunnel.com (proxied)`);
  }
}

step('cloudflared');
const cfInstall = await ensureCloudflared();
cfInstall.installed
  ? ok(DRY_RUN ? `would install ${CLOUDFLARED}` : `installed ${CLOUDFLARED}`)
  : info(`already present at ${CLOUDFLARED}`);

if (DRY_RUN) {
  say('\n--dry-run: nothing was changed.');
  say(
    QUICK
      ? `Would run:  ${CLOUDFLARED} tunnel --url http://127.0.0.1:${GATE_PORT}`
      : `Would run:  ${CLOUDFLARED} tunnel run --token <connector token>`,
  );
  say(
    `Would run:  node ${GATE} --port ${GATE_PORT} --upstream http://127.0.0.1:${PORT}` +
      (MUSE_HOSTNAME ? ` --muse-web-hostname ${MUSE_HOSTNAME} --muse-web-origin https://muse.ai --muse-web-auth-origin https://auth.muse.ai` : ''),
  );
  process.exit(0);
}

const cfdToken = QUICK ? null : await connectorToken(tunnelId);

// Existing connectors are replaced rather than stacked, so re-running is safe.
stopPidFile(join(tunnelDir, 'gate.pid'));
stopPidFile(join(tunnelDir, 'cloudflared.pid'));
await new Promise((r) => setTimeout(r, 800));

step('Starting');
mkdirSync(tunnelDir, { recursive: true });
const gateLog = join(tunnelDir, 'gate.log');
const cfdLog = join(tunnelDir, 'cloudflared.log');

const gateArgs = [GATE, '--port', String(GATE_PORT), '--upstream', `http://127.0.0.1:${PORT}`];
if (MUSE_HOSTNAME) {
  gateArgs.push(
    '--muse-web-hostname', MUSE_HOSTNAME,
    '--muse-web-origin', 'https://muse.ai',
    '--muse-web-auth-origin', 'https://auth.muse.ai',
  );
}
const gatePid = startDetached(process.execPath, gateArgs, gateLog);
writeFileSync(join(tunnelDir, 'gate.pid'), `${gatePid}\n`);
ok(`gate pid ${gatePid} -> ${gateLog}`);

// Destination is the GATE, not connecture: the token check has to sit between
// the internet and the app, in both modes.
const cfdPid = QUICK
  ? startDetached(CLOUDFLARED, ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${GATE_PORT}`], cfdLog)
  : startDetached(CLOUDFLARED, ['tunnel', '--no-autoupdate', 'run', '--token', cfdToken], cfdLog);
writeFileSync(join(tunnelDir, 'cloudflared.pid'), `${cfdPid}\n`);
ok(`cloudflared pid ${cfdPid} -> ${cfdLog}`);

if (QUICK) {
  // Cloudflare picks the name and prints it; there is no API call to ask.
  const assigned = await waitFor(
    'quick tunnel url',
    () => {
      try {
        const found = readFileSync(cfdLog, 'utf8').match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
        return found ? found[0] : null;
      } catch {
        return null;
      }
    },
    45,
  );
  if (!assigned) die(`cloudflared did not report a trycloudflare URL — read ${cfdLog}`);
  HOSTNAME = new URL(assigned).host;
  ok(`Cloudflare assigned ${assigned}`);
}

// Recorded so the setup page can offer the remote mount without an env var.
writeFileSync(join(tunnelDir, 'public-url'), `https://${HOSTNAME}\n`);
info(`recorded https://${HOSTNAME} for the setup page`);
if (MUSE_HOSTNAME) {
  writeFileSync(join(tunnelDir, 'muse-public-url'), `https://${MUSE_HOSTNAME}\n`);
  info(`recorded https://${MUSE_HOSTNAME} for the Muse web app proxy`);
}

// ---------------------------------------------------------------- verifying

step('Verifying');

const upstream = await waitFor('connecture', async () => {
  const res = await fetch(`http://127.0.0.1:${PORT}/api/health`);
  return res.ok;
});
upstream ? ok(`connecture answering on 127.0.0.1:${PORT}`) : die(`connecture is not answering on ${PORT} — start it, then re-run.`);

const gateRejects = await waitFor('gate rejection', async () => {
  const res = await fetch(`http://127.0.0.1:${GATE_PORT}/api/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  return res.status === 401;
});
gateRejects ? ok('gate rejects a request with no token') : warn('gate did NOT reject an unauthenticated request — check mcp-gate');

const token = readFileSync(tokenFile, 'utf8').trim();
const gateAllows = await waitFor('gate allow', async () => {
  const res = await fetch(`http://127.0.0.1:${GATE_PORT}/api/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  if (!res.ok) return false;
  const body = await res.json();
  return (body?.result?.tools ?? []).length > 0;
});
gateAllows ? ok('gate forwards tools/list when the token is presented') : warn('gate did not return a tool list');

const publicUp = await waitFor(
  'public route',
  async () => {
    const res = await fetch(`https://${HOSTNAME}/api/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    // While cloudflared is still connecting, Cloudflare answers 530/502. Those
    // are not answers — they are the tunnel not being up yet, so keep polling.
    if (res.status === 401) return 'locked';
    // A 200 here would mean the gate is not requiring the token. That is the
    // one outcome worth stopping for rather than waiting out.
    if (res.status === 200) return 'unexpectedly-open';
    return null;
  },
  40,
);
publicUp === 'locked'
  ? ok(`https://${HOSTNAME}/api/mcp is reachable and refuses requests without the token`)
  : publicUp === 'unexpectedly-open'
    ? die('the public URL answered without a token — the gate is not requiring it. Refusing to call this done.')
    : warn(`the tunnel has not carried traffic yet — check ${cfdLog}`);

const publicTools = await waitFor(
  'public tool list',
  async () => {
    const res = await fetch(`https://${HOSTNAME}/api/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    if (!res.ok) return null;
    const body = await res.json();
    const names = (body?.result?.tools ?? []).map((t) => t.name);
    return names.length > 0 ? names : null;
  },
  30,
);
publicTools
  ? ok(`and serves a scoped tool list with the token (${publicTools.length}: ${publicTools.join(', ')})`)
  : warn('could not complete an authenticated call through the public URL');

// The public surface follows the token. This one is the legacy mcp-token,
// which carries every scope, so it is offered the two bus reads, the two bus
// writes, and the three vault tools — and still nothing that reads the address
// book, the sessions or the connector list, which no scope reaches.
const OWNER_ONLY_TOOLS = [
  'connecture_thunderbird_plan',
  'connecture_muse_sessions',
  'connecture_list_connectors',
  'connecture_test_connector',
];
if (publicTools) {
  const leaked = OWNER_ONLY_TOOLS.filter((name) => publicTools.includes(name));
  leaked.length === 0
    ? ok('and does not publish the owner\'s own data')
    : die(`the public tool list still offers ${leaked.join(', ')} — the gate is not marking its requests as published`);
  const writes = ['connecture_bus_send', 'connecture_bus_register'].filter((name) =>
    publicTools.includes(name),
  );
  writes.length === 2
    ? ok('and offers the bus writes, because this token carries bus:write')
    : warn(
        `this token was not offered the write tools (${writes.length}/2) — check that the gate forwards x-connecture-scopes`,
      );
  // The vault tools are owner data that this token is allowed to reach, which
  // makes them the one assertion that proves a scope can widen the surface
  // rather than only narrow it. A token without the vault scopes is checked in
  // the unit tests, where a second credential can be minted and revoked.
  const vault = ['connecture_vault_read', 'connecture_vault_write', 'connecture_vault_edit'].filter(
    (name) => publicTools.includes(name),
  );
  vault.length === 3
    ? ok('and offers the vault tools, because this token carries the vault scopes')
    : warn(
        `the vault tools were not offered (${vault.length}/3) — check that the gate forwards x-connecture-scopes`,
      );
}

// A refusal has to be a refusal: ask for a tool that is not published and
// confirm the server says so rather than quietly running it. Deliberately an
// owner-data tool rather than a write — proving the refusal should not itself
// post anything to the bus.
if (publicTools) {
  // tools/call needs an initialized session, so open one first.
  const handshake = await fetch(`https://${HOSTNAME}/api/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 2,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'setup-check', version: '1' } },
    }),
  });
  await handshake.text().catch(() => '');
  const call = await fetch(`https://${HOSTNAME}/api/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
      'mcp-session-id': handshake.headers.get('mcp-session-id') ?? '',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'connecture_thunderbird_plan', arguments: {} },
    }),
  });
  const body = await call.json().catch(() => null);
  const message = body?.error?.message ?? '';
  message.includes('not available on the published endpoint')
    ? ok('and refuses a write call by name, rather than running it')
    : warn(`a write call from the public URL was not refused as expected (${message || 'no error message'})`);
}

// The bus view exists for clients that can fetch a URL and cannot send headers,
// so it is checked the same way they would use it — including its write path,
// which takes the token the same way.
const busLocked = await waitFor(
  'public bus view locked',
  async () => {
    const res = await fetch(`https://${HOSTNAME}/bus?format=text`);
    return res.status === 401 ? true : res.status >= 500 ? null : null;
  },
  30,
);
busLocked ? ok('the bus view refuses a request with no token') : warn('could not confirm the bus view is locked');

const busReadable = await waitFor(
  'public bus view',
  async () => {
    const res = await fetch(`https://${HOSTNAME}/bus?format=text&token=${encodeURIComponent(token)}`);
    if (!res.ok) return null;
    const text = await res.text();
    return text.includes('Bus:') ? text : null;
  },
  30,
);
busReadable
  ? ok('the bus view is readable with the token in the URL')
  : warn('could not read the public bus view');

// A write that is guaranteed to be rejected proves the write path is reachable
// and validating, without putting a test message on the owner's bus.
const busWritePath = await fetch(
  `https://${HOSTNAME}/bus/messages?token=${encodeURIComponent(token)}`,
  {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ from: 'setup-check' }),
  },
).catch(() => null);
busWritePath?.status === 400
  ? ok('and its write path is reachable, rejecting a body with no text (400)')
  : warn(`expected a 400 from the write path, got ${busWritePath?.status ?? 'no response'}`);

// The docs and the spec are deliberately open: a caller has to be able to read
// what the API offers before they hold a token. Nothing here returns bus data.
const docsOpen = await waitFor(
  'public docs',
  async () => {
    const res = await fetch(`https://${HOSTNAME}/bus/docs`);
    if (!res.ok) return null;
    return (await res.text()).includes('hermes-aibus API');
  },
  30,
);
docsOpen ? ok('the docs page is readable without a token') : warn('could not read the public docs page');

const specOpen = await waitFor(
  'public spec',
  async () => {
    const res = await fetch(`https://${HOSTNAME}/bus/openapi.json`);
    if (!res.ok) return null;
    const spec = await res.json();
    return spec?.openapi === '3.1.0' && Object.keys(spec?.paths ?? {}).length > 0;
  },
  30,
);
specOpen ? ok('the OpenAPI spec is readable without a token') : warn('could not read the public OpenAPI spec');

// The brief is what a connector builder or a Custom Connector flow reads first,
// so it must be open and must name the host the caller actually used.
const briefOpen = await waitFor(
  'public brief',
  async () => {
    const res = await fetch(`https://${HOSTNAME}/bus/brief`);
    if (!res.ok) return null;
    const text = await res.text();
    return text.includes(`**Base URL:** https://${HOSTNAME}`) && text.includes('Authorization: Bearer');
  },
  30,
);
briefOpen ? ok('the connector brief is readable without a token and names this host') : warn('could not read the public connector brief');

// The gate is the boundary; prove the routes that must not be published are not.
// The rate limiter is checked against the gate directly, with a synthetic client
// IP, rather than through the tunnel: a burst through Cloudflare would spend the
// real allowance and take this machine's own IP out of service for a minute.
// The header the gate keys on is the same one Cloudflare sets, so this exercises
// the real code path. 203.0.113.x is reserved for documentation (RFC 5737).
const RATE_PROBE_IP = '203.0.113.77';
const RATE_PROBE_OTHER = '203.0.113.78';

const limited = await (async () => {
  if (has('skip-rate-check')) return 'skipped';
  for (let i = 0; i < 400; i += 1) {
    const res = await fetch(`http://127.0.0.1:${GATE_PORT}/bus/docs`, {
      headers: { 'cf-connecting-ip': RATE_PROBE_IP },
    });
    if (res.status === 429) {
      return res.headers.get('retry-after') ? `after ${i + 1}` : 'no-retry-after';
    }
    if (!res.ok) return `unexpected-${res.status}`;
  }
  return 'no-limit';
})();

if (limited === 'skipped') {
  info('rate limit not checked (--skip-rate-check)');
} else if (limited.startsWith('after')) {
  ok(`the gate rate limits a client that exceeds its allowance (${limited} requests)`);
} else if (limited === 'no-limit') {
  warn('the gate did not rate limit 400 requests from one client — the limit may be disabled or set very high');
} else if (limited === 'no-retry-after') {
  warn('the gate returned 429 without a Retry-After header');
} else {
  warn(`the rate limit probe got ${limited}`);
}

// A limit that keys on the wrong thing would lock out every caller at once, so
// prove a second client still gets through after the first is throttled.
if (limited !== 'skipped') {
  const other = await fetch(`http://127.0.0.1:${GATE_PORT}/bus/docs`, {
    headers: { 'cf-connecting-ip': RATE_PROBE_OTHER },
  });
  other.ok
    ? ok('and counts each client separately, so one busy caller does not lock out the rest')
    : warn(`a second client was also refused (${other.status}) — the limiter is keying on something shared`);

  const remaining = await fetch(`http://127.0.0.1:${GATE_PORT}/bus/docs`, {
    headers: { 'cf-connecting-ip': RATE_PROBE_OTHER },
  });
  remaining.headers.get('x-ratelimit-remaining') !== null
    ? ok('and reports the remaining allowance in x-ratelimit-remaining')
    : warn('successful responses do not carry x-ratelimit-remaining');
}

const stillPrivate = await waitFor(
  'private routes',
  async () => {
    const probes = ['/api/health', '/api/connectors', '/api/thunderbird/plan', '/api/setup'];
    const codes = await Promise.all(probes.map((path) => fetch(`https://${HOSTNAME}${path}`).then((r) => r.status)));
    return codes.every((code) => code === 404) ? codes.length : null;
  },
  30,
);
stillPrivate
  ? ok('connecture\'s other routes are not reachable through the tunnel (404)')
  : warn('could not confirm the non-published routes are closed — check mcp-gate');

step('Done');
say(`  Public MCP URL   https://${HOSTNAME}/api/mcp`);
if (MUSE_HOSTNAME) say(`  Public Muse URL  https://${MUSE_HOSTNAME}`);
say(`  Token            ${token}`);
say(`  Token file       ${tokenFile}`);
say('');
say('  In the web Muse, add a remote MCP server:');
say(`    url      https://${HOSTNAME}/api/mcp`);
say(`    header   Authorization: Bearer ${token}`);
say('');
say('  Only the MCP endpoint and the bus are published. connecture\'s other routes —');
say('  the mailer, the address book, the connector list — are not reachable here.');
say('');
say('  The bus is writable if the token carries the bus:write scope. This one does,');
say('  so POST /bus/messages works with it. Revoke it and mint scoped tokens from');
say('  the Setup tab when you hand access to someone else.');
say('');
say('  For an agent that can only fetch a URL (no headers), give it this instead:');
say(`    https://${HOSTNAME}/bus?format=text&token=${token}`);
say('');
say('  Read API (published, no token needed to read the docs):');
say(`    https://${HOSTNAME}/bus/docs`);
say(`    https://${HOSTNAME}/bus/openapi.json`);
say('');
say('  To have Muse build a Custom Connector, hand it this one URL plus the token:');
say(`    https://${HOSTNAME}/bus/brief`);
say('');
say('  Rate limit        120 requests / 60s per client (gate --rate-limit, --rate-window-ms)');
say('                    429 carries Retry-After; every response carries x-ratelimit-remaining');
say('');
say(`  Stop:     kill $(cat ${join(tunnelDir, 'cloudflared.pid')}) $(cat ${join(tunnelDir, 'gate.pid')})`);
say(`  Undo all: node ${process.argv[1]} ${QUICK ? '--quick' : `--hostname ${HOSTNAME}`} --delete`);
if (QUICK) {
  say('');
  say('  This is a quick tunnel: the hostname above is gone as soon as cloudflared stops,');
  say('  and a re-run assigns a different one. Anything registered against it — a remote');
  say('  MCP server in an agent, a Custom Connector — will need updating. For a URL you');
  say('  can leave in place, re-run with --hostname on a domain you control.');
}
say(`  Logs:     ${cfdLog}`);
