import { capabilityHits } from './topics.js';
import type { Card, CardItem, ConversationRow, MemberRow, TenantRow } from './types.js';

/**
 * The components of connecture, as people you can text.
 *
 * Every part of this machine already has a page — the wire, the vault, the
 * inbox, the gate, the connector hub, the company. A page answers "what is the
 * state of everything", which is the wrong shape for the question a person
 * actually has mid-conversation: "why hasn't Hermes got my message?". So each
 * component is also a member. Ask it in its own chat, summon it into any chat
 * with an @, or leave it alone and it pitches in when a line is clearly about
 * it.
 *
 * Two rules keep that from turning into chatter:
 *
 *   1. **A service only ever reports live state.** No model, no memory of its
 *      own, nothing it could get wrong by guessing. If it has nothing true to
 *      add it returns null and says nothing.
 *   2. **Volunteering has a higher bar than being asked.** `direct: false`
 *      means nobody addressed this service; it answers only when the line is
 *      unmistakably its subject, and the caller rate-limits it per chat.
 */

export interface ServiceAsk {
  text: string;
  /** Content words of the line, folded. */
  words: string[];
  /** True when the service was asked by name or in its own chat. */
  direct: boolean;
  tenant: TenantRow;
  conversation: ConversationRow;
  sender: MemberRow;
}

export interface ServiceAnswer {
  text: string;
  card?: Card;
}

export interface WireRead {
  state: 'up' | 'down' | 'unknown';
  queued: number;
  oldestQueuedAt: string | null;
  lastOkAt: string | null;
  lastError: string | null;
}

export interface VaultMatch {
  path: string;
  line: number;
  text: string;
}

export interface MailroomRead {
  running: boolean;
  subscriptions: number;
  pending: { agent: string; pending: number }[];
}

export interface GateRead {
  state: 'up' | 'down' | 'unknown';
  detail: string;
  port: number;
  publicUrl: string | null;
  reachable: boolean | null;
  tokens: { active: number; revoked: number };
}

export interface ConnectorRead {
  id: string;
  name: string;
  status: string;
  enabled: boolean;
}

export interface CompanyRead {
  name: string;
  mission: string;
  employees: number;
  done: number;
  gated: number;
  open: { title: string; status: string; assignee: string | null; gated: boolean }[];
}

/** One earlier line from another chat that bears on the current one. */
export interface MemoryHit {
  conversationId: string;
  title: string;
  sender: string;
  text: string;
  at: string;
  /** Shared content words. */
  topics: string[];
}

export interface FloorRead {
  headline: string;
  /** "Gemini — answering Desk in Launch" lines, most recent first. */
  doing: { name: string; summary: string }[];
  chats: { conversationId: string; title: string; topics: string[]; last: string; at: string }[];
}

export interface LedgerRead {
  outgoing: { title: string; kind: string; where: string; expiresAt: string | null }[];
  incoming: { title: string; kind: string; where: string; from: string; expiresAt: string | null }[];
  spaces: { title: string; tenants: string[] }[];
}

/**
 * Everything a service may look at. Injected, so the services are testable
 * without a bus, a vault or a gate, and so none of them can reach further than
 * what is listed here.
 */
export interface ServiceReaders {
  now(): number;
  wire(): WireRead;
  /** Where the notes are, or null when there is no vault to read. */
  vaultRoot(): string | null;
  /** Throws with a readable message when there is no vault. */
  vault(query: string, limit: number): { root: string; matches: VaultMatch[] };
  mailroom(): MailroomRead;
  gate(): Promise<GateRead>;
  connectors(): ConnectorRead[];
  company(): CompanyRead;
  floor(tenantId: string): FloorRead;
  memory(tenantId: string, conversationId: string, words: string[]): MemoryHit[];
  helpers(tenantId: string, words: string[]): { name: string; reason: string }[];
  ledger(tenantId: string): LedgerRead;
}

export interface ServiceDef {
  handle: string;
  name: string;
  role: string;
  color: string;
  /** True for the parts of this machine. Hosted tenants do not get them. */
  homeOnly: boolean;
  /** Shown in the details pane, and matched against a line to decide relevance. */
  capabilities: string[];
  /** Whether the component is up, when that is knowable. */
  up?: (r: ServiceReaders) => boolean;
  answer(ask: ServiceAsk, r: ServiceReaders): Promise<ServiceAnswer | null> | ServiceAnswer | null;
}

export function ago(iso: string | null, now: number): string {
  if (!iso) return 'never';
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return 'unknown';
  const s = Math.max(0, Math.round((now - then) / 1000));
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))}m ago`;
  if (s < 86_400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86_400)}d ago`;
}

function until(iso: string | null, now: number): string {
  if (!iso) return 'no expiry';
  const s = Math.round((Date.parse(iso) - now) / 1000);
  if (!Number.isFinite(s)) return 'no expiry';
  if (s <= 0) return 'expired';
  if (s < 3600) return `expires in ${Math.max(1, Math.round(s / 60))}m`;
  if (s < 172_800) return `expires in ${Math.round(s / 3600)}h`;
  return `expires in ${Math.round(s / 86_400)}d`;
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

function clip(text: string, max = 140): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** Does the line touch this service's subject at all? */
function about(ask: ServiceAsk, def: Pick<ServiceDef, 'capabilities'>): boolean {
  return capabilityHits(ask.words, def.capabilities).length > 0;
}

// ------------------------------------------------------------------- wire

const wire: ServiceDef = {
  handle: 'wire',
  name: 'Wire',
  role: 'The bus link',
  color: '#3ad1c0',
  homeOnly: true,
  capabilities: ['wire', 'bus', 'outbox', 'queue', 'queued', 'delivered', 'delivery', 'offline', 'link', 'aibus'],
  up: (r) => r.wire().state !== 'down',
  answer(ask, r) {
    if (!ask.direct && !about(ask, wire)) return null;
    const w = r.wire();
    const now = r.now();
    const tone: Card['tone'] = w.state === 'up' ? (w.queued > 0 ? 'warn' : 'ok') : w.state === 'down' ? 'bad' : 'info';
    const text =
      w.state === 'up'
        ? w.queued > 0
          ? `The wire is up and draining — ${plural(w.queued, 'message')} still queued.`
          : 'The wire is up. Nothing is waiting to leave.'
        : w.state === 'down'
          ? `The wire is down. ${w.queued > 0 ? `${plural(w.queued, 'message')} queued here and will leave when it is back.` : 'Sends queue here and leave when it is back.'}`
          : 'The wire has not been probed yet.';
    return {
      text,
      card: {
        title: 'Wire',
        tone,
        rows: [
          { label: 'Link', value: w.state },
          { label: 'Outbox', value: w.queued > 0 ? `${w.queued} queued · oldest ${ago(w.oldestQueuedAt, now)}` : 'empty' },
          { label: 'Last answered', value: ago(w.lastOkAt, now) },
          ...(w.lastError ? [{ label: 'Last error', value: clip(w.lastError, 160) }] : []),
        ],
        footer: 'A queued line is still filed for whoever it was addressed to, so they hear it now.',
      },
    };
  },
};

// ------------------------------------------------------------------ vault

const vault: ServiceDef = {
  handle: 'vault',
  name: 'Vault',
  role: 'The notes',
  color: '#c4b5fd',
  homeOnly: true,
  capabilities: ['vault', 'note', 'obsidian', 'wrote', 'written', 'document', 'doc', 'remember'],
  up: (r) => r.vaultRoot() !== null,
  answer(ask, r) {
    // The subject words are what gets searched; "vault" and "note" are how the
    // question was put, not what it is about.
    const terms = ask.words.filter((w) => !vault.capabilities.includes(w)).slice(0, 4);
    if (terms.length === 0) {
      if (!ask.direct) return null;
      return { text: 'Tell me what to look for and I will search the notes. Try a word or two.' };
    }
    const byPath = new Map<string, { hits: Set<string>; line: string }>();
    let root = '';
    try {
      for (const term of terms) {
        const found = r.vault(term, 12);
        root = found.root;
        for (const match of found.matches) {
          const entry = byPath.get(match.path) ?? { hits: new Set<string>(), line: match.text };
          entry.hits.add(term);
          byPath.set(match.path, entry);
        }
      }
    } catch (err) {
      if (!ask.direct) return null;
      return {
        text: 'I cannot reach the notes.',
        card: {
          title: 'Vault',
          tone: 'warn',
          rows: [{ label: 'Problem', value: clip(err instanceof Error ? err.message : String(err), 220) }],
        },
      };
    }
    const ranked = [...byPath.entries()].sort((a, b) => b[1].hits.size - a[1].hits.size).slice(0, 5);
    // Volunteering needs a note that matches more than one word of the line,
    // or the only word there was: a single common word hits half the vault.
    const strong = ranked.filter(([, entry]) => entry.hits.size >= Math.min(2, terms.length));
    if (!ask.direct && strong.length === 0) return null;
    const shown = ask.direct ? ranked : strong;
    if (shown.length === 0) return { text: `Nothing in the notes mentions ${terms.join(', ')}.` };
    const items: CardItem[] = shown.map(([path, entry]) => ({
      title: path.replace(/\.md$/i, ''),
      detail: clip(entry.line, 160),
    }));
    return {
      text: `${plural(shown.length, 'note')} on ${terms.join(', ')}.`,
      card: {
        title: 'Vault',
        tone: 'info',
        rows: [{ label: 'Searched', value: terms.join(' · ') }],
        items,
        footer: `From ${root}. Share one into this chat from the + menu.`,
      },
    };
  },
};

// --------------------------------------------------------------- mailroom

const mailroom: ServiceDef = {
  handle: 'mailroom',
  name: 'Mailroom',
  role: 'Retained mail',
  color: '#f5b544',
  homeOnly: true,
  capabilities: ['inbox', 'mailroom', 'mail', 'pending', 'waiting', 'unread', 'subscription', 'subscribed'],
  answer(ask, r) {
    if (!ask.direct && !about(ask, mailroom)) return null;
    const m = r.mailroom();
    const waiting = m.pending.filter((p) => p.pending > 0).sort((a, b) => b.pending - a.pending);
    const total = waiting.reduce((sum, p) => sum + p.pending, 0);
    if (!ask.direct && total === 0) return null;
    return {
      text: total === 0 ? 'Nobody has mail waiting.' : `${plural(total, 'message')} waiting across ${plural(waiting.length, 'inbox', 'inboxes')}.`,
      card: {
        title: 'Mailroom',
        tone: total > 50 ? 'warn' : 'info',
        rows: [
          { label: 'Delivery loop', value: m.running ? 'running' : 'stopped' },
          { label: 'Subscribed', value: String(m.subscriptions) },
          ...waiting.slice(0, 6).map((p) => ({ label: p.agent, value: `${p.pending} waiting` })),
        ],
        footer: 'Reading consumes nothing. Only Take removes mail.',
      },
    };
  },
};

// ------------------------------------------------------------------- gate

const gate: ServiceDef = {
  handle: 'gate',
  name: 'Gate',
  role: 'The published door',
  color: '#f06a5c',
  homeOnly: true,
  capabilities: ['gate', 'tunnel', 'token', 'published', 'public', 'endpoint', 'cloudflare', 'access'],
  async answer(ask, r) {
    if (!ask.direct && !about(ask, gate)) return null;
    const g = await r.gate();
    const published = g.publicUrl !== null;
    const tone: Card['tone'] = !published ? 'info' : g.state === 'up' && g.reachable !== false ? 'ok' : 'bad';
    const text = !published
      ? 'Nothing is published. Everything here stays on this machine.'
      : g.state === 'up'
        ? g.reachable === false
          ? 'The gate is up, but the public address is not answering.'
          : 'The gate is up and the public address answers.'
        : 'The gate is down, so the public address reaches nothing.';
    return {
      text,
      card: {
        title: 'Gate',
        tone,
        rows: [
          { label: 'Gate', value: `${g.state} · port ${g.port}` },
          { label: 'Public address', value: g.publicUrl ?? 'not published' },
          { label: 'Tokens', value: `${g.tokens.active} active · ${g.tokens.revoked} revoked` },
        ],
        footer: 'Messages are never published: chats stay behind the gate unless a token carries the chat scope.',
      },
    };
  },
};

// ------------------------------------------------------------- connectors

const connectors: ServiceDef = {
  handle: 'connectors',
  name: 'Connectors',
  role: 'The hub',
  color: '#86efac',
  homeOnly: true,
  capabilities: ['connector', 'connected', 'connection', 'integration', 'credential', 'key', 'provider'],
  answer(ask, r) {
    const all = r.connectors();
    const named = all.filter((c) => ask.words.includes(c.id.toLowerCase()) || ask.words.includes(c.name.toLowerCase()));
    // Unasked, a connector has to be both named and the subject: "is anthropic
    // connected?" qualifies, a passing mention of Cloudflare does not.
    if (!ask.direct && !(about(ask, connectors) && named.length > 0)) return null;
    const enabled = all.filter((c) => c.enabled);
    const ready = enabled.filter((c) => c.status === 'ready');
    const attention = enabled.filter((c) => c.status !== 'ready');
    const shown = named.length > 0 ? named : attention;
    return {
      text:
        named.length > 0
          ? named.map((c) => `${c.name} is ${c.status}${c.enabled ? '' : ' and switched off'}.`).join(' ')
          : attention.length === 0
            ? `${plural(ready.length, 'connector')} switched on, all ready.`
            : `${plural(attention.length, 'connector')} switched on but not ready.`,
      card: {
        title: 'Connectors',
        tone: attention.length > 0 && named.length === 0 ? 'warn' : 'info',
        rows: [
          { label: 'Switched on', value: String(enabled.length) },
          { label: 'Ready', value: String(ready.length) },
          { label: 'Known', value: String(all.length) },
        ],
        items: shown.slice(0, 6).map((c) => ({ title: c.name, detail: `${c.status}${c.enabled ? '' : ' · off'}` })),
      },
    };
  },
};

// ---------------------------------------------------------------- company

const company: ServiceDef = {
  handle: 'company',
  name: 'Company',
  role: 'Stayple',
  color: '#93c5fd',
  homeOnly: true,
  capabilities: ['ticket', 'stayple', 'company', 'assigned', 'blocked', 'goal', 'hire', 'employee', 'backlog'],
  answer(ask, r) {
    if (!ask.direct && !about(ask, company)) return null;
    const c = r.company();
    if (!ask.direct && c.open.length === 0) return null;
    return {
      text:
        c.open.length === 0
          ? 'No open tickets.'
          : `${plural(c.open.length, 'open ticket')}${c.gated > 0 ? `, ${c.gated} waiting on a person` : ''}.`,
      card: {
        title: c.name || 'Company',
        tone: c.gated > 0 ? 'warn' : 'info',
        rows: [
          { label: 'Seats', value: String(c.employees) },
          { label: 'Open', value: String(c.open.length) },
          { label: 'Needs a person', value: String(c.gated) },
          { label: 'Done', value: String(c.done) },
        ],
        items: c.open.slice(0, 6).map((t) => ({
          title: t.title,
          detail: `${t.status}${t.assignee ? ` · ${t.assignee}` : ' · unassigned'}${t.gated ? ' · needs a person' : ''}`,
        })),
        ...(c.mission ? { footer: c.mission } : {}),
      },
    };
  },
};

// -------------------------------------------------------------- concierge

/**
 * The one member whose subject is the other chats. It is how "every chat
 * knows what the others are doing" becomes something you can ask, and it is
 * the member that speaks up when a question was already answered elsewhere.
 */
const concierge: ServiceDef = {
  handle: 'concierge',
  name: 'Concierge',
  role: 'Knows the floor',
  color: '#0a84ff',
  homeOnly: false,
  capabilities: ['pulse', 'floor', 'recap', 'summary', 'overview', 'catch-up', 'status', 'happening'],
  answer(ask, r) {
    const now = r.now();
    const hits = r.memory(ask.tenant.id, ask.conversation.id, ask.words);
    if (!ask.direct) {
      // Unasked, only a real match is worth interrupting for: most of the line's
      // subject has to have come up somewhere else.
      const need = Math.max(2, Math.ceil(ask.words.length * 0.6));
      const strong = hits.filter((h) => h.topics.length >= need);
      if (strong.length === 0) return null;
      return {
        text: `This came up in ${strong[0].title}.`,
        card: {
          title: 'Already on the floor',
          tone: 'info',
          rows: [{ label: 'Matches', value: strong[0].topics.join(' · ') }],
          items: strong.slice(0, 3).map((h) => ({
            title: `${h.sender} in ${h.title} · ${ago(h.at, now)}`,
            detail: clip(h.text, 200),
            href: `#messages/${h.conversationId}`,
          })),
        },
      };
    }
    if (/\bwho\b/i.test(ask.text) && ask.words.length > 0) {
      const helpers = r.helpers(ask.tenant.id, ask.words);
      if (helpers.length > 0) {
        return {
          text: `${helpers[0].name} is the closest fit.`,
          card: {
            title: 'Who could help',
            tone: 'info',
            rows: [{ label: 'For', value: ask.words.slice(0, 5).join(' · ') }],
            items: helpers.slice(0, 5).map((h) => ({ title: h.name, detail: h.reason })),
            footer: 'Mention any of them with @ to bring them into a chat.',
          },
        };
      }
    }
    if (hits.length > 0 && !/\b(pulse|floor|everyone|everybody|catch|recap|happening|status|doing)\b/i.test(ask.text)) {
      return {
        text: `Here is where ${ask.words.slice(0, 3).join(', ')} came up.`,
        card: {
          title: 'Across the chats',
          tone: 'info',
          rows: [{ label: 'Looked for', value: ask.words.slice(0, 5).join(' · ') }],
          items: hits.slice(0, 5).map((h) => ({
            title: `${h.sender} in ${h.title} · ${ago(h.at, now)}`,
            detail: clip(h.text, 200),
            href: `#messages/${h.conversationId}`,
          })),
        },
      };
    }
    const floor = r.floor(ask.tenant.id);
    return {
      text: floor.headline,
      card: {
        title: 'The floor',
        tone: 'info',
        rows: floor.doing.slice(0, 6).map((d) => ({ label: d.name, value: d.summary })),
        items: floor.chats.slice(0, 6).map((c) => ({
          title: `${c.title} · ${ago(c.at, now)}`,
          detail: `${c.topics.length > 0 ? `${c.topics.slice(0, 4).join(' · ')} — ` : ''}${clip(c.last, 120)}`,
          href: `#messages/${c.conversationId}`,
        })),
        ...(floor.chats.length === 0 ? { footer: 'No chat has had a line in the last day.' } : {}),
      },
    };
  },
};

// ----------------------------------------------------------------- ledger

const ledger: ServiceDef = {
  handle: 'ledger',
  name: 'Ledger',
  role: 'What is shared, and with whom',
  color: '#ffd60a',
  homeOnly: false,
  capabilities: ['share', 'shared', 'sharing', 'grant', 'revoke', 'withdraw', 'expire', 'tenant', 'space', 'dataset'],
  answer(ask, r) {
    if (!ask.direct && !about(ask, ledger)) return null;
    const l = r.ledger(ask.tenant.id);
    const now = r.now();
    if (!ask.direct && l.outgoing.length + l.incoming.length === 0) return null;
    const soon = [...l.outgoing, ...l.incoming].filter((s) => {
      if (!s.expiresAt) return false;
      const left = Date.parse(s.expiresAt) - now;
      return left > 0 && left < 86_400_000;
    }).length;
    const items: CardItem[] = [
      ...l.outgoing.slice(0, 4).map((s) => ({
        title: `${s.title} → ${s.where}`,
        detail: `${s.kind} · shared by us · ${until(s.expiresAt, now)}`,
      })),
      ...l.incoming.slice(0, 4).map((s) => ({
        title: `${s.title} ← ${s.from}`,
        detail: `${s.kind} · in ${s.where} · ${until(s.expiresAt, now)}`,
      })),
    ];
    return {
      text:
        l.outgoing.length + l.incoming.length === 0
          ? 'Nothing is shared in either direction right now.'
          : `${plural(l.outgoing.length, 'thing')} shared out, ${l.incoming.length} shared with us.`,
      card: {
        title: `${ask.tenant.name} ledger`,
        tone: soon > 0 ? 'warn' : 'info',
        rows: [
          { label: 'Shared by us', value: String(l.outgoing.length) },
          { label: 'Shared with us', value: String(l.incoming.length) },
          { label: 'Spaces', value: l.spaces.length === 0 ? 'none' : l.spaces.map((s) => `${s.title} (${s.tenants.join(', ')})`).join(' · ') },
          ...(soon > 0 ? [{ label: 'Expiring today', value: String(soon) }] : []),
        ],
        items,
        footer: 'Withdrawing a share erases its contents here. Revoking a tenant withdraws everything it shared.',
      },
    };
  },
};

export const SERVICES: readonly ServiceDef[] = [concierge, ledger, wire, vault, mailroom, gate, connectors, company];

export function serviceByHandle(handle: string): ServiceDef | undefined {
  return SERVICES.find((def) => def.handle === handle);
}

/** The services a tenant has: everything on the home tenant, the tenant-level ones elsewhere. */
export function servicesFor(home: boolean): ServiceDef[] {
  return SERVICES.filter((def) => home || !def.homeOnly);
}
