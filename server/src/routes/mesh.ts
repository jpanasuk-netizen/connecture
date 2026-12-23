import { Router } from 'express';
import { messages } from '../messages/runtime.js';
import { busLink } from '../services/bus-link.js';
import { collectWeek, lastCollect } from '../services/bus-collect.js';
import { bootstrapSeats, listen, meshStatus } from '../services/bus-mesh.js';
import { parseDm } from '../services/bus-write.js';
import { shouldAnswer, speakBack } from '../services/talk-reply.js';

/**
 * Local mesh API — seats talking to seats.
 *
 * Deliberately not published through the tunnel. The public surface stays the
 * bus log; this is addressed mail plus the fallback send path, same rule as
 * `/api/inbox`.
 */
export const meshRouter: Router = Router();

function fail(
  res: { status(c: number): { json(b: unknown): void } },
  code: number,
  message: string,
): void {
  res.status(code).json({ error: message });
}

meshRouter.get('/', (_req, res) => {
  res.json({
    api: 'connecture mesh',
    ...meshStatus(),
    endpoints: [
      'GET /',
      'GET /seats',
      'GET /listen',
      'GET /stream',
      'POST /dm',
      'POST /collect',
      'GET /collect',
      'POST /bootstrap',
      'POST /replay',
    ],
  });
});

meshRouter.get('/seats', (_req, res) => {
  res.json({ seats: meshStatus().seats, link: meshStatus().link });
});

meshRouter.post('/bootstrap', (_req, res) => {
  res.json({ ok: true, ...bootstrapSeats(), ...meshStatus() });
});

meshRouter.post('/replay', async (_req, res) => {
  res.json(await busLink.probe());
});

meshRouter.get('/listen', (req, res) => {
  const seat = typeof req.query.seat === 'string' ? req.query.seat : '';
  if (seat.trim() === '') {
    fail(res, 400, 'seat is required');
    return;
  }
  const limit = req.query.limit !== undefined ? Number(req.query.limit) : undefined;
  const since = req.query.since !== undefined ? Number(req.query.since) : undefined;
  try {
    res.json(listen(seat, { limit, since }));
  } catch (err) {
    fail(res, 400, err instanceof Error ? err.message : String(err));
  }
});

/**
 * Server-sent events for one seat.
 *
 * The bus has no push. This is the hub's push: every new frame filed for the
 * seat is written as an event, and a heartbeat keeps the socket honest.
 */
meshRouter.get('/stream', (req, res) => {
  const seat = typeof req.query.seat === 'string' ? req.query.seat : '';
  if (seat.trim() === '') {
    fail(res, 400, 'seat is required');
    return;
  }
  let cursor = Number.isFinite(Number(req.query.since)) ? Number(req.query.since) : 0;
  listen(seat);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const write = () => {
    const view = listen(seat, { since: cursor });
    for (const message of view.messages) {
      res.write(`event: frame\ndata: ${JSON.stringify(message)}\n\n`);
      if (message.busId > cursor) cursor = message.busId;
    }
  };
  write();
  const pulse = setInterval(() => {
    res.write(`event: ping\ndata: ${JSON.stringify({ t: Date.now(), cursor })}\n\n`);
    write();
  }, 2000);
  pulse.unref?.();

  const onFrame = () => write();
  busLink.on('frame', onFrame);
  req.on('close', () => {
    clearInterval(pulse);
    busLink.off('frame', onFrame);
  });
});

meshRouter.get('/collect', (_req, res) => {
  const last = lastCollect();
  if (!last) {
    res.status(404).json({ error: 'no collect has run yet' });
    return;
  }
  res.json(last);
});

/**
 * Harvest the week, then ask once.
 *
 * This is the weekly roundup path: facts from the archive and Stayple first,
 * one collect frame on the wire, a short wait, then a markdown card. It does
 * not DM every seat — that is how the last roundup got silence.
 */
meshRouter.post('/collect', async (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  try {
    const result = await collectWeek({
      from: typeof body.from === 'string' ? body.from : undefined,
      since: typeof body.since === 'string' ? body.since : undefined,
      until: typeof body.until === 'string' ? body.until : undefined,
      ask: body.ask !== false,
      waitMs: body.waitMs !== undefined ? Number(body.waitMs) : undefined,
    });
    res.json({ ok: true, ...result });
  } catch (err) {
    fail(res, 400, err instanceof Error ? err.message : String(err));
  }
});

meshRouter.post('/dm', async (req, res) => {
  const parsed = parseDm((req.body ?? {}) as Record<string, unknown>);
  if (!parsed.ok) {
    fail(res, 400, parsed.error);
    return;
  }
  const result = await busLink.send(parsed.value);
  if (shouldAnswer(parsed.value.from, parsed.value.to, parsed.value.topic) && parsed.value.to) {
    const seat = parsed.value.to;
    const said = parsed.value.text;
    const replyTo = result.id ?? undefined;
    const store = messages().store;
    void speakBack(seat, said, replyTo, {
      journal: store.journal,
      messageId: store.messageByMid(result.mid)?.id,
      conversationId: parsed.value.thread ?? `desk-${seat.trim().toLowerCase()}`,
    }).catch((err) => {
      console.error(`[talk] ${seat}: ${err instanceof Error ? err.message : String(err)}`);
    });
  }
  res.status(result.queued ? 202 : 201).json({
    ok: true,
    kind: 'dm',
    delivered: result.delivered,
    queued: result.queued,
    id: result.id,
    mid: result.mid,
    message: result.message,
    link: busLink.status().state,
  });
});
