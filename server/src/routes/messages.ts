import { Router, type Request, type Response } from 'express';
import type { HubEvent, Audience } from '../messages/hub.js';
import type { Messages } from '../messages/service.js';
import { StoreError } from '../messages/store.js';
import { TAPBACKS, type ClaimAction, type MemberRow, type ShareKind, type StreamEvent, type Tapback } from '../messages/types.js';

/**
 * Messages over HTTP.
 *
 * Local only, by the same rule as `/api/mesh` and `/api/inbox`: the gate
 * publishes none of it. That is what makes the next sentence acceptable — the
 * caller says which tenant it is acting for with `?tenant=`, and is believed.
 * On this machine there is one operator and every tenant is theirs; the switch
 * is a view, not a login. An agent that reaches Messages from outside does so
 * through the MCP chat tools, where its identity comes from its token and
 * cannot be chosen.
 *
 * The tenant is always read from the query string, never the body: in
 * `POST …/grants { tenant }` the body's tenant is the guest being let in.
 */

const PING_MS = 15_000;

type Handler = (req: Request, res: Response) => unknown | Promise<unknown>;

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function optionalText(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function strings(value: unknown): string[] | undefined {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : undefined;
}

function flag(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

function param(req: Request, name: string): string {
  const value = (req.params as Record<string, unknown>)[name];
  return typeof value === 'string' ? value : '';
}

export function createMessagesRouter(messages: Messages): Router {
  const router = Router();

  /** Wrap a handler so a `StoreError` becomes its status and everything else a 400 with one error shape. */
  const route =
    (handler: Handler): Handler =>
    async (req, res) => {
      try {
        await handler(req, res);
      } catch (err) {
        const status = err instanceof StoreError ? err.status : 400;
        if (!res.headersSent) res.status(status).json({ error: err instanceof Error ? err.message : String(err) });
      }
    };

  const viewer = (req: Request): MemberRow => messages.viewer(optionalText(req.query.tenant));
  const body = (req: Request): Record<string, unknown> =>
    req.body !== null && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};

  // ---------------------------------------------------------------- tenants

  router.get(
    '/tenants',
    route((_req, res) => {
      res.json({ tenants: messages.tenants(), home: messages.home().id });
    }),
  );

  router.post(
    '/tenants',
    route((req, res) => {
      const input = body(req);
      const tenant = messages.createTenant({
        name: text(input.name),
        slug: optionalText(input.slug),
        color: optionalText(input.color),
        ownerName: optionalText(input.ownerName),
      });
      res.status(201).json({ tenant });
    }),
  );

  // ---------------------------------------------------------------- members

  router.get(
    '/members',
    route((req, res) => {
      const all = req.query.all === '1' || req.query.all === 'true';
      res.json({ members: messages.members(viewer(req).tenantId, all) });
    }),
  );

  router.post(
    '/members',
    route((req, res) => {
      const input = body(req);
      const member = messages.addMember(viewer(req), {
        handle: text(input.handle),
        name: text(input.name),
        role: optionalText(input.role),
        capabilities: strings(input.capabilities),
      });
      res.status(201).json({ member });
    }),
  );

  router.patch(
    '/members/:id',
    route((req, res) => {
      const input = body(req);
      const member = messages.updateMember(viewer(req), param(req, 'id'), {
        name: optionalText(input.name),
        role: optionalText(input.role),
        capabilities: strings(input.capabilities),
      });
      res.json({ member });
    }),
  );

  // ---------------------------------------------------------- conversations

  router.post('/channels', route((req, res) => {
    const input = body(req);
    const conversation = messages.createChannel(viewer(req), text(input.name), strings(input.members));
    res.status(201).json({ conversation });
  }));

  router.get('/inbox', route((req, res) => {
    const reason = optionalText(req.query.reason);
    if (reason !== undefined && reason !== 'reply' && reason !== 'mention' && reason !== 'direct') {
      throw new StoreError('Choose mention, reply or direct.');
    }
    res.json(messages.inbox(viewer(req), {
      newest: true, reason, before: Number(req.query.before) || undefined, limit: Number(req.query.limit),
    }));
  }));

  router.post('/messages/:id/ack', route((req, res) => {
    messages.acknowledge(viewer(req), param(req, 'id'));
    res.json({ ok: true });
  }));

  router.get('/messages/:id/thread', route((req, res) => {
    res.json(messages.thread(viewer(req), param(req, 'id'), Number(req.query.since), Number(req.query.limit)));
  }));

  router.get('/claims', route((req, res) => {
    res.json({ claims: messages.activeClaims(viewer(req)) });
  }));

  router.post('/messages/:id/claim', route((req, res) => {
    const message = messages.claim(viewer(req), param(req, 'id'), text(body(req).action) as ClaimAction);
    res.json({ message });
  }));

  router.get(
    '/conversations',
    route((req, res) => {
      res.json({ conversations: messages.list(viewer(req)) });
    }),
  );

  router.post(
    '/conversations',
    route((req, res) => {
      const input = body(req);
      const conversation = messages.start(viewer(req), {
        members: strings(input.members) ?? [],
        title: optionalText(input.title),
      });
      res.status(201).json({ conversation });
    }),
  );

  router.get(
    '/conversations/:id',
    route((req, res) => {
      res.json({ conversation: messages.detail(viewer(req), param(req, 'id')) });
    }),
  );

  router.patch(
    '/conversations/:id',
    route((req, res) => {
      const input = body(req);
      const actor = viewer(req);
      messages.patch(actor, param(req, 'id'), {
        title: optionalText(input.title),
        pinned: flag(input.pinned),
        muted: flag(input.muted),
        autopitch: flag(input.autopitch),
      });
      res.json({ conversation: messages.detail(actor, param(req, 'id')) });
    }),
  );

  router.get(
    '/conversations/:id/messages',
    route((req, res) => {
      const before = req.query.before !== undefined ? Number(req.query.before) : undefined;
      const limit = req.query.limit !== undefined ? Number(req.query.limit) : undefined;
      res.json(
        messages.history(viewer(req), param(req, 'id'), {
          before: Number.isFinite(before) ? before : undefined,
          limit: Number.isFinite(limit) ? limit : undefined,
        }),
      );
    }),
  );

  router.post(
    '/conversations/:id/messages',
    route(async (req, res) => {
      const input = body(req);
      if (input.clientId !== undefined && typeof input.clientId !== 'string') throw new StoreError('clientId must be a string');
      const sent = await messages.send(viewer(req), param(req, 'id'), {
        text: text(input.text),
        replyTo: optionalText(input.replyTo) ?? null,
        clientId: optionalText(input.clientId),
      });
      // 202 is the honest code for a line the wire is holding: accepted, not yet delivered.
      res.status(sent.queued ? 202 : 201).json({ message: sent.message });
    }),
  );

  router.post(
    '/conversations/:id/read',
    route((req, res) => {
      const raw = body(req).seq;
      const seq = typeof raw === 'number' && Number.isFinite(raw) ? raw : undefined;
      res.json({ ok: true, seq: messages.read(viewer(req), param(req, 'id'), seq) });
    }),
  );

  router.post(
    '/conversations/:id/typing',
    route((req, res) => {
      messages.typing(viewer(req), param(req, 'id'), body(req).typing === true);
      res.json({ ok: true });
    }),
  );

  router.post(
    '/conversations/:id/participants',
    route((req, res) => {
      res.json({ conversation: messages.addParticipant(viewer(req), param(req, 'id'), text(body(req).member)) });
    }),
  );

  router.delete(
    '/conversations/:id/participants/:member',
    route((req, res) => {
      res.json({ conversation: messages.removeParticipant(viewer(req), param(req, 'id'), param(req, 'member')) });
    }),
  );

  router.post(
    '/conversations/:id/pitch',
    route(async (req, res) => {
      const input = body(req);
      const message = await messages.pitch(viewer(req), param(req, 'id'), {
        member: text(input.member),
        messageId: optionalText(input.messageId) ?? null,
      });
      res.json({ ok: true, message });
    }),
  );

  router.post(
    '/conversations/:id/shares',
    route((req, res) => {
      const input = body(req);
      const hours = input.expiresInHours;
      const shared = messages.share(viewer(req), param(req, 'id'), {
        kind: text(input.kind) as ShareKind,
        title: optionalText(input.title),
        body: optionalText(input.body) ?? null,
        url: optionalText(input.url) ?? null,
        source: optionalText(input.source) ?? null,
        expiresInHours: typeof hours === 'number' ? hours : null,
      });
      res.status(201).json(shared);
    }),
  );

  router.delete(
    '/shares/:id',
    route((req, res) => {
      res.json({ share: messages.withdraw(viewer(req), param(req, 'id')) });
    }),
  );

  router.post(
    '/conversations/:id/grants',
    route((req, res) => {
      res.json({ conversation: messages.grant(viewer(req), param(req, 'id'), text(body(req).tenant)) });
    }),
  );

  router.delete(
    '/conversations/:id/grants/:tenant',
    route((req, res) => {
      res.json({ conversation: messages.revoke(viewer(req), param(req, 'id'), param(req, 'tenant')) });
    }),
  );

  router.post(
    '/messages/:id/reactions',
    route((req, res) => {
      const kind = text(body(req).kind) as Tapback;
      if (!TAPBACKS.includes(kind)) throw new StoreError(`kind must be one of ${TAPBACKS.join(', ')}`);
      res.json({ message: messages.react(viewer(req), param(req, 'id'), kind) });
    }),
  );

  // ------------------------------------------------------------------ reads

  router.get(
    '/pulse',
    route((req, res) => {
      res.json({ pulse: messages.pulse(viewer(req)) });
    }),
  );

  router.get(
    '/search',
    route((req, res) => {
      res.json({ results: messages.search(viewer(req), text(req.query.q)) });
    }),
  );

  router.get(
    '/vault',
    route((req, res) => {
      res.json(messages.vaultSearch(viewer(req), text(req.query.q)));
    }),
  );

  // ----------------------------------------------------------------- stream

  /**
   * Server-sent events for one tenant.
   *
   * The hub carries every change; this is where a change becomes something one
   * viewer may be sent. The audience check is the isolation rule applied to the
   * live path — the store enforces it for reads, and without the same check
   * here a tenant would be told, as it happened, about chats it could never
   * have fetched.
   */
  router.get(
    '/stream',
    route((req, res) => {
      const me = viewer(req);
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      // Proxies that buffer would hold events until the buffer fills, which for a chat is forever.
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders?.();

      const write = (event: StreamEvent | { type: 'ping'; t: number }): void => {
        res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      };
      write({ type: 'hello', tenantId: me.tenantId, viewer: me.id, at: new Date().toISOString() });

      const onEvent = (audience: Audience, event: HubEvent): void => {
        if (!audience.tenants.includes(me.tenantId)) return;
        if (event.type === 'conversation-changed') {
          const conversation = messages.summaryFor(me, event.conversationId);
          if (conversation) write({ type: 'conversation', conversation });
          return;
        }
        write(event);
      };
      messages.hub.on('event', onEvent);
      const unwatch = messages.hub.watch(me.tenantId);
      const pulse = setInterval(() => write({ type: 'ping', t: Date.now() }), PING_MS);
      pulse.unref?.();

      req.on('close', () => {
        clearInterval(pulse);
        messages.hub.off('event', onEvent);
        unwatch();
      });
    }),
  );

  return router;
}
