import type { AiJournal } from '../messages/journal.js';
import type {
  ApprovalRequestParams,
  ApprovalUpdatedParams,
  Item,
  SessionContextUsageParams,
  SessionGoalChangedParams,
  SessionModelChangedParams,
  SessionStatusChangedParams,
  SessionTodoListChangedParams,
  SessionTokenUsageParams,
  UserInputRequestParams,
  ViewGapParams,
} from '../protocol.js';

/**
 * A folded Muse session view.
 *
 * MSP is a *view stream*: the host pushes `item/*`, approval and session
 * notifications and expects the client to fold them into transcript state. We
 * fold server-side rather than in the browser for three reasons:
 *
 *   1. A browser refresh, or an SSE reconnect, does not lose the transcript —
 *      the fold outlives every connection.
 *   2. The rules that are easy to get wrong (replace-iff-higher revision;
 *      deltas never bumping revision; applying an `item/completed` for an item
 *      whose `item/started` we never saw) live in one place, where a unit test
 *      can hold them.
 *   3. Several readers — the GUI and the MCP tools — can share one copy.
 *
 * `revision` is the ordering guard for full-item frames. An out-of-order or
 * duplicate frame is a no-op, never a rollback.
 */

export interface PendingApproval {
  approvalId: string;
  sessionId: string;
  /** The stage token; a decision carrying a stale one is rejected by the host. */
  currentRequirementId: { approvalId: string; sourceIndex: number };
  subject: ApprovalRequestParams['subject'];
  toolName: string;
  rawArgs: string;
  availableChoices: ApprovalRequestParams['availableChoices'];
  itemId: string;
  turnId: string;
  subagentOrigin?: ApprovalRequestParams['subagentOrigin'];
  viewCursor: string;
}

export interface PendingUserInput {
  userInputId: string;
  sessionId: string;
  questions: UserInputRequestParams['questions'];
  itemId: string;
  toolName: string;
  turnId: string;
  viewCursor: string;
}

export interface SessionViewState {
  sessionId: string;
  /** Highest cursor folded; the resume anchor after a gap. */
  viewCursor: string | null;
  items: Item[];
  approvals: PendingApproval[];
  userInputs: PendingUserInput[];
  status: string | null;
  attention: string[];
  todos: { text: string; status: string; activeForm?: string }[] | null;
  goal: SessionGoalChangedParams['goal'];
  model: { modelId: string; providerId?: string } | null;
  usage: {
    cumulative: SessionTokenUsageParams['cumulative'] | null;
    last: SessionTokenUsageParams | null;
  };
  context: { pressure: string; usedTokens: number; windowTokens?: number } | null;
  /** Unfilled holes reported by `view/gap`; each is an exclusive `(after, next)`. */
  gaps: { after: string; next: string }[];
  /** True once history was read, so an empty transcript means "empty", not "unloaded". */
  seeded: boolean;
  updatedAt: number;
}

function emptyView(sessionId: string): SessionViewState {
  return {
    sessionId,
    viewCursor: null,
    items: [],
    approvals: [],
    userInputs: [],
    status: null,
    attention: [],
    todos: null,
    goal: null,
    model: null,
    usage: { cumulative: null, last: null },
    context: null,
    gaps: [],
    seeded: false,
    updatedAt: Date.now(),
  };
}

/**
 * Append `delta` to a dotted field path.
 *
 * `"summary.0"` targets array index 0; a bare/absent field means `"text"`. A
 * field we cannot address (a part that has not arrived yet) starts from an
 * empty string rather than throwing — deltas are ephemeral and a client that
 * drops one still has the authoritative `item/completed`.
 */
function appendDelta(item: Item, field: string | undefined, delta: string): void {
  const path = field && field.length > 0 ? field : 'text';
  const parts = path.split('.');
  const record = item as unknown as Record<string, unknown>;

  if (parts.length === 1) {
    const current = record[parts[0]];
    record[parts[0]] = typeof current === 'string' ? current + delta : delta;
    return;
  }

  // Numbered path, e.g. `summary.0`.
  const [head, indexRaw] = parts;
  const index = Number(indexRaw);
  if (!Number.isInteger(index) || index < 0) return;
  const list = Array.isArray(record[head]) ? (record[head] as unknown[]) : [];
  while (list.length <= index) list.push('');
  const current = list[index];
  list[index] = typeof current === 'string' ? current + delta : delta;
  record[head] = list;
}

/** A defense-in-depth cursor comparator. Cursors are opaque, so only equality is ever certain. */
function isNewer(candidate: string | undefined, current: string | null): boolean {
  if (!candidate) return false;
  if (current === null) return true;
  return candidate !== current;
}

export class MspSessionState {
  private readonly views = new Map<string, SessionViewState>();
  private readonly listeners = new Set<(sessionId: string) => void>();
  private readonly pending = new Map<Item, NodeJS.Timeout>();

  constructor(private readonly journal?: () => AiJournal) {}

  private observe(view: SessionViewState, item: Item, delta = false) {
    if (!this.journal || (item.kind !== 'agentMessage' && item.kind !== 'userMessage')) return;
    if (!delta) {
      this.journal().item(view.sessionId, item, view.model?.modelId);
      return;
    }
    // Fold token deltas before writing. A final authoritative frame supersedes
    // the partial text even when it arrives before the timer fires.
    if (this.pending.has(item)) return;
    const timer = setTimeout(() => {
      this.pending.delete(item);
      if (view.items.includes(item)) this.observe(view, item);
    }, 250);
    timer.unref?.();
    this.pending.set(item, timer);
  }

  /** Notified once per folded frame with the affected session id. */
  subscribe(listener: (sessionId: string) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private touch(view: SessionViewState): void {
    view.updatedAt = Date.now();
    for (const listener of this.listeners) {
      try {
        listener(view.sessionId);
      } catch {
        // A failing subscriber must never break the fold.
      }
    }
  }

  get(sessionId: string): SessionViewState {
    let view = this.views.get(sessionId);
    if (!view) {
      view = emptyView(sessionId);
      this.views.set(sessionId, view);
    }
    return view;
  }

  list(): SessionViewState[] {
    return [...this.views.values()];
  }

  drop(sessionId: string): void {
    this.views.delete(sessionId);
  }

  /**
   * Seed from a `session/read` (or `session/start`/`session/resume`) history.
   *
   * Idempotent: items already folded win on a higher-or-equal revision, so
   * re-reading a session after a gap never duplicates its transcript.
   */
  seed(sessionId: string, items: Item[] | null | undefined, viewCursor?: string): void {
    const view = this.get(sessionId);
    for (const item of items ?? []) {
      if (!item?.itemId) continue;
      this.upsertItem(view, item);
    }
    view.seeded = true;
    if (isNewer(viewCursor, view.viewCursor)) view.viewCursor = viewCursor ?? view.viewCursor;
    this.touch(view);
  }

  /** A session row from `session/list` or `session/start`. */
  seedSession(session: { sessionId: string; status?: string; attention?: unknown[] }): void {
    const view = this.get(session.sessionId);
    if (typeof session.status === 'string') view.status = session.status;
    if (Array.isArray(session.attention)) view.attention = session.attention.map(String);
    this.touch(view);
  }

  private upsertItem(view: SessionViewState, incoming: Item): void {
    const index = view.items.findIndex((i) => i.itemId === incoming.itemId);
    if (index === -1) {
      view.items.push(incoming);
      this.observe(view, incoming);
      return;
    }
    const current = view.items[index];
    // Replace-iff-higher: the full-item frames are the only revision authority.
    if (incoming.revision >= current.revision) {
      view.items[index] = incoming;
      this.observe(view, incoming);
    }
  }

  /**
   * Fold one inbound frame. Unknown methods are ignored by design — MSP is
   * additive-optional and a client must tolerate methods it predates.
   */
  apply(method: string, params: unknown): void {
    if (!params || typeof params !== 'object') return;
    const p = params as Record<string, unknown>;
    const sessionId = typeof p.sessionId === 'string' ? p.sessionId : undefined;
    if (!sessionId) return;
    const view = this.get(sessionId);
    const cursor = typeof p.viewCursor === 'string' ? p.viewCursor : undefined;

    switch (method) {
      case 'item/started':
      case 'item/updated':
      case 'item/completed': {
        const item = p.item as Item | undefined;
        if (!item?.itemId) return;
        // `item/completed` is accepted for an itemId we never saw start — that
        // is how single-shot kinds and gap fills arrive.
        this.upsertItem(view, item);
        break;
      }

      case 'item/delta': {
        const itemId = typeof p.itemId === 'string' ? p.itemId : undefined;
        if (!itemId || typeof p.delta !== 'string') return;
        const existing = view.items.find((i) => i.itemId === itemId);
        if (existing) {
          appendDelta(existing, typeof p.field === 'string' ? p.field : undefined, p.delta);
          this.observe(view, existing, true);
        } else {
          // A delta can outrun the item that owns it. Materialize a stub so the
          // streamed text is never silently dropped; the durable item/completed
          // replaces it wholesale.
          const stub: Item = { itemId, kind: 'unknown', revision: 1, status: 'inProgress' };
          appendDelta(stub, typeof p.field === 'string' ? p.field : undefined, p.delta);
          view.items.push(stub);
        }
        // Deltas are ephemeral: the cursor still advances, but no revision bump.
        break;
      }

      case 'approval/request':
      case 'approval/requested': {
        const approval = params as ApprovalRequestParams;
        this.upsertApproval(view, approval);
        break;
      }

      case 'approval/updated': {
        const update = params as ApprovalUpdatedParams;
        const existing = view.approvals.find((a) => a.approvalId === update.approvalId);
        if (existing) {
          existing.availableChoices = update.availableChoices ?? existing.availableChoices;
          existing.currentRequirementId = update.currentRequirementId ?? existing.currentRequirementId;
          existing.subject = update.subject ?? existing.subject;
        } else {
          // We missed the opening frame: reconstruct what the update carries.
          view.approvals.push({
            approvalId: update.approvalId,
            sessionId: update.sessionId,
            currentRequirementId: update.currentRequirementId,
            subject: update.subject,
            toolName: update.subject?.toolName ?? '',
            rawArgs: '',
            availableChoices: update.availableChoices ?? [],
            itemId: '',
            turnId: '',
            viewCursor: update.viewCursor,
          });
        }
        break;
      }

      case 'approval/resolved': {
        const approvalId = typeof p.approvalId === 'string' ? p.approvalId : undefined;
        if (approvalId) view.approvals = view.approvals.filter((a) => a.approvalId !== approvalId);
        break;
      }

      case 'userInput/request':
      case 'userInput/requested': {
        const prompt = params as UserInputRequestParams;
        this.journal?.().question(prompt);
        const existing = view.userInputs.find((u) => u.userInputId === prompt.userInputId);
        if (existing) Object.assign(existing, prompt);
        else view.userInputs.push({ ...prompt });
        break;
      }

      case 'userInput/settled': {
        const userInputId = typeof p.userInputId === 'string' ? p.userInputId : undefined;
        if (userInputId) view.userInputs = view.userInputs.filter((u) => u.userInputId !== userInputId);
        break;
      }

      case 'view/gap': {
        const gap = params as ViewGapParams;
        view.gaps.push({ after: gap.after, next: gap.next });
        // Keep the newest hole bounded; the caller refills and clears it.
        if (view.gaps.length > 20) view.gaps.splice(0, view.gaps.length - 20);
        break;
      }

      case 'session/statusChanged': {
        const status = params as SessionStatusChangedParams;
        view.status = status.status ?? view.status;
        view.attention = (status.attention ?? []).map(String);
        break;
      }

      case 'session/tokenUsage': {
        const usage = params as SessionTokenUsageParams;
        this.journal?.().usage(usage);
        view.usage = { cumulative: usage.cumulative ?? null, last: usage };
        break;
      }

      case 'session/contextUsage': {
        // Replace wholesale: this event only fires when the triple changes.
        const context = params as SessionContextUsageParams;
        view.context = {
          pressure: context.pressure,
          usedTokens: context.usedTokens,
          ...(context.windowTokens !== undefined ? { windowTokens: context.windowTokens } : {}),
        };
        break;
      }

      case 'session/todoListChanged': {
        // Replace wholesale; an empty list is a CLEARED list, not a no-op.
        const todos = params as SessionTodoListChangedParams;
        view.todos = (todos.items ?? []).map((t) => ({ text: t.text, status: t.status, activeForm: t.activeForm }));
        break;
      }

      case 'session/goalChanged': {
        // `null` clears; absence would be "unchanged", which this event never means.
        view.goal = (params as SessionGoalChangedParams).goal ?? null;
        break;
      }

      case 'session/modelChanged': {
        const changed = params as SessionModelChangedParams;
        view.model = { modelId: changed.modelId, providerId: changed.providerId };
        break;
      }

      default:
        return;
    }

    if (isNewer(cursor, view.viewCursor)) view.viewCursor = cursor ?? view.viewCursor;
    this.touch(view);
  }

  private upsertApproval(view: SessionViewState, approval: ApprovalRequestParams): void {
    if (!approval?.approvalId) return;
    const existing = view.approvals.find((a) => a.approvalId === approval.approvalId);
    const next: PendingApproval = {
      approvalId: approval.approvalId,
      sessionId: approval.sessionId,
      currentRequirementId: approval.currentRequirementId,
      subject: approval.subject,
      toolName: approval.toolName ?? approval.subject?.toolName ?? '',
      rawArgs: approval.rawArgs ?? '',
      availableChoices: approval.availableChoices ?? [],
      itemId: approval.itemId ?? '',
      turnId: approval.turnId ?? '',
      ...(approval.subagentOrigin ? { subagentOrigin: approval.subagentOrigin } : {}),
      viewCursor: approval.viewCursor,
    };
    if (existing) Object.assign(existing, next);
    else view.approvals.push(next);
  }

  /** The one pending item a decision can be aimed at, regardless of how we learned of it. */
  pendingApproval(sessionId: string, approvalId: string): PendingApproval | undefined {
    return this.get(sessionId).approvals.find((a) => a.approvalId === approvalId);
  }

  /** Every pending approval across sessions — the GUI's badge source. */
  allPendingApprovals(): PendingApproval[] {
    return [...this.views.values()].flatMap((v) => v.approvals);
  }

  allPendingUserInputs(): PendingUserInput[] {
    return [...this.views.values()].flatMap((v) => v.userInputs);
  }
}
