/**
 * Subset of the Muse Session Protocol (MSP) surface that this client consumes.
 *
 * The generated bundle in `../../schema/` is authoritative — regenerate with:
 *   muse schema generate-json-schema --out schema
 *   muse schema generate-ts --out schema
 *
 * Only the fields we actually read are declared here; MSP is
 * additive-optional by design, so clients must ignore unknown members.
 */

export const JSONRPC = '2.0' as const;

export interface ClientInfo {
  /** Machine identifier. MSP requires `^[a-z0-9_]+$` — no dashes. */
  name: string;
  /** Human display name. */
  title?: string;
  version: string;
}

/**
 * The client's requested capability posture. Unknown entries are not an error;
 * the host reports what it actually granted in `InitializeResult.grantedCapabilities`.
 *
 * `sessionMcp` is load-bearing: without it, `session/start` rejects any
 * `config.mcpServers` with `-32010 capabilityRequired`.
 */
export interface ClientCapabilities {
  experimentalApi?: boolean;
  optOutNotificationMethods?: string[];
  requestedCapabilities?: string[];
  userInputDialogs?: boolean;
}

export interface InitializeParams {
  clientInfo: ClientInfo;
  capabilities?: ClientCapabilities;
}

/**
 * One native MCP server supplied at session construction.
 *
 * Closed union on `transport` (MSP ADR 32760 D1 / #33295): the server fails
 * `session/start` decode on an unknown transport arm, so do not add members.
 */
export type SessionMcpServerConfig =
  | {
      transport: 'stdio';
      /** Executable name or path. Required for stdio. */
      command: string;
      /** Ordered child arguments. */
      args?: string[];
      /** Explicit child environment additions. */
      env?: Record<string, string>;
      /** Stdio framing mode; defaults to automatic detection. */
      framing?: 'auto' | 'contentLength' | 'lineDelimitedJson';
      /** Required/optional startup posture; defaults to required. */
      mode?: 'required' | 'optional';
    }
  | {
      transport: 'streamableHttp';
      /** HTTP(S) endpoint. */
      url: string;
      /** Explicit request headers. */
      headers?: Record<string, string>;
      /** Required/optional startup posture; defaults to required. */
      mode?: 'required' | 'optional';
    };

/** The open config extension object shared by `session/start` and `session/resume`. */
export interface SessionConfig {
  mcpServers?: Record<string, SessionMcpServerConfig>;
}

export interface SchemaInfo {
  fingerprint: string;
  version: number;
}

export interface InitializeResult {
  experimentalApi: boolean;
  grantedCapabilities: string[];
  museHome: string;
  platformFamily: string;
  platformOs: string;
  schema: SchemaInfo;
  serverInfo: { name: string; version: string };
  sessionDurability?: string;
  userAgent: string;
}

export interface Session {
  sessionId: string;
  activeTurnId: string | null;
  createdAt: string;
  updatedAt: string;
  forkedFrom: unknown | null;
  modelId: string | null;
  providerId: string | null;
  path: string;
  status: string;
  turnCount: number;
  workspaceRoot: string | null;
  name?: string;
  title?: string;
  firstUserPrompt?: string;
  lastActivityAt?: string;
  branch?: string;
  attention?: unknown[];
}

export interface SessionListParams {
  cursor?: string | null;
  limit?: number;
  updatedAfter?: string;
  workspaceRoot?: string;
}

export interface SessionListResult {
  nextCursor: string | null;
  sessions: Session[];
}

export interface SessionReadParams {
  sessionId: string;
  excludeItems?: boolean;
}

/** The `history` envelope shared by `session/resume`, `session/fork` and `session/read` (tdd SS2.5.2). */
export interface SessionHistory {
  /** The full folded item array when `mode` is `inline`; `null` otherwise. */
  items: Item[] | null;
  /** What was actually served — never what was asked for. */
  mode: string;
  /** Why no history was served; sent exactly when `mode` is `none`. */
  noneReason?: string;
}

export interface SessionReadResult {
  session: Session;
  viewCursor: string;
  pendingRequests: unknown[];
  history: SessionHistory;
}

export interface ModelEntry {
  modelId: string;
  displayLabel: string;
  providerId: string;
  profileId: string;
  contextLimit: number;
  outputLimit: number;
  releaseDate: string;
  isActive: boolean;
  isDefault: boolean;
  description: string | null;
  cost: unknown | null;
}

export interface ModelListResult {
  models: ModelEntry[];
  profileId: string;
  providerId: string;
  source: string;
}

/**
 * One transcript item at one revision (tdd SS4.4.1, SS4.5).
 *
 * Every per-kind field is optional and belongs to the kind its name implies,
 * so this is the shape a generic renderer reads. `item/started`, `item/updated`
 * and `item/completed` all carry the FULL object; `item/delta` appends to it.
 */
export interface Item {
  /** `subagent`: agent definition path. */
  agentPath?: string;
  /** `toolCall`: the approval that gated this call — the join key for approval view events. */
  approvalId?: string;
  /** `toolCall`: the model-authored argument JSON, **verbatim**; clients parse. */
  args?: string;
  /** `toolCall`: `true` once the task was durably backgrounded. */
  background?: boolean;
  /** `toolCall`: the provider call id (`call_...`), opaque. */
  callId?: string;
  /** `subagent`/`reminderChild`: the child's own session id, readable via `session/read`. */
  childSessionId?: string;
  /** `userMessage`/`userShell`: the submitting command. */
  commandId?: string;
  /** `userShell`: the command text as submitted. */
  commandText?: string;
  /** `subagent`: nesting depth. */
  depth?: number;
  /** `userMessage`: presentation form; absent when the client sent none. */
  displayText?: string;
  /** `userShell`/`subagent`: observed wall-clock duration. */
  durationMs?: number;
  /** `userShell`: the process exit code, when it exited by code. */
  exitCode?: number;
  /** `toolCall`: machine-readable failure class, snake_case verbatim. */
  failureKind?: string;
  /** `toolCall`/`subagent`: `Failed`/`Rejected`/`Cancelled` reason text, verbatim. */
  failureReason?: string;
  /** One-line human summary any kind MAY carry, for generic rendering of unknown kinds. */
  fallbackText?: string;
  /** Bare UUIDv7; the item's identity across its whole lifecycle. */
  itemId: string;
  /** The item kind (open enum): unknown kinds MUST render generically. */
  kind: string;
  /** `subagent`: objective as spawned. */
  objective?: string;
  /** `toolCall`: stored-output reference; fetch the full bytes via `item/readOutput`. */
  outputRef?: { id: string; byteLen?: number };
  /** `toolCall`: stored structured-patch reference; the body is fetched via `item/readOutput`. */
  patchRef?: { id: string; byteLen?: number };
  /** `toolCall`: server-authored edit-family diff summary. */
  patchSummary?: { files?: { path?: string; added?: number; removed?: number }[]; [k: string]: unknown };
  /** `reasoning`: provider reasoning item id (e.g. `rs_...`). */
  providerItemId?: string;
  /** RFC3339 timestamp of the item's driving durable record. */
  recordedAt?: string;
  /** `subagent`: the result envelope. */
  result?: unknown;
  /** `userMessage`: `true` after an accepted retract. */
  retracted?: boolean;
  /** Integer >= 1, strictly monotonic per item; apply rule is replace-iff-higher. Deltas never bump it. */
  revision: number;
  /** `subagent`: role as spawned. */
  role?: string;
  /** Open enum; terminal = anything other than `"inProgress"`. */
  status: string;
  /** `userMessage`: `true` when injected mid-turn via steer. */
  steered?: boolean;
  /** `subagent`: durable child identity (`subagent_id`). */
  subagentId?: string;
  /** `reasoning`: one entry per summary part; part *n* streams via delta field `"summary.n"`. */
  summary?: string[];
  /** `userMessage`/`agentMessage`/`reasoning` text — streams via delta field `"text"`. */
  text?: string;
  /** The owning turn; `null` only for `userShell`, the one kind outside a turn. */
  turnId?: string | null;
  /** `subagent`: transitive observed usage, never folded into `session/tokenUsage.cumulative`. */
  usage?: TokenUsage;
  /** `toolCall`/`userShell`: bounded transcript-visible result text; streams via delta field `"output"`. */
  visibleOutput?: string;
}

export interface ItemStartedParams {
  item: Item;
  sessionId: string;
  viewCursor: string;
}

export interface ItemUpdatedParams {
  item: Item;
  sessionId: string;
  viewCursor: string;
}

export interface ItemCompletedParams {
  item: Item;
  sessionId: string;
  viewCursor: string;
}

/**
 * `item/delta` params (tdd SS4.3.1): a UTF-8-safe streaming append to an open
 * item's field. Deliberately has no `sourceRange` at all — the schema enforces
 * the ephemeral exemption. Deltas never bump `revision`.
 */
export interface ItemDeltaParams {
  delta: string;
  /** Dotted field path (`"summary.0"`, `"output"`, ...); absent means `"text"`. */
  field?: string;
  itemId: string;
  sessionId: string;
  viewCursor: string;
}

/** The approval enforcement modes (tdd SS5.12). **Closed** by design: a client selects, never creates. */
export type ApprovalMode = 'allowAll' | 'promptUnmatched' | 'onRequest' | 'denyUnmatched';

export interface ApprovalChoice {
  acceptsFeedback?: boolean;
  choiceId: string;
  decision: string;
  label: string;
  rulePreview?: string;
  scope: string;
}

/** Multi-stage race guard: a decision aimed at stage 1 can never satisfy stage 2. */
export interface ApprovalRequirementRef {
  approvalId: string;
  sourceIndex: number;
}

/** Open approval subject union. Unknown kinds render generically and are never auto-approved. */
export interface ApprovalSubject {
  access?: string;
  command?: string;
  host?: string;
  /** Open discriminator: `shell | fileAccess | network | unixSocket | process | tool`. */
  kind: string;
  path?: string;
  port?: number;
  protocol?: string;
  target?: string;
  toolName?: string;
  workspaceRoot?: string;
}

/** Full params shared by `approval/request` (request) and `approval/requested` (notification). */
export interface ApprovalRequestParams {
  approvalId: string;
  availableChoices: ApprovalChoice[];
  currentRequirementId: ApprovalRequirementRef;
  itemId: string;
  rawArgs: string;
  sessionId: string;
  subject: ApprovalSubject;
  toolCallId: string;
  toolName: string;
  turnId: string;
  viewCursor: string;
  /** Present only for a child subagent approval projected onto the parent session's plane. */
  subagentOrigin?: { childRunId: string; childSessionId: string; subagentId: string };
}

/** `approval/updated`: the refreshed pending view plus one change. */
export interface ApprovalUpdatedParams {
  approvalId: string;
  availableChoices: ApprovalChoice[];
  change: { kind: string; reason?: string; choiceId?: string; decision?: string; status?: string };
  currentRequirementId: ApprovalRequirementRef;
  sessionId: string;
  subject: ApprovalSubject;
  viewCursor: string;
}

/** `approval/resolved`: the first durable terminal decision. */
export interface ApprovalResolvedParams {
  approvalId: string;
  decidedByCommandId?: string;
  decision: string;
  itemId: string;
  policyResult: string;
  resolvedBy: string;
  sessionId: string;
  turnId: string;
  viewCursor: string;
}

/** `approval/decide` result. Admission-only: the authoritative outcome is `approval/resolved`. */
export interface ApprovalDecideResult {
  approvalId: string;
  commandId: string;
  status: string;
  /** `false` when the choice satisfied a stage but further requirements remain. */
  terminal: boolean;
}

/** `userInput/requested` params (tdd SS5.10). */
export interface UserInputRequestParams {
  autoResolutionMs?: number;
  itemId: string;
  questions: UserInputQuestion[];
  sessionId: string;
  toolCallId: string;
  toolName: string;
  turnId: string;
  userInputId: string;
  viewCursor: string;
}

export interface UserInputQuestion {
  header?: string;
  question: string;
  questionId: string;
  selection?: { mode: string; minSelections?: number; maxSelections?: number };
  choices?: { label: string; description?: string }[];
}

/** `userInput/settled`: the first durable prompt settlement. */
export interface UserInputSettledParams {
  answers: { questionId: string; freeText?: string; note?: string; selectedLabel?: string; selectedLabels?: string[] }[];
  decidedByCommandId: string | null;
  outcome: string;
  reason: string | null;
  sessionId: string;
  userInputId: string;
  viewCursor: string;
}

/** `turn/start` params (tdd SS3.2). */
export interface TurnStartParams {
  /** UUIDv7. The fresh turn's `turnId` derives from it (tdd SS3.1.4). */
  commandId: string;
  /** Presentation form of the prompt for transcripts; never model-visible. */
  displayText?: string;
  /** Disposition when a turn is already running; default `queue`. */
  ifBusy?: 'queue' | 'steer' | 'reject';
  /** Ordered content parts; required and non-empty. */
  input: { type: string; text: string }[];
  reasoningEffort?: string;
  sessionId: string;
}

/** `turn/start` result (tdd SS3.2). */
export interface TurnStartResult {
  commandId: string;
  /** What happened to the input: `started | queued | steered`. */
  disposition: string;
  startedNewTurn: boolean;
  status: string;
  /** The turn that will carry (or absorbed) this input — always take it from the ack. */
  turnId: string;
}

/** `session/start` result (tdd SS2.5.1). */
export interface SessionStartResult {
  session: Session;
  /** The view head after the start fold; every view event after this cursor streams to us. */
  viewCursor: string;
}

/** `session/statusChanged` params (tdd SS4.6.10): a command-plane broadcast, no `sourceRange`. */
export interface SessionStatusChangedParams {
  attention?: string[];
  sessionId: string;
  status: string;
  viewCursor: string | null;
}

/** Raw token counters, verbatim from the durable record. Not summable across providers. */
export interface TokenUsage {
  cachedInputTokens?: number;
  inputTokens?: number;
  outputTokens?: number;
  reasoningTokens?: number;
  totalTokens?: number;
}

export interface CumulativeTokenUsage {
  outputTokens: number;
  promptTokens: number;
  totalTokens: number;
}

/** `session/tokenUsage`: one per model completion that reports usage. Accumulate-only. */
export interface SessionTokenUsageParams {
  cumulative: CumulativeTokenUsage;
  durationMs?: number;
  modelId?: string;
  promptTokens: number;
  sessionId: string;
  totalTokens: number;
  turnId: string;
  usage: TokenUsage;
  viewCursor: string;
}

/** `session/contextUsage`: context-window pressure, replaced wholesale. */
export interface SessionContextUsageParams {
  pressure: string;
  sessionId: string;
  usedTokens: number;
  viewCursor: string;
  /** Absent when the pressure basis has no limit — omitted, never invented. */
  windowTokens?: number;
}

/** `session/todoListChanged`: replace the whole list on every event; empty `items` is a cleared list. */
export interface SessionTodoListChangedParams {
  items: { text: string; status: string; activeForm?: string }[];
  revision: number;
  sessionId: string;
  sourceTool: string;
  viewCursor: string;
}

/** `session/goalChanged`: the full goal block, or `null` to clear. Replace wholesale. */
export interface SessionGoalChangedParams {
  goal?: { objective: string; status: string; percentComplete: number; currentWork?: string; nextWork?: string } | null;
  sessionId: string;
  viewCursor: string;
}

/** `session/modelChanged`: a durable model-selection record landed. */
export interface SessionModelChangedParams {
  modelId: string;
  providerId?: string;
  sessionId: string;
  source: string;
  viewCursor: string;
}

/**
 * `view/gap` params (spec 208 SS4.8): push delivery dropped events, and this
 * names the hole. Both bounds are exclusive and opaque — relay, never parse.
 */
export interface ViewGapParams {
  after: string;
  next: string;
  sessionId: string;
}

/** The current usage window; percentages verbatim with the reset stamp in epoch ms. */
export interface SubscriptionUsage {
  observedAtMs: number;
  tier: string;
  weekly: { usedPercent: number; resetsAtMs: number };
  window: { usedPercent: number; resetsAtMs: number };
}

/** `usage/read` result: `{usage?}` — omitted, never `null`, when nothing has been observed. */
export interface UsageReadResult {
  usage?: SubscriptionUsage;
}

export interface RpcErrorShape {
  code: number;
  message: string;
  data?: { kind?: string };
}

/** A server-initiated request or notification frame. */
export interface ServerFrame {
  id?: number | string;
  method: string;
  params?: Record<string, unknown>;
}
