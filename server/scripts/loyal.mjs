// Run in Ubuntu WSL from the Connecture checkout after npm run build.
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { localChat, models, hasOracle } from '../dist/services/oracle.js';
import { ollama } from '../dist/services/ollama-transport.js';

const args = process.argv.slice(2);
if (args.some(a => !['--launch','--check','--verify'].includes(a))) throw Error('Use --launch, --check or --verify');
const cwd = '/mnt/d/OfflineAI-Hub';
const python = '/mnt/c/Users/jpana/AppData/Local/Python/pythoncore-3.14-64/pythonw.exe';
const launcher = existsSync(python) && existsSync(cwd + '/hub.py');
console.log('OfflineAI-Hub launcher files:', launcher ? 'found' : 'missing');
if (args.includes('--launch')) {
  if (!launcher) throw Error('Mount C: and D: in WSL and check the OfflineAI-Hub paths.');
  const start = spawnSync('/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe',
    ['-NoProfile','-NonInteractive','-Command',String.raw`$ErrorActionPreference='Stop'; Start-Process -FilePath 'C:\Users\jpana\AppData\Local\Python\pythoncore-3.14-64\pythonw.exe' -WorkingDirectory 'D:\OfflineAI-Hub' -ArgumentList 'D:\OfflineAI-Hub\hub.py --run loyal'`],
    {cwd,timeout:15000,stdio:'inherit'});
  if (start.status !== 0) throw Error('Windows could not start the loyal profile.');
}
process.env.CONNECTURE_WINDOWS_OLLAMA = '1';
const deadline = Date.now() + (args.includes('--launch') ? 60000 : 0);
let available = [], running = [];
do {
  available = await models();
  try {
    const response = await ollama('ps', {});
    running = (await response.json()).models.map(m => m.name).filter(name => available.includes(name));
  } catch { running = []; }
  if (running.length || Date.now() >= deadline) break;
  await sleep(2000);
} while (true);
if (running.length === 1 && !process.env.CONNECTURE_PREFERRED_MODEL)
  process.env.CONNECTURE_PREFERRED_MODEL = running[0];
console.log('Windows Ollama installed local models:', JSON.stringify(available));
console.log('Resident models:', JSON.stringify(running));
console.log('Oracle Brain:', hasOracle() ? 'found' : 'missing');
console.log('Search key configured:', Boolean(process.env.OLLAMA_API_KEY));
if (!available.length) console.warn('No local models detected. Check the hub and Windows Ollama port 11434.');
if (args.includes('--verify')) {
  const model = process.env.CONNECTURE_PREFERRED_MODEL;
  if (!model || !available.includes(model)) {
    throw Error('Select one model in your hub or set CONNECTURE_PREFERRED_MODEL to an exact installed tag.');
  }
  const start = Date.now();
  const reply = await localChat(model, 'Reply with the single word READY.');
  console.log('Nonempty local reply:', Boolean(reply.text.trim()), 'elapsed ms:', Date.now() - start);
}
if (args.includes('--check') || args.includes('--verify')) {
  if (!available.length || !hasOracle()) process.exitCode = 1;
} else {
  await import('../dist/index.js');
}
