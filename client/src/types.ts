export type ConnectorCategory = 'agent' | 'knowledge' | 'inference' | 'platform';
export type ConnectorStatus = 'ready' | 'needs-auth' | 'not-installed';
export type AuthKind = 'none' | 'local' | 'apiKey' | 'oauth' | 'localPath';

export interface AuthField {
  key: string;
  label: string;
  kind: 'text' | 'password' | 'url' | 'textarea';
  required?: boolean;
  placeholder?: string;
  help?: string;
}

export interface AuthSpec {
  kind: AuthKind;
  fields: AuthField[];
  scopes?: string[];
  docsUrl?: string;
  note?: string;
  /** When set, a credentials bundle at this path can be imported in one click. */
  pasteImportPath?: string;
}

export interface ConnectorView {
  id: string;
  name: string;
  category: ConnectorCategory;
  description: string;
  discovery: 'binary' | 'configDir' | 'path' | 'remote';
  capabilities: string[];
  auth: AuthSpec;
  state: {
    enabled: boolean;
    /** Masked placeholders only — real values never leave the server. */
    credentials: Record<string, string>;
    lastCheckedAt?: string;
    lastStatus?: 'ok' | 'error' | 'unknown';
    lastMessage?: string;
  };
  status: ConnectorStatus;
  detected?: string;
  implemented: boolean;
}

/** `manifest.json` vs the running binary. Muse auto-updates, which stales the bundle. */
export interface MuseDrift {
  bundled: string | null;
  live: string | null;
  drift: boolean;
}

export interface MuseStatus {
  running: boolean;
  /** Auto-restarts since the last clean handshake; > 0 means the host is crashing. */
  restartCount: number;
  drift: MuseDrift;
  host: {
    name: string;
    version: string;
    museHome: string;
    platform: string;
    durability: string | null;
    schemaFingerprint: string;
    schemaVersion: number;
    userAgent: string;
    /** Without this grant the host rejects any mounted MCP server. */
    capabilitySessionMcp: boolean;
    grantedCapabilities: string[];
  } | null;
}

export interface MuseModel {
  modelId: string;
  displayLabel: string;
  providerId: string;
  profileId: string;
  contextLimit: number;
  outputLimit: number;
  releaseDate: string;
  isDefault: boolean;
  description: string | null;
}

export interface MuseSession {
  sessionId: string;
  name?: string;
  title?: string;
  firstUserPrompt?: string;
  status: string;
  turnCount: number;
  modelId: string | null;
  providerId: string | null;
  workspaceRoot: string | null;
  createdAt: string;
  updatedAt: string;
  activeTurnId: string | null;
  path: string;
  branch?: string;
  /** Present only while something is parked on the session, e.g. `approvalPending`. */
  attention?: string[];
  /** Additive-optional: an index-derived `session/list` row may legitimately omit it. */
  approvalMode?: { mode: string; source: string; lastCommandId: string | null };
}

export interface TbContact {
  email: string;
  name: string;
}

export interface TbBook {
  file: string;
  cards: number;
  withEmail: number;
  lists: number;
  listMembers: number;
  /** CardDAV-synced: never a write target. */
  synced: boolean;
}

export interface TbProfile {
  name: string;
  path: string;
  isDefault: boolean;
  running: boolean;
  addressBooks: TbBook[];
}

export interface TbBatch {
  index: number;
  label: string;
  count: number;
  recipients: TbContact[];
}

export interface TbPlan {
  found: number;
  valid: number;
  duplicatesRemoved: number;
  invalid: { value: string; reason: string }[];
  batchSize: number;
  batches: TbBatch[];
  totalRecipients: number;
  overDailyCap: number;
  daysNeeded: number;
  warnings: string[];
}

export interface TbDiscovery {
  root: string | null;
  notes: string[];
  profiles: TbProfile[];
  perBook: { profile: string; file: string; count: number }[];
  plan: {
    totalRecipients: number;
    duplicatesRemoved: number;
    invalid: number;
    batchSize: number;
    batchCount: number;
    overDailyCap: number;
    daysNeeded: number;
    warnings: string[];
  };
  sending: {
    configured: boolean;
    user: string | null;
    batchSize: number;
    dailyCap: number;
    usedLast24h: number;
    remainingToday: number;
  };
}

export interface TbSendResult {
  batch: { index: number; label: string; count: number };
  result: {
    dryRun: boolean;
    attempted: number;
    sent: number;
    refused: number;
    refusedReason?: string;
    batchSize: number;
    dailyCap: number;
    usedToday: number;
    remainingToday: number;
    messageId?: string;
    logPath: string;
  };
  hint?: string;
}

export interface TbListResult {
  ok: boolean;
  profile: string;
  book: string;
  backupPath: string;
  listsCreated: { name: string; members: number }[];
  cardsCreated: number;
  cardsReused: number;
}

/**
 * One transcript item (MSP tdd SS4.4.1 plus the open per-kind fields of SS4.5).
 * Every per-kind field is optional, and `kind` is an OPEN enum: an unknown kind
 * must still render, generically, via its name/status/`fallbackText`.
 */
export interface MuseItem {
  itemId: string;
  kind: string;
  /** Open enum; terminal = anything other than `inProgress`. */
  status: string;
  /** Integer >= 1, strictly monotonic. Only full-item frames move it. */
  revision: number;
  text?: string;
  summary?: string[];
  fallbackText?: string;
  /** `toolCall`: tool name. */
  tool?: string;
  /** `toolCall`: model-authored argument JSON, verbatim. */
  args?: string;
  /** `toolCall`/`userShell`: bounded transcript-visible result text. */
  visibleOutput?: string;
  /** `userShell`: the command as submitted. */
  commandText?: string;
  exitCode?: number;
  durationMs?: number;
  failureKind?: string;
  failureReason?: string;
  /** `toolCall`: the approval that gated this call, joining it to the approval card. */
  approvalId?: string;
  /** `subagent` fields. */
  objective?: string;
  role?: string;
  agentPath?: string;
  childSessionId?: string;
  subagentId?: string;
  /** `workflow`. */
  entryId?: string;
  children?: unknown[];
  message?: string;
  /** `reminderChild`: the reminder agent's id. */
  reminderAgentId?: string;
  /** `compaction`. */
  outcome?: string;
  reason?: string;
  tokensBefore?: number;
  tokensAfter?: number;
  /** `toolCall`: edit-family diff summary. */
  patchSummary?: { files?: { path?: string; added?: number; removed?: number }[] };
  /** `true` once durably backgrounded. */
  background?: boolean;
  /** `userMessage`: submitted mid-turn rather than starting a turn. */
  steered?: boolean;
  /** `userMessage`: presentation form. */
  displayText?: string;
  /** `userMessage`: `true` after an accepted retract. */
  retracted?: boolean;
  turnId?: string | null;
  recordedAt?: string;
  [k: string]: unknown;
}

export interface MuseApprovalChoice {
  choiceId: string;
  decision: string;
  label: string;
  /** `once | session | localPersistent`, open. */
  scope: string;
  rulePreview?: string;
  /** Only these choices may carry free-text feedback. */
  acceptsFeedback?: boolean;
}

export interface MuseApprovalSubject {
  /** Open discriminator: `shell | fileAccess | network | unixSocket | process | tool`. */
  kind: string;
  command?: string;
  path?: string;
  host?: string;
  port?: number;
  protocol?: string;
  target?: string;
  toolName?: string;
  workspaceRoot?: string;
  access?: string;
  [k: string]: unknown;
}

export interface MuseApproval {
  approvalId: string;
  sessionId: string;
  /** Stage token. A decision carrying a stale one is rejected with -32053. */
  currentRequirementId: { approvalId: string; sourceIndex: number };
  subject: MuseApprovalSubject;
  toolName: string;
  rawArgs: string;
  availableChoices: MuseApprovalChoice[];
  itemId: string;
  turnId: string;
  subagentOrigin?: { childRunId: string; childSessionId: string; subagentId: string };
  viewCursor: string;
}

export interface MuseQuestion {
  questionId: string;
  question: string;
  header?: string;
  choices?: { label: string; description?: string }[];
  selection?: { mode: string; minSelections?: number; maxSelections?: number };
}

export interface MuseUserInput {
  userInputId: string;
  sessionId: string;
  questions: MuseQuestion[];
  itemId: string;
  toolName: string;
  turnId: string;
  viewCursor: string;
  autoResolutionMs?: number;
}

export interface MuseTodo {
  text: string;
  status: string;
  activeForm?: string;
}

export interface MuseGoal {
  objective: string;
  status: string;
  percentComplete: number;
  currentWork?: string;
  nextWork?: string;
}

export interface MuseUsageWindow {
  usedPercent: number;
  resetsAtMs: number;
}

/** Subscription usage; the host omits it entirely rather than reporting "nothing seen". */
export interface MuseSubscriptionUsage {
  tier: string;
  observedAtMs: number;
  window: MuseUsageWindow;
  weekly: MuseUsageWindow;
}

/**
 * The server-side fold of one session's view stream. This is the transcript the
 * panel renders — it arrives whole on `state` events, so a reconnect never
 * leaves a half-applied transcript behind.
 */
export interface MuseView {
  sessionId: string;
  /** Highest cursor folded; the re-anchor point for `session/read`. */
  viewCursor: string | null;
  items: MuseItem[];
  approvals: MuseApproval[];
  userInputs: MuseUserInput[];
  status: string | null;
  attention: string[];
  todos: MuseTodo[] | null;
  goal: MuseGoal | null;
  model: { modelId: string; providerId?: string } | null;
  usage: {
    cumulative: { promptTokens: number; outputTokens: number; totalTokens: number } | null;
    last: { totalTokens: number; promptTokens: number; modelId?: string; durationMs?: number } | null;
  };
  context: { pressure: string; usedTokens: number; windowTokens?: number } | null;
  /** Unfilled `(after, next)` holes; a non-empty list means the fold is incomplete. */
  gaps: { after: string; next: string }[];
  /** True once history was read, so `items: []` means "empty", not "not loaded". */
  seeded: boolean;
  updatedAt: number;
}

export interface MuseTurnResult {
  commandId: string;
  disposition: string;
  startedNewTurn: boolean;
  status: string;
  turnId: string;
}

export interface MuseSelfConnector {
  name: string;
  streamableHttp: { transport: string; url: string; mode?: string };
  stdio: { transport: string; command: string; args?: string[]; framing?: string; mode?: string };
  stdioEntrypoint: string;
  stdioReady: boolean;
  toolPrefix: string;
}

/** A host lifecycle frame from the SSE stream. */
export interface MuseHostEvent {
  state: 'ready' | 'back' | 'exited' | 'restarting' | 'restart-failed' | 'down';
  server?: string | null;
  schemaVersion?: number | null;
  schemaFingerprint?: string | null;
  code?: number | null;
  signal?: string | null;
  delayMs?: number;
  attempt?: number;
  error?: string;
}
