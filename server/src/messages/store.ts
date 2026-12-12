import { randomBytes } from 'node:crypto';
import { transaction, type Database, type OpenedDatabase } from './db.js';
import type {
  ConversationKind,
  ConversationRow,
  GrantRow,
  MemberKind,
  MemberRow,
  MessageKind,
  MessagePayload,
  MessageRow,
  MessageStatus,
  Reaction,
  ShareKind,
  ShareRow,
  Tapback,
  TenantRow,
} from './types.js';
import { TAPBACKS } from './types.js';

/**
 * The conversation store: tenants, members, chats, lines, and what may be seen.
 *
 * This layer owns one rule above all others — **a tenant only ever reads its
 * own conversations, plus the spaces another tenant has granted it**. Every
 * read that a route can reach takes the viewing member and checks it here, so
 * the rule is enforced in one tested place rather than remembered at each call
 * site. MULTI-TENANCY.md rejects a shared process for exactly this failure
 * ("one bug is a cross-tenant data leak"); keeping isolation in the store, under
 * test, is what makes one process for several tenants defensible locally.
 *
 * Everything here is synchronous: `node:sqlite` is, and a store that cannot be
 * interleaved mid-append is what keeps per-conversation `seq` gapless.
 */

export class StoreError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 403 | 404 | 409 = 400,
  ) {
    super(message);
  }
}

const SLUG_RE = /^[a-z][a-z0-9-]{1,30}$/;
const HANDLE_RE = /^[a-z0-9][a-z0-9._-]{0,47}$/;

/** Kinds that count toward unread. Housekeeping lines never light the dot. */
const UNREAD_KINDS: readonly MessageKind[] = ['text', 'pitch', 'card', 'share'];

const TENANT_COLORS = ['#0a84ff', '#30d158', '#ff9f0a', '#bf5af2', '#ff375f', '#64d2ff', '#ffd60a', '#ac8e68'];

/** Time-sortable, collision-resistant ids that are short enough for the bus's 64-char `thread`. */
export function newId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}${randomBytes(5).toString('hex')}`;
}

export function slugify(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/^(\d)/, 't$1')
    .slice(0, 31);
}

/** A bus name as a handle: lower-case, safe characters, never empty. */
export function handleFor(name: string): string {
  const handle = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[-._]+|[-._]+$/g, '')
    .slice(0, 48);
  return handle === '' ? 'member' : handle;
}

/** Same rule the client uses for seat names: case and punctuation are not identity. */
export function compactName(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function json<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || raw === '') return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

type Row = Record<string, unknown>;

function str(value: unknown): string {
  return typeof value === 'string' ? value : value === null || value === undefined ? '' : String(value);
}

function strOrNull(value: unknown): string | null {
  return value === null || value === undefined ? null : String(value);
}

function num(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function tenantFrom(row: Row): TenantRow {
  return {
    id: str(row.id),
    slug: str(row.slug),
    name: str(row.name),
    color: str(row.color),
    home: num(row.home) === 1,
    ownerHandle: str(row.owner_handle),
    createdAt: str(row.created_at),
  };
}

function memberFrom(row: Row): MemberRow {
  return {
    id: str(row.id),
    tenantId: str(row.tenant_id),
    handle: str(row.handle),
    name: str(row.name),
    kind: str(row.kind) as MemberKind,
    role: str(row.role),
    harness: str(row.harness),
    color: str(row.color),
    capabilities: json<string[]>(row.capabilities, []),
    capabilitiesSet: num(row.capabilities_set) === 1,
    lane: str(row.lane),
    source: str(row.source),
    busName: strOrNull(row.bus_name),
    aliases: json<string[]>(row.aliases, []),
    lastSeenAt: strOrNull(row.last_seen_at),
    createdAt: str(row.created_at),
  };
}

function conversationFrom(row: Row): ConversationRow {
  return {
    id: str(row.id),
    tenantId: str(row.tenant_id),
    kind: str(row.kind) as ConversationKind,
    title: str(row.title),
    directKey: strOrNull(row.direct_key),
    broadcast: num(row.broadcast) === 1,
    autopitch: num(row.autopitch) === 1,
    lastSeq: num(row.last_seq),
    createdAt: str(row.created_at),
    updatedAt: str(row.updated_at),
  };
}

function messageFrom(row: Row): MessageRow {
  return {
    id: str(row.id),
    conversationId: str(row.conversation_id),
    seq: num(row.seq),
    sender: str(row.sender),
    kind: str(row.kind) as MessageKind,
    text: str(row.text),
    replyTo: strOrNull(row.reply_to),
    mentions: json<string[]>(row.mentions, []),
    status: str(row.status) as MessageStatus,
    payload: json<MessagePayload | null>(row.payload, null),
    shareId: strOrNull(row.share_id),
    mid: strOrNull(row.mid),
    busId: row.bus_id === null || row.bus_id === undefined ? null : num(row.bus_id),
    busQueued: num(row.bus_queued) === 1,
    createdAt: str(row.created_at),
  };
}

function shareFrom(row: Row): ShareRow {
  return {
    id: str(row.id),
    conversationId: str(row.conversation_id),
    owner: str(row.owner),
    ownerTenant: str(row.owner_tenant),
    kind: str(row.kind) as ShareKind,
    title: str(row.title),
    body: strOrNull(row.body),
    url: strOrNull(row.url),
    source: strOrNull(row.source),
    bytes: num(row.bytes),
    expiresAt: strOrNull(row.expires_at),
    withdrawnAt: strOrNull(row.withdrawn_at),
    createdAt: str(row.created_at),
  };
}

function grantFrom(row: Row): GrantRow {
  return {
    conversationId: str(row.conversation_id),
    tenantId: str(row.tenant_id),
    grantedBy: str(row.granted_by),
    grantedAt: str(row.granted_at),
    revokedAt: strOrNull(row.revoked_at),
  };
}

export interface MemberInput {
  handle: string;
  name: string;
  kind: MemberKind;
  role?: string;
  harness?: string;
  color?: string;
  capabilities?: string[];
  lane?: string;
  source?: string;
  busName?: string | null;
  aliases?: string[];
}

export interface AppendInput {
  sender: string;
  kind?: MessageKind;
  text: string;
  replyTo?: string | null;
  mentions?: string[];
  status?: MessageStatus;
  payload?: MessagePayload | null;
  shareId?: string | null;
  mid?: string | null;
  busId?: number | null;
  busQueued?: boolean;
  createdAt?: string;
}

export interface ShareInput {
  owner: string;
  kind: ShareKind;
  title: string;
  body?: string | null;
  url?: string | null;
  source?: string | null;
  expiresAt?: string | null;
}

/** Largest body a share may carry. A space is for handing over data, not hosting files. */
export const SHARE_MAX_BYTES = 256 * 1024;

export class MessageStore {
  readonly db: Database;
  readonly hasFts: boolean;
  readonly location: string;
  private readonly now: () => number;

  constructor(opened: OpenedDatabase, opts: { now?: () => number } = {}) {
    this.db = opened.db;
    this.hasFts = opened.hasFts;
    this.location = opened.path;
    this.now = opts.now ?? (() => Date.now());
  }

  private iso(): string {
    return new Date(this.now()).toISOString();
  }

  private one(sql: string, ...params: unknown[]): Row | undefined {
    return this.db.prepare(sql).get(...params) as Row | undefined;
  }

  private many(sql: string, ...params: unknown[]): Row[] {
    return this.db.prepare(sql).all(...params) as Row[];
  }

  private run(sql: string, ...params: unknown[]): number {
    return Number(this.db.prepare(sql).run(...params).changes);
  }

  tx<T>(fn: () => T): T {
    return transaction(this.db, fn);
  }

  // ------------------------------------------------------------------- meta

  getMeta(key: string): string | null {
    const row = this.one('SELECT value FROM meta WHERE key = ?', key);
    return row ? str(row.value) : null;
  }

  setMeta(key: string, value: string): void {
    this.run(
      'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      key,
      value,
    );
  }

  // ---------------------------------------------------------------- tenants

  tenants(): TenantRow[] {
    return this.many('SELECT * FROM tenants ORDER BY home DESC, created_at ASC').map(tenantFrom);
  }

  tenant(idOrSlug: string): TenantRow | null {
    const key = idOrSlug.trim();
    const row = this.one('SELECT * FROM tenants WHERE id = ? OR slug = ?', key, key.toLowerCase());
    return row ? tenantFrom(row) : null;
  }

  home(): TenantRow | null {
    const row = this.one('SELECT * FROM tenants WHERE home = 1 LIMIT 1');
    return row ? tenantFrom(row) : null;
  }

  memberCount(tenantId: string): number {
    return num(this.one('SELECT COUNT(*) AS n FROM members WHERE tenant_id = ?', tenantId)?.n);
  }

  /**
   * A tenant arrives with its owner and its Everyone channel, because a tenant
   * nobody can act for, or with nowhere to say anything, is not usable.
   */
  createTenant(input: {
    name: string;
    slug?: string;
    color?: string;
    home?: boolean;
    ownerHandle?: string;
    ownerName?: string;
  }): TenantRow {
    const name = input.name.trim();
    if (name === '') throw new StoreError('name is required');
    if (name.length > 60) throw new StoreError('name is longer than 60 characters');
    const slug = (input.slug ?? slugify(name)).trim().toLowerCase();
    if (!SLUG_RE.test(slug)) {
      throw new StoreError('slug must be 2-31 lower-case letters, digits or dashes, starting with a letter');
    }
    if (this.tenant(slug)) throw new StoreError(`a tenant called "${slug}" already exists`, 409);
    if (input.home && this.home()) throw new StoreError('there is already a home tenant', 409);
    const ownerHandle = handleFor(input.ownerHandle ?? 'owner');
    const color = input.color?.match(/^#[0-9a-fA-F]{6}$/)
      ? input.color.toLowerCase()
      : TENANT_COLORS[this.tenants().length % TENANT_COLORS.length];
    const id = `t_${slug}`;
    const at = this.iso();
    return this.tx(() => {
      this.run(
        'INSERT INTO tenants (id, slug, name, color, home, owner_handle, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        id,
        slug,
        name,
        color,
        input.home ? 1 : 0,
        ownerHandle,
        at,
      );
      this.upsertMember(id, {
        handle: ownerHandle,
        name: input.ownerName?.trim() || name,
        kind: 'human',
        role: 'Owner',
        harness: 'human',
        color,
        lane: 'A person, reading this in Connecture.',
        source: 'tenant',
      });
      this.everyone(id);
      return this.tenant(id) as TenantRow;
    });
  }

  ownerOf(tenantId: string): MemberRow {
    const tenant = this.tenant(tenantId);
    if (!tenant) throw new StoreError('no such tenant', 404);
    const owner = this.member(`${tenant.slug}/${tenant.ownerHandle}`);
    if (!owner) throw new StoreError(`tenant ${tenant.slug} has no owner`, 404);
    return owner;
  }

  // ---------------------------------------------------------------- members

  member(id: string): MemberRow | null {
    const row = this.one('SELECT * FROM members WHERE id = ?', id);
    return row ? memberFrom(row) : null;
  }

  members(tenantId: string): MemberRow[] {
    return this.many('SELECT * FROM members WHERE tenant_id = ? ORDER BY kind, name COLLATE NOCASE', tenantId).map(
      memberFrom,
    );
  }

  allMembers(): MemberRow[] {
    return this.many('SELECT * FROM members ORDER BY tenant_id, kind, name COLLATE NOCASE').map(memberFrom);
  }

  /**
   * Add or refresh a member. A sync may run every few seconds, so refreshing
   * never overwrites what a person chose: capabilities they edited stay theirs.
   */
  upsertMember(tenantId: string, input: MemberInput): MemberRow {
    const tenant = this.tenant(tenantId);
    if (!tenant) throw new StoreError('no such tenant', 404);
    const handle = input.handle.trim().toLowerCase();
    if (!HANDLE_RE.test(handle)) {
      throw new StoreError('handle must be lower-case letters, digits, dots, dashes or underscores');
    }
    const name = input.name.trim() || handle;
    const id = `${tenant.slug}/${handle}`;
    const existing = this.member(id);
    const at = this.iso();
    const aliases = [...new Set([...(existing?.aliases ?? []), ...(input.aliases ?? [])].filter((a) => a.trim() !== ''))];
    if (!existing) {
      this.run(
        `INSERT INTO members (id, tenant_id, handle, name, kind, role, harness, color, capabilities, lane, source,
           bus_name, aliases, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        tenant.id,
        handle,
        name,
        input.kind,
        input.role ?? '',
        input.harness ?? 'custom',
        input.color ?? '#9aa3b5',
        JSON.stringify(normalizeCapabilities(input.capabilities ?? [])),
        input.lane ?? '',
        input.source ?? 'api',
        input.busName ?? null,
        JSON.stringify(aliases),
        at,
      );
      // Everyone in a tenant is in its Everyone channel, from the moment they exist.
      this.joinEveryone(this.member(id) as MemberRow);
    } else {
      this.run(
        `UPDATE members SET name = ?, kind = ?, role = ?, harness = ?, color = ?, lane = ?, source = ?,
           bus_name = COALESCE(?, bus_name), aliases = ?,
           capabilities = CASE WHEN capabilities_set = 1 THEN capabilities ELSE ? END
         WHERE id = ?`,
        name,
        input.kind,
        input.role ?? existing.role,
        input.harness ?? existing.harness,
        input.color ?? existing.color,
        input.lane ?? existing.lane,
        input.source ?? existing.source,
        input.busName ?? null,
        JSON.stringify(aliases),
        JSON.stringify(normalizeCapabilities(input.capabilities ?? existing.capabilities)),
        id,
      );
    }
    return this.member(id) as MemberRow;
  }

  updateMember(id: string, patch: { name?: string; role?: string; capabilities?: string[] }): MemberRow {
    const member = this.member(id);
    if (!member) throw new StoreError('no such member', 404);
    if (patch.name !== undefined) {
      const name = patch.name.trim();
      if (name === '') throw new StoreError('name cannot be empty');
      this.run('UPDATE members SET name = ? WHERE id = ?', name.slice(0, 80), id);
    }
    if (patch.role !== undefined) this.run('UPDATE members SET role = ? WHERE id = ?', patch.role.trim().slice(0, 80), id);
    if (patch.capabilities !== undefined) {
      this.run(
        'UPDATE members SET capabilities = ?, capabilities_set = 1 WHERE id = ?',
        JSON.stringify(normalizeCapabilities(patch.capabilities)),
        id,
      );
    }
    return this.member(id) as MemberRow;
  }

  touchMember(id: string, at = this.iso()): void {
    this.run('UPDATE members SET last_seen_at = ? WHERE id = ? AND (last_seen_at IS NULL OR last_seen_at < ?)', at, id, at);
  }

  /** The home-tenant member a bus name means: handle, bus name, or an alias, ignoring case and punctuation. */
  findByBusName(tenantId: string, busName: string): MemberRow | null {
    const wanted = compactName(busName);
    if (wanted === '') return null;
    for (const member of this.members(tenantId)) {
      if (compactName(member.handle) === wanted) return member;
      if (member.busName && compactName(member.busName) === wanted) return member;
      if (member.aliases.some((alias) => compactName(alias) === wanted)) return member;
    }
    return null;
  }

  // ---------------------------------------------------------- conversations

  conversation(id: string): ConversationRow | null {
    const row = this.one('SELECT * FROM conversations WHERE id = ?', id);
    return row ? conversationFrom(row) : null;
  }

  participants(conversationId: string): string[] {
    // In the order they joined. For a chat that began on the wire that is
    // sender then addressee, which is the order its title should read in.
    return this.many('SELECT member_id FROM participants WHERE conversation_id = ? ORDER BY rowid', conversationId).map(
      (row) => str(row.member_id),
    );
  }

  isParticipant(conversationId: string, memberId: string): boolean {
    return this.one('SELECT 1 AS x FROM participants WHERE conversation_id = ? AND member_id = ?', conversationId, memberId) !== undefined;
  }

  /** The tenant's Everyone channel — the bus broadcast for the home tenant. Created on first use. */
  everyone(tenantId: string): ConversationRow {
    const row = this.one('SELECT * FROM conversations WHERE tenant_id = ? AND broadcast = 1 LIMIT 1', tenantId);
    if (row) return conversationFrom(row);
    const id = newId('c');
    const at = this.iso();
    this.run(
      `INSERT INTO conversations (id, tenant_id, kind, title, broadcast, autopitch, created_at, updated_at)
       VALUES (?, ?, 'group', 'Everyone', 1, 1, ?, ?)`,
      id,
      tenantId,
      at,
      at,
    );
    for (const member of this.members(tenantId)) this.addParticipantRow(id, member.id, 'member');
    return this.conversation(id) as ConversationRow;
  }

  private addParticipantRow(conversationId: string, memberId: string, role: 'owner' | 'member'): boolean {
    return (
      this.run(
        'INSERT OR IGNORE INTO participants (conversation_id, member_id, role, joined_at) VALUES (?, ?, ?, ?)',
        conversationId,
        memberId,
        role,
        this.iso(),
      ) > 0
    );
  }

  /** Every member of a tenant is in its Everyone channel, including ones who arrive later. */
  joinEveryone(member: MemberRow): void {
    const everyone = this.everyone(member.tenantId);
    this.addParticipantRow(everyone.id, member.id, 'member');
  }

  /** The one direct chat between two members. Created when `create` and absent. */
  directBetween(tenantId: string, a: string, b: string, create = true): ConversationRow | null {
    if (a === b) throw new StoreError('a direct chat needs two different members');
    const key = [a, b].sort().join('|');
    const row = this.one('SELECT * FROM conversations WHERE direct_key = ?', key);
    if (row) return conversationFrom(row);
    if (!create) return null;
    for (const id of [a, b]) {
      const member = this.member(id);
      if (!member) throw new StoreError(`no such member: ${id}`, 404);
      if (member.tenantId !== tenantId) throw new StoreError('a direct chat stays inside one tenant; start a space instead');
    }
    const id = newId('c');
    const at = this.iso();
    return this.tx(() => {
      this.run(
        `INSERT INTO conversations (id, tenant_id, kind, title, direct_key, autopitch, created_at, updated_at)
         VALUES (?, ?, 'direct', '', ?, 1, ?, ?)`,
        id,
        tenantId,
        key,
        at,
        at,
      );
      this.addParticipantRow(id, a, 'member');
      this.addParticipantRow(id, b, 'member');
      return this.conversation(id) as ConversationRow;
    });
  }

  /**
   * A group inside one tenant, or a space when anyone comes from elsewhere.
   * A space is held open by one grant per guest tenant; the host tenant needs
   * none, because it is the host's data to begin with.
   */
  createGroup(tenantId: string, creator: string, memberIds: string[], title = ''): ConversationRow {
    const host = this.tenant(tenantId);
    if (!host) throw new StoreError('no such tenant', 404);
    const ids = [...new Set([creator, ...memberIds])];
    const members = ids.map((id) => {
      const member = this.member(id);
      if (!member) throw new StoreError(`no such member: ${id}`, 404);
      return member;
    });
    if (members.length < 2) throw new StoreError('a group needs at least one other member');
    const guests = [...new Set(members.map((m) => m.tenantId).filter((t) => t !== host.id))];
    const kind: ConversationKind = guests.length > 0 ? 'space' : 'group';
    const id = newId('c');
    const at = this.iso();
    return this.tx(() => {
      this.run(
        `INSERT INTO conversations (id, tenant_id, kind, title, autopitch, created_at, updated_at)
         VALUES (?, ?, ?, ?, 1, ?, ?)`,
        id,
        host.id,
        kind,
        title.trim().slice(0, 80),
        at,
        at,
      );
      for (const member of members) this.addParticipantRow(id, member.id, member.id === creator ? 'owner' : 'member');
      for (const guest of guests) this.grant(id, guest, creator);
      return this.conversation(id) as ConversationRow;
    });
  }

  addParticipant(conversationId: string, memberId: string): boolean {
    const conv = this.conversation(conversationId);
    if (!conv) throw new StoreError('no such conversation', 404);
    if (conv.kind === 'direct') throw new StoreError('a direct chat has two people; start a group to add a third');
    const member = this.member(memberId);
    if (!member) throw new StoreError(`no such member: ${memberId}`, 404);
    if (member.tenantId !== conv.tenantId) {
      if (conv.kind !== 'space') throw new StoreError(`${member.name} is in another tenant; only a space spans tenants`, 403);
      if (!this.activeGrant(conversationId, member.tenantId)) {
        throw new StoreError(`invite ${member.tenantId.replace(/^t_/, '')} to this space first`, 403);
      }
    }
    return this.addParticipantRow(conversationId, memberId, 'member');
  }

  removeParticipant(conversationId: string, memberId: string): boolean {
    const conv = this.conversation(conversationId);
    if (!conv) throw new StoreError('no such conversation', 404);
    if (conv.kind === 'direct') throw new StoreError('nobody can leave a direct chat');
    if (conv.broadcast) throw new StoreError('everyone in a tenant is in its Everyone channel');
    return this.run('DELETE FROM participants WHERE conversation_id = ? AND member_id = ?', conversationId, memberId) > 0;
  }

  /** A group becomes a space the moment another tenant is invited. There is no way back: a space keeps its history of grants. */
  makeSpace(conversationId: string): void {
    this.run("UPDATE conversations SET kind = 'space' WHERE id = ? AND kind = 'group' AND broadcast = 0", conversationId);
  }

  /** The newest conversation two members are both in, of any kind. */
  sharedConversation(a: string, b: string): ConversationRow | null {
    const row = this.one(
      `SELECT c.* FROM conversations c
       WHERE c.broadcast = 0
         AND EXISTS (SELECT 1 FROM participants p WHERE p.conversation_id = c.id AND p.member_id = ?)
         AND EXISTS (SELECT 1 FROM participants p WHERE p.conversation_id = c.id AND p.member_id = ?)
       ORDER BY c.updated_at DESC LIMIT 1`,
      a,
      b,
    );
    return row ? conversationFrom(row) : null;
  }

  /**
   * Date an empty conversation to the first line it is about to receive.
   *
   * A chat rebuilt from the bus archive is created now but began whenever its
   * first frame was sent. Left alone it would carry today's date, sort above
   * chats that are really newer, and count as "in motion" on the strength of
   * having been imported.
   */
  backdate(conversationId: string, at: string): void {
    this.run(
      'UPDATE conversations SET created_at = ?, updated_at = ? WHERE id = ? AND last_seq = 0 AND created_at > ?',
      at,
      at,
      conversationId,
      at,
    );
  }

  setTitle(conversationId: string, title: string): void {
    this.run('UPDATE conversations SET title = ? WHERE id = ?', title.trim().slice(0, 80), conversationId);
  }

  setAutopitch(conversationId: string, on: boolean): void {
    this.run('UPDATE conversations SET autopitch = ? WHERE id = ?', on ? 1 : 0, conversationId);
  }

  /** Tenant ids that may see a conversation: the host, and every guest whose grant still stands. */
  audience(conversationId: string): string[] {
    const conv = this.conversation(conversationId);
    if (!conv) return [];
    const guests = this.grants(conversationId)
      .filter((g) => g.revokedAt === null)
      .map((g) => g.tenantId);
    return [conv.tenantId, ...guests.filter((t) => t !== conv.tenantId)];
  }

  /**
   * The isolation rule, and the only one: **the tenant is the trust boundary.**
   *
   * A member sees every conversation its own tenant hosts — a tenant is one
   * person or one small team sharing a floor on purpose, and "every chat knows
   * what the others are doing" is the point of it. Across tenants nothing is
   * visible at all, except a space, and only while that tenant's grant stands.
   */
  canSee(viewer: MemberRow, conversationId: string): boolean {
    const conv = this.conversation(conversationId);
    if (!conv) return false;
    if (conv.tenantId === viewer.tenantId) return true;
    return this.activeGrant(conv.id, viewer.tenantId) !== null;
  }

  /** Throws 404 rather than 403 for a chat the viewer may not see, so ids cannot be probed. */
  visible(viewer: MemberRow, conversationId: string): ConversationRow {
    if (!this.canSee(viewer, conversationId)) throw new StoreError('no such conversation', 404);
    return this.conversation(conversationId) as ConversationRow;
  }

  isOwner(member: MemberRow): boolean {
    const tenant = this.tenant(member.tenantId);
    return tenant !== null && member.kind === 'human' && member.handle === tenant.ownerHandle;
  }

  /** Every conversation a tenant may see: the ones it hosts, and the spaces it is granted into. Newest first. */
  conversationsFor(tenantId: string): ConversationRow[] {
    return this.many(
      `SELECT c.* FROM conversations c
       WHERE c.tenant_id = ?
          OR EXISTS (SELECT 1 FROM grants g WHERE g.conversation_id = c.id AND g.tenant_id = ? AND g.revoked_at IS NULL)
       ORDER BY c.updated_at DESC`,
      tenantId,
      tenantId,
    ).map(conversationFrom);
  }

  /** Conversations in a tenant with a line since `sinceIso`, newest first. Used by awareness. */
  activeSince(tenantId: string, sinceIso: string): ConversationRow[] {
    return this.many(
      `SELECT c.* FROM conversations c
       WHERE (c.tenant_id = ?
              OR EXISTS (SELECT 1 FROM grants g WHERE g.conversation_id = c.id AND g.tenant_id = ? AND g.revoked_at IS NULL))
         AND c.updated_at >= ? AND c.last_seq > 0
       ORDER BY c.updated_at DESC`,
      tenantId,
      tenantId,
      sinceIso,
    ).map(conversationFrom);
  }

  // ------------------------------------------------------------------ prefs

  prefs(conversationId: string, memberId: string): { lastReadSeq: number; pinned: boolean; muted: boolean } {
    const row = this.one('SELECT * FROM prefs WHERE conversation_id = ? AND member_id = ?', conversationId, memberId);
    return {
      lastReadSeq: num(row?.last_read_seq),
      pinned: num(row?.pinned) === 1,
      muted: num(row?.muted) === 1,
    };
  }

  setPrefs(conversationId: string, memberId: string, patch: { pinned?: boolean; muted?: boolean }): void {
    const current = this.prefs(conversationId, memberId);
    this.run(
      `INSERT INTO prefs (conversation_id, member_id, last_read_seq, pinned, muted) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(conversation_id, member_id) DO UPDATE SET pinned = excluded.pinned, muted = excluded.muted`,
      conversationId,
      memberId,
      current.lastReadSeq,
      (patch.pinned ?? current.pinned) ? 1 : 0,
      (patch.muted ?? current.muted) ? 1 : 0,
    );
  }

  /** Move a read marker forward. It never moves back: reading an old page is not unreading. */
  markRead(conversationId: string, memberId: string, seq: number): number {
    const conv = this.conversation(conversationId);
    if (!conv) throw new StoreError('no such conversation', 404);
    const target = Math.max(0, Math.min(Math.trunc(seq), conv.lastSeq));
    this.run(
      `INSERT INTO prefs (conversation_id, member_id, last_read_seq) VALUES (?, ?, ?)
       ON CONFLICT(conversation_id, member_id) DO UPDATE SET
         last_read_seq = MAX(prefs.last_read_seq, excluded.last_read_seq)`,
      conversationId,
      memberId,
      target,
    );
    return this.prefs(conversationId, memberId).lastReadSeq;
  }

  readMarkers(conversationId: string): Map<string, number> {
    const out = new Map<string, number>();
    for (const row of this.many('SELECT member_id, last_read_seq FROM prefs WHERE conversation_id = ?', conversationId)) {
      out.set(str(row.member_id), num(row.last_read_seq));
    }
    return out;
  }

  unread(conversationId: string, viewerId: string): number {
    const { lastReadSeq } = this.prefs(conversationId, viewerId);
    const kinds = UNREAD_KINDS.map(() => '?').join(', ');
    return num(
      this.one(
        `SELECT COUNT(*) AS n FROM messages
         WHERE conversation_id = ? AND seq > ? AND sender != ? AND kind IN (${kinds})`,
        conversationId,
        lastReadSeq,
        viewerId,
        ...UNREAD_KINDS,
      )?.n,
    );
  }

  // --------------------------------------------------------------- messages

  /**
   * Append one line. `seq` is assigned here, inside the transaction, so it is
   * gapless per conversation. A `mid` already held returns the held line
   * instead of a second copy — the same rule store-and-forward relies on.
   */
  append(conversationId: string, input: AppendInput): { message: MessageRow; created: boolean } {
    if (input.mid) {
      const held = this.messageByMid(input.mid);
      if (held) return { message: held, created: false };
    }
    return this.tx(() => {
      const conv = this.conversation(conversationId);
      if (!conv) throw new StoreError('no such conversation', 404);
      const seq = conv.lastSeq + 1;
      const id = newId('msg');
      const at = input.createdAt ?? this.iso();
      const text = input.text.slice(0, 8000);
      this.run(
        `INSERT INTO messages (id, conversation_id, seq, sender, kind, text, reply_to, mentions, status, payload,
           share_id, mid, bus_id, bus_queued, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        conversationId,
        seq,
        input.sender,
        input.kind ?? 'text',
        text,
        input.replyTo ?? null,
        JSON.stringify(input.mentions ?? []),
        input.status ?? 'delivered',
        input.payload ? JSON.stringify(input.payload) : null,
        input.shareId ?? null,
        input.mid ?? null,
        input.busId ?? null,
        input.busQueued ? 1 : 0,
        at,
      );
      // A conversation's clock follows its newest line, even when an archived
      // frame arrives out of order: `updated_at` only ever moves forward. An
      // awareness notice is the exception — it is about another chat, and a
      // chat that jumps to the top because something happened elsewhere would
      // make the list lie about where the talking is.
      this.run(
        'UPDATE conversations SET last_seq = ?, updated_at = CASE WHEN ? THEN updated_at ELSE MAX(updated_at, ?) END WHERE id = ?',
        seq,
        (input.kind ?? 'text') === 'aware' ? 1 : 0,
        at,
        conversationId,
      );
      // Saying something means having read everything before it.
      this.markRead(conversationId, input.sender, seq);
      if (this.hasFts && (input.kind ?? 'text') !== 'event') {
        this.run('INSERT INTO messages_fts (message_id, conversation_id, text) VALUES (?, ?, ?)', id, conversationId, text);
      }
      return { message: this.message(id) as MessageRow, created: true };
    });
  }

  message(id: string): MessageRow | null {
    const row = this.one('SELECT * FROM messages WHERE id = ?', id);
    return row ? messageFrom(row) : null;
  }

  messageByMid(mid: string): MessageRow | null {
    const row = this.one('SELECT * FROM messages WHERE mid = ?', mid);
    return row ? messageFrom(row) : null;
  }

  /** The first line that was written as a reply to this one, if any. */
  firstReply(messageId: string): MessageRow | null {
    const row = this.one(
      "SELECT * FROM messages WHERE reply_to = ? AND kind IN ('text', 'pitch') ORDER BY seq ASC LIMIT 1",
      messageId,
    );
    return row ? messageFrom(row) : null;
  }

  /** Remember that a bus frame belongs to a message, so its echo and any reply find their way back. */
  linkWire(mid: string, messageId: string, busId: number | null): void {
    this.run(
      `INSERT INTO wire_links (mid, message_id, bus_id) VALUES (?, ?, ?)
       ON CONFLICT(mid) DO UPDATE SET bus_id = COALESCE(excluded.bus_id, wire_links.bus_id)`,
      mid,
      messageId,
      busId,
    );
  }

  messageByWireMid(mid: string): MessageRow | null {
    const row = this.one('SELECT message_id FROM wire_links WHERE mid = ?', mid);
    return row ? this.message(str(row.message_id)) : null;
  }

  /**
   * The message behind a bus id. Bus ids restart with the bus, so the newest
   * claim wins: an answer refers to something recent far more often than to a
   * frame from before the last restart.
   */
  messageByBusId(busId: number): MessageRow | null {
    const link = this.one('SELECT message_id FROM wire_links WHERE bus_id = ? ORDER BY rowid DESC LIMIT 1', busId);
    if (link) return this.message(str(link.message_id));
    const row = this.one('SELECT * FROM messages WHERE bus_id = ? ORDER BY created_at DESC LIMIT 1', busId);
    return row ? messageFrom(row) : null;
  }

  updateDelivery(id: string, patch: { status?: MessageStatus; busId?: number | null; busQueued?: boolean }): MessageRow {
    const current = this.message(id);
    if (!current) throw new StoreError('no such message', 404);
    this.run(
      'UPDATE messages SET status = ?, bus_id = ?, bus_queued = ? WHERE id = ?',
      patch.status ?? current.status,
      patch.busId === undefined ? current.busId : patch.busId,
      (patch.busQueued ?? current.busQueued) ? 1 : 0,
      id,
    );
    return this.message(id) as MessageRow;
  }

  /** Lines before `before` (a seq), oldest first. */
  history(conversationId: string, opts: { before?: number; limit?: number } = {}): { messages: MessageRow[]; hasMore: boolean } {
    const limit = Math.min(Math.max(Math.trunc(opts.limit ?? 60), 1), 200);
    const before = opts.before !== undefined && Number.isFinite(opts.before) ? Math.trunc(opts.before) : Number.MAX_SAFE_INTEGER;
    const rows = this.many(
      'SELECT * FROM messages WHERE conversation_id = ? AND seq < ? ORDER BY seq DESC LIMIT ?',
      conversationId,
      before,
      limit + 1,
    );
    const hasMore = rows.length > limit;
    return { messages: rows.slice(0, limit).reverse().map(messageFrom), hasMore };
  }

  /** Lines after `since` (a seq), oldest first. The catch-up read for agents. */
  since(conversationId: string, since: number, limit = 100): MessageRow[] {
    return this.many(
      'SELECT * FROM messages WHERE conversation_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?',
      conversationId,
      Math.max(0, Math.trunc(since)),
      Math.min(Math.max(Math.trunc(limit), 1), 500),
    ).map(messageFrom);
  }

  /** The newest line of the given kinds. */
  lastMessage(conversationId: string, kinds: readonly MessageKind[] = ['text', 'pitch', 'card', 'share', 'event']): MessageRow | null {
    const marks = kinds.map(() => '?').join(', ');
    const row = this.one(
      `SELECT * FROM messages WHERE conversation_id = ? AND kind IN (${marks}) ORDER BY seq DESC LIMIT 1`,
      conversationId,
      ...kinds,
    );
    return row ? messageFrom(row) : null;
  }

  /** Recent text of a conversation, oldest first, for topics and model context. */
  recentText(conversationId: string, limit = 30): MessageRow[] {
    return this.many(
      `SELECT * FROM messages WHERE conversation_id = ? AND kind IN ('text', 'pitch', 'card')
       ORDER BY seq DESC LIMIT ?`,
      conversationId,
      limit,
    )
      .reverse()
      .map(messageFrom);
  }

  /** When a member last pitched into a conversation, in ms since the epoch, or null. */
  lastPitchAt(conversationId: string, memberId: string): number | null {
    const row = this.one(
      `SELECT created_at FROM messages WHERE conversation_id = ? AND sender = ? AND kind IN ('pitch', 'card')
       ORDER BY seq DESC LIMIT 1`,
      conversationId,
      memberId,
    );
    return row ? Date.parse(str(row.created_at)) : null;
  }

  /** When an awareness notice linking `a` to `b` was last posted in `a`. */
  lastAwareAt(conversationId: string, relatedId: string): number | null {
    const rows = this.many(
      `SELECT created_at, payload FROM messages WHERE conversation_id = ? AND kind = 'aware'
       ORDER BY seq DESC LIMIT 20`,
      conversationId,
    );
    for (const row of rows) {
      const payload = json<MessagePayload | null>(row.payload, null);
      if (payload?.related?.some((r) => r.conversationId === relatedId)) return Date.parse(str(row.created_at));
    }
    return null;
  }

  // -------------------------------------------------------------- reactions

  /**
   * iMessage's rule: one tapback per person per line. The same one again takes
   * it back; a different one replaces it.
   */
  react(messageId: string, memberId: string, kind: Tapback): 'added' | 'removed' | 'replaced' {
    if (!TAPBACKS.includes(kind)) throw new StoreError(`kind must be one of ${TAPBACKS.join(', ')}`);
    if (!this.message(messageId)) throw new StoreError('no such message', 404);
    const held = this.one('SELECT kind FROM reactions WHERE message_id = ? AND member_id = ?', messageId, memberId);
    if (held && str(held.kind) === kind) {
      this.run('DELETE FROM reactions WHERE message_id = ? AND member_id = ?', messageId, memberId);
      return 'removed';
    }
    this.run(
      `INSERT INTO reactions (message_id, member_id, kind, created_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(message_id, member_id) DO UPDATE SET kind = excluded.kind, created_at = excluded.created_at`,
      messageId,
      memberId,
      kind,
      this.iso(),
    );
    return held ? 'replaced' : 'added';
  }

  reactions(messageIds: readonly string[]): Map<string, Reaction[]> {
    const out = new Map<string, Reaction[]>();
    if (messageIds.length === 0) return out;
    for (let i = 0; i < messageIds.length; i += 400) {
      const chunk = messageIds.slice(i, i + 400);
      const rows = this.many(
        `SELECT message_id, member_id, kind FROM reactions WHERE message_id IN (${chunk.map(() => '?').join(', ')})
         ORDER BY created_at ASC`,
        ...chunk,
      );
      for (const row of rows) {
        const list = out.get(str(row.message_id)) ?? [];
        const kind = str(row.kind) as Tapback;
        const entry = list.find((r) => r.kind === kind);
        if (entry) entry.by.push(str(row.member_id));
        else list.push({ kind, by: [str(row.member_id)] });
        out.set(str(row.message_id), list);
      }
    }
    return out;
  }

  // ----------------------------------------------------------------- grants

  grants(conversationId: string): GrantRow[] {
    return this.many('SELECT * FROM grants WHERE conversation_id = ? ORDER BY granted_at', conversationId).map(grantFrom);
  }

  activeGrant(conversationId: string, tenantId: string): GrantRow | null {
    const row = this.one(
      'SELECT * FROM grants WHERE conversation_id = ? AND tenant_id = ? AND revoked_at IS NULL',
      conversationId,
      tenantId,
    );
    return row ? grantFrom(row) : null;
  }

  grant(conversationId: string, tenantId: string, by: string): GrantRow {
    const conv = this.conversation(conversationId);
    if (!conv) throw new StoreError('no such conversation', 404);
    if (conv.kind !== 'space') throw new StoreError('only a space can be shared with another tenant');
    if (tenantId === conv.tenantId) throw new StoreError('the host tenant needs no grant');
    if (!this.tenant(tenantId)) throw new StoreError('no such tenant', 404);
    this.run(
      `INSERT INTO grants (conversation_id, tenant_id, granted_by, granted_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(conversation_id, tenant_id) DO UPDATE SET
         granted_by = excluded.granted_by, granted_at = excluded.granted_at, revoked_at = NULL`,
      conversationId,
      tenantId,
      by,
      this.iso(),
    );
    return this.activeGrant(conversationId, tenantId) as GrantRow;
  }

  /**
   * End a tenant's part in a space. Its members leave, and everything it shared
   * there is withdrawn in the same transaction: data goes with the grant that
   * let it in, or revoking would only be a gesture.
   */
  revoke(conversationId: string, tenantId: string): { removed: string[]; withdrawn: string[] } {
    return this.tx(() => {
      const changed = this.run(
        'UPDATE grants SET revoked_at = ? WHERE conversation_id = ? AND tenant_id = ? AND revoked_at IS NULL',
        this.iso(),
        conversationId,
        tenantId,
      );
      if (changed === 0) throw new StoreError('that tenant has no standing grant here', 404);
      const removed = this.many(
        `SELECT p.member_id FROM participants p JOIN members m ON m.id = p.member_id
         WHERE p.conversation_id = ? AND m.tenant_id = ?`,
        conversationId,
        tenantId,
      ).map((row) => str(row.member_id));
      for (const id of removed) {
        this.run('DELETE FROM participants WHERE conversation_id = ? AND member_id = ?', conversationId, id);
      }
      const withdrawn = this.many(
        'SELECT id FROM shares WHERE conversation_id = ? AND owner_tenant = ? AND withdrawn_at IS NULL',
        conversationId,
        tenantId,
      ).map((row) => str(row.id));
      for (const id of withdrawn) this.withdrawShare(id);
      return { removed, withdrawn };
    });
  }

  // ----------------------------------------------------------------- shares

  addShare(conversationId: string, input: ShareInput): ShareRow {
    const owner = this.member(input.owner);
    if (!owner) throw new StoreError('no such member', 404);
    const title = input.title.trim();
    if (title === '') throw new StoreError('a share needs a title');
    const body = input.body ?? null;
    const bytes = body === null ? 0 : Buffer.byteLength(body, 'utf8');
    if (bytes > SHARE_MAX_BYTES) throw new StoreError(`a share carries at most ${SHARE_MAX_BYTES / 1024} KB`);
    if (input.url && !/^https?:\/\//i.test(input.url)) throw new StoreError('a link must be http or https');
    if (input.kind === 'link' && !input.url) throw new StoreError('a link share needs a url');
    if (input.kind !== 'link' && body === null) throw new StoreError('this share needs a body');
    const id = newId('sh');
    this.run(
      `INSERT INTO shares (id, conversation_id, owner, owner_tenant, kind, title, body, url, source, bytes, expires_at,
         created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      conversationId,
      owner.id,
      owner.tenantId,
      input.kind,
      title.slice(0, 120),
      body,
      input.url ?? null,
      input.source ?? null,
      bytes,
      input.expiresAt ?? null,
      this.iso(),
    );
    return this.share(id) as ShareRow;
  }

  share(id: string): ShareRow | null {
    const row = this.one('SELECT * FROM shares WHERE id = ?', id);
    return row ? shareFrom(row) : null;
  }

  shares(conversationId: string): ShareRow[] {
    return this.many('SELECT * FROM shares WHERE conversation_id = ? ORDER BY created_at DESC', conversationId).map(shareFrom);
  }

  /** The line that carried a share into its conversation. */
  messageByShare(shareId: string): MessageRow | null {
    const row = this.one('SELECT * FROM messages WHERE share_id = ? ORDER BY seq ASC LIMIT 1', shareId);
    return row ? messageFrom(row) : null;
  }

  /** The body is erased, not hidden: a withdrawn share cannot be read back by anyone. */
  withdrawShare(id: string): ShareRow {
    const share = this.share(id);
    if (!share) throw new StoreError('no such share', 404);
    if (share.withdrawnAt === null) {
      this.run('UPDATE shares SET withdrawn_at = ?, body = NULL, url = NULL WHERE id = ?', this.iso(), id);
    }
    return this.share(id) as ShareRow;
  }

  /** How many of a message's wire frames are still waiting in the outbox. */
  pendingWire(messageId: string): number {
    return num(this.one('SELECT COUNT(*) AS n FROM wire_links WHERE message_id = ? AND bus_id IS NULL', messageId)?.n);
  }

  /**
   * Erase what has expired. A share's body outliving its expiry on disk would
   * make the expiry a display setting rather than a fact.
   */
  expireShares(): number {
    return this.run(
      `UPDATE shares SET body = NULL, url = NULL
       WHERE expires_at IS NOT NULL AND expires_at <= ? AND (body IS NOT NULL OR url IS NOT NULL)`,
      this.iso(),
    );
  }

  /** Shares that still stand, in the given conversations. */
  activeShares(conversationIds: readonly string[]): ShareRow[] {
    if (conversationIds.length === 0) return [];
    const at = this.iso();
    const out: ShareRow[] = [];
    for (let i = 0; i < conversationIds.length; i += 400) {
      const chunk = conversationIds.slice(i, i + 400);
      out.push(
        ...this.many(
          `SELECT * FROM shares WHERE conversation_id IN (${chunk.map(() => '?').join(', ')})
             AND withdrawn_at IS NULL AND (expires_at IS NULL OR expires_at > ?)
           ORDER BY created_at DESC`,
          ...chunk,
          at,
        ).map(shareFrom),
      );
    }
    return out;
  }

  // ----------------------------------------------------------------- search

  /**
   * Recent lines containing any of `words`, newest first. Unlike `search` this
   * is not scoped to a viewer: the caller passes the conversations it may read
   * and filters, because "what bears on this line" is asked on behalf of a
   * conversation, not a person.
   */
  matchingAny(words: readonly string[], limit = 200): MessageRow[] {
    const terms = words.filter((w) => /^[\p{L}\p{N}+#']+$/u.test(w)).slice(0, 12);
    if (terms.length === 0) return [];
    if (this.hasFts) {
      return this.many(
        `SELECT m.* FROM messages_fts f JOIN messages m ON m.id = f.message_id
         WHERE messages_fts MATCH ? AND m.kind IN ('text', 'pitch')
         ORDER BY m.created_at DESC LIMIT ?`,
        terms.map((t) => `"${t.replace(/"/g, '')}"*`).join(' OR '),
        limit,
      ).map(messageFrom);
    }
    return this.many(
      `SELECT * FROM messages WHERE kind IN ('text', 'pitch') AND (${terms.map(() => 'LOWER(text) LIKE ?').join(' OR ')})
       ORDER BY created_at DESC LIMIT ?`,
      ...terms.map((t) => `%${t}%`),
      limit,
    ).map(messageFrom);
  }

  /** Lines matching `q` in conversations the viewer can see, newest first. */
  search(viewer: MemberRow, q: string, limit = 30): MessageRow[] {
    const visible = new Set(this.conversationsFor(viewer.tenantId).map((c) => c.id));
    if (visible.size === 0) return [];
    const terms = q
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((t) => t.length >= 2)
      .slice(0, 8);
    if (terms.length === 0) return [];
    let rows: Row[];
    if (this.hasFts) {
      const match = terms.map((t) => `"${t}"*`).join(' ');
      rows = this.many(
        `SELECT m.* FROM messages_fts f JOIN messages m ON m.id = f.message_id
         WHERE messages_fts MATCH ? ORDER BY m.created_at DESC LIMIT ?`,
        match,
        limit * 4,
      );
    } else {
      const where = terms.map(() => 'LOWER(text) LIKE ?').join(' AND ');
      rows = this.many(
        `SELECT * FROM messages WHERE kind != 'event' AND ${where} ORDER BY created_at DESC LIMIT ?`,
        ...terms.map((t) => `%${t}%`),
        limit * 4,
      );
    }
    return rows
      .map(messageFrom)
      .filter((m) => visible.has(m.conversationId))
      .slice(0, limit);
  }
}

export function normalizeCapabilities(list: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of list) {
    const value = String(raw).trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 40);
    if (value !== '' && !out.includes(value)) out.push(value);
    if (out.length >= 24) break;
  }
  return out;
}
