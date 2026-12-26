import { grokBotName, grokDesktopAvailable, reportWindow } from './grok-file.js';
import { delivery } from './delivery.js';
import { isCanned } from './bus-collect.js';
import { localChat } from './oracle.js';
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

export function matchingReply(rows: BusMessage[], agent: string, id: number, thread: string, report = false) {
  return rows.find(
    (r) =>
      seatKey(r.from ?? '') === agent &&
      r.to === 'desk' &&
      (r.replyTo === id || (report && r.replyTo == null && r.thread === thread)) &&
      (!r.thread || r.thread === thread) &&
      typeof r.text === 'string' &&
      r.text.trim() &&
      (!report ||
        (!isCanned(r.text) &&
          !/automated receipt|no work result is verified|^\s*(?:ready|ok|ack|received)[.!\s]*$/i.test(
            r.text,
          ))),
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
    tokens:
      anthropic && u?.input_tokens !== undefined && u.output_tokens !== undefined
        ? u.input_tokens + u.output_tokens
        : u?.total_tokens,
    cost: u?.cost,
  };
}

export const missionWorker: Worker = async (agent, prompt, probe, planSeats, history, report) => {
  const thread = randomUUID();
  const nonce = thread.slice(0, 8);
  if (probe) prompt = 'Respond with only this code: ' + nonce;
  let result: Result;
  if (agent.startsWith('local:')) result = await localChat(agent.slice(6), prompt, planSeats, history);
  else if (agent.startsWith('api:')) result = await provider(agent, prompt);
  else {
    const button = report && grokBotName(agent);
    const sub = button ? delivery.get(agent) : null;
    if (
      report &&
      button &&
      (!sub?.command || sub.command.includes('inbox-reply.py')) &&
      !sub?.webhook &&
      grokDesktopAvailable()
    ) {
      const tagged =
        prompt +
        '\nStart your reply with BEGIN-' +
        thread +
        ' on its own line and finish with END-' +
        thread +
        ' on its own line.';
      let sent = false;
      try {
        const filed = await reportWindow(button, thread, tagged, report.valid);
        requireInput(filed === 'FILED', 'Desktop send unconfirmed');
        sent = true;
        report.status(button + ' · sent in Grok Bot');
        const until = Date.now() + 90000;
        do {
          await new Promise<void>((resolve) => setTimeout(resolve, 5000));
          requireInput(report.valid(), 'Stopped');
          const text = await reportWindow(button, thread, '', report.valid);
          if (text) return { text };
        } while (Date.now() < until);
        throw new InputError('No tagged Grok Bot response');
      } catch (error) {
        if (error instanceof InputError) throw error;
        const code = error instanceof Error ? error.message : '';
        if (sent || !/^GROK_(NO_WINDOW|NO_BOT|NO_PROMPT|DRAFT|UNCONFIRMED_CHAT|UNAVAILABLE)$/.test(code))
          throw new InputError('Grok Bot delivery or readback unconfirmed');
        report.status(button + ' · ' + code + ' · using bus');
      }
    }
    if (report) requireInput(report.valid(), 'Stopped');
    // A fresh API session has no memory of a seat’s work. Ask its listener directly.
    const command = !report && agent === 'commandcode';
    const key = process.env.COMMANDCODE_API_KEY,
      model = process.env.COMMANDCODE_MODEL;
    if (command) requireInput(key && model, 'Set COMMANDCODE_API_KEY and COMMANDCODE_MODEL on the server');
    requireInput(prompt.length <= 4000, 'Shorten the goal or shared notes to fit the bus');
    const textToSend = report
      ? prompt + '\nReply to desk on this thread with the original message id as replyTo.'
      : prompt;
    const { id } = await busSend({ from: 'desk', to: agent, text: textToSend, thread, topic: 'talk' });
    requireInput(typeof id === 'number', 'Bus did not acknowledge the prompt');
    if (report) report.status(agent + ' · bus accepted #' + id);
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
      if (report) requireInput(report.valid(), 'Stopped');
      const reply = matchingReply(await readWindow(), agent, id, thread, !!report);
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
