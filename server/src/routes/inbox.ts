import { Router } from 'express';
import { delivery, renderInboxText } from '../services/delivery.js';

/**
 * The delivery layer's HTTP surface.
 *
 * This is a *local* API: it is never published through the tunnel. The gate
 * serves only `/api/mcp` and `/bus`, so an inbox — which is addressed mail, not
 * a public feed — stays on the machine. That is deliberate: the public read API
 * shows the bus; this shows what was addressed to one agent.
 */
export const inboxRouter: Router = Router();

function fail(res: { status(c: number): { json(b: unknown): void } }, code: number, message: string) {
  res.status(code).json({ error: message });
}

/** What the loop is doing, plus who is subscribed and how much is waiting. */
inboxRouter.get('/', (_req, res) => {
  res.json({
    loop: delivery.status(),
    agents: delivery.pending(),
    subscriptions: delivery.list(),
  });
});

/**
 * Register an agent to receive what concerns it.
 *
 * `history: 'window'` opts into the bus's remaining back catalogue; the default
 * starts at the present, because an agent acts on what it reads and replaying
 * an old instruction is how a task gets done twice.
 */
inboxRouter.post('/subscribe', async (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const agent = typeof body.agent === 'string' ? body.agent : '';
  if (agent.trim() === '') {
    fail(res, 400, 'agent is required');
    return;
  }
  const webhook = typeof body.webhook === 'string' && body.webhook.trim() !== '' ? body.webhook.trim() : undefined;
  if (webhook !== undefined) {
    let parsed: URL;
    try {
      parsed = new URL(webhook);
    } catch {
      fail(res, 400, `webhook is not a URL: ${webhook}`);
      return;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      fail(res, 400, `webhook must be http or https, got ${parsed.protocol}`);
      return;
    }
  }
  const history = body.history === 'window' ? 'window' : 'none';
  try {
    const subscription = delivery.subscribe({
      agent,
      ...(Array.isArray(body.aliases) ? { aliases: body.aliases.map(String) } : {}),
      ...(webhook !== undefined ? { webhook } : {}),
      ...(typeof body.command === 'string' && body.command.trim() !== ''
        ? { command: body.command.trim() }
        : {}),
      ...(Array.isArray(body.topics) ? { topics: body.topics.map(String) } : {}),
      ...(body.broadcasts !== undefined ? { broadcasts: body.broadcasts !== false } : {}),
      history,
    });
    // Establish the starting point before answering, so anything posted after
    // this response is filed. Without it the first tick primed at the newest id
    // and dropped whatever arrived in between — up to a full tick interval.
    await delivery.primeFromBus(subscription.agent);
    res.json({ subscription, cursor: delivery.pending().find((a) => a.agent === subscription.agent)?.cursor ?? null });
  } catch (err) {
    fail(res, 400, err instanceof Error ? err.message : String(err));
  }
});

inboxRouter.delete('/subscribe/:agent', (req, res) => {
  const removed = delivery.unsubscribe(req.params.agent);
  if (!removed) {
    fail(res, 404, `not subscribed: ${req.params.agent}`);
    return;
  }
  res.json({ ok: true, agent: req.params.agent });
});

/**
 * Run one tick now.
 *
 * Exposed so the loop can be tested and driven by hand rather than only by a
 * timer — "did delivery work" should be answerable without waiting.
 */
inboxRouter.post('/tick', async (_req, res) => {
  res.json(await delivery.tick());
});

/** Retained messages for one agent, oldest first. */
inboxRouter.get('/:agent', (req, res) => {
  const agent = req.params.agent;
  if (delivery.get(agent) === null) {
    fail(res, 404, `not subscribed: ${agent}`);
    return;
  }
  const limit = req.query.limit !== undefined ? Number(req.query.limit) : undefined;
  const since = req.query.since !== undefined ? Number(req.query.since) : undefined;
  const messages = delivery.inbox(agent, { limit, since });
  if (req.query.format === 'text') {
    res.type('text/plain; charset=utf-8').send(renderInboxText(agent, messages));
    return;
  }
  res.json({ agent, count: messages.length, messages });
});

/**
 * Mark messages as taken.
 *
 * Removing them is the point: a queue that keeps what has been delivered is a
 * queue that grows forever. Callers that want to read without consuming should
 * read and simply not call this.
 */
inboxRouter.post('/:agent/ack', (req, res) => {
  const agent = req.params.agent;
  if (delivery.get(agent) === null) {
    fail(res, 404, `not subscribed: ${agent}`);
    return;
  }
  const body = (req.body ?? {}) as Record<string, unknown>;
  const raw = Number(body.upTo);
  const upTo = Number.isFinite(raw) ? raw : undefined;
  const removed = delivery.ack(agent, upTo);
  res.json({ ok: true, agent, removed, remaining: delivery.inbox(agent).length });
});
