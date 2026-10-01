import { Router } from 'express';
import { StaypleError, stayple, type Harness, type TicketGate, type TicketStatus } from '../services/stayple.js';
import { readSeatWire } from '../services/stayple-wire.js';

/**
 * Stayple HTTP surface. Local only (same rule as /api/system): the publish gate
 * must never hand a remote agent the hire/fire/complete levers.
 */
export const staypleRouter: Router = Router();

function fail(res: { status(code: number): { json(body: unknown): void } }, e: unknown): void {
  const status = e instanceof StaypleError ? e.status : 400;
  res.status(status).json({ error: e instanceof Error ? e.message : String(e) });
}

staypleRouter.get('/', (_req, res) => {
  const state = stayple.view();
  res.json({ ...state, wire: readSeatWire(state.employees) });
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
    res.status(201).json({ employee: stayple.hire(body) });
  } catch (e) {
    fail(res, e);
  }
});

staypleRouter.patch('/employees/:id', (req, res) => {
  try {
    const employee = stayple.updateEmployee(req.params.id, req.body ?? {});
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
