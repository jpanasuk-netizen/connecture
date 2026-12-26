import { spawn } from 'node:child_process';
import { existsSync, unlinkSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { grokBotName } from './seats.js';

export { grokBotName } from './seats.js';

const powershell = '/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe';
const SCRIPT = fileURLToPath(new URL('../../scripts/grok-file.ps1', import.meta.url));
const PROMPT_FILE = '/mnt/c/Users/jpana/AppData/Local/Temp/connecture-grok-prompt.txt';

function windowsPath(unixPath: string): string {
  if (unixPath.startsWith('/mnt/c/')) {
    return `C:${unixPath.slice('/mnt/c'.length).replaceAll('/', '\\')}`;
  }
  const distro = process.env.WSL_DISTRO_NAME || 'Ubuntu';
  return `\\\\wsl$\\${distro}${unixPath.replaceAll('/', '\\')}`;
}

/** File the sent line in that person's Grok Bot chat. */
function fileOne(seat: string, text: string): Promise<boolean> {
  const button = grokBotName(seat);
  const prompt = text.trim();
  if (!button || prompt === '') return Promise.resolve(false);
  writeFileSync(PROMPT_FILE, prompt, 'utf8');
  return new Promise((resolve) => {
    const child = spawn(
      grokDesktopAvailable() ? powershell : 'powershell.exe',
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

// The desktop has one composer. Serialize navigation and writes, release it
// while each bot works, then revisit the same chat for its tagged answer.
let desktop = Promise.resolve();
function exclusive<T>(job: () => Promise<T>) {
  const next = desktop.then(job);
  desktop = next.then(
    () => {},
    () => {},
  );
  return next;
}
export function fileInGrok(seat: string, text: string) {
  return exclusive(() => fileOne(seat, text));
}

export function reportWindow(bot: string, id: string, prompt: string, valid: () => boolean) {
  return exclusive(
    () =>
      new Promise<string>((done, reject) => {
        if (!valid()) return reject(new Error('Stopped'));
        const child = spawn(
          grokDesktopAvailable() ? powershell : 'powershell.exe',
          [
            '-NoProfile',
            '-NonInteractive',
            '-File',
            windowsPath(SCRIPT),
            '-Bot',
            bot,
            '-ReportId',
            id,
            ...(prompt ? [] : ['-ReadReport']),
          ],
          { stdio: 'pipe' },
        );
        let out = '',
          err = '';
        const timeout = setTimeout(() => child.kill(), 15000);
        child.stdout.setEncoding('utf8').on('data', (s) => {
          out += s;
        });
        child.stderr.on('data', (s) => {
          err += s;
        });
        child.stdin.on('error', () => {});
        child.stdin.end(prompt);
        child.on('error', () => {
          clearTimeout(timeout);
          reject(new Error('GROK_UNAVAILABLE'));
        });
        child.on('close', (code) => {
          clearTimeout(timeout);
          if (code === 0) return done(out.trim());
          reject(new Error(err.match(/GROK_[A-Z_]+/)?.[0] ?? 'GROK_UNKNOWN'));
        });
      }),
  );
}

export function grokDesktopAvailable() {
  return existsSync(powershell);
}
