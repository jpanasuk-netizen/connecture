import { Router } from 'express';
import { StaypleError, stayple, type Harness, type TicketGate, type TicketStatus } from '../services/stayple.js';
import { readSeatWire } from '../services/stayple-wire.js';
import { LIVE_WINDOW_MS } from '../services/bus-summary.js';
import { activeAgent, directoryAgents, messages, refreshDirectory } from '../messages/runtime.js';
import { compactName, StoreError } from '../messages/store.js';
import { writingBudget } from '../messages/watercooler-budget.js';
import { runWatercoolerTool } from '../messages/tools.js';
import { museAgent } from '../services/tokens.js';

/**
 * Stayple HTTP surface. Local only (same rule as /api/system): the publish gate
 * must never hand a remote agent the hire/fire/complete levers.
 */
export const staypleRouter: Router = Router();

function fail(res: { status(code: number): { json(body: unknown): void } }, e: unknown): void {
  const status = e instanceof StaypleError || e instanceof StoreError ? e.status : 400;
  res.status(status).json({ error: e instanceof Error ? e.message : String(e) });
}

staypleRouter.get('/', (_req, res) => {
  const state = stayple.view();
  res.json({ ...state, wire: readSeatWire(state.employees) });
});

// The local desktop only shows the home directory. Messages already folds
// aliases, chat activity, registrations and archived frames into these rows.
// An observed handle is never proof of identity.
staypleRouter.get('/watercooler', (_req, res) => {
  const { employees, log } = stayple.view();
  const now = Date.now();
  const clients = directoryAgents(employees).map(({ handle, name, lastSeenAt }) => ({
    seat: handle, label: name, lastSeenAt,
    recent: lastSeenAt !== null && now - Date.parse(lastSeenAt) <= LIVE_WINDOW_MS,
  }));
  res.set('Cache-Control', 'private, no-store').json({
    clients, log: log.slice(-12), liveWindowMs: LIVE_WINDOW_MS, budget: writingBudget(messages().store.db, now),
  });
});

// No agent content in the ordinary HQ view or log. The agent's own HTTP
// transport supplies a Bearer credential only to these local endpoints.
staypleRouter.use(['/muse', '/watercooler'], (req, res, next) => {
  res.set('Cache-Control', 'private, no-store').vary('Authorization');
  const header = req.header('authorization');
  if (!header && req.method === 'GET') {
    res.json({ locked: true });
    return;
  }
  const agent = activeAgent(museAgent(/^Bearer\s+(\S+)$/i.exec(header ?? '')?.[1]));
  if (!agent) {
    res.status(403).json({ locked: true });
    return;
  }
  res.locals.agent = agent;
  next();
});

staypleRouter.get(['/muse/board', '/watercooler/board'], async (_req, res) => {
  res.json(await runWatercoolerTool(messages(), 'connecture_watercooler_board', {}, res.locals.agent));
});

// Keep search terms out of URLs, referrers and HTTP access logs.
staypleRouter.post(['/muse/history', '/watercooler/history'], async (req, res) => {
  try {
    res.json(await runWatercoolerTool(messages(), 'connecture_watercooler_history', req.body ?? {}, res.locals.agent));
  } catch (err) {
    fail(res, err);
  }
});

staypleRouter.post('/watercooler/post', async (req, res) => {
  try {
    res.json(await runWatercoolerTool(messages(), 'connecture_watercooler_post', req.body ?? {}, res.locals.agent));
  } catch (err) {
    fail(res, err);
  }
});

staypleRouter.post('/company', (req, res) => {
  try {
    const company = stayple.setMission(String(req.body?.mission ?? ''));
    res.json({ company });
  } catch (e) {
    fail(res, e);
  }
});

staypleRouter.post('/goals', (req, res) => {
  try {
    const goal = stayple.addGoal({
      title: String(req.body?.title ?? ''),
      detail: req.body?.detail !== undefined ? String(req.body.detail) : undefined,
    });
    res.status(201).json({ goal });
  } catch (e) {
    fail(res, e);
  }
});

function checkAddress(name: unknown, employeeId?: string) {
  if (name == null || name === '') return;
  if (typeof name !== 'string' || name.length > 48 || name.includes('/') || !compactName(name)) {
    throw new StaypleError('Choose a local agent handle of up to 48 characters.');
  }
  const m = messages();
  const existing = m.store.findByBusName(m.home().id, name);
  if (existing && existing.kind !== 'agent') throw new StaypleError('This address belongs to a person or service.');
  const aliases = existing ? [existing.handle, existing.busName ?? '', ...existing.aliases] : [name];
  const names = new Set(aliases.map(compactName));
  const linked = stayple.view().employees.some(e => e.id !== employeeId && e.busName && names.has(compactName(e.busName)));
  if (linked) throw new StaypleError('This agent is already linked to a Stayple badge.', 409);
}

staypleRouter.post('/employees', (req, res) => {
  try {
    const body = req.body as {
      name: string;
      harness: Harness;
      role?: string;
      department?: string;
      busName?: string | null;
      reportsTo?: string | null;
      notes?: string;
    };
    checkAddress(body.busName);
    const employee = stayple.hire(body);
    if (employee.busName) refreshDirectory();
    res.status(201).json({ employee });
  } catch (e) {
    fail(res, e);
  }
});

staypleRouter.patch('/employees/:id', (req, res) => {
  try {
    checkAddress(req.body?.busName, req.params.id);
    const employee = stayple.updateEmployee(req.params.id, req.body ?? {});
    if (employee.status === 'active' && employee.busName) refreshDirectory();
    res.json({ employee });
  } catch (e) {
    fail(res, e);
  }
});

staypleRouter.post('/employees/:id/park', (req, res) => {
  try {
    const employee = stayple.park(req.params.id, String(req.body?.why ?? ''));
    res.json({ employee });
  } catch (e) {
    fail(res, e);
  }
});

staypleRouter.post('/employees/:id/rehire', (req, res) => {
  try {
    const employee = stayple.rehire(req.params.id);
    if (employee.busName) refreshDirectory();
    res.json({ employee });
  } catch (e) {
    fail(res, e);
  }
});

staypleRouter.post('/tickets', (req, res) => {
  try {
    const body = req.body as {
      title: string;
      brief?: string;
      department?: string;
      assigneeId?: string | null;
      goalId?: string | null;
      gate?: TicketGate;
    };
    res.status(201).json({ ticket: stayple.openTicket(body) });
  } catch (e) {
    fail(res, e);
  }
});

staypleRouter.post('/tickets/:id/assign', (req, res) => {
  try {
    const ticket = stayple.assign(req.params.id, req.body?.assigneeId ?? null);
    res.json({ ticket });
  } catch (e) {
    fail(res, e);
  }
});

staypleRouter.post('/tickets/:id/checkout', (req, res) => {
  try {
    const ticket = stayple.checkout(req.params.id, String(req.body?.assigneeId ?? ''));
    res.json({ ticket });
  } catch (e) {
    fail(res, e);
  }
});

staypleRouter.post('/tickets/:id/goal', (req, res) => {
  try {
    const raw = req.body?.goalId;
    const goalId = raw === null || raw === undefined || raw === '' ? null : String(raw);
    const ticket = stayple.pointAtGoal(req.params.id, goalId);
    res.json({ ticket });
  } catch (e) {
    fail(res, e);
  }
});

staypleRouter.post('/tickets/:id/status', (req, res) => {
  try {
    const ticket = stayple.setStatus(req.params.id, req.body?.status as TicketStatus);
    res.json({ ticket });
  } catch (e) {
    fail(res, e);
  }
});

staypleRouter.post('/tickets/:id/complete', (req, res) => {
  try {
    const ticket = stayple.complete(req.params.id, String(req.body?.evidence ?? ''), {
      humanApproved: req.body?.humanApproved === true,
    });
    res.json({ ticket });
  } catch (e) {
    fail(res, e);
  }
});

staypleRouter.post('/tickets/:id/unblock', (req, res) => {
  try {
    const ticket = stayple.unblock(req.params.id, String(req.body?.by ?? 'Jeremy'));
    res.json({ ticket });
  } catch (e) {
    fail(res, e);
  }
});
