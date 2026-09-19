/**
 * End-to-end proof that Muse mounts connecture as an MCP server.
 *
 * The real-shaped connector goes on the WIRE, not in settings.json:
 *   session/start -> config.mcpServers.<name> = SessionMcpServerConfig
 *
 * Usage: node scripts/verify-mcp-mount.mjs [--stdio]
 *   default: streamableHttp against the running connecture server
 *   --stdio: spawn dist/mcp/stdio.js instead
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const USE_STDIO = process.argv.includes('--stdio');
const FRAMES = '/tmp/msp-frames.jsonl';
const MCP_URL = 'http://127.0.0.1:8765/api/mcp';
const STDIO_JS = join(homedir(), 'connecture', 'server', 'dist', 'mcp', 'stdio.js');

/**
 * Spawn the *launcher*, not the versioned `muse-bin-*` payload: the launcher
 * resolves the current version and sets up the environment before exec'ing it.
 */
function museBinary() {
  const launcher = join(homedir(), '.local', 'bin', 'muse');
  if (!existsSync(launcher)) throw new Error(`muse launcher not found at ${launcher}`);
  return launcher;
}

function uuidv7() {
  const now = BigInt(Date.now());
  const b = randomBytes(16);
  b[0] = Number((now >> 40n) & 0xffn);
  b[1] = Number((now >> 32n) & 0xffn);
  b[2] = Number((now >> 24n) & 0xffn);
  b[3] = Number((now >> 16n) & 0xffn);
  b[4] = Number((now >> 8n) & 0xffn);
  b[5] = Number(now & 0xffn);
  b[6] = (b[6] & 0x0f) | 0x70;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

const mcpServers = USE_STDIO
  ? {
      connecture: {
        transport: 'stdio',
        command: 'node',
        args: [STDIO_JS],
        // Our MCP server speaks newline-delimited JSON; pin it rather than rely on auto-detect.
        framing: 'lineDelimitedJson',
        mode: 'optional',
      },
    }
  : {
      connecture: {
        transport: 'streamableHttp',
        url: MCP_URL,
        mode: 'optional',
      },
    };

writeFileSync(FRAMES, '');
console.log('transport:', USE_STDIO ? 'stdio' : 'streamableHttp');
console.log('mcpServers:', JSON.stringify(mcpServers, null, 2));

const child = spawn(museBinary(), ['serve'], {
  env: { ...process.env, MUSE_NO_AUTO_UPDATE: '1' },
  stdio: ['pipe', 'pipe', 'pipe'],
});

let buf = '';
const seen = { items: [], agentText: '', done: false, toolNames: [] };
const decided = new Set();
let nextRpcId = 100;
let sessionId = null;

child.stdout.on('data', (d) => {
  buf += d.toString('utf8');
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (line) handle(line);
  }
});
child.stderr.on('data', (d) => {
  const t = d.toString().trim();
  if (t) console.log('  [stderr]', t.slice(0, 200));
});
child.on('error', (err) => {
  console.log('  [spawn error]', err.message);
  finish(1);
});
child.on('exit', (code, signal) => {
  console.log(`  [child exit] code=${code} signal=${signal}`);
  if (!seen.done) finish(1);
});

function send(obj) {
  child.stdin.write(JSON.stringify(obj) + '\n');
}

function handle(line) {
  appendFileSync(FRAMES, line + '\n');
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }

  // Server-initiated request: acknowledge with a receipt.
  if (msg.method && msg.id !== undefined) {
    send({ id: msg.id, jsonrpc: '2.0', result: {} });
    return;
  }

  // Any JSON-RPC error: surface it loudly. Silently ignoring these is what made
  // an earlier run hang for 240s instead of reporting the real problem.
  if (msg.error) {
    console.log(`  RPC ERROR (id=${msg.id}):`, JSON.stringify(msg.error));
    finish(1);
    return;
  }

  if (msg.id === 1 && msg.result) {
    console.log('  initialize ok:', msg.result.serverInfo.name, msg.result.serverInfo.version);
    console.log('  granted capabilities:', JSON.stringify(msg.result.grantedCapabilities ?? []));
    send({ jsonrpc: '2.0', method: 'initialized', params: {} });
    send({
      id: 2,
      jsonrpc: '2.0',
      method: 'session/start',
      params: {
        commandId: uuidv7(),
        workspaceRoot: homedir(),
        config: { mcpServers },
      },
    });
    return;
  }

  if (msg.id === 2) {
    if (msg.error) {
      console.log('  session/start ERROR:', JSON.stringify(msg.error));
      finish(1);
      return;
    }
    sessionId = msg.result?.session?.sessionId;
    console.log('  session started:', sessionId);
    send({
      id: 3,
      jsonrpc: '2.0',
      method: 'turn/start',
      params: {
        sessionId,
        commandId: uuidv7(),
        input: [
          {
            type: 'text',
            text: 'Call the connecture_list_connectors tool and report the total connector count as a single number.',
          },
        ],
      },
    });
    return;
  }

  if (msg.id === 3) {
    console.log('  turn/start:', msg.error ? `ERROR ${JSON.stringify(msg.error)}` : 'accepted');
    return;
  }

  const method = msg.method;
  const params = msg.params ?? {};
  if (!method) return;

  // Progress trace: every inbound notification, compactly.
  const kind = params.item?.kind ? ` item=${params.item.kind}` : '';
  console.log(`  ~ ${method}${kind}`);

  if (method === 'item/started' || method === 'item/completed') {
    const item = params.item ?? {};
    seen.items.push(item.kind);
    if (item.kind === 'toolCall' && item.tool) {
      seen.toolNames.push(item.tool);
      console.log('  [tool]', item.tool);
    }
    if (item.kind === 'agentMessage' && typeof item.text === 'string' && item.text) {
      seen.agentText = item.text;
    }
    if (item.kind === 'agentMessage' && msg.method === 'item/completed') {
      console.log('  agent said:', item.text?.slice(0, 300)?.replace(/\n/g, ' '));
    }
  }
  // Tool calls are gated by the approval flow. This script is an automated
  // verifier, so it always takes "Allow for this session".
  if (method === 'approval/requested') {
    const approvalId = params.approvalId;
    if (decided.has(approvalId)) return;
    decided.add(approvalId);
    console.log('  [approval]', params.subject?.kind, params.subject?.toolName ?? '');
    send({
      id: nextRpcId++,
      jsonrpc: '2.0',
      method: 'approval/decide',
      params: {
        sessionId: params.sessionId,
        approvalId,
        choiceId: 'allow_session',
        requirementId: params.currentRequirementId ?? { approvalId, sourceIndex: 0 },
        commandId: uuidv7(),
      },
    });
    return;
  }

  if (method === 'turn/completed') {
    finish(0);
  }
  if (method === 'session/modelRouteUnserved') {
    console.log('  WARN model route unserved:', JSON.stringify(params).slice(0, 200));
  }
}

function finish(code) {
  if (seen.done) return;
  seen.done = true;
  console.log('');
  console.log('=== RESULT ===');
  console.log('  item kinds seen :', [...new Set(seen.items)].join(', ') || 'none');
  console.log('  tools invoked   :', seen.toolNames.join(', ') || 'none');
  // Muse namespaces mounted MCP tools as `mcp__<server>__<tool>`.
  const usedOurs = seen.toolNames.some((t) => t.includes('connecture'));
  console.log('  connecture tool :', usedOurs ? 'YES' : 'NO');
  console.log('  VERDICT         :', usedOurs && seen.agentText ? 'PASS' : 'FAIL');
  console.log('  agent text      :', (seen.agentText || '(none)').slice(0, 200).replace(/\n/g, ' '));
  console.log('  approvals       :', [...decided].length);
  child.kill('SIGTERM');
  setTimeout(() => process.exit(code), 300);
}

send({
  id: 1,
  jsonrpc: '2.0',
  method: 'initialize',
  params: {
    // MSP requires clientInfo.name to match ^[a-z0-9_]+$ (SS1.4.1) -- no dashes.
    clientInfo: { name: 'connecture_verify', version: '0.1.0' },
    // `sessionMcp` must be *requested* here, or session/start rejects any
    // config.mcpServers with -32010 capabilityRequired.
    capabilities: { requestedCapabilities: ['sessionMcp'] },
  },
});

setTimeout(() => {
  if (!seen.done) {
    console.log('  TIMEOUT after 240s');
    finish(1);
  }
}, 240_000);
