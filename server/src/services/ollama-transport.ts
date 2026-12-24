import { execFile } from 'node:child_process';

const endpoint = 'http://127.0.0.1:11434/api/';
type Operation = 'tags' | 'ps' | 'show' | 'chat';

// Use Windows loopback from WSL without publishing Ollama on the LAN.
// Only fixed paths are permitted. Prompts travel over stdin, never argv.
export function windowsArgs(op: Operation) {
  const args = ['-q', '--noproxy', '*', '--silent', '--show-error', '--fail',
    '--max-time', op === 'chat' ? '120' : '5'];
  if (op === 'show' || op === 'chat') {
    args.push('-H', 'Content-Type: application/json', '--data-binary', '@-');
  }
  return [...args, endpoint + op];
}

export function ollama(op: Operation, init: RequestInit): Promise<Response> {
  if (process.env.CONNECTURE_WINDOWS_OLLAMA !== '1') return fetch(endpoint + op, init);
  return new Promise((resolve, reject) => {
    const child = execFile('/mnt/c/Windows/System32/curl.exe', windowsArgs(op),
      {timeout: op === 'chat' ? 125000 : 6500, maxBuffer: 8 * 1024 * 1024},
      (error, stdout) => {
        if (error) return reject(new Error('Windows Ollama request failed'));
        resolve(new Response(stdout));
      });
    child.stdin?.on('error', reject);
    child.stdin?.end(typeof init.body === 'string' ? init.body : undefined);
  });
}
