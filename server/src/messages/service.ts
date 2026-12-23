import { busNameKey } from '../services/muse-seats.js';
import { namedSeat } from '../services/seats.js';
import {
  colorFor,
  DESK_HANDLE,
  ensureHome,
  ensureServices,
  syncLocal,
  syncRoster,
  wireMember,
  type DirectorySources,
} from './directory.js';
import { Hub, type Audience } from './hub.js';
import { laneOf, type LanePort } from './lanes.js';
import {
  ago,
  serviceByHandle,
  servicesFor,
  type FloorRead,
  type LedgerRead,
  type MemoryHit,
  type ServiceAnswer,
  type ServiceReaders,
} from './services.js';
import { compactName, StoreError, type MessageStore } from './store.js';
import { WEEK } from './muse.js';
import {
  busWatercoolerClientId,
  isWatercoolerTopic,
  watercoolerEchoMid,
  watercoolerEchoPayload,
  watercoolerEchoPostId,
  watercoolerEchoPostIdFromPayload,
} from './watercooler-bridge.js';
import { capabilityHits, isQuestion, keywords, overlap, topicsOf } from './topics.js';
import type {
  Activity,
  ClaimAction,
  ConversationDetail,
  ConversationRow,
  ConversationSummary,
  Grant,
  InboxPage,
  Member,
  MemberRow,
  Message,
  MessageKind,
  MessagePayload,
  MessageRow,
  PitchOffer,
  Presence,
  Pulse,
  RelatedRef,
  ReplyThread,
  SearchHit,
  Share,
  ShareKind,
  ShareRow,
  Tapback,
  Tenant,
  TenantRow,
  VaultHit,
} from './types.js';

/**
 * Messages: the part that makes a set of chats behave like one floor.
 *
 * The store keeps lines and the hub fans them out; this is everything in
 * between — who a line is addressed to, who answers it, who pitches in
 * unasked, which other chats ought to hear about it, and what leaves on the
 * wire. Four rules shape nearly every method here:
 *
 *   1. **A person asks, a member answers.** Lanes run only for a line a human
 *      wrote. An agent's line never makes this hub compose a reply for
 *      another agent — that is how two bots end up talking to each other
 *      forever, and the bus has been there before.
 *   2. **Services never answer services, and only answer their own tenant.**
 *      The first rule stops loops; the second stops a guest in a space from
 *      asking the host's vault a question.
 *   3. **Nothing crosses a tenant by inference.** An awareness notice, a
 *      concierge quote, or the brief an agent is handed may only draw on a
 *      chat that everyone reading the result is already allowed to see.
 *   4. **The store is written first, the wire second.** A line exists here
 *      before it is on the bus, under an id this hub chose, so the echo that
 *      comes back is recognised instead of filed twice.
 */

const LIVE_MS = 10 * 60_000;
const IDLE_MS = 6 * 60 * 60_000;
/** A service that volunteered in a chat waits this long before doing it again. */
export const PITCH_COOLDOWN_MS = 2 * 60_000;
/** One awareness notice per pair of chats per half hour. */
export const AWARE_COOLDOWN_MS = 30 * 60_000;
/** A chat is "in motion" if it has had a line in the last day. */
const ACTIVE_WINDOW_MS = 24 * 60 * 60_000;
/** A bus frame older than this is history: imported, never acted on, never unread. */
const HISTORY_AGE_MS = 2 * 60_000;
/** How far back another chat's line still counts as bearing on this one. */
const MEMORY_WINDOW_MS = 14 * 24 * 60 * 60_000;
/** An offer to pitch in is about the latest line, while it is still the topic. */
const OFFER_WINDOW_MS = 30 * 60_000;
const MAX_TEXT = 8000;

export interface WirePost {
  from: string;
  to: string;
  topic: string;
  text: string;
  mid: string;
  replyTo?: number;
  thread?: string;
  payload?: unknown;
}

export interface WireSend {
  delivered: boolean;
  queued: boolean;
  id: number | null;
  mid: string;
}

/** How a line leaves for the bus. Never throws for a bus that is down: that is `queued`. */
export interface WirePort {
  send(post: WirePost): Promise<WireSend>;
}

/** A frame as the bus, its archive, or the outbox hands it over. */
export interface WireFrame {
  id?: number;
  type?: string;
  from?: string;
  to?: string;
  topic?: string;
  text?: string;
  ts?: number;
  agent?: string;
  mid?: string;
  replyTo?: number;
  thread?: string;
  queued?: boolean;
  payload?: unknown;
}

/** The reads that touch this machine. The rest of `ServiceReaders` Messages answers itself. */
export type MachineReaders = Pick<
  ServiceReaders,
  'wire' | 'vaultRoot' | 'vault' | 'mailroom' | 'gate' | 'connectors' | 'company'
> & {
  /** One note's text, for sharing it. Throws when the path is not a readable note. */
  note(path: string): { path: string; body: string };
  /** Agents that hold a live token with the chat scope: bus names or addresses. They answer for themselves. */
  remote(): string[];
};

/** A machine with nothing on it — what a test, or a tenant with no machine, sees. */
export const NO_MACHINE: MachineReaders = {
  wire: () => ({ state: 'unknown', queued: 0, oldestQueuedAt: null, lastOkAt: null, lastError: null }),
  vaultRoot: () => null,
  vault: () => {
    throw new Error('no vault is configured');
  },
  note: () => {
    throw new Error('no vault is configured');
  },
  remote: () => [],
  mailroom: () => ({ running: false, subscriptions: 0, pending: [] }),
  gate: async () => ({ state: 'unknown', detail: '', port: 0, publicUrl: null, reachable: null, tokens: { active: 0, revoked: 0 } }),
  connectors: () => [],
  company: () => ({ name: '', mission: '', employees: 0, done: 0, gated: 0, open: [] }),
};

export interface MessagesDeps {
  store: MessageStore;
  hub?: Hub;
  now?: () => number;
  wire?: WirePort | null;
  lanes?: LanePort;
  machine?: Partial<MachineReaders>;
  /** Ids for outbound bus frames. Injected so a test can predict them. */
  mint?: () => string;
  log?: (line: string) => void;
}

interface Said {
  duplicate?: boolean;
  row: MessageRow;
  queued: boolean;
  /** Bus id of the frame sent to each wire name, null while queued. */
  busIds: Map<string, number | null>;
}

function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function listNames(names: readonly string[]): string {
  if (names.length === 0) return 'Nobody';
  if (names.length === 1) return names[0];
  if (names.length === 2) return `${names[0]} & ${names[1]}`;
  if (names.length === 3) return `${names[0]}, ${names[1]} & ${names[2]}`;
  return `${names[0]}, ${names[1]} & ${names.length - 2} more`;
}

function lowerFirst(text: string): string {
  return text === '' ? text : text[0].toLowerCase() + text.slice(1);
}

let midCounter = 0;
function defaultMint(): string {
  midCounter += 1;
  return `c-${Date.now().toString(36)}-${midCounter.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export class Messages {
  readonly store: MessageStore;
  readonly hub: Hub;
  private readonly now: () => number;
  private wire: WirePort | null;
  private readonly lanes: LanePort;
  private readonly machine: MachineReaders;
  private readonly mint: () => string;
  private readonly log: (line: string) => void;
  private readonly background = new Set<Promise<unknown>>();
  private readonly topicCache = new Map<string, { seq: number; topics: string[] }>();

  constructor(deps: MessagesDeps) {
    this.store = deps.store;
    this.now = deps.now ?? (() => Date.now());
    this.hub = deps.hub ?? new Hub({ now: this.now });
    this.wire = deps.wire ?? null;
    this.lanes = deps.lanes ?? { reply: async () => null };
    this.machine = { ...NO_MACHINE, ...deps.machine };
    this.mint = deps.mint ?? defaultMint;
    this.log = deps.log ?? ((line) => console.error(line));
  }

  private iso(ms = this.now()): string {
    return new Date(ms).toISOString();
  }

  /** Run something after the response has gone, and keep a handle so `idle()` can wait for it. */
  private track(work: Promise<unknown>): void {
    const guarded = work.catch((err) => {
      this.log(`[messages] ${err instanceof Error ? err.message : String(err)}`);
    });
    this.background.add(guarded);
    void guarded.finally(() => this.background.delete(guarded));
  }

  /** Resolves when every reply, pitch-in and notice set off so far has settled. For tests and shutdown. */
  async idle(): Promise<void> {
    while (this.background.size > 0) await Promise.allSettled([...this.background]);
  }

  attachWire(wire: WirePort | null): void {
    this.wire = wire;
  }

  // ---------------------------------------------------------------- tenants

  home(): TenantRow {
    const home = this.store.home();
    if (!home) throw new StoreError('the home tenant has not been set up', 404);
    return home;
  }

  /** A slug, an id, or nothing — nothing means the home tenant. */
  resolveTenant(key?: string | null): TenantRow {
    if (key === undefined || key === null || key.trim() === '') return this.home();
    const tenant = this.store.tenant(key);
    if (!tenant) throw new StoreError(`no such tenant: ${key}`, 404);
    return tenant;
  }

  /** The member who acts for a tenant in the UI: its owner. */
  viewer(tenantKey?: string | null): MemberRow {
    return this.store.ownerOf(this.resolveTenant(tenantKey).id);
  }

  tenantView(row: TenantRow): Tenant {
    return {
      id: row.id,
      slug: row.slug,
      name: row.name,
      color: row.color,
      home: row.home,
      owner: `${row.slug}/${row.ownerHandle}`,
      memberCount: this.store.memberCount(row.id),
      createdAt: row.createdAt,
    };
  }

  tenants(): Tenant[] {
    return this.store.tenants().map((row) => this.tenantView(row));
  }

  /**
   * A new tenant arrives usable: an owner, its Everyone channel, its concierge
   * and ledger, and one line from the concierge saying what it is for.
   */
  createTenant(input: { name: string; slug?: string; color?: string; ownerName?: string }): Tenant {
    const row = this.store.createTenant({ ...input, ownerHandle: 'owner' });
    ensureServices(this.store, row);
    this.welcome(row);
    return this.tenantView(row);
  }

  /** The concierge's first line to a tenant's owner. Idempotent: it is only ever said once. */
  private welcome(tenant: TenantRow): void {
    const owner = this.store.ownerOf(tenant.id);
    const concierge = this.store.member(`${tenant.slug}/concierge`);
    if (!concierge) return;
    const chat = this.store.directBetween(tenant.id, owner.id, concierge.id) as ConversationRow;
    if (chat.lastSeq > 0) return;
    const { message } = this.store.append(chat.id, {
      sender: concierge.id,
      kind: 'text',
      text:
        'I keep track of what every chat here is doing. Ask me “what is everyone doing?” or “who can help with pricing?”, ' +
        'or bring me into any chat with @concierge. When a question has already come up somewhere else, I will say so.',
    });
    this.announce(chat, message);
  }

  /**
   * Bring the home tenant's cast up to date with the seats and the org chart,
   * and make sure every tenant has its services. Safe to run on a timer.
   */
  bootstrap(sources: DirectorySources): TenantRow {
    const home = ensureHome(this.store, sources);
    const created = syncLocal(this.store, sources);
    for (const tenant of this.store.tenants()) {
      ensureServices(this.store, tenant);
      this.welcome(tenant);
    }
    for (const member of created) this.announceMember(member);
    return home;
  }

  /** Fold the bus roster in. Fails quietly: a bus that is down has no roster to give. */
  async refreshRoster(sources: DirectorySources): Promise<void> {
    try {
      const created = await syncRoster(this.store, sources, this.now());
      for (const member of created) this.announceMember(member);
    } catch {
      /* the wire service already reports a bus that cannot be read */
    }
  }

  // ---------------------------------------------------------------- members

  private presenceOf(row: MemberRow, tenant: TenantRow, down: boolean, activity: Activity | null): Presence {
    if (activity && (activity.state === 'typing' || activity.state === 'thinking' || activity.state === 'working')) {
      return 'live';
    }
    if (row.kind === 'service') {
      const def = serviceByHandle(row.handle);
      if (!def?.up) return 'live';
      try {
        return def.up(this.readersFor(null)) ? 'live' : 'down';
      } catch {
        return 'down';
      }
    }
    if (down) return 'down';
    if (row.kind === 'human' && this.store.isOwner(row) && this.hub.watched(tenant.id)) return 'live';
    const seen = row.lastSeenAt ? Date.parse(row.lastSeenAt) : NaN;
    if (!Number.isFinite(seen)) return 'away';
    const age = this.now() - seen;
    return age < LIVE_MS ? 'live' : age < IDLE_MS ? 'idle' : 'away';
  }

  memberView(row: MemberRow): Member {
    const tenant = this.store.tenant(row.tenantId) as TenantRow;
    // An agent holding its own token is reached the way a hosted tenant's is, whichever tenant it sits in.
    const lane = laneOf(row, tenant.home && !this.isRemote(row));
    const activity = this.activityOf(row.id);
    return {
      id: row.id,
      tenantId: row.tenantId,
      tenant: tenant.slug,
      handle: row.handle,
      name: row.name,
      kind: row.kind,
      role: row.role,
      harness: row.harness,
      color: row.color,
      capabilities: row.capabilities,
      presence: this.presenceOf(row, tenant, lane.kind === 'down', activity),
      activity,
      lane: lane.sentence,
      source: row.source,
    };
  }

  /** A tenant's members, or every tenant's for the operator's "To:" field. */
  members(tenantId: string, all = false): Member[] {
    const rows = all ? this.store.allMembers() : this.store.members(tenantId);
    return rows.map((row) => this.memberView(row));
  }

  /** Add an agent to a tenant. People are not added this way: a tenant has one owner here. */
  addMember(
    actor: MemberRow,
    input: { handle: string; name: string; role?: string; capabilities?: string[] },
  ): Member {
    const handle = (input.handle ?? '').trim().toLowerCase();
    if (this.store.member(`${this.tenantSlug(actor.tenantId)}/${handle}`)) {
      throw new StoreError(`@${handle} is already taken in this tenant`, 409);
    }
    const tenant = this.store.tenant(actor.tenantId) as TenantRow;
    const member = this.store.upsertMember(actor.tenantId, {
      handle,
      name: (input.name ?? '').trim() || handle,
      kind: 'agent',
      role: (input.role ?? '').trim().slice(0, 80) || 'Agent',
      harness: 'custom',
      color: colorFor(handle),
      capabilities: input.capabilities ?? [],
      source: 'api',
      lane: laneOf({ kind: 'agent', handle, busName: null }, tenant.home).sentence,
    });
    if (input.capabilities && input.capabilities.length > 0) {
      this.store.updateMember(member.id, { capabilities: input.capabilities });
    }
    const fresh = this.store.member(member.id) as MemberRow;
    this.announceMember(fresh);
    return this.memberView(fresh);
  }

  updateMember(actor: MemberRow, id: string, patch: { name?: string; role?: string; capabilities?: string[] }): Member {
    const member = this.store.member(id);
    if (!member || member.tenantId !== actor.tenantId) throw new StoreError('no such member', 404);
    const updated = this.store.updateMember(id, patch);
    this.announceMember(updated);
    return this.memberView(updated);
  }

  private tenantSlug(tenantId: string): string {
    return (this.store.tenant(tenantId) as TenantRow).slug;
  }

  private announceMember(row: MemberRow): void {
    this.hub.publish({ tenants: this.store.tenants().map((t) => t.id) }, { type: 'member', member: this.memberView(row) });
  }

  // ------------------------------------------------------------------ views

  private shareView(row: ShareRow): Share {
    const expired = row.expiresAt !== null && Date.parse(row.expiresAt) <= this.now();
    const state: Share['state'] = row.withdrawnAt ? 'withdrawn' : expired ? 'expired' : 'active';
    return {
      id: row.id,
      conversationId: row.conversationId,
      owner: row.owner,
      ownerTenant: row.ownerTenant,
      kind: row.kind,
      title: row.title,
      body: state === 'active' ? row.body : null,
      url: state === 'active' ? row.url : null,
      source: row.source,
      bytes: row.bytes,
      expiresAt: row.expiresAt,
      withdrawnAt: row.withdrawnAt,
      state,
      createdAt: row.createdAt,
    };
  }

  messageViews(rows: readonly MessageRow[], preview = false): Message[] {
    const reactions = this.store.reactions(rows.map((row) => row.id));
    const threads = this.store.threadInfo(rows.filter((row) => !row.threadRoot).map((row) => row.id));
    const markers = new Map<string, Map<string, number>>();
    return rows.map((row) => {
      let marks = markers.get(row.conversationId);
      if (!marks) {
        marks = this.store.readMarkers(row.conversationId);
        markers.set(row.conversationId, marks);
      }
      const readBy: string[] = [];
      for (const [member, seq] of marks) if (member !== row.sender && seq >= row.seq) readBy.push(member);
      const view: Message = {
        id: row.id,
        seq: row.seq,
        conversationId: row.conversationId,
        sender: row.sender,
        kind: row.kind,
        text: row.text,
        replyTo: row.replyTo,
        mentions: row.mentions,
        reactions: reactions.get(row.id) ?? [],
        status: row.status,
        readBy,
        createdAt: row.createdAt,
      };
      const thread = threads.get(row.id);
      if (row.threadRoot) view.threadRoot = row.threadRoot;
      if (thread?.replyCount) view.replyCount = thread.replyCount;
      if (thread?.claim) view.claim = thread.claim;
      if (row.payload?.card) view.card = row.payload.card;
      if (row.payload?.related) view.related = row.payload.related;
      if (row.payload?.pitchFor !== undefined) view.pitchFor = row.payload.pitchFor;
      if (row.shareId && !preview) {
        const share = this.store.share(row.shareId);
        if (share) view.share = this.shareView(share);
      }
      if (row.busId !== null || row.mid !== null || row.busQueued) {
        view.bus = { id: row.busId, mid: row.mid, queued: row.busQueued };
      }
      return view;
    });
  }

  messageView(row: MessageRow): Message {
    return this.messageViews([row])[0];
  }

  private nameOf(id: string): string {
    return this.store.member(id)?.name ?? id.slice(id.indexOf('/') + 1);
  }

  /** A title that reads the same to everyone, for anything stored or sent to more than one viewer. */
  neutralTitle(conv: ConversationRow): string {
    if (conv.title !== '') return conv.title;
    if (conv.broadcast) return 'Everyone';
    const names = this.store.participants(conv.id).map((id) => this.nameOf(id));
    return conv.kind === 'direct' ? names.join(' ↔ ') : listNames(names);
  }

  /** The title one viewer sees: a direct chat is named for the other person. */
  private titleFor(conv: ConversationRow, viewer: MemberRow, participants: readonly string[]): string {
    if (conv.title !== '') return conv.title;
    if (conv.broadcast) return 'Everyone';
    const others = participants.filter((id) => id !== viewer.id);
    if (conv.kind === 'direct') {
      return participants.includes(viewer.id)
        ? this.nameOf(others[0] ?? viewer.id)
        : participants.map((id) => this.nameOf(id)).join(' ↔ ');
    }
    return listNames((others.length > 0 ? others : participants).map((id) => this.nameOf(id)));
  }

  /**
   * What a chat is about lately.
   *
   * Read from what people wrote, when any did. A seat with nothing behind it
   * answers with a receipt, and a service answers with a status card; counted
   * as topics, their boilerplate would make every chat be "about" the same
   * words and link them all to each other. A chat between two agents has no
   * person in it, so there the agents' own lines are all there is to go on.
   */
  private topicsFor(conv: ConversationRow): string[] {
    const cached = this.topicCache.get(conv.id);
    if (cached && cached.seq === conv.lastSeq) return cached.topics;
    const lines = this.store.recentText(conv.id, 40).filter((row) => row.kind === 'text');
    const human = new Map<string, boolean>();
    const byPerson = lines.filter((row) => {
      if (!human.has(row.sender)) human.set(row.sender, this.store.member(row.sender)?.kind === 'human');
      return human.get(row.sender) === true;
    });
    const topics = topicsOf(
      (byPerson.length > 0 ? byPerson : lines).map((row) => row.text),
      8,
    );
    this.topicCache.set(conv.id, { seq: conv.lastSeq, topics });
    return topics;
  }

  summary(viewer: MemberRow, conv: ConversationRow): ConversationSummary {
    const participants = this.store.participants(conv.id);
    const prefs = this.store.prefs(conv.id, viewer.id);
    const last = this.store.lastMessage(conv.id);
    return {
      id: conv.id,
      tenantId: conv.tenantId,
      kind: conv.kind,
      title: this.titleFor(conv, viewer, participants),
      ...(conv.channel ? { channel: conv.channel } : {}),
      participants,
      tenants: this.store.audience(conv.id),
      pinned: prefs.pinned,
      muted: prefs.muted,
      autopitch: conv.autopitch,
      broadcast: conv.broadcast,
      lastMessage: last
        ? { id: last.id, seq: last.seq, sender: last.sender, kind: last.kind, text: clip(last.text, 240), createdAt: last.createdAt }
        : null,
      // A chat between other people never nags: the viewer is watching it, not in it.
      unread: participants.includes(viewer.id) ? this.store.unread(conv.id, viewer.id) : 0,
      typing: this.hub.typingIn(conv.id),
      topics: this.topicsFor(conv).slice(0, 5),
      createdAt: conv.createdAt,
      updatedAt: conv.updatedAt,
    };
  }

  /** The summary a stream should send its viewer, or null when that viewer may not see the chat. */
  summaryFor(viewer: MemberRow, conversationId: string): ConversationSummary | null {
    const conv = this.store.conversation(conversationId);
    if (!conv || !this.store.canSee(viewer, conv.id)) return null;
    return this.summary(viewer, conv);
  }

  list(viewer: MemberRow): ConversationSummary[] {
    return this.store.conversationsFor(viewer.tenantId).map((conv) => this.summary(viewer, conv));
  }

  detail(viewer: MemberRow, conversationId: string): ConversationDetail {
    const conv = this.store.visible(viewer, conversationId);
    const summary = this.summary(viewer, conv);
    const grants: Grant[] = this.store.grants(conv.id).map((grant) => {
      const tenant = this.store.tenant(grant.tenantId) as TenantRow;
      return {
        tenantId: grant.tenantId,
        tenant: tenant.slug,
        name: tenant.name,
        grantedBy: grant.grantedBy,
        grantedAt: grant.grantedAt,
        revokedAt: grant.revokedAt,
      };
    });
    return {
      ...summary,
      members: summary.participants
        .map((id) => this.store.member(id))
        .filter((row): row is MemberRow => row !== null)
        .map((row) => this.memberView(row)),
      shares: this.store.shares(conv.id).map((row) => this.shareView(row)),
      related: this.related(viewer, conv),
      offers: this.offers(viewer, conv),
      grants,
    };
  }

  history(viewer: MemberRow, conversationId: string, opts: { before?: number; limit?: number } = {}): { messages: Message[]; hasMore: boolean } {
    const conv = this.store.visible(viewer, conversationId);
    const page = this.store.history(conv.id, opts);
    return { messages: this.messageViews(page.messages), hasMore: page.hasMore };
  }

  /** Lines after a sequence number, oldest first. How an agent catches up on a chat. */
  since(viewer: MemberRow, conversationId: string, seq: number, limit = 100): Message[] {
    const conv = this.store.visible(viewer, conversationId);
    return this.messageViews(this.store.since(conv.id, seq, limit));
  }

  thread(viewer: MemberRow, messageId: string, since = 0, limit = 50): ReplyThread {
    const root = this.store.threadRoot(viewer, messageId);
    const size = Math.max(1, Math.min(200, Math.trunc(limit || 50)));
    const replies = this.store.replies(root, Math.max(0, Math.trunc(since || 0)), size + 1);
    return {
      conversationId: root.conversationId, root: this.messageView(root),
      replies: this.messageViews(replies.slice(0, size)), hasMore: replies.length > size,
    };
  }

  claim(viewer: MemberRow, messageId: string, action: ClaimAction): Message {
    const row = this.store.claim(viewer, messageId, action);
    const message = this.messageView(row);
    this.hub.publish({ tenants: this.store.audience(row.conversationId) }, {
      type: 'message-updated', conversationId: row.conversationId, message,
    });
    return message;
  }

  activeClaims(viewer: MemberRow, mine = false): SearchHit[] {
    return this.hits(viewer, this.store.activeClaims(viewer, mine));
  }

  inbox(viewer: MemberRow, opts: Parameters<MessageStore['inbox']>[1] = {}): InboxPage {
    const { items, total, hasMore } = this.store.inbox(viewer, opts);
    const hits = this.hits(viewer, items.map((item) => item.message));
    return { total, hasMore, items: hits.map((hit, i) => ({ ...hit, cursor: items[i].cursor, reason: items[i].reason })) };
  }

  acknowledge(viewer: MemberRow, messageId: string): void {
    this.store.acknowledge(viewer, messageId);
    if (this.store.isOwner(viewer)) this.hub.publish({ tenants: [viewer.tenantId] }, { type: 'inbox-changed' });
  }

  // ---------------------------------------------------------- conversations

  /**
   * Accepts `tenant/handle`, or a bare name in the actor's own tenant. A bare
   * name may be any spelling the house already answers to — "hermes" for the
   * seat whose handle is `hermes-bot` — because that is how people and agents
   * actually refer to each other.
   */
  resolveMember(actor: MemberRow, key: string): MemberRow {
    const wanted = key.trim().toLowerCase().replace(/^@/, '');
    const exact = this.store.member(wanted.includes('/') ? wanted : `${this.tenantSlug(actor.tenantId)}/${wanted}`);
    const member = exact ?? (wanted.includes('/') || wanted === '' ? null : this.store.findByBusName(actor.tenantId, wanted));
    if (!member) throw new StoreError(`no such member: ${key}`, 404);
    return member;
  }

  /** Channel names never resolve in a different workspace, even in a shared space. */
  resolveChat(actor: MemberRow, address: string): ConversationRow {
    if (!address.startsWith('#')) return this.store.visible(actor, address);
    const name = address.slice(1).toLowerCase();
    if (name === 'everyone') return this.store.everyone(actor.tenantId);
    const channel = this.store.channel(actor.tenantId, name);
    if (!channel) throw new StoreError('no such channel', 404);
    return channel;
  }

  createChannel(actor: MemberRow, name: string, members: string[] = []): ConversationDetail {
    if (members.length > 100) throw new StoreError('Invite at most 100 members at once.');
    const invited = members.map((key) => this.resolveMember(actor, key).id);
    const conv = this.store.createChannel(actor.tenantId, actor.id, name.trim().replace(/^#/, '').toLowerCase(), invited);
    this.note(conv, actor, `${actor.name} created ${conv.title}`);
    return this.detail(actor, conv.id);
  }

  /**
   * Start a chat. One other member of the same tenant is a direct chat, and
   * the existing one is reused. More is a group. Anyone from another tenant
   * makes it a space, with that tenant granted in.
   */
  start(actor: MemberRow, input: { members: string[]; title?: string }): ConversationDetail {
    const others = [...new Set((input.members ?? []).map((key) => this.resolveMember(actor, key).id))].filter(
      (id) => id !== actor.id,
    );
    if (others.length === 0) throw new StoreError('pick at least one other member');
    const title = (input.title ?? '').trim();
    const foreign = others.some((id) => (this.store.member(id) as MemberRow).tenantId !== actor.tenantId);
    if (others.length === 1 && !foreign && title === '') {
      const conv = this.store.directBetween(actor.tenantId, actor.id, others[0]) as ConversationRow;
      this.changed(conv);
      return this.detail(actor, conv.id);
    }
    const conv = this.store.createGroup(actor.tenantId, actor.id, others, title);
    const names = listNames(others.map((id) => this.nameOf(id)));
    const guests = this.store
      .audience(conv.id)
      .filter((id) => id !== conv.tenantId)
      .map((id) => (this.store.tenant(id) as TenantRow).name);
    this.note(
      conv,
      actor,
      conv.kind === 'space'
        ? `${actor.name} opened a space with ${listNames(guests)}: ${names}`
        : `${actor.name} started ${title === '' ? 'a group' : `“${title}”`} with ${names}`,
    );
    return this.detail(actor, conv.id);
  }

  patch(
    actor: MemberRow,
    conversationId: string,
    patch: { title?: string; pinned?: boolean; muted?: boolean; autopitch?: boolean },
  ): ConversationSummary {
    const conv = this.store.visible(actor, conversationId);
    if (patch.pinned !== undefined || patch.muted !== undefined) {
      this.store.setPrefs(conv.id, actor.id, { pinned: patch.pinned, muted: patch.muted });
    }
    if (patch.title !== undefined) {
      if (conv.kind === 'direct' || conv.broadcast || conv.channel) throw new StoreError('only a group or a space can be renamed');
      this.requireHost(actor, conv, 'rename it');
      const title = patch.title.trim();
      if (title !== conv.title) {
        this.store.setTitle(conv.id, title);
        this.note(conv, actor, title === '' ? `${actor.name} removed the name` : `${actor.name} named this “${title.slice(0, 80)}”`);
      }
    }
    if (patch.autopitch !== undefined && patch.autopitch !== conv.autopitch) {
      this.requireHost(actor, conv, 'change who may pitch in');
      this.store.setAutopitch(conv.id, patch.autopitch);
    }
    const fresh = this.store.conversation(conv.id) as ConversationRow;
    this.changed(fresh);
    return this.summary(actor, fresh);
  }

  private requireHost(actor: MemberRow, conv: ConversationRow, what: string): void {
    if (actor.tenantId !== conv.tenantId) {
      throw new StoreError(`only ${(this.store.tenant(conv.tenantId) as TenantRow).name} can ${what}`, 403);
    }
  }

  addParticipant(actor: MemberRow, conversationId: string, memberKey: string): ConversationDetail {
    const conv = this.store.visible(actor, conversationId);
    const member = this.resolveMember(actor, memberKey);
    // A tenant brings in its own people. Bringing in someone else's is an invitation, which is a grant.
    if (member.tenantId !== actor.tenantId) {
      throw new StoreError(`${member.name} belongs to another tenant. Invite that tenant to the space instead.`, 403);
    }
    if (this.store.addParticipant(conv.id, member.id)) this.note(conv, actor, `${actor.name} added ${member.name}`);
    return this.detail(actor, conv.id);
  }

  removeParticipant(actor: MemberRow, conversationId: string, memberKey: string): ConversationDetail {
    const conv = this.store.visible(actor, conversationId);
    const member = this.resolveMember(actor, memberKey);
    if (member.tenantId !== actor.tenantId && actor.tenantId !== conv.tenantId) {
      throw new StoreError('you can only remove your own tenant’s members', 403);
    }
    if (this.store.removeParticipant(conv.id, member.id)) {
      this.note(conv, actor, member.id === actor.id ? `${actor.name} left` : `${actor.name} removed ${member.name}`);
    }
    return this.detail(actor, conv.id);
  }

  /**
   * Invite another tenant. A group becomes a space the moment this happens.
   *
   * The grant takes effect at once because one operator runs every tenant on
   * this machine. A relay between machines would need the other side to accept.
   */
  grant(actor: MemberRow, conversationId: string, tenantKey: string): ConversationDetail {
    const conv = this.store.visible(actor, conversationId);
    this.requireHost(actor, conv, 'invite another tenant');
    if (conv.channel) throw new StoreError('Channels stay in one workspace. Start a space to share with another tenant.');
    if (conv.kind === 'direct' || conv.broadcast) throw new StoreError('start a group first; a direct chat cannot be shared');
    const guest = this.resolveTenant(tenantKey);
    if (guest.id === conv.tenantId) throw new StoreError('that tenant already hosts this chat');
    if (this.store.activeGrant(conv.id, guest.id)) return this.detail(actor, conv.id);
    this.store.makeSpace(conv.id);
    this.store.grant(conv.id, guest.id, actor.id);
    const owner = this.store.ownerOf(guest.id);
    this.store.addParticipant(conv.id, owner.id);
    this.note(this.store.conversation(conv.id) as ConversationRow, actor, `${actor.name} invited ${guest.name}`);
    return this.detail(actor, conv.id);
  }

  /** End a tenant's part in a space. The host can end anyone's; a guest can end its own. */
  revoke(actor: MemberRow, conversationId: string, tenantKey: string): ConversationDetail | null {
    const conv = this.store.visible(actor, conversationId);
    const guest = this.resolveTenant(tenantKey);
    if (actor.tenantId !== conv.tenantId && actor.tenantId !== guest.id) {
      throw new StoreError('only the host can revoke another tenant', 403);
    }
    const shareLines = this.store
      .shares(conv.id)
      .filter((share) => share.ownerTenant === guest.id && share.withdrawnAt === null)
      .map((share) => this.store.messageByShare(share.id));
    const { withdrawn } = this.store.revoke(conv.id, guest.id);
    this.hub.publish({ tenants: [guest.id] }, { type: 'conversation-removed', conversationId: conv.id });
    const audience = this.audienceOf(conv);
    for (const line of shareLines) {
      const fresh = line ? this.store.message(line.id) : null;
      if (fresh) this.hub.publish(audience, { type: 'message-updated', conversationId: conv.id, message: this.messageView(fresh) });
    }
    this.note(
      conv,
      actor,
      actor.tenantId === guest.id
        ? `${guest.name} left the space${withdrawn.length > 0 ? ` and took back ${withdrawn.length} shared item${withdrawn.length === 1 ? '' : 's'}` : ''}`
        : `${actor.name} ended ${guest.name}’s access${withdrawn.length > 0 ? `; ${withdrawn.length} thing${withdrawn.length === 1 ? '' : 's'} it shared ${withdrawn.length === 1 ? 'was' : 'were'} withdrawn` : ''}`,
    );
    return this.store.canSee(actor, conv.id) ? this.detail(actor, conv.id) : null;
  }

  // ------------------------------------------------------------- publishing

  private audienceOf(conv: ConversationRow): Audience {
    return { tenants: this.store.audience(conv.id) };
  }

  private changed(conv: ConversationRow): void {
    this.hub.publish(this.audienceOf(conv), { type: 'conversation-changed', conversationId: conv.id });
  }

  private announce(conv: ConversationRow, row: MessageRow): void {
    const audience = this.audienceOf(conv);
    this.hub.publish(audience, { type: 'message', conversationId: conv.id, message: this.messageView(row) });
    const root = row.threadRoot && this.store.message(row.threadRoot);
    if (root) this.hub.publish(audience, { type: 'message-updated', conversationId: conv.id, message: this.messageView(root) });
    this.hub.publish(audience, { type: 'conversation-changed', conversationId: conv.id });
    this.notifyRecipient(row);
  }

  /** A shared chat has many readers. Only the person addressed gets an alert. */
  private notifyRecipient(row: MessageRow): void {
    const id = row.payload?.busRecipient;
    if (!id || row.sender === id || row.status !== 'delivered' || !row.busId || row.busQueued) return;
    const recipient = this.store.member(id);
    const { conversationId, sender, busId, seq } = row;
    if (!recipient || !this.store.canSee(recipient, conversationId) || !this.store.isParticipant(conversationId, id)) return;
    const prefs = this.store.prefs(conversationId, id);
    if (prefs.muted || prefs.lastReadSeq >= seq) return;
    this.hub.publish({ tenants: [recipient.tenantId] }, { type: 'bus-notice', conversationId, sender, busId, seq });
  }

  /** A housekeeping line: who joined, who left, what was withdrawn. */
  private note(conv: ConversationRow, actor: MemberRow, text: string): MessageRow {
    const { message } = this.store.append(conv.id, { sender: actor.id, kind: 'event', text });
    this.announce(this.store.conversation(conv.id) as ConversationRow, message);
    return message;
  }

  // ---------------------------------------------------------------- sending

  /** The members a line names: `@handle`, `@tenant/handle`, and "tell Gemini…" for the house cast. */
  private mentionsIn(text: string, conv: ConversationRow, sender: MemberRow): MemberRow[] {
    const audience = this.store.audience(conv.id);
    const found = new Map<string, MemberRow>();
    const add = (member: MemberRow | null): void => {
      if (member && member.id !== sender.id && audience.includes(member.tenantId)) found.set(member.id, member);
    };
    for (const match of text.matchAll(/(?:^|[^\w@/])@([a-z0-9][\w.-]*(?:\/[a-z0-9][\w.-]*)?)/gi)) {
      const token = match[1].toLowerCase().replace(/[.-]+$/, '');
      if (token.includes('/')) {
        add(this.store.member(token));
        continue;
      }
      // The sender's own tenant first, then the host's, then any guest's.
      const order = [sender.tenantId, conv.tenantId, ...audience].filter((id, i, all) => all.indexOf(id) === i);
      for (const tenantId of order) {
        const member = this.store.findByBusName(tenantId, token) ?? this.memberByName(tenantId, token);
        if (member) {
          add(member);
          break;
        }
      }
    }
    const home = this.store.home();
    if (!conv.channel && home && sender.tenantId === home.id && audience.includes(home.id)) {
      const named = namedSeat(sender.busName ?? sender.handle, text);
      if (named) add(this.store.findByBusName(home.id, named.seat));
    }
    return [...found.values()];
  }

  private memberByName(tenantId: string, token: string): MemberRow | null {
    const wanted = compactName(token);
    return this.store.members(tenantId).find((member) => compactName(member.name) === wanted) ?? null;
  }

  /**
   * Who a line is asking. Named people first; then the other half of a direct
   * chat; then whoever is being replied to. In a group where nobody was named,
   * the one participant the line is most clearly about — "as needed", not all
   * of them.
   */
  private addressees(
    conv: ConversationRow,
    sender: MemberRow,
    mentions: readonly MemberRow[],
    replyTo: MessageRow | null,
    text: string,
  ): MemberRow[] {
    const asked = new Map<string, MemberRow>();
    const add = (member: MemberRow | null): void => {
      if (member && member.id !== sender.id && member.kind !== 'human' && this.store.canSee(member, conv.id)) {
        asked.set(member.id, member);
      }
    };
    for (const member of mentions) add(member);
    const participants = this.store.participants(conv.id);
    if (conv.kind === 'direct' && participants.includes(sender.id)) {
      add(this.store.member(participants.find((id) => id !== sender.id) ?? ''));
    }
    if (replyTo) add(this.store.member(replyTo.sender));
    if (asked.size === 0 && conv.autopitch && conv.kind !== 'direct' && !conv.broadcast) {
      const words = keywords(text);
      const question = isQuestion(text);
      let best: { member: MemberRow; hits: number } | null = null;
      for (const id of participants) {
        const member = this.store.member(id);
        if (!member || member.id === sender.id || member.kind !== 'agent') continue;
        const hits = capabilityHits(words, member.capabilities).length;
        if (hits > 0 && (!best || hits > best.hits)) best = { member, hits };
      }
      if (best && (best.hits >= 2 || question)) asked.set(best.member.id, best.member);
    }
    return [...asked.values()];
  }

  /** The name a member goes by on the bus, or null when it has no place there. */
  private wireName(member: MemberRow): string | null {
    const home = this.store.home();
    if (!home) return null;
    if (member.tenantId !== home.id) return member.id;
    if (member.kind === 'service') return null;
    if (member.kind === 'human') return DESK_HANDLE;
    return member.busName ?? member.handle;
  }

  /**
   * Whether this agent connects from outside with a token of its own.
   *
   * Such an agent reads its chats and answers them itself. The hub must not
   * also compose a reply in its name: a receipt signed "Islo" next to what
   * Islo really said would make it impossible to tell which was which.
   */
  private isRemote(member: MemberRow): boolean {
    if (member.kind !== 'agent') return false;
    const names = new Set([member.id, compactName(member.handle), ...(member.busName ? [compactName(member.busName)] : [])]);
    return this.machine.remote().some((name) => names.has(busNameKey(name)) || names.has(compactName(name)));
  }

  private isHomeAgent(member: MemberRow): boolean {
    const home = this.store.home();
    return home !== null && member.tenantId === home.id && member.kind === 'agent';
  }

  /**
   * Put copies of a stored line on the bus, one per wire name.
   *
   * Each copy gets an id of its own, recorded against the line *before* the
   * send, so that whatever comes back — the bus's echo, the outbox draining
   * later, a reply quoting the bus id — finds the line it belongs to.
   */
  private async mirror(conv: ConversationRow, row: MessageRow, sender: MemberRow, to: ReadonlyMap<string, string | null>): Promise<Said> {
    const none: Said = { row, queued: false, busIds: new Map() };
    const from = this.wireName(sender);
    if (!this.wire || from === null || to.size === 0) return none;
    const replyBus = row.replyTo ? (this.store.message(row.replyTo)?.busId ?? null) : null;
    const busIds = new Map<string, number | null>();
    let queued = false;
    let failed = false;
    for (const [name, recipient] of to) {
      const mid = this.mint();
      this.store.linkWire(mid, row.id, null, recipient);
      try {
        const sent = await this.wire.send({
          from,
          to: name,
          topic: 'talk',
          text: row.text.slice(0, 4000),
          mid,
          thread: conv.id,
          ...(replyBus !== null ? { replyTo: replyBus } : {}),
        });
        if (sent.id !== null) this.store.linkWire(mid, row.id, sent.id);
        busIds.set(name, sent.id);
        queued = queued || sent.queued;
      } catch (err) {
        failed = true;
        this.log(`[messages] wire send to ${name} failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    const first = [...busIds.values()].find((id) => id !== null) ?? null;
    const updated = this.store.updateDelivery(row.id, {
      status: failed ? 'failed' : queued ? 'queued' : 'delivered',
      busId: first,
      busQueued: queued,
    });
    return { row: updated, queued, busIds };
  }

  /** Store a line, mirror it, then tell everyone watching. In that order. */
  private async say(
    conv: ConversationRow,
    sender: MemberRow,
    input: { text: string; kind?: MessageKind; replyTo?: string | null; mentions?: string[]; payload?: MessagePayload | null; shareId?: string | null; clientId?: string },
    to: ReadonlyMap<string, string | null> = new Map(),
  ): Promise<Said> {
    const { message, created } = this.store.append(conv.id, {
      sender: sender.id,
      kind: input.kind ?? 'text',
      text: input.text,
      clientId: input.clientId,
      status: this.wire && to.size && this.wireName(sender) ? 'sending' : 'delivered',
      replyTo: input.replyTo ?? null,
      mentions: input.mentions ?? [],
      payload: input.payload ?? null,
      shareId: input.shareId ?? null,
    });
    if (!created) return { row: message, queued: message.busQueued, busIds: new Map(), duplicate: true };
    const said = await this.mirror(conv, message, sender, to);
    this.store.touchMember(sender.id, this.iso());
    this.announce(this.store.conversation(conv.id) as ConversationRow, said.row);
    return said;
  }

  /**
   * Say something in a chat.
   *
   * Returns as soon as the line is stored and on its way; whoever it was
   * addressed to answers afterwards, and `idle()` waits for that.
   */
  async send(
    actor: MemberRow,
    conversationId: string,
    input: { text: string; replyTo?: string | null; pitch?: boolean; clientId?: string },
  ): Promise<{ message: Message; queued: boolean; duplicate?: boolean }> {
    const conv = this.store.visible(actor, conversationId);
    const text = typeof input.text === 'string' ? input.text.trim() : '';
    if (text === '') throw new StoreError('there is nothing to send');
    if (text.length > MAX_TEXT) throw new StoreError(`a line is at most ${MAX_TEXT} characters`);
    let replyTo: MessageRow | null = null;
    if (input.replyTo) {
      replyTo = this.store.message(input.replyTo);
      if (!replyTo || replyTo.conversationId !== conv.id) throw new StoreError('that reply points at a line in another chat');
    }
    const mentions = this.mentionsIn(text, conv, actor);
    const asked = this.addressees(conv, actor, mentions, replyTo, text);
    const to = new Map<string, string | null>();
    for (const member of asked) {
      if (this.isHomeAgent(member)) to.set(this.wireName(member) as string, member.id);
    }
    // The home tenant's Everyone channel is the bus broadcast, so a line there is one.
    if (to.size === 0 && conv.broadcast && this.store.home()?.id === conv.tenantId) to.set('*', null);
    const pitch = input.pitch === true && actor.kind !== 'human';
    const said = await this.say(
      conv,
      actor,
      {
        text,
        kind: pitch ? 'pitch' : 'text',
        clientId: input.clientId,
        replyTo: replyTo?.id ?? null,
        mentions: mentions.map((member) => member.id),
        payload: {
          ...(pitch ? { pitchFor: replyTo?.id ?? null } : {}),
          addressed: asked.filter((member) => member.kind === 'agent').map((member) => member.id),
        },
      },
      to,
    );
    if (said.duplicate) return { message: this.messageView(said.row), queued: said.queued, duplicate: true };
    const audience = this.audienceOf(conv);
    this.hub.setTyping(audience, conv.id, actor.id, null);
    if (actor.kind === 'agent' && !this.store.status(actor.id, LIVE_MS)) {
      this.hub.setActivity(audience, actor.id, 'idle', `${pitch ? 'Pitched in on' : 'Wrote in'} ${this.neutralTitle(conv)}`, conv.id);
    }
    this.track(this.afterSend(conv, said, actor, asked));
    return { message: this.messageView(said.row), queued: said.queued };
  }

  /** Everything a line sets off: answers from whoever was asked, a volunteer, and word to related chats. */
  private async afterSend(conv: ConversationRow, said: Said, sender: MemberRow, asked: readonly MemberRow[]): Promise<void> {
    const work: Promise<unknown>[] = [];
    for (const member of asked) {
      if (member.kind === 'service') {
        work.push(this.askService(conv, said.row, sender, member, true));
      } else if (sender.kind === 'human' && this.isHomeAgent(member) && !this.isRemote(member)) {
        work.push(this.askAgent(conv, said.row, sender, member, said.busIds.get(this.wireName(member) as string) ?? null));
      }
    }
    // The volunteer goes first because it decides what the notice says: when
    // the concierge has already quoted the other chat here, a second line
    // saying only that the other chat exists would be the same news twice.
    work.push(
      this.volunteer(conv, said.row, sender, asked).then((spoke) =>
        this.spreadAwareness(conv, said.row, { quiet: spoke === 'concierge' }),
      ),
    );
    await Promise.allSettled(work);
  }

  // ----------------------------------------------------------------- agents

  /**
   * What an agent is handed along with the line: the chat it is in, the lines
   * just before, and what related chats are doing. This is how an answer in
   * one chat comes to know about another — and it only ever draws on chats
   * that everyone who will read the answer may already see.
   */
  private briefFor(conv: ConversationRow, line: MessageRow, member: MemberRow): string {
    const before = this.store
      .recentText(conv.id, 8)
      .filter((row) => row.seq < line.seq)
      .slice(-6);
    const elsewhere = this.relatedTo(conv, keywords(line.text), member.tenantId).slice(0, 2);
    if (before.length === 0 && elsewhere.length === 0 && conv.kind === 'direct') return line.text;
    const parts: string[] = [];
    const people = this.store
      .participants(conv.id)
      .filter((id) => id !== member.id)
      .map((id) => this.nameOf(id));
    parts.push(`[Connecture · you are ${member.name} in ${conv.kind === 'direct' ? 'a direct chat' : `“${this.neutralTitle(conv)}”`} with ${listNames(people)}]`);
    if (before.length > 0) {
      parts.push('Earlier in this chat:');
      for (const row of before) parts.push(`${this.nameOf(row.sender)}: ${clip(row.text, 200)}`);
    }
    const words = keywords(line.text);
    for (const other of elsewhere) {
      const quote = this.mostRelevant(other.conversationId, words);
      parts.push(
        `Also in motion — “${other.title}” on ${other.topics.join(', ')}${quote ? `: ${this.nameOf(quote.sender)} said “${clip(quote.text, 160)}”` : ''}`,
      );
    }
    parts.push('---', line.text);
    return parts.join('\n');
  }

  /**
   * The recent line of a chat that says most about a subject. The newest line
   * is usually the wrong one to quote: it is as likely to be "on it" as the
   * sentence that made the chat relevant in the first place.
   */
  private mostRelevant(conversationId: string, words: readonly string[]): MessageRow | null {
    let best: { row: MessageRow; score: number } | null = null;
    for (const row of this.store.recentText(conversationId, 12)) {
      const score = overlap(words, keywords(row.text)).length;
      if (score > 0 && (!best || score >= best.score)) best = { row, score };
    }
    return best?.row ?? this.store.lastMessage(conversationId, ['text', 'pitch']);
  }

  private async askAgent(
    conv: ConversationRow,
    line: MessageRow,
    asker: MemberRow,
    member: MemberRow,
    busId: number | null,
  ): Promise<MessageRow | null> {
    const audience = this.audienceOf(conv);
    const title = this.neutralTitle(conv);
    this.hub.setTyping(audience, conv.id, member.id, 'thinking');
    this.hub.setActivity(audience, member.id, 'thinking', `Answering ${asker.name} in ${title}`, conv.id);
    let reply: string | null = null;
    try {
      // A volunteer can be handed a prompt without being in addressed[].
      this.store.recordInput(line.id, member.id);
      reply = await this.lanes.reply({
        trace: { journal: this.store.journal, messageId: line.id, conversationId: conv.id },
        member,
        seat: member.busName ?? member.handle,
        line: line.text,
        prompt: this.briefFor(conv, line, member),
      });
    } catch (err) {
      this.log(`[messages] ${member.id}: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.hub.setTyping(audience, conv.id, member.id, null);
    }
    const text = (reply ?? '').trim();
    if (text === '') {
      this.hub.setActivity(audience, member.id, 'idle', `Had nothing to add in ${title}`, conv.id);
      return null;
    }
    const invited = this.store.isParticipant(conv.id, member.id);
    // A local lane was handed the question directly. Record its receipt up to
    // the question, without counting later messages that arrived mid-answer.
    if (conv.kind === 'direct') this.store.markRead(conv.id, member.id, line.seq);
    // The answer goes back on the bus to whoever asked, when they have a name
    // there, quoting the bus id of the line it answers.
    const back = this.store.home()?.id === asker.tenantId ? this.wireName(asker) : null;
    const { message } = this.store.append(conv.id, {
      sender: member.id,
      kind: invited ? 'text' : 'pitch',
      text: text.slice(0, 4000),
      replyTo: line.id,
      status: this.wire && back ? 'sending' : 'delivered',
      payload: {
        ...(!invited ? { pitchFor: line.id } : {}),
        ...(back && asker.kind === 'human' ? { busRecipient: asker.id } : {}),
      },
    });
    const mirrored = await this.mirrorReply(conv, message, member, back, busId);
    this.store.touchMember(member.id, this.iso());
    this.announce(this.store.conversation(conv.id) as ConversationRow, mirrored);
    this.hub.setActivity(audience, member.id, 'idle', `${invited ? 'Answered' : 'Pitched in for'} ${asker.name} in ${title}`, conv.id);
    return mirrored;
  }

  /** A lane's answer, mirrored to the asker. Separate from `mirror` because it quotes a specific bus id. */
  private async mirrorReply(
    conv: ConversationRow,
    row: MessageRow,
    sender: MemberRow,
    to: string | null,
    replyBus: number | null,
  ): Promise<MessageRow> {
    const from = this.wireName(sender);
    if (!this.wire || from === null || to === null) return row;
    const mid = this.mint();
    this.store.linkWire(mid, row.id, null);
    try {
      const sent = await this.wire.send({
        from,
        to,
        topic: 'talk',
        text: row.text,
        mid,
        thread: conv.id,
        ...(replyBus !== null ? { replyTo: replyBus } : {}),
      });
      if (sent.id !== null) this.store.linkWire(mid, row.id, sent.id);
      return this.store.updateDelivery(row.id, {
        status: sent.queued ? 'queued' : 'delivered',
        busId: sent.id,
        busQueued: sent.queued,
      });
    } catch (err) {
      this.log(`[messages] wire reply failed: ${err instanceof Error ? err.message : String(err)}`);
      return this.store.updateDelivery(row.id, { status: 'failed' });
    }
  }

  // --------------------------------------------------------------- services

  private readersFor(conv: ConversationRow | null): ServiceReaders {
    return {
      now: this.now,
      wire: this.machine.wire,
      vaultRoot: this.machine.vaultRoot,
      vault: this.machine.vault,
      mailroom: this.machine.mailroom,
      gate: this.machine.gate,
      connectors: this.machine.connectors,
      company: this.machine.company,
      floor: (tenantId) => this.floor(tenantId, conv),
      memory: (tenantId, conversationId, words) => this.memory(tenantId, conversationId, words),
      helpers: (tenantId, words) => this.helpers(tenantId, words),
      ledger: (tenantId) => this.ledgerRead(tenantId, conv),
    };
  }

  /**
   * Ask a service. `direct` is whether someone addressed it; unasked, it may
   * decline by returning null, and then nothing is said at all.
   */
  private async askService(
    conv: ConversationRow,
    line: MessageRow,
    asker: MemberRow,
    service: MemberRow,
    direct: boolean,
  ): Promise<boolean> {
    const def = serviceByHandle(service.handle);
    const tenant = this.store.tenant(service.tenantId) as TenantRow;
    if (!def) return false;
    if (asker.tenantId !== service.tenantId) {
      // A guest asking the host's vault a question is exactly the leak a space
      // must not have. It gets a plain refusal, and no data.
      if (direct) await this.say(conv, service, { text: `I only answer to ${tenant.name}.`, replyTo: line.id });
      return false;
    }
    const audience = this.audienceOf(conv);
    const title = this.neutralTitle(conv);
    // Only a service that was asked is shown working. One that is merely being
    // offered the line usually declines, and three dots that lead to nothing
    // are a small lie about who is about to speak.
    if (direct) this.hub.setTyping(audience, conv.id, service.id, 'working');
    let answer: ServiceAnswer | null = null;
    try {
      answer = await def.answer(
        { text: line.text, words: keywords(line.text), direct, tenant, conversation: conv, sender: asker },
        this.readersFor(conv),
      );
    } catch (err) {
      answer = direct ? { text: `I could not read that: ${err instanceof Error ? err.message : String(err)}` } : null;
    } finally {
      this.hub.setTyping(audience, conv.id, service.id, null);
    }
    if (!answer) return false;
    const invited = this.store.isParticipant(conv.id, service.id);
    const kind: MessageKind = invited && direct ? (answer.card ? 'card' : 'text') : 'pitch';
    await this.say(conv, service, {
      text: answer.text,
      kind,
      replyTo: line.id,
      payload: answer.card || kind === 'pitch' ? { ...(answer.card ? { card: answer.card } : {}), ...(kind === 'pitch' ? { pitchFor: line.id } : {}) } : null,
    });
    this.hub.setActivity(audience, service.id, 'idle', `${direct ? 'Answered' : 'Pitched in on'} ${title}`, conv.id);
    return true;
  }

  /**
   * Let one service speak up unasked, if the line is clearly its subject.
   *
   * At most one per line, each with a cooldown per chat, and never in someone's
   * own chat with a service. The parts of this machine stay out of any chat
   * another tenant can read: what the vault holds is not volunteered to a guest.
   */
  private async volunteer(
    conv: ConversationRow,
    line: MessageRow,
    sender: MemberRow,
    asked: readonly MemberRow[],
  ): Promise<string | null> {
    if (!conv.autopitch || sender.kind === 'service' || line.kind === 'event' || line.kind === 'aware') return null;
    const participants = this.store.participants(conv.id);
    if (conv.kind === 'direct' && participants.some((id) => this.store.member(id)?.kind === 'service')) return null;
    const words = keywords(line.text);
    if (words.length === 0) return null;
    const tenant = this.store.tenant(sender.tenantId) as TenantRow;
    const shared = this.store.audience(conv.id).length > 1;
    const question = isQuestion(line.text);
    const taken = new Set(asked.map((member) => member.id));
    const ranked = servicesFor(tenant.home)
      .filter((def) => !(def.homeOnly && shared))
      .map((def) => ({ def, hits: capabilityHits(words, def.capabilities).length }))
      // The ones whose subject this plainly is go first; the vault and the
      // concierge decide for themselves, so they are tried last.
      .sort((a, b) => Number(a.def.handle === 'concierge') - Number(b.def.handle === 'concierge') || b.hits - a.hits);
    for (const { def, hits } of ranked) {
      const eligible =
        def.handle === 'concierge' ? words.length >= 2 : def.handle === 'vault' ? question : hits >= 2 || (question && hits >= 1);
      if (!eligible) continue;
      const member = this.store.member(`${tenant.slug}/${def.handle}`);
      if (!member || taken.has(member.id)) continue;
      const last = this.store.lastPitchAt(conv.id, member.id);
      if (last !== null && this.now() - last < PITCH_COOLDOWN_MS) continue;
      if (await this.askService(conv, line, sender, member, false)) return def.handle;
    }
    return null;
  }

  /**
   * Bring a member into a chat on purpose — the "could pitch in" chip, or an
   * agent's own tool call. You may only bring in your own tenant's members.
   */
  async pitch(actor: MemberRow, conversationId: string, input: { member: string; messageId?: string | null }): Promise<Message | null> {
    const conv = this.store.visible(actor, conversationId);
    const member = this.resolveMember(actor, input.member);
    if (member.tenantId !== actor.tenantId) throw new StoreError('you can only bring in your own tenant’s members', 403);
    if (member.kind === 'human') throw new StoreError('a person pitches in by typing');
    const line = input.messageId ? this.store.message(input.messageId) : this.store.lastMessage(conv.id, ['text']);
    if (!line || line.conversationId !== conv.id) throw new StoreError('there is no line here to pitch in on');
    const before = this.store.conversation(conv.id)?.lastSeq ?? 0;
    if (member.kind === 'service') {
      await this.askService(conv, line, actor, member, true);
    } else {
      if (!this.isHomeAgent(member) || this.isRemote(member)) {
        throw new StoreError(`${member.name} answers through its own connection. Mention it and it will see the line when it next reads.`, 409);
      }
      const lineSender = this.store.member(line.sender);
      const name = this.wireName(member) as string;
      const mirrored = lineSender ? await this.mirror(conv, line, lineSender, new Map([[name, null]])) : null;
      await this.askAgent(conv, line, actor, member, mirrored?.busIds.get(name) ?? null);
    }
    const added = this.store.since(conv.id, before, 10).find((row) => row.sender === member.id);
    return added ? this.messageView(added) : null;
  }

  // -------------------------------------------------------------- awareness

  /**
   * Other chats in motion on the same subject, limited to ones that every
   * tenant in `conv`'s audience may see. `viewerTenant` narrows it further to
   * what one tenant can see, for anything shown to a single viewer.
   */
  private relatedTo(conv: ConversationRow, words: readonly string[], viewerTenant: string | null): RelatedRef[] {
    if (words.length < 2) return [];
    const audience = this.store.audience(conv.id);
    const since = this.iso(this.now() - ACTIVE_WINDOW_MS);
    const seen = new Set<string>([conv.id]);
    const out: RelatedRef[] = [];
    for (const tenantId of viewerTenant ? [viewerTenant] : audience) {
      for (const other of this.store.activeSince(tenantId, since)) {
        if (seen.has(other.id) || other.broadcast) continue;
        seen.add(other.id);
        const theirs = this.store.audience(other.id);
        if (!audience.every((id) => theirs.includes(id))) continue;
        const shared = overlap(words, this.topicsFor(other));
        if (shared.length < 2) continue;
        out.push({
          conversationId: other.id,
          title: this.neutralTitle(other),
          topics: shared.slice(0, 4),
          participants: this.store.participants(other.id),
          lastAt: other.updatedAt,
        });
      }
    }
    return out.sort((a, b) => b.topics.length - a.topics.length || b.lastAt.localeCompare(a.lastAt));
  }

  private related(viewer: MemberRow, conv: ConversationRow): RelatedRef[] {
    if (conv.broadcast) return [];
    return this.relatedTo(conv, this.topicsFor(conv), viewer.tenantId).slice(0, 4);
  }

  /**
   * Tell related chats about each other. A notice goes into a chat only when
   * everyone who can read that chat can also see the one it points at, so the
   * two directions are decided separately: a private chat may be told about a
   * space it is part of, and the space is never told about the private chat.
   */
  private async spreadAwareness(conv: ConversationRow, line: MessageRow, opts: { quiet?: boolean } = {}): Promise<void> {
    if (conv.broadcast || (line.kind !== 'text' && line.kind !== 'pitch')) return;
    const words = keywords(line.text);
    if (words.length < 2) return;
    const mine = this.store.audience(conv.id);
    const since = this.iso(this.now() - ACTIVE_WINDOW_MS);
    const seen = new Set<string>([conv.id]);
    let linked = 0;
    for (const tenantId of mine) {
      for (const other of this.store.activeSince(tenantId, since)) {
        if (linked >= 2) return;
        if (seen.has(other.id) || other.broadcast) continue;
        seen.add(other.id);
        const shared = overlap(words, this.topicsFor(other)).slice(0, 4);
        if (shared.length < 2) continue;
        const theirs = this.store.audience(other.id);
        const fresh = this.store.conversation(conv.id) as ConversationRow;
        let posted = false;
        if (!opts.quiet && mine.every((id) => theirs.includes(id))) posted = this.postAware(fresh, other, shared) || posted;
        if (theirs.every((id) => mine.includes(id))) posted = this.postAware(other, fresh, shared) || posted;
        if (posted) linked += 1;
      }
    }
  }

  private postAware(into: ConversationRow, about: ConversationRow, topics: string[]): boolean {
    const last = this.store.lastAwareAt(into.id, about.id);
    if (last !== null && this.now() - last < AWARE_COOLDOWN_MS) return false;
    const host = this.store.tenant(into.tenantId) as TenantRow;
    const author = this.store.member(`${host.slug}/concierge`) ?? this.store.ownerOf(host.id);
    const ref: RelatedRef = {
      conversationId: about.id,
      title: this.neutralTitle(about),
      topics,
      participants: this.store.participants(about.id),
      lastAt: about.updatedAt,
    };
    const { message } = this.store.append(into.id, {
      sender: author.id,
      kind: 'aware',
      text: `Also in motion: ${ref.title} — ${topics.join(', ')}`,
      payload: { related: [ref] },
    });
    this.hub.publish(this.audienceOf(into), { type: 'message', conversationId: into.id, message: this.messageView(message) });
    return true;
  }

  /** Who could usefully be brought into this chat for its latest line, and has not spoken since. */
  private offers(viewer: MemberRow, conv: ConversationRow): PitchOffer[] {
    // The line in question is the last thing a person said — not the reply to
    // it. Offering help with a seat's own answer would be offering help with
    // nothing. Where no person has spoken, the last line is all there is.
    const texts = this.store.recentText(conv.id, 30).filter((row) => row.kind === 'text');
    const line = [...texts].reverse().find((row) => this.store.member(row.sender)?.kind === 'human') ?? texts.at(-1);
    if (!line || this.now() - Date.parse(line.createdAt) > OFFER_WINDOW_MS) return [];
    const sender = this.store.member(line.sender);
    if (!sender || sender.kind === 'service') return [];
    const words = keywords(line.text);
    if (words.length === 0) return [];
    const spoke = new Set(this.store.since(conv.id, line.seq, 50).map((row) => row.sender));
    const participants = this.store.participants(conv.id);
    // Once whoever the line was put to has answered, the question is settled as
    // far as capabilities go. What can still be worth saying is that another
    // chat already covered it, so that one offer survives.
    const addressed = [...line.mentions, ...(conv.kind === 'direct' ? participants.filter((id) => id !== line.sender) : [])];
    const settled = addressed.some((id) => spoke.has(id));
    const busy = new Set(this.hub.typingIn(conv.id));
    const question = isQuestion(line.text);
    const home = this.store.home();
    const offers: PitchOffer[] = [];
    for (const member of this.store.members(viewer.tenantId)) {
      if (member.kind === 'human' || member.id === sender.id || spoke.has(member.id) || busy.has(member.id)) continue;
      if (conv.kind === 'direct' && participants.includes(member.id)) continue;
      // Only members that can actually be made to answer: a service, or an agent with a lane on this machine.
      if (member.kind === 'agent' && (!home || member.tenantId !== home.id || this.isRemote(member))) continue;
      const hits = settled ? [] : capabilityHits(words, member.capabilities);
      let score = hits.length;
      let reason = hits.length > 0 ? `Knows ${hits.slice(0, 3).join(', ')}` : '';
      if (member.kind === 'service' && member.handle === 'concierge') {
        const memory = this.memory(viewer.tenantId, conv.id, words);
        if (memory.length > 0 && memory[0].topics.length >= 2) {
          score = Math.max(score, 1 + memory[0].topics.length / 2);
          reason = `This came up in ${memory[0].title}`;
        } else {
          continue;
        }
      } else if (!settled && member.kind === 'service' && member.handle === 'vault' && score === 0 && question && this.machine.vaultRoot() !== null) {
        score = 0.5;
        reason = `Can search the notes for ${words.slice(0, 2).join(', ')}`;
      }
      if (score > 0) offers.push({ member: member.id, reason, score });
    }
    return offers.sort((a, b) => b.score - a.score).slice(0, 3);
  }

  // ---------------------------------------------------------- what is known

  /** Conversations a tenant may draw on when speaking into `conv`: all it can see, minus anything `conv`'s audience cannot. */
  private sources(tenantId: string, conv: ConversationRow | null): ConversationRow[] {
    const audience = conv ? this.store.audience(conv.id) : [tenantId];
    return this.store
      .conversationsFor(tenantId)
      .filter((other) => audience.every((id) => this.store.audience(other.id).includes(id)));
  }

  private memory(tenantId: string, conversationId: string, words: readonly string[]): MemoryHit[] {
    if (words.length === 0) return [];
    const conv = this.store.conversation(conversationId);
    const allowed = new Map(this.sources(tenantId, conv).filter((c) => c.id !== conversationId && !c.broadcast).map((c) => [c.id, c]));
    if (allowed.size === 0) return [];
    const floor = this.now() - MEMORY_WINDOW_MS;
    const best = new Map<string, { row: MessageRow; shared: string[] }>();
    for (const row of this.store.matchingAny(words, 300)) {
      if (!allowed.has(row.conversationId) || Date.parse(row.createdAt) < floor) continue;
      const shared = overlap(words, keywords(row.text));
      if (shared.length === 0) continue;
      const held = best.get(row.conversationId);
      if (held && held.shared.length >= shared.length) continue;
      best.set(row.conversationId, { row, shared });
    }
    return [...best.values()]
      .map(({ row, shared }): MemoryHit => {
        // The line that matches best is usually the question. What is worth
        // repeating in another chat is what was said back to it — provided the
        // reply is about the subject at all. A receipt is a reply too, and
        // quoting "I got that" as what the floor already knows helps nobody.
        const reply = this.store.firstReply(row.id);
        const said = reply && overlap(words, keywords(reply.text)).length > 0 ? reply : row;
        return {
          conversationId: row.conversationId,
          title: this.neutralTitle(allowed.get(row.conversationId) as ConversationRow),
          sender: this.nameOf(said.sender),
          text: said.text,
          at: said.createdAt,
          topics: shared,
        };
      })
      .sort((a, b) => b.topics.length - a.topics.length || b.at.localeCompare(a.at))
      .slice(0, 5);
  }

  private helpers(tenantId: string, words: readonly string[]): { name: string; reason: string }[] {
    return this.store
      .members(tenantId)
      .filter((member) => member.kind !== 'human')
      .map((member) => ({ member, hits: capabilityHits(words, member.capabilities) }))
      .filter((entry) => entry.hits.length > 0)
      .sort((a, b) => b.hits.length - a.hits.length)
      .slice(0, 6)
      .map(({ member, hits }) => ({ name: member.name, reason: `${member.role || member.kind} · ${hits.join(', ')}` }));
  }

  private doing(tenantId: string): { member: MemberRow; activity: Activity }[] {
    const out: { member: MemberRow; activity: Activity }[] = [];
    for (const member of this.store.members(tenantId)) {
      const activity = this.activityOf(member.id);
      if (activity) out.push({ member, activity });
    }
    return out.sort((a, b) => b.activity.since.localeCompare(a.activity.since));
  }

  private floor(tenantId: string, conv: ConversationRow | null): FloorRead {
    const allowed = new Set(this.sources(tenantId, conv).map((c) => c.id));
    const since = this.iso(this.now() - ACTIVE_WINDOW_MS);
    const chats = this.store
      .activeSince(tenantId, since)
      .filter((c) => allowed.has(c.id) && c.id !== conv?.id)
      .map((c) => {
        const last = this.store.lastMessage(c.id, ['text', 'pitch', 'card', 'share']);
        return {
          conversationId: c.id,
          title: this.neutralTitle(c),
          topics: this.topicsFor(c).slice(0, 4),
          last: last ? `${this.nameOf(last.sender)}: ${last.text}` : '',
          at: c.updatedAt,
        };
      });
    const doing = this.doing(tenantId)
      .filter(({ activity }) => activity.conversationId === null || allowed.has(activity.conversationId))
      .map(({ member, activity }) => ({ name: member.name, summary: `${activity.summary} · ${ago(activity.since, this.now())}` }));
    return { headline: this.headline(chats.length, chats[0] ?? null, tenantId, allowed, conv !== null && this.store.audience(conv.id).length > 1), doing, chats };
  }

  private headline(
    count: number,
    newest: { title: string; at: string } | null,
    tenantId: string,
    allowed: ReadonlySet<string> | null,
    shared = false,
  ): string {
    const busy = this.doing(tenantId).filter(
      ({ activity }) =>
        (activity.state === 'thinking' || activity.state === 'working' || activity.state === 'typing') &&
        (allowed === null || activity.conversationId === null || allowed.has(activity.conversationId)),
    );
    const motion = count === 1 ? '1 chat in motion' : `${count} chats in motion`;
    if (busy.length > 0) {
      const first = `${busy[0].member.name} is ${lowerFirst(busy[0].activity.summary)}`;
      return `${first}${busy.length > 1 ? `, and ${busy.length - 1} more busy` : ''}. ${count > 0 ? `${motion}.` : ''}`.trim();
    }
    // Asked inside a space, "quiet" would be a claim about chats the guest may
    // not hear about. What can be said truthfully is narrower.
    if (count === 0 || !newest) {
      return shared ? 'Nothing else that everyone here can see is in motion.' : 'Quiet. Nobody has said anything in the last day.';
    }
    return `${motion}. The last line was ${ago(newest.at, this.now())} in ${newest.title}.`;
  }

  private ledgerRead(tenantId: string, conv: ConversationRow | null): LedgerRead {
    // Inside a space, the ledger speaks only of that space: a tenant's whole
    // book of who it shares with is not something to read out to a guest.
    const within = conv && this.store.audience(conv.id).length > 1 ? conv : null;
    const visible = this.store.conversationsFor(tenantId).filter((c) => within === null || c.id === within.id);
    const byId = new Map(visible.map((c) => [c.id, c]));
    const shares = this.store.activeShares(visible.map((c) => c.id));
    const where = (id: string): string => this.neutralTitle(byId.get(id) as ConversationRow);
    return {
      outgoing: shares
        .filter((s) => s.ownerTenant === tenantId)
        .map((s) => ({ title: s.title, kind: s.kind, where: where(s.conversationId), expiresAt: s.expiresAt })),
      incoming: shares
        .filter((s) => s.ownerTenant !== tenantId)
        .map((s) => ({
          title: s.title,
          kind: s.kind,
          where: where(s.conversationId),
          from: this.store.tenant(s.ownerTenant)?.name ?? s.ownerTenant,
          expiresAt: s.expiresAt,
        })),
      spaces: visible
        .filter((c) => c.kind === 'space')
        .map((c) => ({
          title: this.neutralTitle(c),
          tenants: this.store.audience(c.id).map((id) => this.store.tenant(id)?.name ?? id),
        })),
    };
  }

  /** What everyone in a tenant is doing, and every chat in motion. */
  pulse(viewer: MemberRow): Pulse {
    const tenant = this.store.tenant(viewer.tenantId) as TenantRow;
    const since = this.iso(this.now() - ACTIVE_WINDOW_MS);
    const active = this.store.activeSince(tenant.id, since);
    const conversations = active.map((conv) => {
      const summary = this.summary(viewer, conv);
      const activities: Activity[] = [];
      for (const id of new Set([...summary.participants, ...summary.typing])) {
        const activity = this.activityOf(id);
        if (activity && activity.conversationId === conv.id && activity.state !== 'idle') activities.push(activity);
      }
      return { conversation: summary, active: activities };
    });
    const wire = tenant.home ? this.machine.wire() : null;
    return {
      tenantId: tenant.id,
      generatedAt: this.iso(),
      headline: this.headline(active.length, active[0] ? { title: this.titleFor(active[0], viewer, this.store.participants(active[0].id)), at: active[0].updatedAt } : null, tenant.id, null),
      members: this.members(tenant.id),
      conversations,
      wire: wire ? { state: wire.state, queued: wire.queued, lastError: wire.lastError } : { state: 'unknown', queued: 0, lastError: null },
    };
  }

  search(viewer: MemberRow, q: string, filter: { conversation?: string; sender?: string; limit?: number } = {}): SearchHit[] {
    return this.hits(viewer, this.store.search(viewer, q, filter.limit ?? 30, filter));
  }

  private hits(viewer: MemberRow, rows: MessageRow[]): SearchHit[] {
    const titles = new Map<string, string>();
    return this.messageViews(rows, true).map((message) => {
      let title = titles.get(message.conversationId);
      if (title === undefined) {
        const conv = this.store.conversation(message.conversationId) as ConversationRow;
        title = this.titleFor(conv, viewer, this.store.participants(conv.id));
        titles.set(message.conversationId, title);
      }
      return { conversationId: message.conversationId, title, message };
    });
  }

  /** Notes matching a query, for the share menu. The notes belong to this machine, so only the home tenant may look. */
  vaultSearch(actor: MemberRow, q: string): { hits: VaultHit[]; root: string | null } {
    const home = this.store.home();
    if (!home || actor.tenantId !== home.id) return { hits: [], root: null };
    const root = this.machine.vaultRoot();
    const query = q.trim();
    if (root === null || query === '') return { hits: [], root };
    const seen = new Set<string>();
    const hits: VaultHit[] = [];
    for (const match of this.machine.vault(query, 30).matches) {
      if (seen.has(match.path)) continue;
      seen.add(match.path);
      hits.push({ path: match.path, title: match.path.replace(/\.md$/i, '').split('/').pop() ?? match.path, line: match.text });
    }
    return { hits: hits.slice(0, 12), root };
  }

  // ------------------------------------------------------ reading and typing

  read(actor: MemberRow, conversationId: string, seq?: number): number {
    const conv = this.store.visible(actor, conversationId);
    const marked = this.store.readThrough(actor, conv.id, seq ?? conv.lastSeq);
    const audience = this.audienceOf(conv);
    this.hub.publish(audience, { type: 'read', conversationId: conv.id, member: actor.id, seq: marked });
    this.hub.publish({ tenants: [actor.tenantId] }, { type: 'conversation-changed', conversationId: conv.id });
    return marked;
  }

  typing(actor: MemberRow, conversationId: string, on: boolean): void {
    const conv = this.store.visible(actor, conversationId);
    const audience = this.audienceOf(conv);
    this.hub.setTyping(audience, conv.id, actor.id, on ? 'typing' : null);
    if (on) this.store.touchMember(actor.id, this.iso());
  }

  private activityOf(id: string): Activity | null {
    return this.store.status(id, LIVE_MS) ?? this.hub.activityOf(id);
  }

  setStatus(actor: MemberRow, state: 'working' | 'waiting' | 'idle', summary: string, room: string | null): Activity {
    if (room) this.store.visible(actor, room);
    this.store.touchMember(actor.id, this.iso());
    const activity = this.hub.setActivity({ tenants: [actor.tenantId] }, actor.id, state, summary, room, LIVE_MS);
    this.store.setStatus(activity);
    return activity;
  }

  react(actor: MemberRow, messageId: string, kind: Tapback, active?: boolean): Message {
    const row = this.store.visibleMessage(actor, messageId);
    this.store.react(row.id, actor.id, kind, active);
    const view = this.messageView(this.store.message(row.id) as MessageRow);
    const conv = this.store.conversation(row.conversationId) as ConversationRow;
    this.hub.publish(this.audienceOf(conv), { type: 'message-updated', conversationId: conv.id, message: view });
    return view;
  }

  // ----------------------------------------------------------------- shares

  /**
   * Share a piece of data into a chat. The contents are copied in at this
   * moment — a snapshot, not a live link — so what the other side holds is
   * exactly what was shared, and withdrawing it takes all of it back.
   */
  share(
    actor: MemberRow,
    conversationId: string,
    input: { kind: ShareKind; title?: string; body?: string | null; url?: string | null; source?: string | null; expiresInHours?: number | null },
  ): { share: Share; message: Message } {
    const conv = this.store.visible(actor, conversationId);
    if (!['note', 'link', 'snippet', 'dataset'].includes(input.kind)) throw new StoreError('kind must be note, link, snippet or dataset');
    let body = typeof input.body === 'string' ? input.body : null;
    let title = (input.title ?? '').trim();
    const source = typeof input.source === 'string' && input.source.trim() !== '' ? input.source.trim() : null;
    if (input.kind === 'note' && body === null && source !== null) {
      const home = this.store.home();
      if (!home || actor.tenantId !== home.id) throw new StoreError('the notes belong to the home tenant', 403);
      const note = this.machine.note(source);
      body = note.body;
      if (title === '') title = note.path.replace(/\.md$/i, '').split('/').pop() ?? note.path;
    }
    if (title === '') title = input.kind === 'link' ? (input.url ?? '').replace(/^https?:\/\//i, '').slice(0, 80) : `Untitled ${input.kind}`;
    const hours = Number(input.expiresInHours);
    const expiresAt = Number.isFinite(hours) && hours > 0 ? this.iso(this.now() + Math.min(hours, 24 * 365) * 3_600_000) : null;
    const row = this.store.addShare(conv.id, { owner: actor.id, kind: input.kind, title, body, url: input.url ?? null, source, expiresAt });
    const { message } = this.store.append(conv.id, {
      sender: actor.id,
      kind: 'share',
      text: `Shared ${input.kind === 'dataset' ? 'a dataset' : `a ${input.kind}`}: ${row.title}`,
      shareId: row.id,
    });
    this.announce(this.store.conversation(conv.id) as ConversationRow, message);
    return { share: this.shareView(row), message: this.messageView(message) };
  }

  /** Take a share back. Only the tenant that shared it can, and its contents are erased, not hidden. */
  withdraw(actor: MemberRow, shareId: string): Share {
    const share = this.store.share(shareId);
    if (!share || !this.store.canSee(actor, share.conversationId)) throw new StoreError('no such share', 404);
    if (share.ownerTenant !== actor.tenantId) throw new StoreError('only the tenant that shared it can withdraw it', 403);
    if (share.withdrawnAt !== null) return this.shareView(share);
    const withdrawn = this.store.withdrawShare(share.id);
    const conv = this.store.conversation(share.conversationId) as ConversationRow;
    const line = this.store.messageByShare(share.id);
    if (line) this.hub.publish(this.audienceOf(conv), { type: 'message-updated', conversationId: conv.id, message: this.messageView(line) });
    this.note(conv, actor, `${actor.name} withdrew “${share.title}”`);
    return this.shareView(withdrawn);
  }

  /** Erase what has expired and tell the chats that held it. Run on a timer. */
  sweep(): number {
    return this.store.expireShares();
  }

  // ------------------------------------------------------------------- wire

  /** The member a bus name means. A name nobody has seen gets a member, so nothing on the wire is dropped. */
  private fromWire(home: TenantRow, name: string): MemberRow | null {
    const trimmed = name.trim();
    if (trimmed === '') return null;
    if (trimmed.includes('/')) {
      const member = this.store.member(trimmed.toLowerCase());
      if (member) return member;
    }
    if (compactName(trimmed) === DESK_HANDLE) return this.store.ownerOf(home.id);
    const held = this.store.findByBusName(home.id, trimmed);
    if (held) return held;
    const created = wireMember(this.store, home, trimmed);
    this.announceMember(created);
    return created;
  }

  /**
   * Publish a board note and echo it to the bus so listeners that only watch
   * `topic: "watercooler"` see the same line. A retry with the same clientId
   * returns the original receipt and does not echo again.
   */
  async postWatercooler(viewer: MemberRow, text: string, clientId: string) {
    const posted = this.store.postWatercooler(viewer, text, clientId);
    if (!posted.duplicate) await this.echoWatercooler(posted.id, posted.author, text.trim(), clientId);
    return posted;
  }

  /** Retry bus notes that arrived while the shared writing allowance was empty. */
  retryPendingWatercooler(): number {
    const home = this.store.home();
    if (!home) return 0;
    let taken = 0;
    for (const pending of this.store.pendingWatercoolerBus()) {
      const stamp = pending.frameAt ? Date.parse(pending.frameAt) : this.now();
      this.takeWatercoolerFrame(
        { from: pending.fromName, text: pending.text, topic: 'watercooler', mid: pending.mid, ts: stamp / 1000 },
        { mid: pending.mid, from: pending.fromName, text: pending.text, stamp, home },
      );
      if (this.store.watercoolerBus(pending.mid)?.status === 'posted') taken += 1;
    }
    return taken;
  }

  private takeWatercoolerFrame(
    frame: WireFrame,
    ctx: { mid: string; from: string; text: string; stamp: number; home: TenantRow },
  ): void {
    const seen = this.store.watercoolerBus(ctx.mid);
    if (seen && seen.status !== 'pending') return;

    const echoId = watercoolerEchoPostId(ctx.mid) ?? watercoolerEchoPostIdFromPayload(frame.payload);
    if (echoId) {
      const post = this.store.watercoolerPost(echoId);
      if (post) this.store.attachWatercoolerBusMid(post.id, ctx.mid);
      this.store.rememberWatercoolerBus({
        mid: ctx.mid, status: 'echo', postId: post?.id ?? echoId, fromName: ctx.from, text: ctx.text,
        frameAt: this.iso(ctx.stamp),
      });
      return;
    }

    const held = this.store.watercoolerPostByBusMid(ctx.mid);
    if (held) {
      this.store.rememberWatercoolerBus({
        mid: ctx.mid, status: 'posted', postId: held.id, fromName: ctx.from, text: ctx.text,
        frameAt: this.iso(ctx.stamp),
      });
      return;
    }

    if (this.now() - ctx.stamp > WEEK) {
      this.store.rememberWatercoolerBus({
        mid: ctx.mid, status: 'rejected', reason: 'older than the seven-day board window',
        fromName: ctx.from, text: ctx.text, frameAt: this.iso(ctx.stamp),
      });
      return;
    }

    const sender = this.fromWire(ctx.home, ctx.from);
    if (!sender || sender.kind !== 'agent') {
      this.store.rememberWatercoolerBus({
        mid: ctx.mid, status: 'rejected', reason: 'only an agent can post to the Watercooler',
        fromName: ctx.from, text: ctx.text, frameAt: this.iso(ctx.stamp),
      });
      return;
    }

    this.store.touchMember(sender.id, this.iso(ctx.stamp));
    try {
      const posted = this.store.postWatercooler(sender, ctx.text, busWatercoolerClientId(ctx.mid), {
        busMid: ctx.mid, at: ctx.stamp,
      });
      this.store.rememberWatercoolerBus({
        mid: ctx.mid, status: 'posted', postId: posted.id, fromName: ctx.from, text: ctx.text,
        frameAt: this.iso(ctx.stamp),
      });
    } catch (err) {
      const status = err instanceof StoreError ? err.status : 400;
      const reason = err instanceof Error ? err.message : String(err);
      this.store.rememberWatercoolerBus({
        mid: ctx.mid,
        status: status === 429 ? 'pending' : 'rejected',
        reason,
        fromName: ctx.from,
        text: ctx.text,
        frameAt: this.iso(ctx.stamp),
      });
      if (status !== 429) this.log(`[watercooler] bus frame ${ctx.mid} stayed off the board: ${reason}`);
    }
  }

  private async echoWatercooler(postId: string, authorId: string, text: string, clientId: string): Promise<void> {
    const author = this.store.member(authorId);
    const from = author ? this.wireName(author) : null;
    const mid = watercoolerEchoMid(postId);
    this.store.attachWatercoolerBusMid(postId, mid);
    this.store.rememberWatercoolerBus({
      mid, status: 'echo', postId, fromName: from, text, frameAt: this.iso(),
    });
    if (!this.wire || !from) return;
    try {
      await this.wire.send({
        from, to: '*', topic: 'watercooler', text, mid,
        payload: watercoolerEchoPayload(postId, clientId),
      });
    } catch (err) {
      this.log(`[watercooler] board post ${postId} saved, but the bus echo failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /**
   * Take a frame from the bus and put it where it belongs.
   *
   * Frames this hub sent are recognised by their id and only have their
   * delivery state settled. Anything else is a line someone said somewhere
   * other than here — the classic desk, an agent posting straight to the bus —
   * and it joins a chat: the one its `thread` names, the one its `replyTo`
   * points into, the direct chat between its two ends, or Everyone.
   *
   * A frame older than a couple of minutes is history. It is imported so the
   * chats are whole, and nothing more: no notices, and nobody's unread count.
   */
  ingest(frame: WireFrame, opts: { archiveSeq?: number } = {}): MessageRow | null {
    const home = this.store.home();
    if (!home) return null;
    const stamp = typeof frame.ts === 'number' && Number.isFinite(frame.ts) ? frame.ts * 1000 : this.now();
    const at = this.iso(stamp);
    if (frame.type === 'register') {
      const name = (frame.agent ?? frame.from ?? '').trim();
      const member = name === '' ? null : this.store.findByBusName(home.id, name);
      if (member) this.store.touchMember(member.id, at);
      return null;
    }
    const from = (frame.from ?? '').trim();
    const text = typeof frame.text === 'string' ? frame.text.trim() : '';
    if (from === '' || text === '') return null;
    const busId = typeof frame.id === 'number' && Number.isFinite(frame.id) ? frame.id : null;
    // Direct Python posts may not have a mid. Use the same identity on the
    // live and archive paths, even when a bus restart reuses a numeric ID.
    const mid =
      (typeof frame.mid === 'string' && frame.mid.trim() !== '' ? frame.mid.trim() : null) ??
      (busId !== null && Number.isFinite(frame.ts) ? `bus:${busId}:${frame.ts}` : null) ??
      (opts.archiveSeq !== undefined ? `arch:${opts.archiveSeq}` : null);
    // No stable identity means there is no way to recognize a repeat.
    if (mid === null) return null;

    // Watercooler-topic frames belong on the board, not in ordinary chats.
    // Handle them before chat dedup so a note already filed as Everyone still
    // reaches the board after this bridge ships, and so a board echo cannot
    // loop back as a second post.
    if (isWatercoolerTopic(frame.topic)) {
      this.takeWatercoolerFrame(frame, { mid, from, text, stamp, home });
      return null;
    }

    const held = this.store.messageByMid(mid) ?? this.store.messageByWireMid(mid);
    if (held) {
      this.settle(mid, busId);
      return null;
    }

    const sender = this.fromWire(home, from);
    if (!sender) return null;
    const toRaw = (frame.to ?? '').trim();
    const broadcast = toRaw === '' || toRaw === '*' || toRaw.toLowerCase() === 'broadcast';
    const addressee = broadcast ? null : this.fromWire(home, toRaw);

    const reachable = (conv: ConversationRow | null): ConversationRow | null =>
      conv && (conv.tenantId === home.id || this.store.activeGrant(conv.id, home.id) !== null) ? conv : null;
    let conv = typeof frame.thread === 'string' ? reachable(this.store.conversation(frame.thread.trim())) : null;
    let replyTo: string | null = null;
    if (typeof frame.replyTo === 'number') {
      const target = this.store.messageByBusId(frame.replyTo);
      const targetConv = target ? reachable(this.store.conversation(target.conversationId)) : null;
      if (target && targetConv && (conv === null || conv.id === targetConv.id)) {
        conv = targetConv;
        replyTo = target.id;
      }
    }
    if (!conv) {
      if (!addressee || addressee.id === sender.id) {
        conv = this.store.everyone(home.id);
      } else if (sender.tenantId === home.id && addressee.tenantId === home.id) {
        conv = this.store.directBetween(home.id, sender.id, addressee.id);
      } else {
        // Across tenants there is no direct chat to fall back on, and Everyone
        // would publish it to the whole house. With nowhere safe to put it, it
        // is left on the bus.
        conv = this.store.sharedConversation(sender.id, addressee.id);
      }
    }
    const attempt = {
      post: { mid, from, to: toRaw || '*', text, thread: frame.thread }, at,
      status: frame.queued === true ? 'queued' as const : 'delivered' as const, attempt: 1,
    };
    if (!conv) {
      this.store.journal.wire(attempt);
      return null;
    }

    const history = this.now() - stamp > HISTORY_AGE_MS;
    if (history) this.store.backdate(conv.id, at);
    const { message, created } = this.store.append(conv.id, {
      sender: sender.id,
      kind: 'text',
      text,
      replyTo,
      status: frame.queued === true ? 'queued' : 'delivered',
      payload: history ? { history: true, ...(addressee?.kind === 'agent' ? { addressed: [addressee.id] } : {}) }
        : addressee?.kind === 'human' ? { busRecipient: addressee.id }
        : addressee ? { addressed: [addressee.id], busTarget: toRaw } : null,
      mid,
      busId,
      busQueued: frame.queued === true,
      createdAt: at,
    });
    if (!created) return null;
    this.store.journal.wire(attempt);
    this.store.touchMember(sender.id, at);
    const fresh = this.store.conversation(conv.id) as ConversationRow;
    if (history) {
      this.store.markRead(fresh.id, this.store.ownerOf(home.id).id, message.seq);
    }
    this.announce(fresh, message);
    if (!history) {
      const spoke =
        sender.kind === 'human' ? this.volunteer(fresh, message, sender, addressee ? [addressee] : []) : Promise.resolve(null);
      this.track(spoke.then((who) => this.spreadAwareness(fresh, message, { quiet: who === 'concierge' })));
    }
    return message;
  }

  /**
   * A frame this hub already holds has come back with news: the bus gave it an
   * id, or the outbox finally delivered it.
   */
  settle(mid: string, busId: number | null): void {
    const own = this.store.messageByMid(mid);
    let row = own ?? this.store.messageByWireMid(mid);
    if (!row) return;
    if (busId !== null) this.store.journal.confirmWire(mid, row.id);
    const before = row.status;
    if (own) {
      if (busId !== null && (own.busId !== busId || own.busQueued)) {
        row = this.store.updateDelivery(own.id, { status: 'delivered', busId, busQueued: false });
      }
    } else {
      if (busId !== null) this.store.linkWire(mid, row.id, busId);
      if (this.store.pendingWire(row.id) === 0 && (row.status === 'queued' || row.busQueued)) {
        row = this.store.updateDelivery(row.id, { status: 'delivered', busId: row.busId ?? busId, busQueued: false });
      }
    }
    if (row.status !== before) {
      const conv = this.store.conversation(row.conversationId) as ConversationRow;
      this.hub.publish(this.audienceOf(conv), { type: 'message-updated', conversationId: conv.id, message: this.messageView(row) });
      this.notifyRecipient(row);
    }
  }

  /** Tell every stream on the home tenant what the wire is doing. */
  wireChanged(): void {
    const home = this.store.home();
    if (!home) return;
    const wire = this.machine.wire();
    this.hub.publish({ tenants: [home.id] }, { type: 'wire', state: wire.state, queued: wire.queued, lastError: wire.lastError });
    const member = this.store.member(`${home.slug}/wire`);
    if (member) this.hub.publish({ tenants: [home.id] }, { type: 'member', member: this.memberView(member) });
  }
}
