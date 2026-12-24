// Run in Ubuntu WSL from the Connecture checkout after npm run build.
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { searchReady, useSearxng, LOYAL, localChat, models, hasOracle } from '../dist/services/oracle.js';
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
process.env.CONNECTURE_LOYAL = '1';
const vault = '/mnt/c/Users/jpana/Documents/HermesVault';
if (!process.env.CONNECTURE_ORACLE_ROOT && hasOracle(vault)) process.env.CONNECTURE_ORACLE_ROOT = vault;
const deadline = Date.now() + (args.includes('--launch') ? 60000 : 0);
let available = [], running = [];
do {
  available = await models();
  if (available.includes(LOYAL)) {
    running = [LOYAL];
    process.env.CONNECTURE_PREFERRED_MODEL = LOYAL;
    break;
  }
  try {
    const response = await ollama('ps', {});
    running = (await response.json()).models.map(m => m.name).filter(name => available.includes(name));
  } catch { running = []; }
  if (running.length || Date.now() >= deadline) break;
  await sleep(2000);
} while (true);
if (running.length === 1 && !process.env.CONNECTURE_PREFERRED_MODEL)
  process.env.CONNECTURE_PREFERRED_MODEL = running[0];
console.log('Available local chat models:', JSON.stringify(available));
console.log('Resident models:', JSON.stringify(running));
console.log('Oracle Brain:', hasOracle() ? 'found' : 'missing');
console.log(useSearxng() ? 'SearXNG detected:' : 'Ollama Search configured:', await searchReady());
if (!available.length) console.warn('No local models detected. Check Loyal port 8095 and Ollama port 11434.');
if (args.includes('--verify')) {
  const model = LOYAL;
  if (!model || !available.includes(model)) {
    throw Error('Loyal is unavailable on Windows port 8095. Check llama-server and WSL interop.');
  }
  const start = Date.now();
  const reply = await localChat(model, 'Reply with the single word READY.');
  if (!/^READY[.!]?$/i.test(reply.text.trim())) throw Error('Loyal did not return READY.');
  console.log('Loyal READY verified:', true, 'elapsed ms:', Date.now() - start);
}
if (args.includes('--check') || args.includes('--verify')) {
  if (!available.length || !hasOracle()) process.exitCode = 1;
} else {
  await import('../dist/index.js');
}
