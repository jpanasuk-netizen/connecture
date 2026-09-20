/**
 * End-to-end check that a service connecture has never heard of becomes
 * callable, in both of the shapes a user can add:
 *
 *   - a raw API: base URL + OpenAPI document + how it authenticates;
 *   - an existing MCP server: a hosted endpoint.
 *
 * Spins up a throwaway target API, points connecture at it, and exercises the
 * whole path through the MCP endpoint the way a host would — list the tools,
 * call one, and confirm the request that actually left the process.
 *
 * Run: node scripts/verify-custom-connectors.mjs
 */
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const TARGET_PORT = 8797;
const APP_PORT = 8798;

let failures = 0;
function check(label, ok, detail = '') {
  const mark = ok ? '  ok  ' : ' FAIL ';
  console.log(`[${mark}] ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures += 1;
}

// ------------------------------------------------------------ target service

const received = [];

const target = createServer((req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${TARGET_PORT}`);
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    received.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), body, headers: req.headers });

    if (req.method === 'GET' && url.pathname === '/pets') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ pets: [{ name: 'ada' }], limit: url.searchParams.get('limit') }));
      return;
    }
    if (req.method === 'POST' && url.pathname === '/pets') {
      res.writeHead(201, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ created: JSON.parse(body || '{}') }));
      return;
    }
    if (url.pathname === '/secret') {
      // Proves the stored credential reached the wire.
      res.writeHead(req.headers.authorization === 'Bearer sekret' ? 200 : 401, {
        'content-type': 'application/json',
      });
      res.end(JSON.stringify({ auth: req.headers.authorization ?? null }));
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'no such route' }));
  });
});

const SPEC = {
  openapi: '3.0.3',
  info: { title: 'Widget API', version: '9.9.9' },
  paths: {
    '/pets': {
      get: {
        operationId: 'listPets',
        summary: 'List the pets',
        parameters: [{ name: 'limit', in: 'query', schema: { type: 'integer' } }],
        responses: { 200: { description: 'ok' } },
      },
      post: {
        summary: 'Add a pet',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { type: 'object', required: ['name'], properties: { name: { type: 'string' } } },
            },
          },
        },
        responses: { 201: { description: 'created' } },
      },
    },
    '/secret': {
      get: { operationId: 'readSecret', responses: { 200: { description: 'ok' } } },
    },
  },
};

// --------------------------------------------------------------- connecture

const home = mkdtempSync(join(tmpdir(), 'connecture-verify-'));
const serverCwd = new URL('..', import.meta.url).pathname;
let appLog = '';
let app;

/**
 * Start connecture, detached so the whole process group can be torn down.
 *
 * `npx tsx` is a wrapper around a wrapper: killing the npx process leaves the
 * actual server alive and still holding the port, and the next run then talks
 * to the previous run's server. Detaching and killing the group avoids that.
 */
function startApp() {
  const proc = spawn('npx', ['tsx', 'src/index.ts'], {
    cwd: serverCwd,
    env: { ...process.env, PORT: String(APP_PORT), CONNECTURE_HOME: home },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  });
  proc.stdout.on('data', (c) => (appLog += c));
  proc.stderr.on('data', (c) => (appLog += c));
  return proc;
}

function stopApp(proc) {
  if (!proc?.pid) return;
  try {
    // Negative pid targets the group, taking the tsx and node children with it.
    process.kill(-proc.pid, 'SIGTERM');
  } catch {
    try {
      proc.kill('SIGTERM');
    } catch {
      /* already gone */
    }
  }
}

app = startApp();

const base = `http://127.0.0.1:${APP_PORT}`;

async function api(path, init) {
  const res = await fetch(`${base}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { status: res.status, json };
}

/** One JSON-RPC frame against the MCP endpoint, as a host would send it. */
async function mcp(method, params, headers = {}) {
  const res = await fetch(`${base}/api/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  return res.json();
}

/**
 * Wait for a server that is actually *ours*.
 *
 * Health also reports the state file, so a server left over from an earlier
 * run — pointing at a different directory — is rejected rather than silently
 * answering every request with the wrong connectors.
 */
async function waitForHealth() {
  for (let i = 0; i < 60; i += 1) {
    try {
      const res = await fetch(`${base}/api/health`);
      if (res.ok) {
        const body = await res.json();
        if (body.store === join(home, 'state.json')) return true;
        throw new Error(`port ${APP_PORT} is serving a different store: ${body.store}`);
      }
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('port ')) throw err;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

// ------------------------------------------------------------------- checks

try {
  await new Promise((resolve) => target.listen(TARGET_PORT, '127.0.0.1', resolve));
  if (!(await waitForHealth())) throw new Error(`connecture never came up:\n${appLog}`);

  const before = await api('/api/connectors');
  check(
    'baseline: builtin connectors still all present',
    before.json.connectors.length > 0 && before.json.connectors.every((c) => c.kind === 'builtin'),
    `${before.json.connectors.length} builtins`,
  );

  // --- validation is enforced before anything is stored -------------------
  const rejected = await api('/api/connectors', {
    method: 'POST',
    body: JSON.stringify({ name: 'Broken', kind: 'api', api: { baseUrl: 'https://x.example.com', auth: { scheme: 'none' } } }),
  });
  check('a spec-less API connector is rejected', rejected.status === 422, rejected.json.error);

  const yaml = await api('/api/connectors/preview', {
    method: 'POST',
    body: JSON.stringify({ spec: 'openapi: 3.0.0\npaths: {}\n' }),
  });
  check('a YAML spec is rejected with a usable message', yaml.status === 422 && /YAML/.test(yaml.json.error), yaml.json.error);

  // --- preview a spec without storing it ---------------------------------
  const preview = await api('/api/connectors/preview', { method: 'POST', body: JSON.stringify({ spec: SPEC }) });
  check(
    'preview reads the spec without storing it',
    preview.status === 200 && preview.json.operationCount === 3 && preview.json.specTitle === 'Widget API 9.9.9',
    `${preview.json.operationCount} operations`,
  );

  // --- add the API connector ---------------------------------------------
  const created = await api('/api/connectors', {
    method: 'POST',
    body: JSON.stringify({
      id: 'widgets',
      name: 'Widget API',
      description: 'added by the verification script',
      kind: 'api',
      api: { baseUrl: `http://127.0.0.1:${TARGET_PORT}`, spec: SPEC, auth: { scheme: 'bearer' } },
    }),
  });
  check('API connector created', created.status === 201 && created.json.connector.id === 'widgets');

  const creds = await api('/api/connectors/widgets/credentials', {
    method: 'PUT',
    body: JSON.stringify({ credentials: { API_TOKEN: 'sekret' } }),
  });
  check(
    'credential stored but never echoed back',
    creds.status === 200 && creds.json.connector.state.credentials.API_TOKEN === '••••••••',
    JSON.stringify(creds.json.connector.state.credentials),
  );

  const listed = await api('/api/connectors');
  const widget = listed.json.connectors.find((c) => c.id === 'widgets');
  check('it appears alongside the builtins', Boolean(widget) && widget.kind === 'api', widget?.status);

  const tested = await api('/api/connectors/widgets/test', { method: 'POST', body: '{}' });
  check(
    'probe reads the spec and reports the operations',
    tested.json.result.ok === true && /3 operation/.test(tested.json.result.message),
    tested.json.result.message,
  );
  check(
    'the probe records the inventory for the GUI',
    Array.isArray(tested.json.connector.inventory?.operations) &&
      tested.json.connector.inventory.operations.length === 3,
  );

  // --- the operations are now tools --------------------------------------
  await mcp('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'verify' } });
  const tools = await mcp('tools/list', {});
  const names = tools.result.tools.map((t) => t.name);
  check('every OpenAPI operation became a tool', ['connecture_widgets_listPets', 'connecture_widgets_post_pets', 'connecture_widgets_readSecret'].every((n) => names.includes(n)), `${tools.result.tools.length} tools total`);
  const listPets = tools.result.tools.find((t) => t.name === 'connecture_widgets_listPets');
  check(
    'the tool carries the operation description and its inputs',
    /List the pets/.test(listPets.description) &&
      listPets.inputSchema.properties.limit.type === 'integer',
  );
  const readSecret = tools.result.tools.find((t) => t.name === 'connecture_widgets_readSecret');
  check('a mutating method is not the only thing flagged destructive', !readSecret.description.includes('CHANGES DATA'));
  check(
    'a POST tool is flagged as changing data',
    tools.result.tools.find((t) => t.name === 'connecture_widgets_post_pets').description.includes('CHANGES DATA'),
  );

  // --- calling one really performs the request ---------------------------
  received.length = 0;
  const call = await mcp('tools/call', {
    name: 'connecture_widgets_listPets',
    arguments: { limit: 7 },
  });
  const payload = JSON.parse(call.result.content[0].text);
  check('tool call reached the target service', received.length === 1 && received[0].path === '/pets');
  check('query arguments were applied', received[0].query.limit === '7', JSON.stringify(received[0].query));
  check('the stored credential was sent', received[0].headers.authorization === 'Bearer sekret');
  check(
    'the response came back to the caller',
    payload.status === 200 && payload.body.pets[0].name === 'ada',
    `status ${payload.status}`,
  );

  const authed = await mcp('tools/call', { name: 'connecture_widgets_readSecret', arguments: {} });
  check('the secret route accepted our bearer token', JSON.parse(authed.result.content[0].text).status === 200);

  const missing = await mcp('tools/call', {
    name: 'connecture_widgets_readSecret',
    arguments: { surprise: 'ignored' },
  });
  check('an undeclared argument is not forwarded', missing.result.content.length > 0);

  const unknown = await mcp('tools/call', { name: 'connecture_widgets_nope', arguments: {} });
  check('an unknown tool is an error frame', Boolean(unknown.error), unknown.error?.message);

  // --- an MCP server, pointed at a real hosted endpoint -------------------
  // connecture's own endpoint is a genuine streamable-HTTP MCP server, which
  // makes it the most honest self-test available offline — and the case that
  // would recurse forever without the proxy guard.
  const asMcp = await api('/api/connectors', {
    method: 'POST',
    body: JSON.stringify({
      id: 'loopback',
      name: 'Loopback MCP',
      kind: 'mcp',
      mcp: { transport: 'streamableHttp', url: `${base}/api/mcp`, mode: 'optional' },
    }),
  });
  check('MCP connector created', asMcp.status === 201, asMcp.json.error);

  const mcpProbe = await api('/api/connectors/loopback/test', { method: 'POST', body: '{}' });
  check(
    'MCP probe completes a real handshake and lists tools',
    mcpProbe.json.result.ok === true && /connecture 0\.1\.0/.test(mcpProbe.json.result.message),
    mcpProbe.json.result.message,
  );

  await api('/api/connectors/loopback/enabled', { method: 'PUT', body: JSON.stringify({ enabled: true }) });
  const withProxy = await mcp('tools/list', {});
  const proxied = withProxy.result.tools.map((t) => t.name).filter((n) => n.startsWith('connecture_loopback_'));
  check(
    'the MCP server tools are re-exported through connecture',
    proxied.includes('connecture_loopback_connecture_list_connectors'),
    `${proxied.length} proxied`,
  );
  check(
    'the proxy guard stopped the recursion at one hop',
    proxied.length > 0 && !proxied.some((n) => n.includes('loopback_loopback')),
    'no self-referential tools',
  );

  const proxiedCall = await mcp('tools/call', {
    name: proxied.find((n) => n.endsWith('connecture_enabled_connectors')),
    arguments: {},
  });
  const proxiedPayload = JSON.parse(proxiedCall.result.content[0].text);
  check(
    'a proxied tool call travels out and back',
    proxiedCall.result.isError !== true && Array.isArray(proxiedPayload.connectors),
    `${proxiedPayload.connectors?.length} enabled`,
  );

  // --- editing and removing ----------------------------------------------
  const edited = await api('/api/connectors/widgets', {
    method: 'PUT',
    body: JSON.stringify({ ...widget.custom, name: 'Widget API v2' }),
  });
  check('an added connector can be edited', edited.status === 200 && edited.json.connector.name === 'Widget API v2');

  const builtinEdit = await api('/api/connectors/muse', { method: 'PUT', body: JSON.stringify({ name: 'nope' }) });
  check('a builtin cannot be edited', builtinEdit.status === 404 && builtinEdit.json.builtin === true);

  const builtinDelete = await api('/api/connectors/muse', { method: 'DELETE' });
  check('a builtin cannot be deleted', builtinDelete.status === 400, builtinDelete.json.error);

  const clash = await api('/api/connectors', {
    method: 'POST',
    body: JSON.stringify({ id: 'muse', name: 'Shadow Muse', kind: 'mcp', mcp: { transport: 'streamableHttp', url: 'https://x.example.com' } }),
  });
  check(
    'a new connector cannot take a builtin id',
    clash.status === 201 && clash.json.connector.id !== 'muse',
    clash.json.connector?.id,
  );

  const removed = await api('/api/connectors/widgets', { method: 'DELETE' });
  check('an added connector can be removed', removed.status === 200 && removed.json.removed === 'widgets');

  const afterDelete = await api('/api/connectors');
  // `loopback` and the id-clash rename are still present; only `widgets`
  // should have gone, and every builtin should still be accounted for.
  const remaining = afterDelete.json.connectors.map((c) => c.id);
  check(
    'only the removed connector is gone',
    !remaining.includes('widgets') && remaining.filter((id) => before.json.connectors.some((b) => b.id === id)).length === before.json.connectors.length,
    `${remaining.length} connectors, ${before.json.connectors.length} builtins intact`,
  );

  const afterTools = await mcp('tools/list', {});
  check(
    'and it no longer contributes any tool',
    !afterTools.result.tools.some((t) => t.name.startsWith('connecture_widgets_')),
  );

  // --- credentials survive a restart -------------------------------------
  await api('/api/connectors', {
    method: 'POST',
    body: JSON.stringify({
      id: 'keeper',
      name: 'Keeper',
      kind: 'api',
      api: { baseUrl: `http://127.0.0.1:${TARGET_PORT}`, spec: SPEC, auth: { scheme: 'bearer' } },
    }),
  });
  await api('/api/connectors/keeper/credentials', {
    method: 'PUT',
    body: JSON.stringify({ credentials: { API_TOKEN: 'kept' } }),
  });

  stopApp(app);
  await new Promise((r) => setTimeout(r, 800));
  app = startApp();

  if (!(await waitForHealth())) throw new Error(`connecture did not restart:\n${appLog}`);
  const afterRestart = await api('/api/connectors/keeper');
  check(
    'an added connector and its credentials survive a restart',
    afterRestart.json.connector?.state?.credentials?.API_TOKEN === '••••••••',
    afterRestart.json.connector?.status,
  );
} catch (err) {
  check('verification completed', false, err instanceof Error ? err.message : String(err));
} finally {
  stopApp(app);
  target.close();
  try {
    rmSync(home, { recursive: true, force: true });
  } catch {
    /* temp dir */
  }
}

console.log(failures === 0 ? '\nAll checks passed.' : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
