// Probe `muse serve`: full MSP lifecycle — initialize -> initialized -> session/list -> model/list.
// Usage: node scripts/probe-msp.mjs
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';

const bin = join(homedir(), '.local', 'bin', 'muse');
const child = spawn(bin, ['serve'], {
  env: { ...process.env, MUSE_NO_AUTO_UPDATE: '1' },
  stdio: ['pipe', 'pipe', 'pipe'],
});

const send = (obj) => {
  const s = JSON.stringify(obj) + '\n';
  console.log('>> SEND', s.trim().slice(0, 300));
  child.stdin.write(s);
};

let buf = '';
child.stdout.on('data', (d) => {
  buf += d.toString('utf8');
  let idx;
  while ((idx = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, idx).trim();
    buf = buf.slice(idx + 1);
    if (!line) continue;
    console.log('<< RECV', line.slice(0, 4000));
    let msg;
    try { msg = JSON.parse(line); } catch { continue; }

    // Server-initiated request (needs a receipt) — must not be ignored.
    if (msg.method && msg.id !== undefined) {
      console.log('   ^ server->client request:', msg.method);
      send({ id: msg.id, jsonrpc: '2.0', result: {} });
      continue;
    }
    // Lifecycle: only now is the host initialized.
    if (msg.id === 1 && msg.result) {
      send({ jsonrpc: '2.0', method: 'initialized', params: {} });
      send({ id: 2, jsonrpc: '2.0', method: 'session/list', params: { limit: 5 } });
      send({ id: 3, jsonrpc: '2.0', method: 'model/list', params: {} });
      send({ id: 4, jsonrpc: '2.0', method: 'usage/read', params: {} });
    }
  }
});

child.stderr.on('data', (d) => console.log('<< STDERR', d.toString('utf8').trim().slice(0, 600)));
child.on('exit', (code, sig) => console.log('<< EXIT', { code, sig }));

send({
  id: 1,
  jsonrpc: '2.0',
  method: 'initialize',
  params: { clientInfo: { name: 'connecture', version: '0.1.0' } },
});

setTimeout(() => { child.kill('SIGTERM'); process.exit(0); }, 9000);
