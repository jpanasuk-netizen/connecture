import { grokBotName } from '../services/seats.js';
import type { MemberRow } from './types.js';
import type { TraceContext } from './journal.js';

/**
 * How a line actually reaches a member, and how an answer comes back.
 *
 * The desk has always been strict about one thing: it says what really
 * happens behind each name rather than dressing a fallback up as the product
 * ("It does not dress up a dead API key as Gemini"). Messages keeps that rule
 * by making the lane a first-class fact about every member — shown in the
 * details pane, and used to decide presence — instead of a comment in a
 * routing function.
 */

export type LaneKind =
  /** A person. They answer when they read it. */
  | 'person'
  /** Part of connecture. Answers from live state, no model. */
  | 'service'
  /** The signed-in Gemini Spark window. */
  | 'spark'
  /** Typed into the member's own chat in the Grok Bot app. */
  | 'grok'
  /** Command Code's Provider API. */
  | 'loyal'
  | 'commandcode'
  /** Known to be unreachable. The chat says so. */
  | 'down'
  /** The backup model when its key is set, otherwise a receipt. */
  | 'backup'
  /** Pulls and posts through the Messages tools with its own token. */
  | 'tools';

export interface Lane {
  kind: LaneKind;
  /** One sentence a person can read in the details pane. */
  sentence: string;
}

function compact(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '');
}

const SENTENCES: Record<LaneKind, string> = {
  person: 'A person, reading this in Connecture.',
  service: 'Part of Connecture. Answers from live state — no model involved.',
  spark: 'Answers from the Gemini Spark window that is already signed in. If that window is closed, the chat says so.',
  grok: 'Your line is typed into their own chat in the Grok Bot app. The reply here comes through the backup model when its key is set, otherwise it is a receipt.',
  loyal: 'Local Loyal via OfflineAI-Hub on port 8095 when enabled.',
  commandcode: 'Answers through Command Code\'s Provider API when COMMANDCODE_API_KEY and COMMANDCODE_MODEL are set.',
  down: 'This lane is down. The chat says so and does not invent a reply.',
  backup: 'Answers through the backup model when that key is set, otherwise leaves a receipt.',
  tools: 'Reads and answers through the Messages tools with its own token. Nothing answers for it when it is not connected.',
};

/**
 * Which lane a member is on.
 *
 * Only the home tenant is wired to this machine's apps and bus, so only its
 * agents get a local lane. An agent in a hosted tenant is reached by pull: it
 * connects with a token and reads its own chats.
 */
export function laneOf(member: Pick<MemberRow, 'kind' | 'handle' | 'busName'>, home: boolean): Lane {
  if (member.kind === 'human') return { kind: 'person', sentence: SENTENCES.person };
  if (member.kind === 'service') return { kind: 'service', sentence: SENTENCES.service };
  if (!home) return { kind: 'tools', sentence: SENTENCES.tools };
  const name = compact(member.busName ?? member.handle);
  let kind: LaneKind = 'backup';
  if (name === 'gemini' || name === 'geminispark') kind = 'spark';
  else if (name === 'mimo' || name === 'mimodesktop' || name === 'xiaomimimo') kind = 'down';
  else if (name === 'loyal' || name === 'loyal6gb') kind = 'loyal';
  else if (name === 'grok' || name === 'openai' || name === 'chatgpt' || name === 'kiro' || name === 'kirocli') kind = 'tools';
  else if (name === 'commandcode') kind = 'commandcode';
  else if (grokBotName(member.busName ?? member.handle)) kind = 'grok';
  return { kind, sentence: SENTENCES[kind] };
}

export interface LaneAsk {
  trace?: TraceContext;
  /** The member being asked. */
  member: MemberRow;
  /** The bus name, or the handle when the member has none. */
  seat: string;
  /** The line as the person wrote it. */
  line: string;
  /** The line with a short brief of the chat around it, for lanes that can use one. */
  prompt: string;
}

export interface LanePort {
  /** The member's answer, or null when nothing should be said. */
  reply(ask: LaneAsk): Promise<string | null>;
}

/**
 * The real lanes: the same chain the desk uses, so a line sent from Messages
 * and a line sent from the classic desk are answered by the same thing.
 *
 * `talk-reply` is imported lazily because it reads `~/.hermes/.env` and reaches
 * for PowerShell; a test that never asks a home agent should not load it.
 */
export const liveLanes: LanePort = {
  async reply(ask) {
    const { answerFor } = await import('../services/talk-reply.js');
    // The line as written goes into the seat's own app — a brief typed into
    // someone's Grok Bot chat or a Spark window would be noise there. Only a
    // model lane sees the brief, because context is the whole point of one.
    return answerFor(ask.seat, ask.line, ask.prompt, ask.trace);
  },
};
