import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { defaultDatabasePath, type Database } from './db.js';
import { redact } from './redact.js';

const HELP = `Inspect local AI history (read-only, JSON lines)
npm run --silent ai:history -- [--source chat|bus|model|msp|watercooler] [--agent NAME]
                            [--status STATUS] [--limit 50] [--offset 0] [--text | --summary]
Content is omitted by default. Treat --text output as private.
Chat counts refer to each agent's side of a message. Bus counts refer to frames.
A chat and its wire delivery share a message_id.`;

function page(value: string, min: number, max: number) {
  const amount = Number(value);
  if (!Number.isSafeInteger(amount) || amount < min || amount > max) throw new Error(`Use a number between ${min} and ${max}.`);
  return amount;
}

export function readHistory(db: Database, args: string[]) {
  const { values: v } = parseArgs({ args, options: {
    source: { type: 'string' }, agent: { type: 'string' }, status: { type: 'string' },
    limit: { type: 'string' }, offset: { type: 'string' }, text: { type: 'boolean' }, summary: { type: 'boolean' },
  } });
  if (v.source && !['chat', 'model', 'bus', 'msp', 'watercooler'].includes(v.source)) throw new Error('Unknown source.');
  const limit = page(v.limit ?? '50', 1, 1000);
  const offset = page(v.offset ?? '0', 0, Number.MAX_SAFE_INTEGER);
  const name = v.agent?.replace(/^@/, '').toLowerCase() ?? '';
  const show = v.text && !v.summary;
  const chat = `SELECT 'chat:' || a.cursor AS id, 'chat' AS source, m.kind AS event, a.agent,
    CASE WHEN a.direction = 'in' THEN m.sender END AS peer, m.id AS message_id,
    m.conversation_id AS session_id, coalesce(m.thread_root,m.id) AS turn_id, NULL AS model,
    m.status, NULL AS attempts, m.created_at, a.direction,
    ${show ? "NULL AS system_text, CASE WHEN a.direction = 'in' THEN m.text END AS input, CASE WHEN a.direction = 'out' THEN m.text END AS output,"
      : ''} NULL AS updated_at
    FROM ai_messages a JOIN messages m ON m.id = a.message_id`;
  const trace = `SELECT id,source,event,agent,peer,message_id,session_id,turn_id,model,status,attempts,created_at,
    CASE WHEN source = 'bus' THEN 'agent → peer' WHEN event IN ('agentMessage','question') THEN 'out'
         WHEN source = 'msp' THEN 'in' END AS direction,
    ${show ? 'system_text,input,output,' : ''} updated_at FROM ai_traces`;
  // Older stores can still be inspected read-only before the host upgrades.
  const posts = db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'watercooler_posts'").get()
    ? `UNION ALL SELECT id, 'watercooler', 'post', author, NULL, id, NULL, NULL, NULL, 'posted', NULL, created_at,
       'out', ${show ? 'NULL, NULL, text,' : ''} created_at FROM watercooler_posts`
    : '';
  const filter = `FROM (${chat} UNION ALL ${trace} ${posts}) WHERE (? = '' OR source = ?)
    AND (? = '' OR status = ?) AND (? = '' OR lower(agent) = ? OR lower(substr(agent,instr(agent,'/')+1)) = ?
    OR (source = 'bus' AND lower(peer) = ?))`;
  const sql = v.summary ? `SELECT source, status, count(*) AS records ${filter} GROUP BY source,status ORDER BY source,status`
    : `SELECT * ${filter} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`;
  const records = db.prepare(sql).all(v.source ?? '', v.source ?? '', v.status ?? '', v.status ?? '',
    name, name, name, name, ...(v.summary ? [] : [limit, offset])) as Record<string, unknown>[];
  if (show) for (const row of records) {
    for (const field of ['input', 'output', 'system_text']) if (typeof row[field] === 'string') row[field] = redact(row[field]);
    if (row.source === 'bus') {
      row.text = row.input;
      delete row.input;
    }
  }
  return records;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  if (process.argv.includes('--help')) console.log(HELP);
  else {
    try {
      const db = new DatabaseSync(defaultDatabasePath(), { readOnly: true });
      try {
        for (const row of readHistory(db, process.argv.slice(2))) console.log(JSON.stringify(row));
      } finally {
        db.close();
      }
    } catch (err) {
      console.error(err instanceof Error ? err.message : 'Unable to read the local history.');
      process.exitCode = 1;
    }
  }
}
