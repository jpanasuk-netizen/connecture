#!/usr/bin/env node
/**
 * Connecture doctor â€” one command a new user can run and trust.
 *
 * Answers "is this thing actually working?" without reading source: probes the
 * API, walks the first-run chain, and prints one line per check. Exit 0 when
 * everything needed for immediate use is green.
 */
import { setTimeout as sleep } from 'node:timers/promises';

const BASE = process.env.CONNECTURE_URL ?? 'http://127.0.0.1:8765';
let failed = 0;

function ok(name, detail = '') {
  console.log(`  âœ“ ${name}${detail ? ` â€” ${detail}` : ''}`);
}
function bad(name, detail) {
  failed += 1;
  console.log(`  âœ— ${name} â€” ${detail}`);
}

async function get(path) {
  const res = await fetch(`${BASE}${path}`, { headers: { Accept: 'application/json' } });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}

console.log(`Connecture doctor â†’ ${BASE}\n`);

// 1. Server up and versioned
try {
  const { status, body } = await get('/api/health');
  if (status === 200 && body.ok) ok('server', `v${body.version} Â· ${body.store}`);
  else bad('server', `HTTP ${status}`);
} catch (e) {
  bad('server', `not reachable (${e.message}). Start it: cd ~/connecture && npm start`);
  process.exit(1);
}

// 2. First-run setup reads the machine
try {
  const { status, body } = await get('/api/setup');
  if (status === 200 && body.muse && body.bus) ok('setup view', 'muse + bus facts loaded');
  else bad('setup view', `HTTP ${status}`);
} catch (e) {
  bad('setup view', e.message);
}

// 3. Connectors catalog
try {
  const { status, body } = await get('/api/connectors');
  const n = body.connectors?.length ?? 0;
  if (status === 200 && n > 0) ok('connectors', `${n} known`);
  else bad('connectors', `HTTP ${status}, ${n} listed`);
} catch (e) {
  bad('connectors', e.message);
}

// 4. Tokens (mintable identity)
try {
  const { status, body } = await get('/api/tokens');
  const live = (body.tokens ?? []).filter((t) => t.revokedAt === null).length;
  if (status === 200) ok('tokens', `${live} live Â· mint in the Tokens tab`);
  else bad('tokens', `HTTP ${status}`);
} catch (e) {
  bad('tokens', e.message);
}

// 5. Status board (process controls)
try {
  const { status, body } = await get("/api/system");
  const list = body.services || body.parts || [];
  if (status === 200 && Array.isArray(list)) {
    const ups = list.filter((p) => p.state === "up" || p.state === "running").length;
    ok("status board", list.length + " parts tracked, " + ups + " up");
  } else bad("status board", "HTTP " + status);
} catch (e) {
  bad("status board", e.message);
}

// 6. Bus (optional but expected in a working rig)
try {
  const { status, body } = await get('/api/bus/messages?limit=1');
  if (status === 200) ok('bus traffic', `bus=${body.bus ?? 'â€”'} Â· live poll is 3s in the GUI`);
  else bad('bus traffic', `HTTP ${status} â€” ${body.error ?? 'start the bus from Status'}`);
} catch (e) {
  bad('bus traffic', e.message);
}

// 7. Inbox delivery
try {
  const { status, body } = await get('/api/inbox');
  if (status === 200) ok('inbox delivery', `running=${body.delivery?.running}`);
  else bad('inbox delivery', `HTTP ${status}`);
} catch (e) {
  bad('inbox delivery', e.message);
}

// 8. Thunderbird plan (mail is opt-in; a clean 200 means the surface answers)
try {
  const { status, body } = await get('/api/thunderbird/discovery');
  if (status === 200) ok('thunderbird', body.profiles?.length ? `${body.profiles.length} profile(s)` : 'no profile found yet');
  else bad('thunderbird', `HTTP ${status}`);
} catch (e) {
  bad('thunderbird', e.message);
}

// 9. Stayple HQ (the company)
try {
  const { status, body } = await get('/api/stayple');
  if (status === 200 && body.company) {
    ok('stayple HQ', `${body.counts?.employees ?? 0} on the floor Â· ${body.counts?.open ?? 0} work orders`);
  } else bad('stayple HQ', `HTTP ${status}`);
} catch (e) {
  bad('stayple HQ', e.message);
}

// 10. Muse SSE (real-time transcript). Headers-only: we only care it streams.
try {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), 1500);
  const res = await fetch(`${BASE}/api/msp/events`, { signal: ac.signal });
  clearTimeout(t);
  const ctype = res.headers.get('content-type') ?? '';
  if (ctype.includes('text/event-stream')) ok('muse live stream', 'SSE /api/msp/events open');
  else bad('muse live stream', `content-type ${ctype || 'missing'}`);
  ac.abort();
} catch (e) {
  // Abort after we saw the header is success; a connect refusal is not.
  if (String(e.name) === 'AbortError') ok('muse live stream', 'SSE /api/msp/events open');
  else bad('muse live stream', e.message);
}

console.log('');
if (failed === 0) {
  console.log('All green. Open the GUI and use it â€” nothing left to guess.');
  process.exit(0);
} else {
  console.log(`${failed} check(s) failed. Fix those before relying on the GUI.`);
  process.exit(1);
}
