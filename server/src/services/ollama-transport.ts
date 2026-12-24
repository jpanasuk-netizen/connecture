import { execFile } from 'node:child_process';

const endpoint = 'http://127.0.0.1:11434/api/';
type Operation = 'embed' | 'slots' | 'search' | 'searchConfig' | 'health' | 'completion' | 'tags' | 'ps' | 'show' | 'chat';

function url(op: Operation) {
  if (op === 'search') return 'http://127.0.0.1:18081/search';
  if (op === 'searchConfig') return 'http://127.0.0.1:18081/config';
  if (op === 'slots') return 'http://127.0.0.1:8095/slots';
  if (op === 'health') return 'http://127.0.0.1:8095/health';
  if (op === 'completion') return 'http://127.0.0.1:8095/v1/chat/completions';
  return endpoint + op;
}

// Use Windows loopback from WSL without publishing Ollama on the LAN.
// Only fixed paths are permitted. Prompts travel over stdin, never argv.
export function windowsArgs(op: Operation) {
  const args = ['-q', '--noproxy', '*', '--silent', '--show-error', '--fail',
    '--max-time', (op === 'embed' || op === 'chat' || op === 'completion') ? '120' : op === 'search' ? '20' : '5'];
  if (op === 'search') args.push('-H', 'Content-Type: application/x-www-form-urlencoded', '--data-binary', '@-');
  if (op === 'show' || (op === 'embed' || op === 'chat' || op === 'completion')) {
    args.push('-H', 'Content-Type: application/json', '--data-binary', '@-');
  }
  return [...args, url(op)];
}

export function ollama(op: Operation, init: RequestInit): Promise<Response> {
  // Search runs alongside the API in Ubuntu. Loyal still lives on Windows.
  if ((op === 'searchConfig' || op === 'search') && process.env.CONNECTURE_SEARCH_WINDOWS !== '1')
    return fetch(url(op), init);
  if (process.env.CONNECTURE_WINDOWS_OLLAMA !== '1') return fetch(url(op), init);
  return new Promise((resolve, reject) => {
    const child = execFile('/mnt/c/Windows/System32/curl.exe', windowsArgs(op),
      {timeout: (op === 'embed' || op === 'chat' || op === 'completion') ? 125000 : op === 'search' ? 22000 : 6500, maxBuffer: 8 * 1024 * 1024},
      (error, stdout) => {
        if (error) return reject(new Error('Windows loopback request failed'));
        resolve(new Response(stdout));
      });
    child.stdin?.on('error', reject);
    child.stdin?.end(typeof init.body === 'string' ? init.body : undefined);
  });
}
