import { randomUUID } from 'node:crypto';
import type { Item, SessionTokenUsageParams, TurnStartResult, UserInputRequestParams } from '../protocol.js';
import type { Database } from './db.js';
import { redact } from './redact.js';
import { recordWork } from './watercooler-budget.js';

export type ModelResult = 'received' | 'posted' | 'failed' | 'unavailable' | 'empty' | 'truncated' | `http-${number}`;
export type Finish = (result: ModelResult, output?: string, totalTokens?: unknown) => void;
export interface TraceContext {
  journal: AiJournal;
  messageId?: string;
  /** Stable chat identity, used as Command Code's Provider API session ID. */
  conversationId?: string;
}

export interface WireAttempt {
  post: { mid?: string; from: string; to?: string; text: string; thread?: string };
  status: 'sending' | 'delivered' | 'queued' | 'failed' | 'dropped';
  attempt: number;
  at?: string;
}

function mspKey(session: string, kind: string, id: string): string {
  return JSON.stringify(['msp', session, kind, id]);
}

/** Private transport records. These never serve as an agent's identity,
 * their chat history or a source of board text. Only store visible content. */
export class AiJournal {
  constructor(private readonly db: Database, private readonly now = Date.now) {}

  private stamp() { return new Date(this.now()).toISOString(); }

  private body(value?: string) {
    return typeof value !== 'string' || process.env.CONNECTURE_AI_HISTORY === 'metadata' ? null : redact(value);
  }

  // A diagnostic error must not trigger a resend of an accepted prompt.
  private record(fn: () => void) {
    try { fn(); } catch { console.error('[ai-history] Could not record an exchange. Check the local database.'); }
  }

  model(agent: string, provider: string, input: string, messageId?: string, model?: string, system?: string): Finish {
    const id = randomUUID();
    const at = this.stamp();
    this.record(() => this.db.prepare(`INSERT INTO ai_traces
      (id,source,agent,peer,model,message_id,system_text,input,status,created_at,updated_at)
      VALUES (?,'model',?,?,?,?,?,?,'sending',?,?)`)
      .run(id, redact(agent), provider, model ? redact(model) : null, messageId ?? null,
        this.body(system), this.body(input), at, at));
    return (status, output, totalTokens) => this.record(() => {
      const changed = this.db.prepare(
        "UPDATE ai_traces SET status = ?, output = ?, updated_at = ? WHERE id = ? AND status = 'sending'",
      ).run(status, this.body(output), this.stamp(), id).changes;
      if (changed && (status === 'received' || status === 'empty') && ['commandcode', 'nvidia', 'vyce'].includes(provider)) {
        recordWork(this.db, id, totalTokens, this.now());
      }
    });
  }

  /** Use the individual completion, never the session's running total. */
  usage({ sessionId, viewCursor, totalTokens }: SessionTokenUsageParams) {
    if (typeof sessionId !== 'string' || !sessionId.trim() || typeof viewCursor !== 'string' || !viewCursor.trim()) return;
    this.record(() => recordWork(this.db, mspKey(sessionId, 'usage', viewCursor), totalTokens, this.now()));
  }

  wire({ post, status, attempt, at }: WireAttempt) {
    if (!post.mid) return;
    const now = this.stamp();
    this.record(() => this.db.prepare(`INSERT INTO ai_traces
      (id,source,agent,peer,session_id,message_id,input,status,attempts,created_at,updated_at)
      VALUES (?,'bus',?,?,?,coalesce((SELECT message_id FROM wire_links WHERE mid = ?),
        (SELECT id FROM messages WHERE mid = ?)),?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET status = excluded.status, updated_at = excluded.updated_at,
        message_id = coalesce(ai_traces.message_id,excluded.message_id),
        attempts = max(ai_traces.attempts,excluded.attempts)
      WHERE ai_traces.status <> 'delivered' OR excluded.status = 'delivered'`)
      .run(`bus:${post.mid}`, redact(post.from), redact(post.to ?? '*'), post.thread ?? null,
        post.mid, post.mid, this.body(post.text), status, attempt, at ?? now, now));
  }

  /** A process may have stopped after the send but before its confirmation.
   * A later archive echo carries the same mid and settles the same record. */
  confirmWire(mid: string, messageId: string) {
    this.record(() => this.db.prepare(`UPDATE ai_traces SET status = 'delivered',
      message_id = ?, updated_at = ? WHERE id = ? AND status <> 'delivered'`)
      .run(messageId, this.stamp(), `bus:${mid}`));
  }

  /** Record the actual submission before contacting the host. The item echo
   * may win the race with its acknowledgement. Neither can overwrite the
   * submitted text with a shorter displayText. */
  startTurn(session: string, command: string, input: string, model?: string) {
    const id = mspKey(session, 'command', command);
    const at = this.stamp();
    this.record(() => this.db.prepare(`INSERT OR IGNORE INTO ai_traces
      (id,source,event,agent,session_id,model,input,status,created_at,updated_at)
      VALUES (?,'msp','submit','muse',?,?,?,'sending',?,?)`)
      .run(id, session, model ?? null, this.body(input), at, at));
    return (result?: TurnStartResult) => this.record(() => this.db.prepare(`UPDATE ai_traces SET
      status = ?, turn_id = ?, updated_at = ? WHERE id = ? AND revision = 0`)
      .run(result?.disposition || result?.status || 'failed', result?.turnId ?? null, this.stamp(), id));
  }

  item(session: string, item: Item, model?: string) {
    if (item.kind !== 'userMessage' && item.kind !== 'agentMessage') return;
    const user = item.kind === 'userMessage';
    const id = user && item.commandId ? mspKey(session, 'command', item.commandId) : mspKey(session, 'item', item.itemId);
    const now = this.stamp();
    const text = item.retracted ? null : this.body(item.text ?? item.fallbackText);
    this.record(() => this.db.prepare(`INSERT INTO ai_traces
      (id,source,event,agent,session_id,model,turn_id,input,output,status,revision,created_at,updated_at)
      VALUES (?,'msp',?,'muse',?,?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET status = excluded.status, revision = excluded.revision,
        model = coalesce(ai_traces.model,excluded.model), turn_id = coalesce(excluded.turn_id,ai_traces.turn_id),
        input = CASE WHEN excluded.status = 'retracted' THEN NULL
          WHEN ai_traces.event = 'submit' THEN ai_traces.input ELSE excluded.input END,
        output = excluded.output, updated_at = excluded.updated_at
      WHERE ai_traces.status <> 'retracted' AND (ai_traces.revision < excluded.revision OR
        (ai_traces.revision = excluded.revision AND ai_traces.status = 'inProgress'))`)
      .run(id, item.kind, session, model ?? null, item.turnId ?? null, user ? text : null, user ? null : text,
        item.retracted ? 'retracted' : item.status, item.revision, item.recordedAt ?? now, now));
  }

  question(prompt: UserInputRequestParams) {
    const now = this.stamp();
    this.record(() => this.db.prepare(`INSERT OR IGNORE INTO ai_traces
      (id,source,event,agent,session_id,turn_id,output,status,created_at,updated_at)
      VALUES (?,'msp','question','muse',?,?,?,'asked',?,?)`)
      .run(mspKey(prompt.sessionId, 'question', prompt.userInputId), prompt.sessionId,
        prompt.turnId, this.body(prompt.questions.map((q) => q.question).join('\n')), now, now));
  }

  answer(session: string, promptId: string, command: string, answers: unknown[], cancel = false) {
    const fields = answers.flatMap((answer) => {
      if (!answer || typeof answer !== 'object') return [];
      const { freeText, selectedLabel, selectedLabels } = answer as Record<string, unknown>;
      return [freeText, selectedLabel, ...(Array.isArray(selectedLabels) ? selectedLabels : [])]
        .filter((value) => typeof value === 'string');
    });
    const id = mspKey(session, 'command', command);
    const now = this.stamp();
    this.record(() => this.db.prepare(`INSERT OR IGNORE INTO ai_traces
      (id,source,event,agent,session_id,turn_id,input,status,created_at,updated_at)
      VALUES (?,'msp',?,'muse',?,(SELECT turn_id FROM ai_traces WHERE id = ?),?,'sending',?,?)`)
      .run(id, cancel ? 'cancel' : 'answer', session, mspKey(session, 'question', promptId), this.body(fields.join('\n')), now, now));
    return (ok: boolean) => this.record(() => this.db.prepare('UPDATE ai_traces SET status = ?, updated_at = ? WHERE id = ?')
      .run(!ok ? 'failed' : cancel ? 'cancelled' : 'answered', this.stamp(), id));
  }
}
