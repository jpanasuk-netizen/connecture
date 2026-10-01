import { spawn } from 'node:child_process';
import { unlinkSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('../../scripts/gemini-spark.ps1', import.meta.url));
const PROMPT_FILE = '/mnt/c/Users/jpana/AppData/Local/Temp/connecture-spark-prompt.txt';

function windowsPath(unixPath: string): string {
  if (unixPath.startsWith('/mnt/c/')) {
    return `C:${unixPath.slice('/mnt/c'.length).replaceAll('/', '\\')}`;
  }
  return `\\\\wsl$\\Ubuntu${unixPath.replaceAll('/', '\\')}`;
}

/**
 * Ask the signed-in Gemini Spark window. The AI Studio key is a different
 * account and is not used here.
 */
export function geminiSparkSay(text: string): Promise<string | null> {
  const prompt = text.trim();
  if (prompt === '') return Promise.resolve(null);
  writeFileSync(PROMPT_FILE, prompt, 'utf8');
  return new Promise((resolve) => {
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-File', windowsPath(SCRIPT), '-PromptFile', windowsPath(PROMPT_FILE)],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
    }, 90_000);
    child.stdout.on('data', (buf: Buffer) => {
      out += buf.toString('utf8');
    });
    child.stderr.on('data', (buf: Buffer) => {
      const line = buf.toString('utf8');
      if (line.includes('SPARK_')) err += line;
    });
    const finish = (said: string | null) => {
      clearTimeout(timer);
      try {
        unlinkSync(PROMPT_FILE);
      } catch {
        /* the prompt file is already gone */
      }
      resolve(said);
    };
    child.on('error', () => finish(null));
    child.on('close', (code) => {
      const said = out.trim();
      if (code === 0 && said !== '') {
        finish(said.slice(0, 4000));
        return;
      }
      console.error(`[talk] gemini spark: ${err.trim() || 'no reply'}`);
      finish(null);
    });
  });
}
