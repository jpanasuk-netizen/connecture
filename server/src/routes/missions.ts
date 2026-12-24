import { Router } from 'express';
import type { Database } from '../messages/db.js';
import { Missions, InputError, requireInput } from '../services/missions.js';
import { missionWorker } from '../services/mission-worker.js';
import { SEATS, seatKey } from '../services/seats.js';
import { busAgents, busConfig, busRead } from '../services/aibus.js';
import { hiddenAgents } from '../services/bus-summary.js';
import { seatNames } from '../services/bus-mesh.js';
import { delivery } from '../services/delivery.js';
import { INFERENCE_PROVIDERS, resolveConfig } from '../services/inference-providers.js';

export function missionRouter(db: Database, origins: Set<string>) {
  const router = Router();
  const engine = new Missions(db, missionWorker);
  const state = engine.state;
  const roster = () => {
    const hidden = new Set(hiddenAgents().map(seatKey));
    const map = new Map(SEATS.map((s) => [s.seat, s.label]));
    for (const name of seatNames()) {
      const id = seatKey(name);
      if (
        !map.has(id) &&
        /^[a-z0-9][a-z0-9._-]{0,79}$/.test(id) &&
        !(id in Object.prototype) &&
        id !== 'desk'
      )
        map.set(id, name);
    }
    for (const id of hidden) map.delete(id);
    for (const p of INFERENCE_PROVIDERS) if (state.providers.includes(p.id)) map.set('api:' + p.id, p.name);
    return map;
  };
  let wire = new Map<string, number>(),
    checked = 0,
    online = false;
  async function refresh() {
    if (Date.now() - checked < 10000) return;
    checked = Date.now();
    try {
      const [info, frames] = await Promise.all([busAgents(), busRead(200)]);
      const next = new Map<string, number>();
      for (const { agent, ts } of [...info.agents, ...frames.map((f) => ({ agent: f.from, ts: f.ts }))]) {
        if (!agent || !ts) continue;
        const id = seatKey(agent);
        next.set(id, Math.max(next.get(id) ?? 0, ts < 1e12 ? ts * 1000 : ts));
      }
      wire = next;
      online = true;
    } catch {
      online = false;
    }
  }
  router.use((req, res, next) => {
    const origin = req.get('origin');
    if (
      (origin && !origins.has(origin)) ||
      !['localhost', '127.0.0.1', '[::1]'].includes(req.hostname) ||
      req.get('x-connecture-control') !== '1'
    )
      return res.sendStatus(403);
    res.set('Cache-Control', 'no-store');
    next();
  });
  router.get('/', async (_req, res) => {
    await refresh();
    const board = new Map<string, string>();
    const rows = db
      .prepare(
        `SELECT m.bus_name,m.handle,MAX(p.created_at) AS stamp FROM watercooler_posts p
      JOIN members m ON m.id=p.author JOIN tenants t ON t.id=p.tenant_id
      WHERE t.home=1 AND m.kind='agent' GROUP BY m.id ORDER BY stamp`,
      )
      .all() as { bus_name: string; handle: string; stamp: string }[];
    for (const row of rows) board.set(seatKey(row.bus_name || row.handle), row.stamp);
    const providers = INFERENCE_PROVIDERS.map((p) => {
      const config = resolveConfig(p);
      return {
        id: p.id,
        name: p.name,
        ready: !!(config.key && config.model),
        enabled: state.providers.includes(p.id),
      };
    });
    const agents = Array.from(roster(), ([id, name]) => {
      const direct = id.startsWith('api:');
      const ready = direct
        ? providers.some((p) => 'api:' + p.id === id && p.ready)
        : !!busConfig().key &&
          (id !== 'commandcode' || !!(process.env.COMMANDCODE_API_KEY && process.env.COMMANDCODE_MODEL));
      return {
        id,
        name,
        direct,
        ready,
        seen: wire.get(id),
        post: board.get(id),
        busy: engine.busy.has(id),
        ...state.stats[id],
      };
    });
    res.json({
      agents,
      providers,
      online,
      limit: state.limit,
      memory: state.memory,
      missions: state.missions.slice(0, 100),
    });
  });
  router.post('/', (req, res) => {
    try {
      const { action, id, goal, agents, share, memory, limit } = req.body ?? {};
      const known = roster();
      if (action === 'budget') {
        requireInput(known.has(id), 'Unknown agent');
        engine.budget(id, req.body.rate, req.body.cap);
      } else if (action === 'settings') {
        requireInput(
          typeof memory === 'string' &&
            memory.length <= 800 &&
            Number.isInteger(limit) &&
            limit >= 1 &&
            limit <= 10000,
          'Invalid memory or call limit',
        );
        state.memory = memory;
        state.limit = limit;
        engine.save();
      } else if (action === 'enable') {
        const p = INFERENCE_PROVIDERS.find((p) => p.id === id);
        requireInput(p, 'Unknown provider');
        const config = resolveConfig(p);
        requireInput(config.key && config.model, 'Configure credentials and model first');
        if (!state.providers.includes(id)) state.providers.push(id);
        engine.save();
      } else if (action === 'start') {
        requireInput(Array.isArray(agents) && agents.every((a) => known.has(a)), 'Unknown agent');
        engine.start(goal, agents, share === true);
      } else if (action === 'test' || action === 'reconnect') {
        requireInput(known.has(id) && !engine.busy.has(id), 'Unknown or busy agent');
        requireInput((state.stats[id]?.calls ?? 0) < state.limit, 'Agent call budget exhausted');
        if (action === 'reconnect' && !id.startsWith('api:') && !delivery.get(id))
          delivery.subscribe({ agent: id, broadcasts: false });
        const stats = engine.statsFor(id);
        requireInput(
          !stats.cap || (stats.reserved ?? 0) + (stats.rate ?? 0) <= stats.cap,
          'Estimated budget exhausted',
        );
        checked = 0;
        void engine.call(id, '', true).catch(() => {
          /* persisted in diagnostics */
        });
      } else engine.decide(id, action);
      res.json({ ok: true });
    } catch (e) {
      res
        .status(e instanceof InputError ? 400 : 500)
        .json({ error: e instanceof InputError ? e.message : 'Mission control unavailable' });
    }
  });
  return router;
}
