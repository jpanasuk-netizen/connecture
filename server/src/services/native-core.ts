import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const binary = fileURLToPath(new URL('../../../core/target/release/connecture-core', import.meta.url));
export async function nativeVectors(rows: number[][]): Promise<number[] | undefined> {
  if (
    rows.length > 49 ||
    !rows.every((row) => Array.isArray(row) && row.length <= 8192 && row.every(Number.isFinite))
  )
    return;
  return new Promise((resolve) => {
    const child = execFile(binary, ['vectors'], { timeout: 3000, maxBuffer: 10000 }, (err, out) => {
      if (err) return resolve(undefined);
      try {
        const v = JSON.parse(out);
        resolve(Array.isArray(v) && v.length === rows.length - 1 && v.every(Number.isFinite) ? v : undefined);
      } catch {
        resolve(undefined);
      }
    });
    child.stdin?.on('error', () => resolve(undefined));
    child.stdin?.end(rows.map((row) => row.join(' ')).join('\n'));
  });
}

export async function resourcePolicy(op: 'dispatch' | 'pressure', payload: string) {
  return new Promise<boolean | number | undefined>((resolve) => {
    execFile(binary, [op, payload], { timeout: 500, maxBuffer: 128 }, (err, out) => {
      if (err) return resolve(undefined);
      const value = out.trim();
      resolve(
        value === 'true'
          ? true
          : value === 'false'
            ? false
            : /^[0-7]$/.test(value)
              ? Number(value)
              : undefined,
      );
    });
  });
}
