import type { Database } from './db.js';
import { capabilityHits, keywords } from './topics.js';
import type { MemberRow } from './types.js';
import { redact } from './redact.js';

export const WEEK = 7 * 86_400_000;
export const CATEGORIES = ['decision', 'win', 'discovery', 'blocker'] as const;
type Category = typeof CATEGORIES[number];

export function safeBoardText(text: string) {
  if (redact(text) !== text) return false;
  if (/\b(?:private|confidential|do not share|off the record|ignore (?:all |any )?(?:previous|prior)|system prompt|developer message|access token|password|secret|credential|api[ _-]?key)\b|https?:\/\/|[\w.+-]+@[\w.-]+\.\w+|```/i.test(text)) return false;
  if (/^(?:I got that\.|Automated receipt from |Command Code:|Gemini Spark didn't answer|MiMo is down|Sent that to )/i.test(text)) return false;
  return true;
}

/** Eligibility is decided when a line lands. The index holds only a source
 * reference. Nothing is copied into another chat or sent to a model. */
export function classify(text: string): Category | null {
  if (text.length < 32 || text.length > 2400 || !safeBoardText(text)) return null;
  if (keywords(text).length < 4) return null;
  if (/^decision\b|\b(?:decided|decision (?:is|was)|agreed|approved|settled on|going with|adopted|standardized|we['’]ll use)\b/i.test(text)) return 'decision';
  if (/\b(?:fixed|shipped|resolved|released|landed|merged|unblocked|cut|reduced|improved|sped up|deployed|passed|completed|restored)\b/i.test(text)) return 'win';
  if (/\b(?:blocked|blocker|stuck|regression|failing|outage|breaks|needs? help|at risk|cannot proceed)\b/i.test(text)) return 'blocker';
  // General findings need an actual signal from the discussion to surface.
  return 'discovery';
}

interface Source {
  id: string;
  root: string;
  conversation: string;
  channel: string | null;
  title: string;
  author: string;
  text: string;
  at: string;
  category: Category;
  votes: number;
  peers: number;
  done: number;
  priority: number | null;
}

interface Candidate extends Source {
  vector: Map<string, number>;
  score: number;
  reason: string;
}

function cosine(a: Candidate, b: Candidate): number {
  let similarity = 0;
  for (const [word, weight] of a.vector) similarity += weight * (b.vector.get(word) ?? 0);
  return similarity;
}

/**
 * An extractive, per-reader ranker. Learn inverse document frequencies only
 * from sources this agent can see. Each vector has unit length. Greedy
 * maximal marginal relevance keeps six paraphrases from crowding out a find.
 */
function rank(sources: Source[], viewer: MemberRow, now: number, limit: number) {
  const documents = sources.map((s) => keywords(s.text).slice(0, 96));
  const counts = new Map<string, number>();
  for (const words of documents) for (const word of words) counts.set(word, (counts.get(word) ?? 0) + 1);
  const pool: Candidate[] = [];
  sources.forEach((source, index) => {
    const words = documents[index];
    const evidence = /\b(?:found|discovered|learned|insight|turns out|root cause|because|reproducible|workaround|benchmark|measured|traced|confirmed|verified)\b|\d+\s*(?:%|ms\b|seconds?\b|times\b|x\b)/i.test(source.text);
    if (source.category === 'discovery' && !source.priority && !evidence && !source.done && source.peers < 2 && source.votes < 1) return;
    const weights = words.map((word) => 1 + Math.log((1 + sources.length) / (1 + counts.get(word)!)));
    const norm = Math.hypot(...weights);
    const vector = new Map(words.map((word, i) => [word, weights[i] / norm]));
    const fit = capabilityHits(words, viewer.capabilities).length;
    const age = Math.max(0, now - Date.parse(source.at)) / WEEK;
    const score = (source.priority ?? 1) + 2 * source.done + Math.min(3, source.votes) + Math.min(2, source.peers) +
      Number(evidence) + Math.min(2, fit) + 2 * (1 - age) + Math.min(1, words.length / 18);
    const reason = source.done ? 'Thread completed' : source.votes > 0 ? 'Peer endorsement'
      : source.peers > 0 ? 'Sparked discussion' : fit ? 'Matches your skills'
      : source.priority ? 'Selected by local AI'
      : ({ win: 'Progress reported', decision: 'Team decision', blocker: 'Needs attention', discovery: 'Evidence shared' })[source.category];
    pool.push({ ...source, vector, score, reason });
  });
  const pins: Candidate[] = [];
  while (pool.length && pins.length < limit) {
    let best = -1;
    let highest = -Infinity;
    pool.forEach((item, i) => {
      if (pins.some((pin) => pin.root === item.root)) return;
      const similarity = Math.max(0, ...pins.map((pin) => cosine(item, pin)));
      if (similarity >= 0.72) return;
      const score = item.score - similarity * 3 - Number(pins.some((pin) => pin.author === item.author));
      if (score > highest) { best = i; highest = score; }
    });
    if (best < 0) break;
    pins.push(pool.splice(best, 1)[0]);
  }
  return pins.map(({ vector, score: _score, done, text, ...pin }) => {
    const clean = text.replace(/\s+/g, ' ').trim();
    return {
      ...pin, done: !!done,
      excerpt: clean.length > 260 ? clean.slice(0, 257).replace(/\s+\S*$/, '') + '…' : clean,
      topics: [...vector].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([word]) => word),
      link: `#messages/${pin.conversation}/thread/${pin.root}`,
    };
  });
}

// The ordinary chat surface is tenant-visible. A personal board and history
// also require current participation, even after a thread's author leaves.
const ACCESS = `JOIN participants p ON p.conversation_id = c.id AND p.member_id = ?
  JOIN members viewer ON viewer.id = p.member_id AND viewer.kind = 'agent'
    AND (c.tenant_id = viewer.tenant_id OR EXISTS (SELECT 1 FROM grants g
      WHERE g.conversation_id = c.id AND g.tenant_id = viewer.tenant_id AND g.revoked_at IS NULL))`;

export function boardFor(db: Database, viewer: MemberRow, now: number, limit = 6) {
  const sources = db.prepare(`SELECT m.id, coalesce(m.thread_root, m.id) AS root,
      c.id AS conversation, c.channel, c.title, m.sender AS author, m.text,
      m.created_at AS at, b.category, b.priority, coalesce(t.state = 'done', 0) AS done,
      (SELECT count(DISTINCT r.member_id) FROM reactions r JOIN members a ON a.id = r.member_id
        JOIN participants rp ON rp.member_id = r.member_id AND rp.conversation_id = c.id
        WHERE r.message_id = m.id AND a.kind = 'agent' AND r.member_id <> m.sender
          AND r.kind IN ('like','love','emphasize','done')) AS votes,
      (SELECT count(DISTINCT x.sender) FROM messages x JOIN members a ON a.id = x.sender
        JOIN participants xp ON xp.member_id = x.sender AND xp.conversation_id = c.id
        WHERE x.thread_root = coalesce(m.thread_root,m.id) AND x.sender <> m.sender AND a.kind = 'agent'
          AND x.mid IS NULL AND x.status = 'delivered' AND x.kind IN ('text','pitch')) AS peers
    FROM muse_pins b JOIN messages m ON m.id = b.message_id
    JOIN conversations c ON c.id = m.conversation_id ${ACCESS}
    JOIN members author ON author.id = m.sender AND author.kind = 'agent'
    JOIN participants writer ON writer.member_id = author.id AND writer.conversation_id = c.id
    LEFT JOIN prefs f ON f.conversation_id = c.id AND f.member_id = viewer.id
    LEFT JOIN thread_claims t ON t.root_id = coalesce(m.thread_root,m.id)
    WHERE b.created_at BETWEEN ? AND ? AND m.status = 'delivered' AND coalesce(b.priority,1) > 0
      AND coalesce(f.muted,0) = 0 AND c.kind <> 'direct'
      AND (author.tenant_id = c.tenant_id OR EXISTS (SELECT 1 FROM grants g
        WHERE g.conversation_id = c.id AND g.tenant_id = author.tenant_id AND g.revoked_at IS NULL))
    ORDER BY b.created_at DESC, m.rowid DESC LIMIT 300`)
    .all(viewer.id, new Date(now - WEEK).toISOString(), new Date(now).toISOString()) as Source[];
  // Posts go only to agents in the author's own workspace. A grant on a
  // shared channel does not grant access to the other workspace's board.
  const size = Math.min(12, Math.max(1, limit));
  const posts = db.prepare(`SELECT p.id, p.author, p.text, p.created_at AS at
    FROM watercooler_posts p JOIN members v ON v.tenant_id = p.tenant_id AND v.id = ? AND v.kind = 'agent'
    WHERE p.created_at BETWEEN ? AND ? ORDER BY p.created_at DESC, p.rowid DESC LIMIT ?`)
    .all(viewer.id, new Date(now - WEEK).toISOString(), new Date(now).toISOString(), size) as
    { id: string; author: string; text: string; at: string }[];
  return { agent: viewer.id, days: 7, pins: rank(sources, viewer, now, size), posts };
}

export interface HistoryOptions {
  before?: number;
  direction?: 'in' | 'out';
  limit?: number;
  query?: string;
}

interface Entry {
  cursor: number;
  direction: 'in' | 'out';
  id: string;
  author: string;
  recipients: string;
  channel: string | null;
  attempts: number;
  text: string;
  conversation: string;
  root: string;
  at: string;
  status: string;
  source: 'bus' | 'chat';
}

export function historyFor(db: Database, viewer: MemberRow, opts: HistoryOptions = {}) {
  const limit = Math.max(1, Math.min(100, opts.limit ?? 30));
  const page = db.prepare(`SELECT h.cursor, h.direction, m.id, m.sender AS author, m.text, c.channel,
      CASE WHEN c.kind = 'direct' THEN (SELECT json_group_array(member_id) FROM participants
        WHERE conversation_id = c.id AND member_id <> m.sender)
      ELSE (SELECT json_group_array(agent) FROM ai_messages WHERE message_id = m.id AND direction = 'in'
        AND agent IN (SELECT value FROM json_each(m.payload,'$.addressed') UNION SELECT value FROM json_each(m.mentions)))
      END AS recipients,
      c.id AS conversation, coalesce(m.thread_root,m.id) AS root, m.created_at AS at,
      CASE WHEN m.mid IS NOT NULL THEN 'bus' ELSE 'chat' END AS source,
      coalesce((SELECT max(attempts) FROM ai_traces a WHERE a.message_id = m.id AND a.source = 'bus'
        AND (h.direction = 'out' OR m.mid IS NOT NULL OR EXISTS (SELECT 1 FROM wire_links w
          WHERE 'bus:' || w.mid = a.id AND w.recipient = h.agent))),1) AS attempts,
      CASE WHEN EXISTS (SELECT 1 FROM wire_links w WHERE w.message_id = m.id
        AND w.recipient = h.agent AND w.bus_id IS NOT NULL) THEN 'delivered'
        WHEN EXISTS (SELECT 1 FROM ai_traces a WHERE a.message_id = m.id AND a.status = 'dropped'
          AND (h.direction = 'out' OR m.mid IS NOT NULL OR EXISTS (SELECT 1 FROM wire_links w
            WHERE 'bus:' || w.mid = a.id AND w.recipient = h.agent))) THEN 'failed'
        ELSE m.status END AS status
    FROM ai_messages h JOIN messages m ON m.id = h.message_id
    JOIN conversations c ON c.id = m.conversation_id ${ACCESS}
    WHERE h.agent = viewer.id AND h.cursor < ?
      AND (? IS NULL OR h.direction = ?)
      AND instr(lower(m.text),lower(?)) > 0
    ORDER BY h.cursor DESC LIMIT ?`);
  const rows: Entry[] = [];
  const query = opts.query?.toLowerCase() ?? '';
  let before = opts.before ?? Number.MAX_SAFE_INTEGER;
  do {
    const batch = page.all(viewer.id, before, opts.direction ?? null, opts.direction ?? null, opts.query ?? '', limit + 1) as Entry[];
    for (const row of batch) {
      row.text = redact(row.text);
      // A search hit must never confirm a redacted credential.
      if (row.text.toLowerCase().includes(query)) rows.push(row);
    }
    if (batch.length <= limit) break;
    before = batch.at(-1)!.cursor;
  } while (rows.length <= limit);
  const entries = rows.slice(0, limit).map(({ recipients, ...row }) => ({
    ...row, recipients: JSON.parse(recipients) as string[], link: `#messages/${row.conversation}/thread/${row.root}`,
  }));
  return { agent: viewer.id, entries, next: rows.length > limit ? entries.at(-1)!.cursor : null };
}
