// Start a private loopback copy of the shipped bus. No real seats, tokens or user data.
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { createServer } from 'node:net';
import { once } from 'node:events';
import assert from 'node:assert/strict';

const dir = mkdtempSync(join(tmpdir(), 'connecture-bus-test-'));
process.env.CONNECTURE_HOME = dir;
const slot = createServer().listen(0, '127.0.0.1');
await once(slot, 'listening');
const port = slot.address().port;
await new Promise((resolve) => slot.close(resolve));
const bus = spawn('python3', [fileURLToPath(new URL('../bus/bus_server.py', import.meta.url))], {
  env: { ...process.env, AIBUS_HOST: '127.0.0.1', AIBUS_DIR: dir, AIBUS_PORT: String(port) },
  stdio: 'ignore',
});
try {
  const url = 'http://127.0.0.1:' + port;
  for (let i = 0; i < 60; i++) {
    try {
      if ((await fetch(url + '/health')).ok) break;
    } catch {}
    await delay(100);
  }
  const { store } = await import('../dist/store.js');
  const { createMcpServer } = await import('../dist/mcp/server.js');
  const server = createMcpServer();
  const options = { scope: 'public', scopes: ['mcp', 'bus:read', 'bus:write'] };
  let id = 1;
  const rpc = (method, params) => server.handle({ jsonrpc: '2.0', id: id++, method, params }, options);
  await rpc('initialize', {});
  async function tool(name, args) {
    const response = await rpc('tools/call', { name, arguments: args });
    assert.ok(!response.error && !response.result.isError, 'MCP call failed: ' + name);
    return JSON.parse(response.result.content[0].text);
  }
  const busRead = async () => (await tool('connecture_bus_read', {})).messages;
  const busSend = async (args) => tool('connecture_bus_send', args);

  const { missionWorker } = await import('../dist/services/mission-worker.js');
  const { Missions } = await import('../dist/services/missions.js');
  const { openDatabase } = await import('../dist/messages/db.js');
  const { assist } = await import('../dist/services/auto-team.js');
  store.setCredentials('connecture_bus', {
    CONNECTURE_BUS_URL: url,
    CONNECTURE_BUS_KEY: JSON.parse(readFileSync(join(dir, 'bus_keys.json'))).keys[0].key,
  });
  const db = openDatabase(':memory:').db;
  const engine = new Missions(db, missionWorker);
  engine.setUnlimited(true);
  const registered = Array.from({ length: 43 }, (_, i) => 'fixture-' + i);
  const answered = new Set();
  const trace = [];
  const task = assist(
    engine,
    [],
    registered.map((id) => ({ id, name: id })),
    { mode: 'auto', question: 'Ask the connected bots what they did over the last 10 days' },
    (s) => trace.push(s),
    () => true,
    { registered, frames: [], connected: true, db },
  );
  let done = false;
  task.finally(() => {
    done = true;
  });
  for (let i = 0; !done && i < 150; i++) {
    const frames = await busRead();
    for (const msg of frames) {
      if (msg.from !== 'desk' || answered.has(msg.id)) continue;
      assert.ok(msg.thread, 'MCP dropped the request thread');
      answered.add(msg.id);
      const reply = { from: msg.to, to: 'desk', replyTo: msg.id, thread: msg.thread };
      await busSend({ ...reply, thread: 'wrong', text: 'Chicago time zone' });
      await busSend({ ...reply, text: 'Finished work for ' + msg.to });
    }
    await delay(100);
  }
  const result = await task;
  console.log('Accepted by bus:', answered.size, 'Replies:', result.sources.length);
  assert.equal(result.sources.length, registered.length, result.answer.slice(0, 500));
  assert.equal(answered.size, registered.length);
  assert.ok(!result.answer.includes('Chicago time zone'));
  db.close();
} finally {
  bus.kill();
  rmSync(dir, { recursive: true, force: true });
}
