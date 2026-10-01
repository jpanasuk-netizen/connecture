import { spawn } from 'node:child_process';
import { unlinkSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { grokBotName } from './seats.js';

export { grokBotName } from './seats.js';

const SCRIPT = fileURLToPath(new URL('../../scripts/grok-file.ps1', import.meta.url));
const PROMPT_FILE = '/mnt/c/Users/jpana/AppData/Local/Temp/connecture-grok-prompt.txt';

function windowsPath(unixPath: string): string {
  if (unixPath.startsWith('/mnt/c/')) {
    return `C:${unixPath.slice('/mnt/c'.length).replaceAll('/', '\\')}`;
  }
  return `\\\\wsl$\\Ubuntu${unixPath.replaceAll('/', '\\')}`;
}

/** File the sent line in that person's Grok Bot chat. */
export function fileInGrok(seat: string, text: string): Promise<boolean> {
  const button = grokBotName(seat);
  const prompt = text.trim();
  if (!button || prompt === '') return Promise.resolve(false);
  writeFileSync(PROMPT_FILE, prompt, 'utf8');
  return new Promise((resolve) => {
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-File', windowsPath(SCRIPT), '-Bot', button, '-PromptFile', windowsPath(PROMPT_FILE)],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let out = '';
    let err = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), 25_000);
    child.stdout.on('data', (buf: Buffer) => {
      out += buf.toString('utf8');
    });
    child.stderr.on('data', (buf: Buffer) => {
      const line = buf.toString('utf8');
      if (line.includes('GROK_')) err += line;
    });
    const finish = (ok: boolean) => {
      clearTimeout(timer);
      try {
        unlinkSync(PROMPT_FILE);
      } catch {
        /* already removed */
      }
      if (!ok) console.error(`[talk] grok file ${button}: ${err.trim() || 'no copy'}`);
      resolve(ok);
    };
    child.on('error', () => finish(false));
    child.on('close', (code) => finish(code === 0 && out.includes('FILED')));
  });
}
