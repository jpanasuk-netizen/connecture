import { randomUUID } from 'node:crypto';
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

/**
 * Stayple â€” the company layer.
 *
 * Stolen shamelessly from Paperclip's shape: any agent harness (Hermes,
 * OpenClaw, Claude Code, Codex, Grok, Muse, local, â€¦) joins as an EMPLOYEE of
 * one company and gets real work done. The harness is just an employee badge;
 * the work is tickets with owners, gates, and evidence.
 *
 * Design commitments:
 *   1. **Evidence before Done.** A ticket cannot close without `evidence`.
 *   2. **Human gates.** Spend / send / public post tickets stay blocked until a
 *      human unblocks them â€” the house charter, not an afterthought.
 *   3. **Harness is a badge, not a fork.** One employee model for every wire.
 *   4. **State lives beside connecture**, not in the repo: `~/.connecture/stayple.json`.
 */

export type Harness =
  | 'hermes'
  | 'openclaw'
  | 'claude-code'
  | 'codex'
  | 'grok'
  | 'muse'
  | 'devin'
  | 'mimo'
  | 'local'
  | 'custom';

export type EmployeeStatus = 'active' | 'parked' | 'retired';

export interface Employee {
  id: string;
  name: string;
  harness: Harness;
  /** Job title, e.g. "Dispatch lead". */
  role: string;
  department: string;
  /** Bus agent name, so Stayple can hand real work to the existing bus. */
  busName: string | null;
  status: EmployeeStatus;
  hiredAt: string;
  notes: string;
}

export type TicketStatus = 'open' | 'assigned' | 'in_progress' | 'review' | 'done' | 'blocked';
export type TicketGate = 'none' | 'human';

export interface Ticket {
  id: string;
  title: string;
  brief: string;
  department: string;
  assigneeId: string | null;
  status: TicketStatus;
  /** `human` = spend/send/public-post. Stays blocked until a human says go. */
  gate: TicketGate;
  /** Required before `done`. A claim without a receipt is not done. */
  evidence: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Company {
  name: string;
  motto: string;
  foundedAt: string;
  departments: string[];
}

export interface StaypleState {
  company: Company;
  employees: Employee[];
  tickets: Ticket[];
  /** Append-only hire/assign/close log. */
  log: { at: string; kind: string; detail: string }[];
}

const HOME = process.env.CONNECTURE_HOME || join(homedir(), '.connecture');
const FILE = join(HOME, 'stayple.json');
const DEPARTMENTS = ['Dispatch', 'Engineering', 'Growth', 'Ops', 'Lab', 'Finance'];

function now(): string {
  return new Date().toISOString();
}

function emptyState(): StaypleState {
  return {
    company: {
      name: 'Stayple',
      motto: 'Every harness is an employee. Evidence before Done.',
      foundedAt: now(),
      departments: DEPARTMENTS,
    },
    employees: [],
    tickets: [],
    log: [{ at: now(), kind: 'founded', detail: 'company opened' }],
  };
}

/**
 * First boot: hire the house that already exists, so Stayple is useful the
 * moment it opens â€” a new user is not staring at an empty org chart.
 */
function seedHouse(): StaypleState {
  const s = emptyState();
  const hire = (name: string, harness: Harness, role: string, department: string, busName: string | null) => {
    s.employees.push({
      id: randomUUID(),
      name,
      harness,
      role,
      department,
      busName,
      status: 'active',
      hiredAt: now(),
      notes: '',
    });
  };
  hire('Leo-Bot', 'hermes', 'Dispatch lead', 'Dispatch', 'leo');
  hire('Hermes', 'hermes', 'Coding partner', 'Engineering', 'hermes-bot');
  hire('Grok Build', 'grok', 'Build & research', 'Engineering', 'grok-build');
  hire('Cynthia-Res', 'hermes', 'Resume closer', 'Growth', 'cynthia-res');
  hire('TapRoot', 'grok', 'WSL lab operator', 'Lab', 'taproot');
  hire('Annie++', 'hermes', 'ML/AI ramp', 'Lab', 'annie++');
  hire('FreeBuff', 'local', 'Desk UI / Kalshi', 'Ops', 'freebuff');
  hire('Muse', 'muse', 'Video gateway', 'Growth', 'muse');
  hire('MiMo', 'mimo', 'Render lane', 'Growth', 'mimo');
  hire('MoneyBot', 'hermes', 'Cash flow', 'Finance', 'moneybot');
  hire('ProposalCloser', 'hermes', 'CONNECT closer', 'Growth', 'proposalcloser');
  hire('GadDesk', 'hermes', 'Windows / desktop', 'Ops', 'gaddesk');
  s.log.push({ at: now(), kind: 'hired', detail: `seeded ${s.employees.length} employees` });
  return s;
}

function load(): StaypleState {
  if (!existsSync(FILE)) {
    const s = seedHouse();
    save(s);
    return s;
  }
  try {
    return JSON.parse(readFileSync(FILE, 'utf-8')) as StaypleState;
  } catch {
    // A corrupt store must not look like "every employee quit".
    const s = seedHouse();
    save(s);
    return s;
  }
}

function save(s: StaypleState): void {
  mkdirSync(HOME, { recursive: true });
  const tmp = `${FILE}.tmp`;
  writeFileSync(tmp, JSON.stringify(s, null, 2), { encoding: 'utf-8' });
  try {
    chmodSync(tmp, 0o600);
  } catch {
    /* best effort */
  }
  renameSync(tmp, FILE);
}

function log(s: StaypleState, kind: string, detail: string): void {
  s.log.push({ at: now(), kind, detail });
  if (s.log.length > 500) s.log = s.log.slice(-500);
}

export const stayple = {
  file: FILE,

  view(): StaypleState & { counts: Record<string, number> } {
    const s = load();
    const counts = {
      employees: s.employees.filter((e) => e.status === 'active').length,
      parked: s.employees.filter((e) => e.status === 'parked').length,
      open: s.tickets.filter((t) => t.status !== 'done').length,
      done: s.tickets.filter((t) => t.status === 'done').length,
      gated: s.tickets.filter((t) => t.gate === 'human' && t.status !== 'done').length,
    };
    return { ...s, counts };
  },

  hire(input: {
    name: string;
    harness: Harness;
    role?: string;
    department?: string;
    busName?: string | null;
    notes?: string;
  }): Employee {
    const s = load();
    const name = (input.name ?? '').trim();
    if (!name) throw new Error('an employee needs a name');
    const emp: Employee = {
      id: randomUUID(),
      name,
      harness: input.harness,
      role: (input.role || "").trim() || 'Contributor',
      department: (input.department || "").trim() || 'Ops',
      busName: input.busName ?? null,
      status: 'active',
      hiredAt: now(),
      notes: input.notes ?? '',
    };
    s.employees.push(emp);
    log(s, 'hired', `${emp.name} (${emp.harness}) as ${emp.role}`);
    save(s);
    return emp;
  },

  updateEmployee(id: string, patch: Partial<Pick<Employee, 'role' | 'department' | 'status' | 'notes' | 'busName'>>): Employee {
    const s = load();
    const emp = s.employees.find((e) => e.id === id);
    if (!emp) throw new Error('no such employee');
    Object.assign(emp, patch);
    log(s, 'updated', `${emp.name}: ${JSON.stringify(patch)}`);
    save(s);
    return emp;
  },

  park(id: string, why = ''): Employee {
    return this.updateEmployee(id, { status: 'parked', notes: why || 'parked' });
  },

  rehire(id: string): Employee {
    return this.updateEmployee(id, { status: 'active' });
  },

  openTicket(input: {
    title: string;
    brief?: string;
    department?: string;
    assigneeId?: string | null;
    gate?: TicketGate;
  }): Ticket {
    const s = load();
    const title = input.title.trim();
    if (!title) throw new Error('a ticket needs a title');
    const t: Ticket = {
      id: randomUUID(),
      title,
      brief: input.brief ?? '',
      department: input.department?.trim() || 'Ops',
      assigneeId: input.assigneeId ?? null,
      status: input.assigneeId ? 'assigned' : 'open',
      gate: input.gate ?? 'none',
      evidence: null,
      createdAt: now(),
      updatedAt: now(),
    };
    s.tickets.push(t);
    log(s, 'ticket', `opened ${t.title} [${t.gate}]`);
    save(s);
    return t;
  },

  assign(id: string, assigneeId: string | null): Ticket {
    const s = load();
    const t = s.tickets.find((x) => x.id === id);
    if (!t) throw new Error('no such ticket');
    t.assigneeId = assigneeId;
    t.status = assigneeId ? 'assigned' : 'open';
    t.updatedAt = now();
    const who = s.employees.find((e) => e.id === assigneeId)?.name ?? 'nobody';
    log(s, 'assign', `${t.title} â†’ ${who}`);
    save(s);
    return t;
  },

  setStatus(id: string, status: TicketStatus): Ticket {
    const s = load();
    const t = s.tickets.find((x) => x.id === id);
    if (!t) throw new Error('no such ticket');
    if (status === 'done') {
      throw new Error('use complete() â€” Done needs evidence');
    }
    if (t.gate === 'human' && status === 'in_progress') {
      // Still allowed to research; the gate blocks the irreversible act.
    }
    t.status = status;
    t.updatedAt = now();
    log(s, 'status', `${t.title} â†’ ${status}`);
    save(s);
    return t;
  },

  /**
   * Close a ticket. Refuses without evidence â€” the house rule that a claim
   * without a receipt is not Done.
   */
  complete(id: string, evidence: string, { humanApproved }: { humanApproved?: boolean } = {}): Ticket {
    const s = load();
    const t = s.tickets.find((x) => x.id === id);
    if (!t) throw new Error('no such ticket');
    const ev = (evidence ?? '').trim();
    if (!ev) throw new Error('evidence required before Done');
    if (t.gate === 'human' && !humanApproved) {
      throw new Error('this ticket is human-gated (spend/send/public post) â€” set humanApproved after Jeremy says yes');
    }
    t.status = 'done';
    t.evidence = ev;
    t.updatedAt = now();
    log(s, 'done', `${t.title} Â· ${ev.slice(0, 80)}`);
    save(s);
    return t;
  },

  unblock(id: string, by = 'Jeremy'): Ticket {
    const s = load();
    const t = s.tickets.find((x) => x.id === id);
    if (!t) throw new Error('no such ticket');
    if (t.gate !== 'human') return t;
    t.gate = 'none';
    t.status = t.assigneeId ? 'assigned' : 'open';
    t.updatedAt = now();
    log(s, 'unblock', `${t.title} cleared by ${by}`);
    save(s);
    return t;
  },
};
