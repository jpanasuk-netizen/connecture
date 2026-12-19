import { busNameKey, MUSE_SEATS, museSeat } from '../../server/src/services/muse-seats';
import { stampToMs } from './format';
import type { BusMessage, BusRoster, MeshView, StaypleView } from './types';

/** The human side of a desk conversation. The bus has no login, so this name is the claim. */
export const DESK_NAME = 'desk';

export interface DeskBot {
  /** Stayple employee id. The mesh fallback uses the bus name. */
  id: string;
  /** Employee id this seat reports to. Null is the top of the line. */
  reportsTo: string | null;
  key: string;
  busName: string;
  name: string;
  role: string;
  harness: string;
  department: string;
  pulse: 'live' | 'silent';
  listening: boolean;
}

export interface AgentNode {
  bot: DeskBot;
  children: AgentNode[];
}

export interface HarnessLook {
  ring: string;
  glow: string;
  ink: string;
}

const LOOK: Record<string, HarnessLook> = {
  hermes: { ring: '#f5b544', glow: 'rgba(245, 181, 68, 0.55)', ink: '#ffe7b8' },
  grok: { ring: '#8ae7ff', glow: 'rgba(138, 231, 255, 0.6)', ink: '#e7f9ff' },
  muse: { ring: '#c4b5fd', glow: 'rgba(196, 181, 253, 0.55)', ink: '#efe9ff' },
  mimo: { ring: '#fb7185', glow: 'rgba(251, 113, 133, 0.5)', ink: '#ffe4e8' },
  local: { ring: '#3ad1c0', glow: 'rgba(58, 209, 192, 0.5)', ink: '#d7fff8' },
  'claude-code': { ring: '#f0a07a', glow: 'rgba(240, 160, 122, 0.5)', ink: '#ffe8dc' },
  codex: { ring: '#86efac', glow: 'rgba(134, 239, 172, 0.45)', ink: '#e5ffef' },
  openclaw: { ring: '#93c5fd', glow: 'rgba(147, 197, 253, 0.5)', ink: '#e7f1ff' },
  devin: { ring: '#a5b4fc', glow: 'rgba(165, 180, 252, 0.5)', ink: '#eef0ff' },
  custom: { ring: '#9aa3b5', glow: 'rgba(154, 163, 181, 0.4)', ink: '#eef1f6' },
};

export function sameName(a: string, b: string): boolean {
  return busNameKey(a) === busNameKey(b);
}

export function harnessLook(harness: string): HarnessLook {
  return LOOK[harness] ?? LOOK.custom;
}

/** Two letters for the orb. "Grok Build" → GB, "Leo-Bot" → LB. */
export function initials(name: string): string {
  const parts = name
    .replace(/[^A-Za-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((part) => part !== '');
  if (parts.length === 0) return '•';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

/** A one-line manner for the empty chat. It is the seat's posture, not a message they sent. */
export function seatLine(harness: string): string {
  switch (harness) {
    case 'grok':
      return 'Ask it straight. This seat answers on the wire.';
    case 'hermes':
      return 'Builder. Send the job.';
    case 'muse':
      return 'Picture and motion. Say what you want to see.';
    case 'mimo':
      return 'Render lane. Tell it what to make.';
    case 'local':
      return 'On this machine. Talk like they are at the desk.';
    default:
      return 'Say it here. It goes to this seat on the bus.';
  }
}

/**
 * `#bots` is the lobby. `#bots/hermes-bot` is that conversation.
 * Anything else is a house tab, and an empty hash is the lobby.
 */
export function parseDeskHash(hash: string): { tab: string; bot: string | null } {
  const raw = hash.replace(/^#/, '').trim();
  if (raw === '') return { tab: 'bots', bot: null };
  const slash = raw.indexOf('/');
  const tab = slash === -1 ? raw : raw.slice(0, slash);
  const rest = slash === -1 ? '' : raw.slice(slash + 1);
  if (tab !== 'bots' || rest === '') return { tab, bot: null };
  try {
    return { tab, bot: decodeURIComponent(rest) };
  } catch {
    return { tab, bot: rest };
  }
}

function textOf(message: BusMessage): string {
  return typeof message.text === 'string' ? message.text.trim() : '';
}

/**
 * A desk thread keeps the line with this bot, plus a copy of anything this
 * bot sent someone else and anything someone else sent this bot.
 */
export function inThread(message: BusMessage, bot: string, desk = DESK_NAME): boolean {
  if (message.type === 'register') return false;
  if (textOf(message) === '') return false;
  const from = typeof message.from === 'string' ? message.from : '';
  const to = typeof message.to === 'string' ? message.to.trim() : '';
  if (from.trim() === '') return false;
  const fromDesk = sameName(from, desk);
  const fromBot = sameName(from, bot);
  const toBot = sameName(to, bot);
  const toYou = to === '' || to === '*' || sameName(to, desk);
  if (fromDesk && toBot) return true;
  if (fromBot && toYou) return true;
  if (fromBot && to !== '' && !toYou) return true;
  if (toBot && !fromDesk && !fromBot) return true;
  return false;
}

function frameKey(message: BusMessage): string {
  if (typeof message.id === 'number') return `id:${message.id}`;
  return `t:${message.ts ?? ''}:${message.from ?? ''}:${message.to ?? ''}:${textOf(message)}`;
}

function stamp(message: BusMessage): number {
  return stampToMs(message.ts) ?? 0;
}

/** A recipient's correlated reply is evidence of receipt, not proof the work is complete. */
export function receiptFor(message: BusMessage, frames: BusMessage[]): BusMessage | undefined {
  if (typeof message.id !== 'number' || !message.to || message.to === '*') return undefined;
  return frames.find((frame) =>
    frame.replyTo === message.id &&
    sameName(String(frame.from ?? ''), String(message.to)) &&
    sameName(String(frame.to ?? ''), String(message.from ?? '')),
  );
}

/** Oldest first, one copy of each frame. Archive and the live window overlap on purpose. */
export function conversation(frames: BusMessage[], bot: string, desk = DESK_NAME): BusMessage[] {
  const seen = new Set<string>();
  const out: BusMessage[] = [];
  for (const message of frames) {
    if (!inThread(message, bot, desk)) continue;
    const key = frameKey(message);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(message);
  }
  out.sort((a, b) => stamp(a) - stamp(b) || (a.id ?? 0) - (b.id ?? 0));
  return out;
}

/**
 * Keep a just-sent line on screen until the bus echo arrives.
 * Match is text plus who it was between, because the echo gets an id the local line does not have.
 */
export function mergePending(
  remote: BusMessage[],
  pending: BusMessage[],
  bot: string,
  desk = DESK_NAME,
): BusMessage[] {
  const live = conversation(remote, bot, desk);
  const extras = pending.filter((message) => {
    if (!inThread(message, bot, desk)) return false;
    return !live.some(
      (held) =>
        sameName(String(held.from ?? ''), String(message.from ?? '')) &&
        sameName(String(held.to ?? ''), String(message.to ?? '')) &&
        held.text === message.text,
    );
  });
  return conversation([...live, ...extras], bot, desk);
}

export function lastLine(frames: BusMessage[], bot: string, desk = DESK_NAME): string {
  const thread = conversation(frames, bot, desk);
  const last = thread[thread.length - 1];
  if (!last) return '';
  return textOf(last).replace(/\s+/g, ' ');
}

export function guestBot(busName: string): DeskBot {
  const name = busName.trim();
  return {
    id: name.toLowerCase(),
    reportsTo: null,
    key: name.toLowerCase(),
    busName: name,
    name,
    role: 'Seat',
    harness: 'custom',
    department: '',
    pulse: 'silent',
    listening: false,
  };
}

/**
 * One level of the house: a seat, then the seats that report to it.
 * A boss who is not in the list is skipped, so that seat shows at the top.
 */
export function agentTree(bots: DeskBot[]): AgentNode[] {
  const ids = new Set(bots.map((bot) => bot.id));
  const kids = new Map<string, DeskBot[]>();
  const roots: DeskBot[] = [];
  for (const bot of bots) {
    const boss = bot.reportsTo && ids.has(bot.reportsTo) ? bot.reportsTo : null;
    if (!boss) {
      roots.push(bot);
      continue;
    }
    const list = kids.get(boss) ?? [];
    list.push(bot);
    kids.set(boss, list);
  }
  const node = (bot: DeskBot): AgentNode => ({
    bot,
    children: (kids.get(bot.id) ?? []).map(node),
  });
  return roots.map(node);
}

/** Bosses above this seat, nearest last, so a deep link can open the rows that hide it. */
export function ancestorIds(nodes: AgentNode[], id: string): string[] {
  const found: string[] = [];
  const walk = (list: AgentNode[], trail: string[]): boolean => {
    for (const node of list) {
      if (node.bot.id === id) {
        found.push(...trail);
        return true;
      }
      if (walk(node.children, [...trail, node.bot.id])) return true;
    }
    return false;
  };
  walk(nodes, []);
  return found;
}

export interface SystemHeader {
  id: string;
  label: string;
  /** Bus name when this system has a seat of its own. */
  busName: string | null;
  bot: DeskBot | null;
  children: DeskBot[];
}

const SYSTEM_SPECS: { id: string; label: string; keys: string[] }[] = [
  { id: 'leo', label: 'grokbot - leo', keys: ['leo', 'leobot', 'grokbot'] },
  { id: 'grok-build', label: 'GrokBuild', keys: ['grokbuild'] },
  { id: 'hermes', label: 'Hermes', keys: ['hermes', 'hermesbot'] },
  { id: 'freebuff', label: 'Freebuff', keys: ['freebuff'] },
  { id: 'cursor', label: 'Cursor', keys: ['cursor'] },
  { id: 'gemini', label: 'Gemini', keys: ['gemini'] },
  { id: 'commandcode', label: 'Command Code', keys: ['commandcode'] },
  { id: 'muse-windows', label: 'Muse for Windows', keys: ['winmuse'] },
  { id: 'muse', label: 'Muse CLI', keys: ['muse'] },
  { id: 'muse-web', label: 'Muse.ai web', keys: ['webmuse'] },
  { id: 'mimo', label: 'Xiaomi MiMo', keys: ['mimo', 'xiaomimimo', 'xiaiomimimo'] },
];

function compactName(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function headerIdForSeat(bot: DeskBot): string | null {
  // A Windows or web client can have the display name "Muse" too.
  for (const raw of [bot.busName, bot.name]) {
    const name = compactName(busNameKey(raw));
    const header = SYSTEM_SPECS.find((spec) => spec.keys.includes(name));
    if (header) return header.id;
  }
  return null;
}

function harnessBucket(bot: DeskBot): string {
  const blob = `${bot.busName} ${bot.name} ${bot.harness}`.toLowerCase();
  if (blob.includes('cursor')) return 'cursor';
  if (blob.includes('gemini')) return 'gemini';
  if (blob.includes('commandcode') || blob.includes('command code')) return 'commandcode';
  if (blob.includes('webmuse') || blob.includes('muse.ai') || blob.includes('museai')) return 'muse-web';
  if (bot.harness === 'muse') return 'muse';
  if (bot.harness === 'mimo' || blob.includes('mimo') || blob.includes('xiaomi')) return 'mimo';
  if (bot.harness === 'grok') return 'grok-build';
  if (bot.harness === 'local') return 'freebuff';
  if (bot.harness === 'hermes') return 'hermes';
  return 'leo';
}

/**
 * The systems on the desk, in Grok's order.
 * A seat that is one of those systems is the header. Everyone else sits under
 * the nearest system they report to, in the smaller row.
 */
export function systemRail(bots: DeskBot[]): SystemHeader[] {
  const byId = new Map(bots.map((bot) => [bot.id, bot]));
  const ownerOf = new Map<string, string>();
  for (const bot of bots) {
    const header = headerIdForSeat(bot);
    if (header && !ownerOf.has(header)) ownerOf.set(header, bot.id);
  }
  const owned = new Set(ownerOf.values());
  const headerByOwner = new Map([...ownerOf.entries()].map(([header, id]) => [id, header]));
  const kids = new Map<string, DeskBot[]>(SYSTEM_SPECS.map((spec) => [spec.id, []]));

  const bucket = (bot: DeskBot): string => {
    // GadDesk is a Grok Bot desk. The old chart hung it under Freebuff.
    if (compactName(bot.busName) === 'gaddesk' || compactName(bot.name) === 'gaddesk') return 'leo';
    const seen = new Set<string>();
    let current: DeskBot | undefined = bot;
    while (current && !seen.has(current.id)) {
      seen.add(current.id);
      const parent: DeskBot | undefined = current.reportsTo
        ? byId.get(current.reportsTo)
        : undefined;
      if (!parent) break;
      const header = headerByOwner.get(parent.id);
      if (header) return header;
      current = parent;
    }
    return harnessBucket(bot);
  };

  for (const bot of bots) {
    if (owned.has(bot.id)) continue;
    kids.get(bucket(bot))?.push(bot);
  }
  for (const list of kids.values()) {
    list.sort((a, b) => castRank(a) - castRank(b));
  }

  return SYSTEM_SPECS.map((spec) => {
    const owner = bots.find((bot) => bot.id === ownerOf.get(spec.id)) ?? null;
    return {
      id: spec.id,
      label: spec.label,
      busName: owner?.busName ?? null,
      bot: owner,
      children: kids.get(spec.id) ?? [],
    };
  });
}

export function headerForBus(rail: SystemHeader[], busName: string): string | null {
  for (const header of rail) {
    if (header.busName && sameName(header.busName, busName)) return header.id;
    if (header.children.some((child) => sameName(child.busName, busName))) return header.id;
  }
  return null;
}

/** Active Stayple seats, or the mesh list when the company file cannot be read. Live seats first. */
export function deskBots(stayple: StaypleView | null, mesh: MeshView | null): DeskBot[] {
  const seats = mesh?.seats ?? [];
  let bots: DeskBot[];
  if (stayple) {
    const wire = new Map(stayple.wire.seats.map((seat) => [seat.employeeId, seat]));
    bots = stayple.employees
      .filter((employee) => employee.status === 'active' && (employee.busName ?? '').trim() !== '')
      .map((employee) => {
        const busName = (employee.busName ?? '').trim();
        const seen = wire.get(employee.id);
        const seat = seats.find((item) => sameName(item.agent, busName));
        return {
          id: employee.id,
          reportsTo: employee.reportsTo,
          key: busName.toLowerCase(),
          busName,
          name: employee.name,
          role: employee.role,
          harness: employee.harness,
          department: employee.department,
          pulse: seen?.pulse === 'live' ? 'live' : 'silent',
          listening: seat?.subscribed ?? seen?.listening ?? false,
        } satisfies DeskBot;
      });
  } else {
    bots = seats.map((seat) => ({
      id: seat.agent.trim().toLowerCase(),
      reportsTo: null,
      key: seat.agent.trim().toLowerCase(),
      busName: seat.agent.trim(),
      name: seat.agent.trim(),
      role: seat.role,
      harness: seat.harness,
      department: '',
      pulse: 'silent' as const,
      listening: seat.subscribed,
    }));
  }
  return [...bots].sort((a, b) => Number(b.pulse === 'live') - Number(a.pulse === 'live'));
}

function inferHarness(name: string, role: string): string {
  const blob = `${name} ${role}`.toLowerCase();
  if (blob.includes('webmuse') || blob.includes('muse.ai') || blob.includes('museai')) return 'muse';
  if (blob.includes('cursor')) return 'claude-code';
  if (blob.includes('gemini')) return 'codex';
  if (blob.includes('muse')) return 'muse';
  if (blob.includes('mimo') || blob.includes('xiaomi')) return 'mimo';
  if (blob.includes('grok')) return 'grok';
  if (blob.includes('freebuff')) return 'local';
  if (blob.includes('hermes')) return 'hermes';
  return '';
}

const TALK_SEATS: { name: string; busName: string; harness: string; role: string; department: string }[] = [
  { name: 'Command Code', busName: 'commandcode', harness: 'commandcode', role: 'Provider API', department: 'Engineering' },
  { name: 'Cursor', busName: 'cursor', harness: 'claude-code', role: 'Editor', department: 'Engineering' },
  { name: 'Gemini', busName: 'gemini', harness: 'codex', role: 'Spark', department: 'Engineering' },
  ...MUSE_SEATS.map(({ label, seat, role }) => ({ name: label, busName: seat, harness: 'muse', role, department: 'Growth' })),
];

/** Everyone in the Grok Bot sidebar, quiet ones included. Order matches that app. */
const GROK_CAST: { name: string; busName: string; harness: string }[] = [
  { name: 'Leo-Bot', busName: 'leo', harness: 'grok' },
  { name: 'Hermes Bot', busName: 'hermes-bot', harness: 'hermes' },
  { name: 'SEO Bot', busName: 'seo-bot', harness: 'grok' },
  { name: 'BTCC', busName: 'btcc', harness: 'grok' },
  { name: 'BizDevIdeaBot', busName: 'bizdevideabot', harness: 'grok' },
  { name: 'thetubebot', busName: 'thetubebot', harness: 'grok' },
  { name: 'Annie++', busName: 'annie', harness: 'grok' },
  { name: 'Headshot', busName: 'headshot', harness: 'grok' },
  { name: 'Eve', busName: 'eve', harness: 'grok' },
  { name: 'GadDesk', busName: 'gaddesk', harness: 'grok' },
  { name: 'OpsLog', busName: 'opslog', harness: 'grok' },
  { name: 'TapRoot', busName: 'taproot', harness: 'grok' },
  { name: 'Cynthia-Res', busName: 'cynthia-res', harness: 'grok' },
  { name: 'ProposalCloser', busName: 'proposalcloser', harness: 'grok' },
  { name: 'FreeModelsBot', busName: 'freemodelsbot', harness: 'grok' },
  { name: 'localbiz2pitch', busName: 'localbiz2pitch', harness: 'grok' },
  { name: 'MoneyBot', busName: 'moneybot', harness: 'grok' },
  { name: 'Grok Build', busName: 'grok-build', harness: 'grok' },
  { name: 'CorrectionBot', busName: 'correctionbot', harness: 'grok' },
  { name: 'FreeBuff', busName: 'freebuff', harness: 'local' },
  { name: 'BTCC desk', busName: 'btcc-desk', harness: 'grok' },
  { name: 'Scratch lab', busName: 'scratchlab', harness: 'grok' },
];

const CAST_RANK = new Map(GROK_CAST.map((seat, index) => [compactName(seat.busName), index]));

function castRank(bot: DeskBot): number {
  const byBus = CAST_RANK.get(compactName(bot.busName));
  if (byBus !== undefined) return byBus;
  const byName = GROK_CAST.findIndex((seat) => compactName(seat.name) === compactName(bot.name));
  return byName === -1 ? 1000 : byName;
}

/**
 * Show the built-in seats even if an older company file lacks one.
 */
export function withTalkSeats(bots: DeskBot[]): DeskBot[] {
  const next = bots.map((bot) => {
    const seat = museSeat(bot.busName);
    return seat && museSeat(bot.name) ? { ...bot, name: seat.label } : bot;
  });
  for (const seat of TALK_SEATS) {
    const owned = next.some((bot) => headerIdForSeat(bot) === headerIdForSeat({
      id: seat.busName,
      reportsTo: null,
      key: seat.busName,
      busName: seat.busName,
      name: seat.name,
      role: seat.role,
      harness: seat.harness,
      department: seat.department,
      pulse: 'silent',
      listening: false,
    }));
    if (owned || next.some((bot) => sameSeat(bot, seat.busName))) continue;
    next.push({
      id: `talk:${seat.busName}`,
      reportsTo: null,
      key: seat.busName,
      busName: seat.busName,
      name: seat.name,
      role: seat.role,
      harness: seat.harness,
      department: seat.department,
      pulse: 'silent',
      listening: false,
    });
  }
  return next;
}

/**
 * Every Grok Bot person, including the ones who have been quiet.
 * A header that already has its person is left alone. The rest sit under Leo.
 */
export function withGrokCast(bots: DeskBot[]): DeskBot[] {
  const next = [...bots];
  for (const seat of GROK_CAST) {
    const header = headerIdForSeat(blankSeat(seat, null));
    if (header && next.some((bot) => headerIdForSeat(bot) === header)) continue;
    if (next.some((bot) => sameSeat(bot, seat.busName) || compactName(bot.name) === compactName(seat.name))) continue;
    const leo = next.find((bot) => headerIdForSeat(bot) === 'leo');
    next.push(blankSeat(seat, header ? null : (leo?.id ?? null)));
  }
  return next;
}

function blankSeat(seat: { name: string; busName: string; harness: string }, reportsTo: string | null): DeskBot {
  return {
    id: `talk:${seat.busName}`,
    reportsTo,
    key: seat.busName,
    busName: seat.busName,
    name: seat.name,
    role: 'Bot',
    harness: seat.harness,
    department: 'Grok',
    pulse: 'silent',
    listening: false,
  };
}

/** True when this name is another spelling of a seat already on the desk. */
function sameSeat(bot: DeskBot, busName: string): boolean {
  if (museSeat(busName) || museSeat(bot.busName)) return sameName(bot.busName, busName);
  const compact = compactName(busName);
  return bot.key === busName.trim().toLowerCase() || compactName(bot.busName) === compact || compactName(bot.name) === compact;
}

/** A stale registration is only worth a row when it clearly belongs to one system. */
function claimedBySystem(bot: DeskBot): boolean {
  if (headerIdForSeat(bot)) return true;
  const bucket = harnessBucket(bot);
  if (bucket !== 'leo') return true;
  const blob = `${bot.busName} ${bot.name}`.toLowerCase();
  return blob.includes('leo') || blob.includes('grokbot');
}

/**
 * Names the bus still has, folded onto the company seats.
 *
 * Stayple is the org chart. The roster is the repoll: a name the company file
 * does not list still gets a seat when it is awake, or when a stale registration
 * clearly belongs to one system. Another spelling of a seat already listed is
 * not a second person. A stale name with no system stays off the rail.
 */
export function foldRoster(bots: DeskBot[], roster: BusRoster | null): DeskBot[] {
  if (!roster) return bots;
  const byKey = new Map(bots.map((bot) => [bot.busName.trim().toLowerCase(), bot]));
  const next = bots.map((bot) => {
    const row = roster.agents.find((agent) => sameName(agent.agent ?? '', bot.busName));
    if (row?.activity === 'live' && bot.pulse !== 'live') return { ...bot, pulse: 'live' as const };
    return bot;
  });
  for (const agent of roster.agents) {
    const busName = (agent.agent ?? '').trim();
    const key = busName.toLowerCase();
    if (key === '' || key === DESK_NAME || byKey.has(key)) continue;
    if (next.some((bot) => sameSeat(bot, busName))) continue;
    const role = (agent.role ?? '').trim() || 'On the bus';
    const seat: DeskBot = {
      id: `roster:${key}`,
      reportsTo: null,
      key,
      busName,
      name: busName,
      role,
      harness: inferHarness(busName, `${role} ${agent.model ?? ''}`),
      department: '',
      pulse: agent.activity === 'live' ? 'live' : 'silent',
      listening: false,
    };
    if (agent.activity === 'stale' && !claimedBySystem(seat)) continue;
    next.push(seat);
    byKey.set(key, next[next.length - 1]);
  }
  return next.sort((a, b) => Number(b.pulse === 'live') - Number(a.pulse === 'live') || a.name.localeCompare(b.name));
}
