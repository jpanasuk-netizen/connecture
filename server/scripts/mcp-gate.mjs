#!/usr/bin/env node
/**
 * mcp-gate — the only thing the tunnel is allowed to reach.
 *
 * Exposing connecture's origin directly would publish every route, including
 * the mailer (`/api/thunderbird/send`), the address book, and MSP. A tunnel
 * routes by hostname, not by path, so the boundary has to be a process that
 * only knows about one path.
 *
 * This forwards `/api/mcp` and nothing else, and requires a bearer token it
 * reads from a file — so rotating the token does not mean restarting anything.
 *
 *   node mcp-gate.mjs --port 8790 --upstream http://127.0.0.1:8765 \
 *                     --token-file ~/.connecture/mcp-token
 */
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { createHash, createHmac, randomBytes } from 'node:crypto';

const args = process.argv.slice(2);
function flag(name, fallback) {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? fallback : args[i + 1];
}
function has(name) {
  return args.includes(`--${name}`);
}

const homeDir = process.env.CONNECTURE_HOME ?? join(homedir(), '.connecture');
const PORT = Number(flag('port', '8790'));
const UPSTREAM = flag('upstream', 'http://127.0.0.1:8765');
const TOKEN_FILE = flag('token-file', join(homeDir, 'mcp-token'));
/** The only paths this process is willing to forward. */
const ALLOWED_PREFIX = flag('allow', '/api/mcp');
/**
 * Public view of the bus, for clients that can only fetch a URL. Reads and the
 * two writes both live here; which of them a caller gets is decided by scopes.
 */
const BUS_PATH = flag('bus-path', '/bus');
/** Public, authenticated bridge to the local Muse MSP API. */
const MUSE_PATH = flag('muse-path', '/muse');
/** Optional web-app proxy: when the request Host matches, every path goes to Muse. */
const MUSE_WEB_HOSTNAME = (flag('muse-web-hostname', '') || '').trim().toLowerCase();
const MUSE_WEB_ORIGIN = flag('muse-web-origin', 'https://muse.ai');
const MUSE_WEB_AUTH_ORIGIN = flag('muse-web-auth-origin', 'https://auth.muse.ai');
const MUSE_WEB_AUTH_PREFIX = flag('muse-web-auth-prefix', '/aymh');
/** The public connect page and its join requests (see server/src/routes/connect.ts). */
const CONNECT_PATH = '/connect';
const CONNECT_ROUTES = new Map([
  [`GET ${CONNECT_PATH}`, '/api/connect/public'],
  [`HEAD ${CONNECT_PATH}`, '/api/connect/public'],
  [`GET ${CONNECT_PATH}/skill.md`, '/api/connect/public/skill.md'],
  [`HEAD ${CONNECT_PATH}/skill.md`, '/api/connect/public/skill.md'],
  [`POST ${CONNECT_PATH}/request`, '/api/connect/public/request'],
  [`GET ${CONNECT_PATH}/status`, '/api/connect/public/status'],
]);
/** Internal prefixes the published routes live under. */
const BUS_UPSTREAM = '/api/bus';
const MUSE_UPSTREAM = '/api/msp';
/**
 * Describing the API is what lets someone decide to connect at all, so the spec
 * and the docs page are readable without a token. Everything that returns bus
 * data still requires one.
 */
const BUS_OPEN_PATHS = new Set([
  `${BUS_PATH}/docs`,
  `${BUS_PATH}/openapi.json`,
  // The integration brief carries no bus data and is what a connector builder
  // reads first, so it is open for the same reason the docs are.
  `${BUS_PATH}/brief`,
]);
/**
 * The writable bus paths, and where each lands internally.
 *
 * `POST /bus` is here on purpose: it is the first thing anyone tries, and a 404
 * teaches nothing — the body that request carries already means "post this".
 */
const BUS_WRITE_TARGETS = new Map([
  [BUS_PATH, `${BUS_UPSTREAM}/messages`],
  [`${BUS_PATH}/messages`, `${BUS_UPSTREAM}/messages`],
  [`${BUS_PATH}/register`, `${BUS_UPSTREAM}/register`],
]);
/**
 * Bus paths that stay on the machine.
 *
 * The published surface is a deliberately narrow slice: the live window and the
 * roster. Retained history is a longer view of the same bus, so letting a
 * `bus:read` token reach it is a decision about what that credential means
 * rather than a detail of a route — and until that is decided, it is local.
 *
 * Answered as a plain 404, before the scope check, so it is indistinguishable
 * from a path that was never published in the first place.
 */
const BUS_LOCAL_ONLY_PATHS = new Set([`${BUS_PATH}/archive`]);
/**
 * Announce a body cap here rather than letting it stream.
 *
 * Only honoured when the caller declares a length; a chunked upload gets as far
 * as express, which refuses it with 413 at its own limit. This is the cheap
 * early refusal for the common case, not the only guard.
 */
const MAX_WRITE_BYTES = 16 * 1024;
/**
 * Requests allowed per client per window. 0 disables the limit.
 *
 * A published endpoint with no limit is a published endpoint someone can use as
 * a free proxy or a denial-of-service target, so this exists even though the
 * traffic is small. The default is deliberately generous: a poller on a 5s
 * interval uses about 12 a minute, and an agent session spends a handful.
 */
const RATE_LIMIT = Number(flag('rate-limit', '120'));
const MUSE_WEB_RATE_LIMIT = Number(flag('muse-web-rate-limit', '1200'));
const RATE_WINDOW_MS = Number(flag('rate-window-ms', '60000'));

/** key -> timestamps of recent hits, newest last. */
const hitsByClient = new Map();

/**
 * Who to count the request against.
 *
 * The gate is bound to loopback and only cloudflared can reach it, so
 * `remoteAddress` is always 127.0.0.1 — counting it would rate-limit the entire
 * internet as one client. Cloudflare sets `cf-connecting-ip` authoritatively,
 * and appends the true client to `x-forwarded-for`, so those are preferred.
 */
function clientKey(req) {
  const cf = req.headers['cf-connecting-ip'];
  if (typeof cf === 'string' && cf.trim() !== '') return cf.trim();
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim() !== '') {
    const chain = forwarded.split(',').map((part) => part.trim()).filter(Boolean);
    // The last hop is the one Cloudflare added; earlier entries are caller-supplied.
    if (chain.length > 0) return chain[chain.length - 1];
  }
  return req.socket.remoteAddress ?? 'unknown';
}

/**
 * Charge one request against a client, and say whether it may proceed.
 *
 * A sliding window rather than a fixed bucket: a bucket lets a caller spend its
 * whole allowance twice in a row across a boundary.
 */
function charge(key, now, limit = RATE_LIMIT) {
  if (limit <= 0) return { allowed: true, remaining: null, retryAfter: 0 };
  const cutoff = now - RATE_WINDOW_MS;
  const recent = (hitsByClient.get(key) ?? []).filter((at) => at > cutoff);
  if (recent.length >= limit) {
    hitsByClient.set(key, recent);
    const retryAfter = Math.max(1, Math.ceil((recent[0] + RATE_WINDOW_MS - now) / 1000));
    return { allowed: false, remaining: 0, retryAfter };
  }
  recent.push(now);
  hitsByClient.set(key, recent);
  return { allowed: true, remaining: limit - recent.length, retryAfter: 0 };
}

// Otherwise every client the gate ever sees keeps a row forever. Unref'd so it
// never holds the process open on shutdown.
if (RATE_LIMIT > 0 || MUSE_WEB_RATE_LIMIT > 0) {
  setInterval(() => {
    const cutoff = Date.now() - RATE_WINDOW_MS;
    for (const [key, times] of hitsByClient) {
      const kept = times.filter((at) => at > cutoff);
      if (kept.length === 0) hitsByClient.delete(key);
      else hitsByClient.set(key, kept);
    }
  }, RATE_WINDOW_MS).unref();
}

if (has('init')) {
  // Generate the token if it is missing, and print nothing else.
  if (existsSync(TOKEN_FILE)) {
    process.stdout.write('already-exists\n');
    process.exit(0);
  }
  mkdirSync(dirname(TOKEN_FILE), { recursive: true, mode: 0o700 });
  writeFileSync(TOKEN_FILE, `ct_${randomBytes(24).toString('base64url')}\n`, { mode: 0o600 });
  chmodSync(TOKEN_FILE, 0o600);
  process.stdout.write('created\n');
  process.exit(0);
}

const TOKENS_FILE = join(homeDir, 'tokens.json');
const AUDIT_FILE = join(homeDir, 'audit.jsonl');
const AUDIT_MAX_BYTES = 5 * 1024 * 1024;

/**
 * The stored form of a secret. Mirrors hashToken in services/tokens.ts, which
 * is the other half of this format: the server mints tokens, this verifies them.
 */
function hashSecret(secret) {
  return createHash('sha256').update(secret.trim()).digest('hex');
}

/** Constant-time hex comparison, so a digest cannot be recovered byte by byte. */
function hexEquals(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * The pre-existing single token file.
 *
 * Kept as the highest-priority credential because it is the one already in use:
 * an upgrade must never 401 a working endpoint. It carries every scope and
 * cannot be revoked from the token API — only rotated or deleted.
 */
function legacyToken() {
  try {
    const raw = readFileSync(TOKEN_FILE, 'utf8').trim();
    return raw === '' ? null : raw;
  } catch {
    return null;
  }
}

/** Named tokens, as minted by the server. Malformed entries are skipped, not fatal. */
function namedTokens() {
  try {
    const parsed = JSON.parse(readFileSync(TOKENS_FILE, 'utf8'));
    return Array.isArray(parsed?.tokens) ? parsed.tokens : [];
  } catch {
    return [];
  }
}

/**
 * Identify a presented secret.
 *
 * Returns null when it matches nothing, and a record with `revoked` set when it
 * matches a token that was turned off — the caller needs to tell those apart to
 * explain itself.
 */
function identify(presented) {
  if (!presented) return null;
  const hash = hashSecret(presented);

  const legacy = legacyToken();
  if (legacy && hexEquals(hashSecret(legacy), hash)) {
    // The legacy single-token file keeps every scope, which now includes the
    // vault: an upgrade must not silently narrow a working setup, and this
    // token is the one already mounted in Muse and Hermes configs.
    return {
      id: 'legacy',
      name: 'legacy (mcp-token)',
      scopes: ['bus:read', 'bus:write', 'vault:read', 'vault:write', 'vault:edit', 'mcp', 'muse', 'inbox'],
      revoked: false,
    };
  }

  for (const token of namedTokens()) {
    if (hexEquals(String(token?.hash ?? ''), hash)) {
      return {
        id: String(token.id ?? 'unknown'),
        name: String(token.name ?? 'unnamed'),
        scopes: Array.isArray(token.scopes) ? token.scopes.map(String) : [],
        revoked: Boolean(token.revokedAt),
        agent: typeof token.agent === 'string' ? token.agent : null,
      };
    }
  }
  return null;
}

/** Any credential at all, so the gate can still refuse before forwarding. */
function tokenNow() {
  return legacyToken() ?? (namedTokens().length > 0 ? 'named-tokens-present' : null);
}

/**
 * Append one access line. Written here because this is what sees the traffic.
 * Best effort: an audit failure must not refuse the request.
 */
function audit(entry) {
  try {
    mkdirSync(dirname(AUDIT_FILE), { recursive: true, mode: 0o700 });
    if (existsSync(AUDIT_FILE) && statSync(AUDIT_FILE).size > AUDIT_MAX_BYTES) {
      renameSync(AUDIT_FILE, `${AUDIT_FILE}.1`);
    }
    appendFileSync(AUDIT_FILE, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
  } catch {
    /* never let bookkeeping break the surface */
  }
}

function presented(req) {
  const auth = req.headers.authorization;
  if (typeof auth === 'string') {
    const m = /^Bearer\s+(.+)$/i.exec(auth.trim());
    if (m) return m[1].trim();
  }
  const alt = req.headers['x-api-key'];
  if (typeof alt === 'string' && alt.trim() !== '') return alt.trim();
  return null;
}

function refuse(res, status, message) {
  const body = JSON.stringify({ error: message });
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) });
  res.end(body);
}

const expected = tokenNow();
if (!expected) {
  process.stderr.write(
    `mcp-gate: no token at ${TOKEN_FILE}. Create one with "mcp-gate.mjs --init" ` +
      'or run setup-tunnel.mjs, which does it for you. Refusing to start open.\n',
  );
  process.exit(1);
}

const upstream = new URL(UPSTREAM);
const museWeb = new URL(MUSE_WEB_ORIGIN);
const museWebAuth = new URL(MUSE_WEB_AUTH_ORIGIN);

function forward(req, res, target, extraHeaders = {}) {
  const incomingHost = req.headers.host;
  // Every `x-connecture-*` header is this gate speaking to the upstream: the
  // scope, the token's privileges, the agent it is bound to. A caller's own
  // copy is dropped before ours are added. Overwriting was not enough — the
  // agent header is only set for a bound token, so an unbound one could have
  // sent its own and been taken for whoever it named.
  const inbound = Object.fromEntries(Object.entries(req.headers).filter(([name]) => !name.toLowerCase().startsWith('x-connecture-')));
  const headers = { ...inbound, ...extraHeaders, host: target.host };
  // Keep the public name visible to the upstream so generated links (the API
  // docs, the OpenAPI server URL) name the address the caller actually used.
  if (typeof incomingHost === 'string' && incomingHost !== '') headers['x-forwarded-host'] = incomingHost;
  headers['x-forwarded-proto'] = 'https';
  // The credential belongs to us and the upstream; it does not travel further.
  delete headers.authorization;
  delete headers['x-api-key'];

  const transport = target.protocol === 'https:' ? https : http;
  const proxied = transport.request(
    {
      hostname: target.hostname,
      port: target.port || (target.protocol === 'https:' ? 443 : 80),
      path: `${target.pathname}${target.search}`,
      method: req.method,
      headers,
    },
    (up) => {
      const responseHeaders = { ...up.headers };
      if (target.origin === museWeb.origin || target.origin === museWebAuth.origin) {
        const publicHost = typeof incomingHost === 'string' && incomingHost !== '' ? incomingHost : target.host;
        const publicOrigin = `https://${publicHost}`;
        if (typeof responseHeaders.location === 'string') {
          try {
            const location = new URL(responseHeaders.location, target);
            if (location.origin === target.origin || location.origin === museWeb.origin || location.origin === museWebAuth.origin) {
              if (location.searchParams.get('origin') === museWeb.origin) {
                location.searchParams.set('origin', publicOrigin);
              }
              location.protocol = 'https:';
              location.host = publicHost;
              responseHeaders.location = location.toString();
            }
          } catch {
            // Leave malformed upstream Location headers untouched.
          }
        }
        if (Array.isArray(responseHeaders['set-cookie'])) {
          responseHeaders['set-cookie'] = responseHeaders['set-cookie'].map((cookie) =>
            cookie.replace(/;\s*domain=\.?[^;]*muse\.ai/gi, ''),
          );
        }
      }
      res.writeHead(up.statusCode ?? 502, responseHeaders);
      up.pipe(res);
    },
  );

  proxied.on('error', (err) => {
    if (res.headersSent) {
      res.destroy();
      return;
    }
    refuse(res, 502, `upstream ${upstream.origin} unreachable: ${err.message}`);
  });

  // A downstream event stream can close while the upstream is still waiting
  // for its next message. Release that listener with the client.
  if (req.method === 'GET') res.on('close', () => {
    if (!res.writableEnded) proxied.destroy();
  });
  req.pipe(proxied);
}

/** Send a 429, with the budget headers so a client can read its state either way. */
function rateLimited(res, verdict, label, ctx = null) {
  process.stderr.write(
    `mcp-gate: rate limited ${label} on ${ctx ? ctx.method + ' ' + ctx.path : 'request'} (retry in ${verdict.retryAfter}s)\n`,
  );
  if (ctx) {
    audit({
      ts: new Date().toISOString(),
      tokenId: ctx.identity?.id ?? null,
      tokenName: ctx.identity?.name ?? null,
      scope: null,
      path: ctx.path,
      method: ctx.method,
      status: 429,
      ip: ctx.ip,
      reason: `rate limited (${label})`,
    });
  }
  const body = JSON.stringify({
    error: `rate limited: at most ${RATE_LIMIT} requests per ${Math.round(RATE_WINDOW_MS / 1000)}s`,
  });
  res.writeHead(429, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(body),
    'retry-after': String(verdict.retryAfter),
    'x-ratelimit-limit': String(RATE_LIMIT),
    'x-ratelimit-remaining': '0',
  });
  res.end(body);
}

/**
 * One refusal path.
 *
 * Every denial is audited and phrased the same way, so the log shows who was
 * turned away and why without each branch inventing its own wording.
 */
function deny(res, status, message, ctx) {
  process.stderr.write(`mcp-gate: refused ${ctx.method} ${ctx.path} from ${ctx.ip} (${status}) ${message}\n`);
  audit({
    ts: new Date().toISOString(),
    tokenId: ctx.identity?.id ?? null,
    tokenName: ctx.identity?.name ?? null,
    scope: ctx.scope ?? null,
    path: ctx.path,
    method: ctx.method,
    status,
    ip: ctx.ip,
    reason: message.slice(0, 160),
  });
  refuse(res, status, message);
}

/** Record an allowed request. Called just before forwarding. */
function allow(ctx) {
  audit({
    ts: new Date().toISOString(),
    tokenId: ctx.identity?.id ?? null,
    tokenName: ctx.identity?.name ?? null,
    scope: ctx.scope ?? null,
    path: ctx.path,
    method: ctx.method,
    status: 200,
    ip: ctx.ip,
    reason: null,
  });
}

/**
 * Enforce one scope, or refuse.
 *
 * Returns true when the request was refused, so a branch can `return` on it.
 */
function refuseUnlessScoped(res, identity, scope, ctx) {
  if (!identity) {
    deny(
      res,
      401,
      'unauthorized: send Authorization: Bearer <token>, or append ?token=<token>',
      { ...ctx, scope },
    );
    return true;
  }
  if (!identity.scopes.includes(scope)) {
    deny(
      res,
      403,
      `this token is not allowed ${scope} — it has: ${identity.scopes.join(', ') || 'no scopes'}`,
      { ...ctx, scope },
    );
    return true;
  }
  return false;
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
  const now = Date.now();
  const ip = clientKey(req);
  const ctx = { path: url.pathname, method: req.method ?? 'GET', ip, identity: null, scope: null };
  // Keep every host on this gate out of search results. Google crawled /bus
  // (401s, one URL with an empty token= param). Every response carries
  // noindex, and robots.txt disallows the whole host.
  res.setHeader('x-robots-tag', 'noindex, nofollow');
  if (url.pathname === '/robots.txt') {
    const robots = 'User-agent: *\nDisallow: /\n';
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'content-length': Buffer.byteLength(robots) });
    res.end(robots);
    return;
  }

  const requestHost = String(req.headers.host ?? '').split(':')[0].toLowerCase();
  const isMuseWeb = MUSE_WEB_HOSTNAME !== '' && requestHost === MUSE_WEB_HOSTNAME;
  const rateLimit = isMuseWeb ? MUSE_WEB_RATE_LIMIT : RATE_LIMIT;

  // The per-IP bucket is charged first and unconditionally: a flood needs no
  // valid token, so this check cannot be allowed to depend on one.
  const ipVerdict = charge(`ip:${ip}`, now, rateLimit);
  if (!ipVerdict.allowed) {
    rateLimited(res, ipVerdict, `ip ${ip}`, ctx);
    return;
  }

  const given = presented(req) ?? url.searchParams.get('token');
  const identity = given ? identify(given) : null;
  ctx.identity = identity;

  // A revoked token says so. "Turned off" is a state the owner can reverse, and
  // it is a different message from "never a token" — only one is worth chasing.
  if (identity?.revoked) {
    deny(res, 403, `this token was revoked: ${identity.name}`, ctx);
    return;
  }

  // One token cannot spend every caller's allowance.
  let remaining = ipVerdict.remaining;
  if (identity) {
    const tokenVerdict = charge(`tok:${identity.id}`, now, rateLimit);
    if (!tokenVerdict.allowed) {
      rateLimited(res, tokenVerdict, `token ${identity.name}`, ctx);
      return;
    }
    remaining = tokenVerdict.remaining;
  }
  if (remaining !== null) {
    res.setHeader('x-ratelimit-limit', String(RATE_LIMIT));
    res.setHeader('x-ratelimit-remaining', String(remaining));
    if (identity) {
      // Lets a caller see which credential is being counted, and under what name
      // it appears in the audit log.
      res.setHeader('x-connecture-token', identity.id);
    }
  }

  // The connect page: how an agent joins, plus opening and polling a join
  // request. Open without a token by design: it carries no bus data, and it can
  // only ask. Approving happens on the desk, which no path here reaches.
  if (url.pathname === CONNECT_PATH || url.pathname.startsWith(`${CONNECT_PATH}/`)) {
    const route = CONNECT_ROUTES.get(`${req.method} ${url.pathname.replace(/\/$/, '') || CONNECT_PATH}`);
    if (!route) {
      deny(res, 404, `not found: ${CONNECT_PATH} serves GET ${CONNECT_PATH}, GET ${CONNECT_PATH}/skill.md, POST ${CONNECT_PATH}/request and GET ${CONNECT_PATH}/status`, ctx);
      return;
    }
    const declared = Number(req.headers['content-length'] ?? NaN);
    if (Number.isFinite(declared) && declared > 2048) {
      deny(res, 413, 'body too large', ctx);
      return;
    }
    const target = new URL(route, upstream);
    for (const [key, value] of url.searchParams) {
      if (key !== 'token') target.searchParams.append(key, value);
    }
    allow(ctx);
    forward(req, res, target);
    return;
  }

  // The bus view, for agents that can fetch a URL but cannot send headers.
  // Muse's fetch tool takes only `url` and `prompt`, so the token has to be
  // able to arrive in the query string — which is why this path exists
  // separately from the MCP one. Reads need any token; a write needs the same
  // credential to carry bus:write, checked below.
  if (url.pathname === BUS_PATH || url.pathname.startsWith(`${BUS_PATH}/`)) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      if (req.method !== 'POST') {
        refuse(
          res,
          405,
          `${BUS_PATH} answers GET, HEAD and POST — ${req.method} is not one of them`,
        );
        return;
      }

      const writeTarget = BUS_WRITE_TARGETS.get(url.pathname);
      if (!writeTarget) {
        deny(
          res,
          404,
          `not found: the writable paths are POST ${BUS_PATH}/messages and POST ${BUS_PATH}/register`,
          ctx,
        );
        return;
      }

      // The credential, not the scope, decides whether a caller may write. A
      // read-only token is refused here even though it can read every other
      // path on this host.
      if (refuseUnlessScoped(res, identity, 'bus:write', ctx)) return;
      ctx.scope = 'bus:write';

      const declared = Number(req.headers['content-length'] ?? NaN);
      if (Number.isFinite(declared) && declared > MAX_WRITE_BYTES) {
        deny(res, 413, `body too large: at most ${MAX_WRITE_BYTES} bytes`, ctx);
        return;
      }

      const target = new URL(writeTarget, upstream);
      for (const [key, value] of url.searchParams) {
        if (key !== 'token') target.searchParams.append(key, value);
      }
      allow(ctx);
      forward(req, res, target);
      return;
    }

    if (BUS_LOCAL_ONLY_PATHS.has(url.pathname)) {
      deny(res, 404, `not found: ${url.pathname} is local to the machine running connecture`, ctx);
      return;
    }

    const open = BUS_OPEN_PATHS.has(url.pathname);
    if (!open) {
      if (refuseUnlessScoped(res, identity, 'bus:read', ctx)) return;
      ctx.scope = 'bus:read';
    }

    // `/bus` is the summary; `/bus/agents` maps to the matching internal route.
    const rest = url.pathname.slice(BUS_PATH.length);
    const target = new URL(rest === '' ? `${BUS_UPSTREAM}/summary` : `${BUS_UPSTREAM}${rest}`, upstream);
    // Pass through limit/format/topic, but never the token itself.
    for (const [key, value] of url.searchParams) {
      if (key !== 'token') target.searchParams.append(key, value);
    }
    allow(ctx);
    forward(req, res, target);
    return;
  }

  // A hostname-specific web proxy keeps the local Connecture routes on the
  // Connecture hostname and sends the complete Muse web app through the other
  // hostname. It is deliberately fixed to one configured origin, never a
  // caller-provided URL, so this cannot become an open proxy.
  if (isMuseWeb) {
    if (refuseUnlessScoped(res, identity, 'muse', ctx)) return;
    ctx.scope = 'muse';
    const webBase = url.pathname === MUSE_WEB_AUTH_PREFIX || url.pathname.startsWith(`${MUSE_WEB_AUTH_PREFIX}/`)
      ? museWebAuth
      : museWeb;
    const target = new URL(url.pathname, webBase);
    for (const [key, value] of url.searchParams) {
      if (key !== 'token') target.searchParams.append(key, value);
    }
    allow(ctx);
    forward(req, res, target);
    return;
  }

  // The local Muse MSP API, published only to a token carrying the `muse` scope.
  // It is intentionally a separate path and scope: exposing it must not broaden
  // the existing MCP or bus credentials by accident.
  if (url.pathname === MUSE_PATH || url.pathname.startsWith(`${MUSE_PATH}/`)) {
    if (!['GET', 'HEAD', 'POST', 'OPTIONS'].includes(req.method ?? 'GET')) {
      deny(res, 405, `${MUSE_PATH} answers GET, HEAD, POST and OPTIONS — ${req.method} is not one of them`, ctx);
      return;
    }
    if (refuseUnlessScoped(res, identity, 'muse', ctx)) return;
    ctx.scope = 'muse';
    const rest = url.pathname.slice(MUSE_PATH.length);
    const target = new URL(rest === '' ? MUSE_UPSTREAM : `${MUSE_UPSTREAM}${rest}`, upstream);
    for (const [key, value] of url.searchParams) {
      if (key !== 'token') target.searchParams.append(key, value);
    }
    allow(ctx);
    forward(req, res, target, { 'x-connecture-scope': 'public' });
    return;
  }

  // A public front door: says what this host serves without exposing any data.
  if (url.pathname === '/' || url.pathname === '/index.html') {
    const body = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>connecture</title>
<style>:root{color-scheme:dark}body{margin:0;padding:3rem 1.25rem;background:#0b0b0d;color:#e4e4e7;
font:15px/1.6 ui-sans-serif,system-ui,sans-serif}main{max-width:40rem;margin:0 auto}h1{font-size:1.4rem;margin:0 0 .5rem}
p{color:#a1a1aa}a{color:#a78bfa}code{background:#1f1f23;padding:.1rem .35rem;border-radius:4px;font-size:13px}</style>
</head><body><main><h1>connecture</h1>
<p>An MCP endpoint and an agent-bus API. Both need a token.</p>
<p>Endpoints: <code>POST /api/mcp</code> (MCP over streamable HTTP), <code>GET /bus</code> (the bus), and <code>/muse</code> (the authenticated local Muse bridge).</p>
<p>Reading the bus needs any token. Posting to it needs one carrying the <code>bus:write</code> scope, so access is per-token and revocable. The owner&rsquo;s other services stay on the machine that runs it.</p>
<p><a href="/connect">Connect an agent</a> &middot; <a href="${BUS_PATH}/docs">Read the API docs</a> &middot; <a href="${BUS_PATH}/openapi.json">OpenAPI 3.1 spec</a></p>
</main></body></html>`;
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-length': Buffer.byteLength(body) });
    res.end(body);
    return;
  }

  // Anything but the MCP path is simply not here. Nothing to leak.
  if (!url.pathname.startsWith(ALLOWED_PREFIX)) {
    deny(res, 404, `not found: this gate only serves ${ALLOWED_PREFIX}, ${BUS_PATH}, ${CONNECT_PATH}, and ${MUSE_PATH}`, ctx);
    return;
  }

  if (refuseUnlessScoped(res, identity, 'mcp', ctx)) return;
  ctx.scope = 'mcp';

  // Mark the request as published. connecture narrows the tool surface to the
  // allowlist for anything carrying this, so the gate cannot be used to reach
  // the owner's address book; which bus tools are offered follows the scopes
  // header set below. Sent unconditionally: this process exists only to
  // publish, so every request through it is public.
  const headers = { 'x-connecture-scope': 'public' };
  // Identity travels to connecture by id, never by secret: the upstream already
  // trusts this process, and a secret passed further is a secret with more
  // chances to be logged. It lets the inbox bind a request to an agent later.
  if (identity) {
    headers['x-connecture-token-id'] = identity.id;
    if (identity.agent) headers['x-connecture-agent'] = identity.agent;
    // The token's privileges decide which tools the published surface offers,
    // so they have to travel with the request. Overwritten, never appended to:
    // a caller that sets this header itself gets our value, not its own.
    headers['x-connecture-scopes'] = identity.scopes.join(',');
    // A local client can also set headers and see token IDs. Prove that
    // the gate verified this binding without forwarding a reusable secret.
    if (identity.agent && identity.scopes.includes('chat') && presented(req)) {
      const proof = createHmac('sha256', hashSecret(given))
        .update(JSON.stringify(['muse', identity.id, identity.agent, now])).digest('hex');
      headers['x-connecture-muse-proof'] = `${now}.${proof}`;
    }
  }
  allow(ctx);
  forward(req, res, new URL(url.pathname + url.search, upstream), headers);
});

server.listen(PORT, '127.0.0.1', () => {
  process.stdout.write(
    `mcp-gate listening on http://127.0.0.1:${PORT} -> ${upstream.origin}` +
      `${ALLOWED_PREFIX} (token required), ${BUS_PATH} -> ${BUS_UPSTREAM}` +
      ' (reads with any token; writes with bus:write), and ' +
      `${MUSE_PATH} -> ${MUSE_UPSTREAM} (muse scope required)` +
      (MUSE_WEB_HOSTNAME ? `, ${MUSE_WEB_HOSTNAME} -> ${museWeb.origin} (web proxy)` : '') +
      '\n',
  );
  process.stdout.write(
    RATE_LIMIT > 0
      ? `mcp-gate rate limit: ${RATE_LIMIT} requests per ${Math.round(RATE_WINDOW_MS / 1000)}s per IP, and per token\n`
      : 'mcp-gate rate limit: disabled\n',
  );
  const named = namedTokens().filter((t) => !t?.revokedAt).length;
  process.stdout.write(
    `mcp-gate tokens: ${named} named${legacyToken() ? ' + the legacy mcp-token' : ''}` +
      `, audit -> ${AUDIT_FILE}\n`,
  );
});

// Idle keep-alive sockets would otherwise hold the process open on shutdown.
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1000).unref();
  });
}
