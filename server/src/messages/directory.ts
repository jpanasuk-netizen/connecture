import {retiredSeat} from '../services/seats.js';
import { createHash } from 'node:crypto';
import { museSeat } from '../services/muse-seats.js';
import { SEATS, type SeatSpec } from '../services/seats.js';
import { laneOf } from './lanes.js';
import { servicesFor } from './services.js';
import { compactName, handleFor, type MessageStore } from './store.js';
import { keywords } from './topics.js';
import type { MemberRow, TenantRow } from './types.js';

/**
 * Who is in the house.
 *
 * The home tenant is not typed in by anyone: it is the cast this machine
 * already has. Three places know about it, and each is authoritative for a
 * different thing —
 *
 *   - `services/seats.ts` is who a line can be handed to, with every spelling;
 *   - Stayple is the org chart: real names, roles and departments;
 *   - the bus roster is who has actually shown up.
 *
 * This folds the three into members, and keeps doing so, because all three
 * change while the server runs. Nothing a person edited is overwritten: a
 * member's capabilities stop following the sync the moment someone sets them.
 */

export const HOME_SLUG = 'house';
/** The owner's handle, and the name the desk has always used on the bus. */
export const DESK_HANDLE = 'desk';

export interface EmployeeLike {
  name: string;
  harness: string;
  role: string;
  department: string;
  busName: string | null;
  status: string;
}

export interface RosterLike {
  agent?: string;
  ts?: number;
  role?: string;
}

export interface DirectorySources {
  seats(): readonly SeatSpec[];
  employees(): EmployeeLike[];
  roster(): Promise<RosterLike[]>;
  tenantName(): string;
  ownerName(): string;
}

/** Words in a bot's name that say nothing about what it does. */
const NAME_NOISE = new Set(['bot', 'desk', 'lab', 'the', 'web', 'cli', 'app', 'plus']);

/**
 * A starting guess at what a member pitches in on, from what it is called and
 * what its job title says — "ProposalCloser" knows about proposals. It is a
 * guess, shown in the details pane and editable there, never a claim about
 * what the bot can really do.
 */
export function capabilitiesFromName(name: string, role = '', department = ''): string[] {
  const split = name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[^A-Za-z0-9]+/g, ' ')
    .toLowerCase()
    .split(/\s+/)
    .filter((part) => part.length >= 3 && !NAME_NOISE.has(part) && !/^\d+$/.test(part));
  const out: string[] = [];
  for (const word of [...split, ...keywords(`${role} ${department}`)]) {
    if (!NAME_NOISE.has(word) && !out.includes(word)) out.push(word);
  }
  return out.slice(0, 8);
}

/** What each harness is for, in the desk's own words (`seatLine` in the client). */
const HARNESS_CAPABILITIES: Record<string, string[]> = {
  hermes: ['build', 'builder', 'deploy'],
  muse: ['picture', 'image', 'motion', 'video'],
  mimo: ['render'],
  cursor: ['code', 'editor'],
  commandcode: ['code'],
};

export function harnessFor(seat: SeatSpec): string {
  const name = compactName(seat.seat);
  if (name === 'hermesbot') return 'hermes';
  if (name === 'freebuff') return 'local';
  if (name === 'gemini') return 'gemini';
  if (name === 'cursor') return 'cursor';
  if (museSeat(name)) return 'muse';
  if (name === 'mimo') return 'mimo';
  if (name === 'commandcode') return 'commandcode';
  return seat.grokButton ? 'grok' : 'custom';
}

/** A stable, distinct colour per member: the same handle is the same colour on every machine. */
export function colorFor(handle: string): string {
  const digest = createHash('sha1').update(handle).digest();
  const hue = ((digest[0] << 8) | digest[1]) % 360;
  return hslToHex(hue, 62, 60);
}

function hslToHex(h: number, s: number, l: number): string {
  const sat = s / 100;
  const light = l / 100;
  const a = sat * Math.min(light, 1 - light);
  const channel = (n: number): string => {
    const k = (n + h / 30) % 12;
    const value = light - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(255 * value)
      .toString(16)
      .padStart(2, '0');
  };
  return `#${channel(0)}${channel(8)}${channel(4)}`;
}

/** The tenant-level services every tenant has, and the machine's own on the home tenant. */
export function ensureServices(store: MessageStore, tenant: TenantRow): void {
  for (const def of servicesFor(tenant.home)) {
    store.upsertMember(tenant.id, {
      handle: def.handle,
      name: def.name,
      kind: 'service',
      role: def.role,
      harness: 'service',
      color: def.color,
      capabilities: def.capabilities,
      lane: laneOf({ kind: 'service', handle: def.handle, busName: null }, tenant.home).sentence,
      source: 'service',
    });
  }
}

/** Create the home tenant on first run, and return it. */
export function ensureHome(store: MessageStore, sources: Pick<DirectorySources, 'tenantName' | 'ownerName'>): TenantRow {
  const existing = store.home();
  if (existing) return existing;
  return store.createTenant({
    name: sources.tenantName(),
    slug: HOME_SLUG,
    home: true,
    ownerHandle: DESK_HANDLE,
    ownerName: sources.ownerName(),
    color: '#0a84ff',
  });
}

/**
 * Fold the seats and the org chart into the home tenant's members.
 *
 * Synchronous and local: it reads two things already in memory or on disk, so
 * it is safe to run on every boot and on a timer. Returns the members it
 * created, so the caller can announce them.
 */
export function syncLocal(store: MessageStore, sources: DirectorySources): MemberRow[] {
  const home = ensureHome(store, sources);
  ensureServices(store, home);
  const created: MemberRow[] = [];

  for (const seat of sources.seats()) {
    const handle = handleFor(seat.seat);
    const before = store.member(`${home.slug}/${handle}`);
    const harness = harnessFor(seat);
    const member = store.upsertMember(home.id, {
      handle,
      // A name the org chart or a person already gave wins over the seat label.
      name: before?.name ?? seat.label,
      kind: 'agent',
      role: before?.role || (seat.grokButton ? 'Grok Bot' : 'Seat'),
      harness,
      color: before?.color ?? colorFor(handle),
      capabilities: [...capabilitiesFromName(seat.label), ...(HARNESS_CAPABILITIES[harness] ?? [])],
      lane: laneOf({ kind: 'agent', handle, busName: seat.seat }, true).sentence,
      source: before?.source ?? 'seats',
      busName: seat.seat,
      aliases: seat.aliases,
    });
    if (!before) created.push(member);
  }

  for (const employee of sources.employees()) {
    const busName = (employee.busName ?? '').trim();
    if (employee.status !== 'active' || !compactName(busName) || compactName(busName) === DESK_HANDLE) continue;
    const held = store.findByBusName(home.id, busName);
    // A Stayple badge must never turn a service or a person into an agent.
    if (held && held.kind !== 'agent') continue;
    const handle = held?.handle ?? handleFor(busName);
    if (!held && store.member(`${home.slug}/${handle}`)) continue;
    const member = store.upsertMember(home.id, {
      handle,
      name: employee.name.trim() || held?.name || busName,
      kind: 'agent',
      role: employee.role.trim() || held?.role || 'Seat',
      harness: held?.harness && held.harness !== 'custom' ? held.harness : employee.harness || 'custom',
      color: held?.color ?? colorFor(handle),
      capabilities: [
        ...capabilitiesFromName(employee.name, employee.role, employee.department),
        ...(held?.capabilities ?? []),
      ],
      lane: laneOf({ kind: 'agent', handle, busName: held?.busName ?? busName }, true).sentence,
      source: 'stayple',
      busName: held?.busName ?? busName,
      aliases: held && held.busName && compactName(held.busName) !== compactName(busName) ? [busName] : [],
    });
    if (!held) created.push(member);
  }
  return created;
}

/** How recently a roster name must have been heard from to be given a seat it does not already have. */
const ROSTER_FRESH_MS = 6 * 60 * 60 * 1000;

/**
 * Fold the bus roster in: who has shown up, and when.
 *
 * A name the bus registered once and never again is permanent there (it cannot
 * unregister), so a stale stranger does not get a member — the same rule the
 * desk rail uses. A name already known just has its last-seen time moved.
 */
export async function syncRoster(store: MessageStore, sources: DirectorySources, now: number): Promise<MemberRow[]> {
  const home = store.home();
  if (!home) return [];
  const created: MemberRow[] = [];
  for (const row of await sources.roster()) {
    const name = (row.agent ?? '').trim();
    if (retiredSeat(name) || name === '' || name.includes('/') || compactName(name) === DESK_HANDLE) continue;
    const seenMs = typeof row.ts === 'number' && Number.isFinite(row.ts) ? row.ts * 1000 : null;
    let member = store.findByBusName(home.id, name);
    if (!member) {
      if (seenMs === null || now - seenMs > ROSTER_FRESH_MS) continue;
      member = wireMember(store, home, name, (row.role ?? '').trim());
      created.push(member);
    }
    if (seenMs !== null) store.touchMember(member.id, new Date(seenMs).toISOString());
  }
  return created;
}

/** A member for a name first seen on the wire. Nothing on the bus is dropped for lack of a seat. */
export function wireMember(store: MessageStore, home: TenantRow, busName: string, role = ''): MemberRow {
  const base = handleFor(busName);
  let handle = base;
  // Two bus names can collapse to one handle ("Leo Bot", "leo-bot"). The second
  // gets a suffix rather than silently becoming the first.
  for (let n = 2; store.member(`${home.slug}/${handle}`) !== null; n += 1) {
    const suffix = `-${n}`;
    handle = base.slice(0, 48 - suffix.length) + suffix;
  }
  return store.upsertMember(home.id, {
    handle,
    name: busName,
    kind: 'agent',
    role: role || 'On the bus',
    harness: 'custom',
    color: colorFor(handle),
    capabilities: capabilitiesFromName(busName, role),
    lane: laneOf({ kind: 'agent', handle, busName }, true).sentence,
    source: 'wire',
    busName,
  });
}

export function defaultSeats(): readonly SeatSpec[] {
  return SEATS;
}
