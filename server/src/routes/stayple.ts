import { Router } from 'express';
import { stayple, type Harness, type TicketGate, type TicketStatus } from '../services/stayple.js';

/**
 * Stayple HTTP surface. Local only (same rule as /api/system): the publish gate
 * must never hand a remote agent the hire/fire/complete levers.
 */
export const staypleRouter: Router = Router();

staypleRouter.get('/', (_req, res) => {
  res.json(stayple.view());
});

staypleRouter.post('/employees', (req, res) => {
  try {
    const body = req.body as {
      name: string;
      harness: Harness;
      role?: string;
      department?: string;
      busName?: string | null;
      notes?: string;
    };
    res.status(201).json({ employee: stayple.hire(body) });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : String(e) });
  }
});

staypleRouter.patch('/employees/:id', (req, res) => {
  try {
    const employee = stayple.updateEmployee(req.params.id, req.body ?? {});
    res.json({ employee });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : String(e) });
  }
});

staypleRouter.post('/employees/:id/park', (req, res) => {
  try {
    const employee = stayple.park(req.params.id, String(req.body?.why ?? ''));
    res.json({ employee });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : String(e) });
  }
});

staypleRouter.post('/employees/:id/rehire', (req, res) => {
  try {
    const employee = stayple.rehire(req.params.id);
    res.json({ employee });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : String(e) });
  }
});

staypleRouter.post('/tickets', (req, res) => {
  try {
    const body = req.body as {
      title: string;
      brief?: string;
      department?: string;
      assigneeId?: string | null;
      gate?: TicketGate;
    };
    res.status(201).json({ ticket: stayple.openTicket(body) });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : String(e) });
  }
});

staypleRouter.post('/tickets/:id/assign', (req, res) => {
  try {
    const ticket = stayple.assign(req.params.id, req.body?.assigneeId ?? null);
    res.json({ ticket });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : String(e) });
  }
});

staypleRouter.post('/tickets/:id/status', (req, res) => {
  try {
    const ticket = stayple.setStatus(req.params.id, req.body?.status as TicketStatus);
    res.json({ ticket });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : String(e) });
  }
});

staypleRouter.post('/tickets/:id/complete', (req, res) => {
  try {
    const ticket = stayple.complete(req.params.id, String(req.body?.evidence ?? ''), {
      humanApproved: req.body?.humanApproved === true,
    });
    res.json({ ticket });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : String(e) });
  }
});

staypleRouter.post('/tickets/:id/unblock', (req, res) => {
  try {
    const ticket = stayple.unblock(req.params.id, String(req.body?.by ?? 'Jeremy'));
    res.json({ ticket });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : String(e) });
  }
});
