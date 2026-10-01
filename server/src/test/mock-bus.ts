import { createServer } from 'node:http';

/**
 * A real bus, in miniature.
 *
 * Route tests need something for `aibus.ts` to talk to. Stubbing global `fetch`
 * would also stub the requests the test harness makes to the routers, and it
 * would skip the parts worth testing — the auth header, the JSON shape, the
 * request the client actually builds. So this is a genuine HTTP listener on an
 * ephemeral port with the bus's four endpoints.
 */

export interface WireMessage {
  id?: number;
  [k: string]: unknown;
}

export interface MockBus {
  url: string;
  key: string;
  /** Frames the bus holds right now, oldest first, as it would report them. */
  frames: WireMessage[];
  /** Everything posted to it, so a test can prove a write landed. */
  posted: WireMessage[];
  /** Names registered through the API, in order. */
  registers: string[];
  /** The `authorization` header of each request, for the auth assertion. */
  authHeaders: (string | undefined)[];
  requests: string[];
  push(message: WireMessage): number;
  setFrames(messages: WireMessage[]): void;
  close(): Promise<void>;
}

const nowSeconds = () => Date.now() / 1000;

export async function startMockBus(
  opts: { agents?: { agent: string; role?: string; model?: string; ts?: number }[] } = {},
): Promise<MockBus> {
  const agents = opts.agents ?? [{ agent: 'Muse', role: 'agent', ts: nowSeconds() - 60 }];
  const frames: WireMessage[] = [];
  const posted: WireMessage[] = [];
  const registers: string[] = [];
  const authHeaders: (string | undefined)[] = [];
  const requests: string[] = [];
  let nextId = 1;
  let origin = '';

  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      requests.push(`${req.method} ${url.pathname}`);
      authHeaders.push(req.headers.authorization as string | undefined);

      const reply = (code: number, body: unknown) => {
        res.writeHead(code, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      const parse = (): Record<string, unknown> => {
        try {
          return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as Record<string, unknown>;
        } catch {
          return {};
        }
      };

      const lastId = () => Math.max(0, ...frames.map((f) => Number(f.id)).filter(Number.isFinite));
      if (url.pathname === '/health') {
        reply(200, {
          ok: true,
          bus: 'hermes-aibus',
          port: Number(url.port || 0),
          lastId: lastId(),
          features: ['since', 'wait', 'stream', 'mid', 'replyTo', 'thread'],
        });
        return;
      }
      if (url.pathname === '/v1/info') {
        reply(200, { bus: 'hermes-aibus', endpoint: origin, agents, lastId: lastId() });
        return;
      }
      if (url.pathname === '/v1/messages') {
        if (req.method === 'GET') {
          const since = url.searchParams.get('since');
          if (since !== null) {
            // Cursor read, the shape the real bus answers with: only newer
            // frames, and `since` echoed back so the client knows it was honoured.
            const from = Number(since);
            const limit = Math.max(1, Math.min(Number(url.searchParams.get('limit') ?? 100), 500));
            reply(200, {
              messages: frames.filter((f) => Number(f.id) > from).slice(0, limit),
              since: from,
              lastId: lastId(),
            });
            return;
          }
          const limit = Number(url.searchParams.get('limit') ?? 50);
          reply(200, { messages: Number.isFinite(limit) && limit > 0 ? frames.slice(-limit) : frames });
          return;
        }
        const message: WireMessage = { ...parse(), id: nextId, ts: nowSeconds() };
        nextId += 1;
        frames.push(message);
        posted.push(message);
        reply(200, { ok: true, id: message.id, echo: message });
        return;
      }
      if (url.pathname === '/v1/register') {
        const input = parse();
        const name = String(input.name ?? 'unknown');
        registers.push(name);
        agents.push({ agent: name, role: 'agent', ts: nowSeconds() });
        reply(200, { ok: true, agent: name, endpoint: origin });
        return;
      }

      reply(404, { error: `no such endpoint: ${req.method} ${url.pathname}` });
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (address === null || typeof address === 'string') {
    server.close();
    throw new Error('the mock bus could not learn which port it was given');
  }
  origin = `http://127.0.0.1:${address.port}`;

  /**
   * Keep the id counter above whatever the window already holds.
   *
   * A real bus never re-issues an id, so a frame pushed after a test hands it a
   * pre-existing window must still be newer than everything in it — otherwise
   * the id reads as old and a subscriber's cursor, quite correctly, skips it.
   */
  const bumpNextId = () => {
    for (const frame of frames) {
      const id = Number(frame.id);
      if (Number.isFinite(id) && id >= nextId) nextId = Math.trunc(id) + 1;
    }
  };

  return {
    url: origin,
    key: `aibus_${'k'.repeat(40)}`,
    frames,
    posted,
    registers,
    authHeaders,
    requests,
    push(message) {
      bumpNextId();
      const id = nextId;
      nextId += 1;
      frames.push({ ...message, id, ts: nowSeconds() });
      return id;
    },
    setFrames(messages) {
      frames.length = 0;
      frames.push(...messages);
      bumpNextId();
    },
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
