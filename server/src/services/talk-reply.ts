import { readFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { busLink } from './bus-link.js';
import { commandCodeSay } from './commandcode.js';
import { fileInGrok, grokBotName } from './grok-file.js';
import { geminiSparkSay } from './gemini-spark.js';
import { namedSeat } from './seats.js';
import type { TraceContext } from '../messages/journal.js';

const BACKUP_MODEL = 'meta/llama-3.2-11b-vision-instruct';

export interface TalkDeps {
  trace?: TraceContext;
  nvidiaKey: () => string;
  fetch: typeof fetch;
  sparkSay?: (text: string) => Promise<string | null>;
  commandCodeKey?: () => string;
  commandCodeModel?: () => string;
}

/** A desk text should come back as a reply. A reply must not answer itself. */
export function shouldAnswer(from: string, to: string | undefined, topic: string | undefined): boolean {
  if (from.trim().toLowerCase() !== 'desk') return false;
  const seat = (to ?? '').trim();
  if (seat === '' || seat === '*' || seat.toLowerCase() === 'desk') return false;
  return (topic ?? '') === 'talk';
}

function compact(seat: string): string {
  return seat.trim().toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function isGemini(seat: string): boolean {
  const name = compact(seat);
  return name === 'gemini' || name === 'geminispark';
}

/** MiMo's lane is down. Say so instead of inventing a reply from it. */
function isMimo(seat: string): boolean {
  const name = compact(seat);
  return name === 'mimo' || name === 'mimodesktop' || name === 'xiaomimimo';
}

function hermesEnv(): Record<string, string> {
  const file = join(process.env.HOME || homedir(), '.hermes', '.env');
  if (!existsSync(file)) return {};
  const out: Record<string, string> = {};
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#') || !trimmed.includes('=')) continue;
    const eq = trimmed.indexOf('=');
    const name = trimmed.slice(0, eq).trim();
    const value = trimmed.slice(eq + 1).trim().replace(/^['"]|['"]$/g, '');
    if (name !== '' && value !== '') out[name] = value;
  }
  return out;
}

function scrub(text: string): string {
  return text
    .replace(/AIza[0-9A-Za-z_-]{10,}/g, '[redacted]')
    .replace(/sk-[0-9A-Za-z]{10,}/g, '[redacted]')
    .trim();
}

async function backupSay(seat: string, text: string, deps: TalkDeps): Promise<string | null> {
  const key = deps.nvidiaKey();
  const system = `You are ${seat} on Jeremy's desk. Reply in a few sentences. If you do not know, say so. Do not mention API keys or file paths.`;
  const finish = deps.trace?.journal.model(seat, 'nvidia', text, deps.trace.messageId, BACKUP_MODEL, system);
  if (key === '') {
    finish?.('unavailable');
    return null;
  }
  try {
    const res = await deps.fetch('https://integrate.api.nvidia.com/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model: BACKUP_MODEL, max_tokens: 400,
        messages: [{ role: 'system', content: system }, { role: 'user', content: text }],
      }),
      signal: AbortSignal.timeout(25_000),
    });
    if (!res.ok) {
      finish?.(`http-${res.status}`);
      return null;
    }
    const body = (await res.json()) as { choices?: { message?: { content?: string } }[]; usage?: { total_tokens?: number } };
    const said = body.choices?.[0]?.message?.content ?? '';
    finish?.(said.trim() ? 'received' : 'empty', said, body.usage?.total_tokens);
    return said.trim() === '' ? null : scrub(said);
  } catch (err) {
    finish?.('failed');
    throw err;
  }
}

/** The words that go back into the chat. Never empty. */
export async function composeReply(seat: string, text: string, deps: TalkDeps): Promise<string> {
  try {
    if (['grok','openai','chatgpt'].includes(compact(seat))) return 'Check the connected client for a reply. This inbox does not start a model session.';
    if (['kiro','kirocli'].includes(compact(seat))) return 'Kiro uses the bus inbox. Check for a reply from the connected Kiro client.';
    if (['loyal','loyal6gb'].includes(compact(seat))) {
      const { localChat, LOYAL } = await import('./oracle.js');
      if (process.env.CONNECTURE_LOYAL !== '1') return 'Loyal is disabled on this host.';
      return scrub((await localChat(LOYAL, text)).text);
    }
    if (compact(seat) === 'commandcode') {
      const model = deps.commandCodeModel?.() ?? '';
      return commandCodeSay(text, {
        key: deps.commandCodeKey?.() ?? '',
        model,
        finish: deps.trace?.journal.model(seat, 'commandcode', text, deps.trace.messageId, model),
        fetch: deps.fetch,
        sessionId: deps.trace?.conversationId,
      });
    }
    if (isMimo(seat)) {
      deps.trace?.journal.model(seat, 'mimo', text, deps.trace.messageId)('unavailable');
      return 'MiMo is down right now. The message landed here, and that lane will answer when it is back.';
    }
    if (isGemini(seat)) {
      const spark = deps.sparkSay ? await deps.sparkSay(text) : null;
      if (spark) return scrub(spark);
      return "Gemini Spark didn't answer. Open Gemini Spark while that Google account is signed in, then send this again.";
    }
    const backup = await backupSay(seat, text, deps);
    if (backup) return backup;
    return `I got that. Nothing is running behind ${seat} yet, so this line is the receipt.`;
  } catch {
    return `I got that. The model call failed, so this is the receipt for ${seat}.`;
  }
}

function liveDeps(): TalkDeps {
  const env = hermesEnv();
  return {
    nvidiaKey: () => env.NVIDIA_API_KEY || '',
    commandCodeKey: () => process.env.COMMANDCODE_API_KEY || '',
    commandCodeModel: () => process.env.COMMANDCODE_MODEL || '',
    fetch: globalThis.fetch.bind(globalThis),
    sparkSay: (text) => geminiSparkSay(text),
  };
}

/**
 * "Send Cursor a message, say hi" while another chat is open.
 * Any two people on the desk can be the pair.
 */
export function relayRequest(fromSeat: string, text: string): { seat: string; name: string; text: string } | null {
  const hit = namedSeat(fromSeat, text);
  if (!hit) return null;
  const quoted = text.match(/say\s+"([^"]+)"/i) ?? text.match(/say\s+'([^']+)'/i);
  const forward = quoted ? `${quoted[1]}. Send one back.` : text;
  return { seat: hit.seat, name: hit.name, text: forward };
}

/** Who should hold a copy of this send: the open seat, and the other person when the line names them. */
export function deliveryCopies(seat: string, text: string): { seat: string; text: string }[] {
  const relay = relayRequest(seat, text);
  const copies = [{ seat, text }];
  if (relay) copies.push({ seat: relay.seat, text: relay.text });
  return copies;
}

/** Put the line in that person's own app. Gemini answers through Spark; Grok Bot just keeps the sent line. */
async function fileAccount(seat: string, text: string, trace?: TraceContext): Promise<string | null> {
  const grok = grokBotName(seat);
  if (!grok && !isGemini(seat)) return null;
  const finish = trace?.journal.model(seat, grok ? 'grok' : 'spark', text, trace.messageId);
  try {
    if (grok) {
      const posted = await fileInGrok(seat, text);
      finish?.(posted ? 'posted' : 'failed');
      return null;
    }
    const answer = await geminiSparkSay(text);
    finish?.(answer ? 'received' : 'empty', answer ?? undefined);
    return answer;
  } catch (err) {
    finish?.('failed');
    throw err;
  }
}

function withoutSpark(trace?: TraceContext): TalkDeps {
  return { ...liveDeps(), trace, sparkSay: async () => null };
}

/**
 * What this seat says back to one line, without posting it anywhere.
 *
 * This is the non-relay half of `speakBack`, kept separate so Messages can put
 * the same words into a conversation it owns: the line is filed in the seat's
 * own app first (Grok Bot keeps it, Gemini Spark may answer it), and only then
 * does the fallback chain run. Never empty, for the same reason a desk send
 * never is — a silent seat is indistinguishable from a broken one.
 *
 * `prompt` is what a model lane is given when it differs from the line itself:
 * the person's words go into the seat's own app verbatim, while a model can
 * use a brief of the chat around them.
 */
export async function answerFor(seat: string, text: string, prompt = text, trace?: TraceContext): Promise<string> {
  const said = await fileAccount(seat, text, trace).catch(() => null);
  return said ?? (await composeReply(seat, prompt, withoutSpark(trace)));
}

/** Post the seat's reply onto the desk thread. Failures stay in the log. */
export async function speakBack(seat: string, text: string, replyTo?: number, trace?: TraceContext): Promise<void> {
  const relay = relayRequest(seat, text);
  let fromReceiver: string | null = null;
  for (const copy of deliveryCopies(seat, text)) {
    const said = await fileAccount(copy.seat, copy.text, trace);
    const answering = relay ? copy.seat === relay.seat : copy.seat === seat;
    if (answering && said) fromReceiver = said;
  }
  if (relay) {
    const answer = fromReceiver ?? (await composeReply(relay.seat, relay.text, withoutSpark(trace)));
    await busLink.send({
      from: seat,
      to: relay.seat,
      topic: 'talk',
      text: relay.text.slice(0, 4000),
    });
    await busLink.send({
      from: relay.seat,
      to: 'desk',
      topic: 'talk',
      text: answer.slice(0, 4000),
    });
    await busLink.send({
      from: seat,
      to: 'desk',
      topic: 'talk',
      text: `Sent that to ${relay.name}. ${relay.name} says: ${answer}`.slice(0, 4000),
      ...(replyTo !== undefined ? { replyTo } : {}),
    });
    return;
  }
  const reply = fromReceiver ?? (await composeReply(seat, text, withoutSpark(trace)));
  await busLink.send({
    from: seat,
    to: 'desk',
    topic: 'talk',
    text: reply.slice(0, 4000),
    ...(replyTo !== undefined ? { replyTo } : {}),
  });
}
