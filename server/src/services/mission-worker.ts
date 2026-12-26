import {localChat} from './oracle.js';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { busRead, type BusMessage, type BusPost } from './aibus.js';
import { seatKey } from './seats.js';
import { commandCodeSay } from './commandcode.js';
import { INFERENCE_BY_ID, resolveConfig, authHeaders } from './inference-providers.js';
import { InputError, requireInput, type Result, type Worker } from './missions.js';

import { busLink } from './bus-link.js';

// Never replay a timed-out job when a disconnected bus comes back.
const busSend = (post: BusPost) => busLink.send(post, { queueOnFailure: false });
let windowRead: Promise<BusMessage[]> | undefined;
function readWindow() {
  if (!windowRead)
    windowRead = busRead(200).finally(() => {
      windowRead = undefined;
    });
  return windowRead;
}

export function matchingReply(rows: BusMessage[], agent: string, id: number, thread: string) {
  return rows.find(
    (r) =>
      seatKey(r.from ?? '') === agent &&
      r.to === 'desk' &&
      r.replyTo === id &&
      (!r.thread || r.thread === thread) &&
      typeof r.text === 'string' &&
      r.text.trim(),
  );
}

async function provider(agent: string, prompt: string): Promise<Result> {
  const p = INFERENCE_BY_ID.get(agent.slice(4));
  requireInput(p, 'Unknown provider');
  const { key, model, base } = resolveConfig(p);
  requireInput(key && model, 'Configure a key and model in Connectors');
  const anthropic = p.auth === 'x-api-key';
  const response = await fetch(base + (anthropic ? '/messages' : '/chat/completions'), {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(45000),
    headers: { ...authHeaders(p, key), 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      messages: [{ role: 'user', content: prompt }],
      ...(p.id === 'openai' ? { max_completion_tokens: 1024 } : { max_tokens: 1024 }),
    }),
  });
  requireInput(response.ok, 'Provider HTTP ' + response.status);
  const body = (await response.json()) as {
    content?: { type: string; text?: string }[];
    choices?: { message?: { content?: string } }[];
    usage?: { total_tokens?: number; input_tokens?: number; output_tokens?: number; cost?: number };
  };
  const text = anthropic
    ? body.content?.find((x: { type: string }) => x.type === 'text')?.text
    : body.choices?.[0]?.message?.content;
  requireInput(typeof text === 'string', 'No provider text');
  const u = body.usage;
  return {
    text,
    tokens: anthropic && u?.input_tokens!==undefined && u.output_tokens!==undefined ? u.input_tokens + u.output_tokens : u?.total_tokens,
    cost: u?.cost,
  };
}

export const missionWorker: Worker = async (agent, prompt, probe, planSeats, history) => {
  const thread = randomUUID();
  const nonce = thread.slice(0, 8);
  if (probe) prompt = 'Respond with only this code: ' + nonce;
  let result: Result;
  if(agent.startsWith('local:')) result=await localChat(agent.slice(6),prompt,planSeats,history);
  else if (agent.startsWith('api:')) result = await provider(agent, prompt);
  else {
    const command = agent === 'commandcode';
    const key = process.env.COMMANDCODE_API_KEY,
      model = process.env.COMMANDCODE_MODEL;
    if (command) requireInput(key && model, 'Set COMMANDCODE_API_KEY and COMMANDCODE_MODEL on the server');
    requireInput(prompt.length <= 4000, 'Shorten the goal or shared notes to fit the bus');
    const { id } = await busSend({ from: 'desk', to: agent, text: prompt, thread, topic: 'talk' });
    requireInput(typeof id === 'number', 'Bus did not acknowledge the prompt');
    let tokens: number | undefined;
    let expected: string | undefined;
    if (command) {
      let received = false;
      expected = await commandCodeSay(prompt, {
        key: key!,
        model: model!,
        fetch,
        sessionId: thread,
        finish: (status, _, count) => {
          received = status === 'received';
          if (typeof count === 'number') tokens = count;
        },
      });
      if (!received) throw new InputError(expected);
      expected = expected.slice(0, 4000);
      await busSend({ from: agent, to: 'desk', thread, topic: 'talk', replyTo: id, text: expected });
    }
    const deadline = Date.now() + 45000;
    let text = '';
    do {
      const reply = matchingReply(await readWindow(), agent, id, thread);
      if (reply?.text && (!command || reply.text === expected)) {
        text = reply.text;
        break;
      }
      await delay(1500);
    } while (Date.now() < deadline);
    requireInput(text, 'No correlated desk reply within 45s');
    result = { text, tokens };
  }
  requireInput(!probe || result.text.trim() === nonce, 'Reply did not match the challenge');
  return result;
};
