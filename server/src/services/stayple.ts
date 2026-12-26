import {retiredSeat} from '../services/seats.js';
﻿import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { MUSE_SEATS } from './muse-seats.js';
import { SEATS, seatKey } from './seats.js';

/**
 * Stayple — the company layer on top of the bus.
 *
 * Employees are seats. Tickets are work with one assignee. Done needs a
 * receipt. Spend / send / public post stays gated until a human says yes.
 * Who is live is not stored here: that is a read of the wire (see stayple-wire).
 *
 * State lives beside connecture, not in the repo: `~/.connecture/stayple.json`.
 */

export type Harness =
  | 'hermes'
  | 'openclaw'
  | 'claude-code'
  | 'commandcode'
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
  /**
   * Employee id of the person this seat reports to. Null is the top of the line.
   * Missing on old files is filled from the house map once, then left alone.
   */
  reportsTo: string | null;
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
  /** The one seat that owns this ticket. */
  assigneeId: string | null;
  /** Set when the ticket is aimed at a company goal. */
  goalId: string | null;
  status: TicketStatus;
  /** `human` = spend/send/public-post. Stays blocked until a human says go. */
  gate: TicketGate;
  /** Required before `done`. A claim without a receipt is not done. */
  evidence: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Goal {
  id: string;
  title: string;
  detail: string;
  status: 'open' | 'met';
}

export interface Company {
  name: string;
  motto: string;
  /** What the company is for. One sentence, shown above the goals. */
  mission: string;
  foundedAt: string;
  departments: string[];
}

export interface StaypleState {
  company: Company;
  goals: Goal[];
  employees: Employee[];
  tickets: Ticket[];
  /** Append-only hire/assign/close log. */
  log: { at: string; kind: string; detail: string }[];
}

/** A rule the HTTP layer should surface with a specific status. */
export class StaypleError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
    this.name = 'StaypleError';
  }
}

const HOME = process.env.CONNECTURE_HOME || join(homedir(), '.connecture');
const FILE = join(HOME, 'stayple.json');
const DEPARTMENTS = ['Dispatch', 'Engineering', 'Growth', 'Ops', 'Lab', 'Finance'];
const GOAL_CAP = 8;

export const DEFAULT_MISSION =
  'Run one company on the wire: seats show live only when the bus has seen them, work ships with a receipt, and spend, send, and public posts wait for Jeremy.';

/**
 * Who reports to whom in this house, keyed by bus name.
 * Null is the top of the line. Names that are not in the map get no boss.
 * A flat "everyone under one lead" was the other option; this keeps real lines
 * (engineering under Hermes, growth under Cynthia, the lab under TapRoot).
 */
const HOUSE_REPORTS: Record<string, string | null> = {
  leo: null,
  'hermes-bot': 'leo',
  kiro: 'hermes-bot',
  commandcode: 'hermes-bot',
  loyal: 'leo',
  'grok-build': 'hermes-bot',
  'cynthia-res': 'leo',
  muse: 'cynthia-res',
  mimo: 'cynthia-res',
  proposalcloser: 'cynthia-res',
  taproot: 'leo',
  annie: 'taproot',
  freebuff: 'leo',
  // GadDesk is a Grok Bot desk, a peer of Leo, not a Freebuff child.
  gaddesk: 'leo',
  moneybot: 'leo',
};

function now(): string {
  return new Date().toISOString();
}

function defaultGoals(): Goal[] {
  return [
    {
      id: 'g-wire',
      title: 'Every seat on the wire',
      detail: 'Work moves on the bus. A seat is live only when a frame has seen it.',
      status: 'open',
    },
    {
      id: 'g-receipt',
      title: 'Receipt before shipped',
      detail: 'Done is a receipt, not a claim.',
      status: 'open',
    },
    {
      id: 'g-week',
      title: 'Collect the week',
      detail: 'Harvest the archive and the docket. Do not invent a roll call.',
      status: 'open',
    },
  ];
}

function emptyState(): StaypleState {
  return {
    company: {
      name: 'Stayple',
      motto: 'Every harness is an employee. Evidence before Done.',
      mission: DEFAULT_MISSION,
      foundedAt: now(),
      departments: DEPARTMENTS,
    },
    goals: defaultGoals(),
    employees: [],
    tickets: [],
    log: [{ at: now(), kind: 'founded', detail: 'company opened' }],
  };
}

function bossIdFor(employees: Employee[], busName: string | null, selfId: string): string | null {
  const key = seatKey(busName ?? '');
  if (!(key in HOUSE_REPORTS)) return null;
  const bossBus = HOUSE_REPORTS[key];
  if (!bossBus) return null;
  const boss = employees.find((e) => seatKey(e.busName ?? '') === bossBus && e.id !== selfId);
  return boss?.id ?? null;
}

function employee(name: string, harness: Harness, role: string, department: string, busName: string | null): Employee {
  return {
    id: randomUUID(),
    name,
    harness,
    role,
    department,
    busName,
    reportsTo: null,
    status: 'active',
    hiredAt: now(),
    notes: '',
  };
}

/**
 * First boot: hire the house that already exists, so Stayple is useful the
 * moment it opens — a new user is not staring at an empty org chart.
 */
function seedHouse(): StaypleState {
  const s = emptyState();
  const hire = (...args: Parameters<typeof employee>) => s.employees.push(employee(...args));
  hire('Leo-Bot', 'hermes', 'Dispatch lead', 'Dispatch', 'leo');
  hire('Hermes', 'hermes', 'Coding partner', 'Engineering', 'hermes-bot');
  hire('Grok Build', 'grok', 'Build & research', 'Engineering', 'grok-build');
  hire('Cynthia-Res', 'hermes', 'Resume closer', 'Growth', 'cynthia-res');
  hire('TapRoot', 'grok', 'WSL lab operator', 'Lab', 'taproot');
  hire('Annie++', 'hermes', 'ML/AI ramp', 'Lab', 'annie++');
  hire('FreeBuff', 'local', 'Desk UI / Kalshi', 'Ops', 'freebuff');
  for (const m of MUSE_SEATS) hire(m.label, 'muse', m.role, 'Growth', m.seat);

  hire('MoneyBot', 'hermes', 'Cash flow', 'Finance', 'moneybot');
  hire('ProposalCloser', 'hermes', 'CONNECT closer', 'Growth', 'proposalcloser');
  hire('GadDesk', 'hermes', 'Windows / desktop', 'Ops', 'gaddesk');
  hire('Cursor', 'claude-code', 'Editor', 'Engineering', 'cursor');
  hire('Gemini', 'codex', 'Spark', 'Engineering', 'gemini');
  addMissingSeats(s.employees);
  for (const emp of s.employees) {
    emp.reportsTo = bossIdFor(s.employees, emp.busName, emp.id);
  }
  s.log.push({ at: now(), kind: 'hired', detail: `seeded ${s.employees.length} employees` });
  return s;
}

/** Reconcile the canonical cast on fresh and existing stores. A parked or
 * retired badge still owns its address; do not rehire it or overwrite edits. */
function addMissingSeats(employees: Employee[]): boolean {
  const present = new Set(employees.map(emp => seatKey(emp.busName ?? '')));
  const defaults: Record<string, [Harness, string, string]> = {
    grok: ['grok', 'Grok bus client', 'Dispatch'],
    openai: ['custom', 'OpenAI bus client', 'Engineering'],
    chatgpt: ['custom', 'ChatGPT MCP inbox', 'Engineering'],
    kiro: ['custom', 'Engineering inbox', 'Engineering'],
    loyal: ['local', 'Priority review and local research', 'Engineering'],
    commandcode: ['commandcode', 'Provider API', 'Engineering'],
    freebuff: ['local', 'Desk UI / Kalshi', 'Ops'],
    cursor: ['claude-code', 'Editor', 'Engineering'],
    gemini: ['codex', 'Spark', 'Engineering'],
    mimo: ['mimo', 'Render lane', 'Growth'],
    ...Object.fromEntries(MUSE_SEATS.map(m => [m.seat, ['muse', m.role, 'Growth']])),
  };
  const added: Employee[] = [];
  for (const spec of SEATS) {
    if (present.has(spec.seat)) continue;
    const [harness, role, department] = defaults[spec.seat] ??
      (spec.grokButton ? ['grok', 'Bot', 'Dispatch'] : ['custom', 'Seat', 'Ops']);
    const badge = employee(spec.label, harness, role, department, spec.seat);
    employees.push(badge);
    added.push(badge);
    present.add(spec.seat);
  }
  for (const badge of added) badge.reportsTo = bossIdFor(employees, badge.busName, badge.id);
  return added.length > 0;
}

/**
 * Fill goals, mission, reporting lines, and goal pointers on a store that
 * predates them. Never replaces the employee or ticket arrays.
 * `changed: false` means the caller must not write the file (a shape we do
 * not understand stays on disk).
 */
function normalize(raw: unknown): { state: StaypleState; changed: boolean } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { state: seedHouse(), changed: false };
  }
  const s = raw as StaypleState;
  if (!Array.isArray(s.employees) || !Array.isArray(s.tickets)) {
    return { state: seedHouse(), changed: false };
  }
  let changed = false;
  if (!s.company || typeof s.company !== 'object') {
    s.company = {
      name: 'Stayple',
      motto: 'Every harness is an employee. Evidence before Done.',
      mission: DEFAULT_MISSION,
      foundedAt: now(),
      departments: DEPARTMENTS,
    };
    changed = true;
  }
  if (typeof s.company.mission !== 'string') {
    s.company.mission = DEFAULT_MISSION;
    changed = true;
  }
  if (!Array.isArray(s.company.departments) || s.company.departments.length === 0) {
    s.company.departments = DEPARTMENTS;
    changed = true;
  }
  if (!Array.isArray(s.goals)) {
    s.goals = defaultGoals();
    changed = true;
  }
  if (!Array.isArray(s.log)) {
    s.log = [];
    changed = true;
  }
  // Upgrade the original Muse entry once. Preserve its id, tickets, custom
  // names, and any Windows or web seat the operator has already set up.
  const original = s.employees.find((emp) => emp.busName === 'muse' && emp.name === 'Muse' &&
    emp.harness === 'muse' && emp.role === 'Video gateway');
  if (original) {
    original.name = 'Muse CLI';
    changed = true;
  }
  for(const badge of s.employees){
    if((badge.harness==='mimo'||retiredSeat(badge.busName??badge.name))&&badge.status!=='parked'){
      badge.status='parked'; changed=true;
    }
  }
  if (addMissingSeats(s.employees)) changed = true;
  for (const emp of s.employees) {
    if (!Object.prototype.hasOwnProperty.call(emp, 'reportsTo')) {
      emp.reportsTo = bossIdFor(s.employees, emp.busName ?? null, emp.id);
      changed = true;
    } else if (emp.reportsTo === emp.id) {
      emp.reportsTo = null;
      changed = true;
    }
    // An old house map put GadDesk under Freebuff. That line is wrong.
    const bus = (emp.busName ?? '').trim().toLowerCase();
    if (bus === 'gaddesk' && emp.reportsTo) {
      const boss = s.employees.find((other) => other.id === emp.reportsTo);
      const bossBus = (boss?.busName ?? '').trim().toLowerCase();
      if (bossBus === 'freebuff') {
        const leo = s.employees.find((other) => (other.busName ?? '').trim().toLowerCase() === 'leo' && other.id !== emp.id);
        if (leo) {
          emp.reportsTo = leo.id;
          changed = true;
        }
      }
    }
  }
  for (const ticket of s.tickets) {
    if (!Object.prototype.hasOwnProperty.call(ticket, 'goalId')) {
      ticket.goalId = null;
      changed = true;
    }
  }
  return { state: s, changed };
}

function load(): StaypleState {
  if (!existsSync(FILE)) {
    const s = seedHouse();
    save(s);
    return s;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(FILE, 'utf-8'));
  } catch {
    const s = seedHouse();
    save(s);
    return s;
  }
  const { state, changed } = normalize(parsed);
  if (changed) save(state);
  return state;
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

function requireTicket(s: StaypleState, id: string): Ticket {
  const t = s.tickets.find((x) => x.id === id);
  if (!t) throw new StaypleError('no such ticket');
  return t;
}

function employeeName(s: StaypleState, id: string | null): string {
  if (!id) return 'nobody';
  return s.employees.find((e) => e.id === id)?.name ?? 'another seat';
}

function refuseIfCheckedOut(s: StaypleState, t: Ticket, nextAssignee: string | null): void {
  if (t.status !== 'in_progress' || !t.assigneeId) return;
  if (nextAssignee === t.assigneeId) return;
  throw new StaypleError(`already checked out by ${employeeName(s, t.assigneeId)}`, 409);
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
      goals: s.goals.length,
    };
    return { ...s, counts };
  },

  setMission(mission: string): Company {
    const s = load();
    const text = mission.trim();
    if (!text) throw new StaypleError('the company needs a mission');
    s.company.mission = text;
    log(s, 'mission', text.slice(0, 80));
    save(s);
    return s.company;
  },

  addGoal(input: { title: string; detail?: string }): Goal {
    const s = load();
    const title = (input.title ?? '').trim();
    if (!title) throw new StaypleError('a goal needs a title');
    if (s.goals.length >= GOAL_CAP) throw new StaypleError(`the board holds ${GOAL_CAP} goals`);
    const goal: Goal = {
      id: randomUUID(),
      title,
      detail: (input.detail ?? '').trim(),
      status: 'open',
    };
    s.goals.push(goal);
    log(s, 'goal', goal.title);
    save(s);
    return goal;
  },

  hire(input: {
    name: string;
    harness: Harness;
    role?: string;
    department?: string;
    busName?: string | null;
    reportsTo?: string | null;
    notes?: string;
  }): Employee {
    const s = load();
    const name = (input.name ?? '').trim();
    if(input.harness==='mimo'||retiredSeat(input.busName??name))throw new StaypleError('Retired seat');
    if (!name) throw new StaypleError('an employee needs a name');
    const id = randomUUID();
    let reportsTo: string | null = null;
    if (input.reportsTo) {
      if (!s.employees.some((e) => e.id === input.reportsTo)) {
        throw new StaypleError('reportsTo must be another employee');
      }
      reportsTo = input.reportsTo;
    } else {
      reportsTo = bossIdFor(s.employees, input.busName ?? null, id);
    }
    const emp: Employee = {
      id,
      name,
      harness: input.harness,
      role: (input.role || '').trim() || 'Contributor',
      department: (input.department || '').trim() || 'Ops',
      busName: input.busName ?? null,
      reportsTo,
      status: 'active',
      hiredAt: now(),
      notes: input.notes ?? '',
    };
    s.employees.push(emp);
    log(s, 'hired', `${emp.name} (${emp.harness}) as ${emp.role}`);
    save(s);
    return emp;
  },

  updateEmployee(
    id: string,
    patch: Partial<Pick<Employee, 'role' | 'department' | 'status' | 'notes' | 'busName' | 'reportsTo'>>,
  ): Employee {
    const s = load();
    const emp = s.employees.find((e) => e.id === id);
    if (!emp) throw new StaypleError('no such employee');
    if (patch.reportsTo !== undefined && patch.reportsTo !== null) {
      if (patch.reportsTo === id || !s.employees.some((e) => e.id === patch.reportsTo)) {
        throw new StaypleError('reportsTo must be another employee');
      }
    }
    if((emp.harness==='mimo'||retiredSeat(patch.busName??emp.busName??emp.name))&&(patch.status??emp.status)==='active')throw new StaypleError('Retired seat');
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
    goalId?: string | null;
    gate?: TicketGate;
  }): Ticket {
    const s = load();
    const title = input.title.trim();
    if (!title) throw new StaypleError('a ticket needs a title');
    let goalId: string | null = null;
    if (input.goalId) {
      if (!s.goals.some((g) => g.id === input.goalId)) throw new StaypleError('no such goal');
      goalId = input.goalId;
    }
    const t: Ticket = {
      id: randomUUID(),
      title,
      brief: input.brief ?? '',
      department: input.department?.trim() || 'Ops',
      assigneeId: input.assigneeId ?? null,
      goalId,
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

  pointAtGoal(id: string, goalId: string | null): Ticket {
    const s = load();
    const t = requireTicket(s, id);
    if (goalId && !s.goals.some((g) => g.id === goalId)) throw new StaypleError('no such goal');
    t.goalId = goalId;
    t.updatedAt = now();
    const title = goalId ? (s.goals.find((g) => g.id === goalId)?.title ?? goalId) : 'none';
    log(s, 'goal', `${t.title} -> ${title}`);
    save(s);
    return t;
  },

  assign(id: string, assigneeId: string | null): Ticket {
    const s = load();
    const t = requireTicket(s, id);
    if (t.status === 'done') throw new StaypleError('shipped tickets stay with the seat that shipped them');
    refuseIfCheckedOut(s, t, assigneeId);
    if (t.status === 'in_progress' && assigneeId === t.assigneeId) return t;
    if (assigneeId && !s.employees.some((e) => e.id === assigneeId)) {
      throw new StaypleError('no such employee');
    }
    t.assigneeId = assigneeId;
    t.status = assigneeId ? 'assigned' : 'open';
    t.updatedAt = now();
    log(s, 'assign', `${t.title} -> ${employeeName(s, assigneeId)}`);
    save(s);
    return t;
  },

  /**
   * One seat takes the ticket and moves it to in_progress.
   * A second seat is refused while that checkout is still in progress.
   * The same seat may call again; that is a no-op, not a second checkout.
   */
  checkout(id: string, assigneeId: string): Ticket {
    const s = load();
    const t = requireTicket(s, id);
    if (t.status === 'done') throw new StaypleError('shipped tickets are not checked out');
    const seat = (assigneeId ?? '').trim();
    if (!seat) throw new StaypleError('a checkout needs a seat');
    const emp = s.employees.find((e) => e.id === seat);
    if (!emp) throw new StaypleError('no such employee');
    if (emp.status !== 'active') throw new StaypleError('only an active seat can check out work');
    refuseIfCheckedOut(s, t, emp.id);
    if (t.status === 'in_progress' && t.assigneeId === emp.id) return t;
    t.assigneeId = emp.id;
    t.status = 'in_progress';
    t.updatedAt = now();
    log(s, 'checkout', `${t.title} -> ${emp.name}`);
    save(s);
    return t;
  },

  setStatus(id: string, status: TicketStatus): Ticket {
    const s = load();
    const t = requireTicket(s, id);
    if (status === 'done') {
      throw new StaypleError('use complete() — Done needs evidence');
    }
    if (status === 'in_progress' && !t.assigneeId) {
      throw new StaypleError('check out a seat before in progress');
    }
    t.status = status;
    t.updatedAt = now();
    log(s, 'status', `${t.title} -> ${status}`);
    save(s);
    return t;
  },

  /**
   * Close a ticket. Refuses without evidence — the house rule that a claim
   * without a receipt is not Done.
   */
  complete(id: string, evidence: string, { humanApproved }: { humanApproved?: boolean } = {}): Ticket {
    const s = load();
    const t = requireTicket(s, id);
    const ev = (evidence ?? '').trim();
    if (!ev) throw new StaypleError('evidence required before Done');
    if (t.gate === 'human' && !humanApproved) {
      throw new StaypleError(
        'this ticket is human-gated (spend/send/public post) — set humanApproved after Jeremy says yes',
      );
    }
    t.status = 'done';
    t.evidence = ev;
    t.updatedAt = now();
    log(s, 'done', `${t.title} · ${ev.slice(0, 80)}`);
    save(s);
    return t;
  },

  unblock(id: string, by = 'Jeremy'): Ticket {
    const s = load();
    const t = requireTicket(s, id);
    if (t.gate !== 'human') return t;
    t.gate = 'none';
    t.status = t.assigneeId ? (t.status === 'in_progress' ? 'in_progress' : 'assigned') : 'open';
    t.updatedAt = now();
    log(s, 'unblock', `${t.title} cleared by ${by}`);
    save(s);
    return t;
  },
};
