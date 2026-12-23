import { createHash, randomUUID } from 'node:crypto';
import type { Finish } from '../messages/journal.js';

const ENDPOINT = 'https://api.commandcode.ai/provider/v1/chat/completions';
const SESSION_HEADER = 'CommandCode-Session-Id';
const PRINTABLE_ASCII = /^[\x20-\x7E]{1,256}$/;

/**
 * Command Code requires one stable printable-ASCII session ID per conversation,
 * at most 256 characters. A conversation ID that already fits is reused as-is;
 * anything else is hashed, and a missing ID gets a fresh UUID so the request
 * still carries a valid header.
 */
export function commandCodeSessionId(conversationId?: string | null): string {
  const raw = typeof conversationId === 'string' ? conversationId.trim() : '';
  if (raw === '') return randomUUID();
  if (PRINTABLE_ASCII.test(raw)) return raw;
  return createHash('sha256').update(raw).digest('hex');
}

async function providerErrorCode(response: Response): Promise<string | undefined> {
  try {
    const body = (await response.json()) as { error?: { code?: unknown } };
    return typeof body.error?.code === 'string' ? body.error.code : undefined;
  } catch {
    return undefined;
  }
}

export async function commandCodeSay(
  prompt: string,
  config: { key: string; model: string; fetch: typeof fetch; finish?: Finish; sessionId?: string },
): Promise<string> {
  if (!config.key || !config.model) config.finish?.('unavailable');
  if (!config.key) return 'Command Code: set COMMANDCODE_API_KEY before sending a prompt.';
  if (!config.model) return 'Command Code: set COMMANDCODE_MODEL to a model available to your account.';

  try {
    const response = await config.fetch(ENDPOINT, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${config.key}`,
        'content-type': 'application/json',
        [SESSION_HEADER]: commandCodeSessionId(config.sessionId),
      },
      body: JSON.stringify({
        model: config.model,
        messages: [{ role: 'user', content: prompt }],
        stream: false,
      }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) {
      config.finish?.(`http-${response.status}`);
      if (response.status === 401) return 'Command Code: API key rejected. Check COMMANDCODE_API_KEY.';
      if (response.status === 402 || response.status === 403) {
        return 'Command Code: request denied. Check Provider API access, model access, and available credits.';
      }
      if (response.status === 400 && (await providerErrorCode(response)) === 'session_id_required') {
        return 'Command Code: the Provider API requires a session ID on this request.';
      }
      return `Command Code: request failed (HTTP ${response.status}).`;
    }
    const body = (await response.json()) as { choices?: { message?: { content?: unknown } }[]; usage?: { total_tokens?: number } };
    const reply = body.choices?.[0]?.message?.content;
    if (typeof reply === 'string' && reply.trim()) config.finish?.('received', reply, body.usage?.total_tokens);
    else config.finish?.('empty', undefined, body.usage?.total_tokens);
    return typeof reply === 'string' && reply.trim()
      ? reply.trim()
      : 'Command Code: request returned no text reply.';
  } catch {
    config.finish?.('failed');
    return 'Command Code: request timed out or the Provider API could not be reached.';
  }
}
