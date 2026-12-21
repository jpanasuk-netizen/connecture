/** Workers share the same schema, redaction and body policy as the hub.
 * Production loads the built modules. Development can run before a build. */
import { existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';

export async function recordWorker({ agent, provider, prompt, system, model, busId, mid }) {
  const built = existsSync(new URL('../dist/messages/journal.js', import.meta.url));
  const load = built
    ? (name) => import(/* @vite-ignore */ `../dist/messages/${name}.js`)
    : async (name) => (await import('tsx/esm/api')).tsImport(`../src/messages/${name}.ts`, import.meta.url);
  const [{ openDatabase }, { AiJournal }] = await Promise.all([load('db'), load('journal')]);
  const { db } = openDatabase();
  try {
    // A stable frame identity takes precedence over a reusable numeric bus id.
    const byMid = typeof mid === 'string' && mid.trim();
    const id = byMid || busId;
    const source = byMid
      ? db.prepare('SELECT id FROM messages WHERE mid = ? UNION ALL SELECT message_id FROM wire_links WHERE mid = ? LIMIT 1').get(id, id)
      : db.prepare(`SELECT coalesce(
          (SELECT message_id FROM wire_links WHERE bus_id = ? ORDER BY rowid DESC LIMIT 1),
          (SELECT id FROM messages WHERE bus_id = ? ORDER BY rowid DESC LIMIT 1)) AS id`).get(id, id);
    const finish = new AiJournal(db).model(agent, provider, prompt, source?.id, model, system);
    return (status, reply, totalTokens) => {
      try { finish(status, reply, totalTokens); } finally { db.close(); }
    };
  } catch (error) {
    db.close();
    throw error;
  }
}

// The Python inbox worker pipes two JSON lines here. No conversation content
// or provider credentials are passed as command-line arguments.
async function inbox() {
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  let finish;
  for await (const line of lines) {
    const row = JSON.parse(line);
    if (!finish) {
      finish = await recordWorker({ ...row, provider: 'vyce' });
    } else {
      finish(row.status, row.output, row.totalTokens);
      return;
    }
  }
  finish?.('failed');
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  inbox().catch(() => { process.exitCode = 1; });
}
