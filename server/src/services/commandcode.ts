import type { Finish } from '../messages/journal.js';

const ENDPOINT = 'https://api.commandcode.ai/provider/v1/chat/completions';

export async function commandCodeSay(
  prompt: string,
  config: { key: string; model: string; fetch: typeof fetch; finish?: Finish },
): Promise<string> {
  if (!config.key || !config.model) config.finish?.('unavailable');
  if (!config.key) return 'Command Code: set COMMANDCODE_API_KEY before sending a prompt.';
  if (!config.model) return 'Command Code: set COMMANDCODE_MODEL to a model available to your account.';

  try {
    const response = await config.fetch(ENDPOINT, {
      method: 'POST',
      headers: { authorization: `Bearer ${config.key}`, 'content-type': 'application/json' },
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
