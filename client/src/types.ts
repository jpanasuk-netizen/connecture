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

/**
 * How a connector came to exist. `builtin` ones are compiled into the server;
 * `mcp` and `api` ones were added at runtime.
 */
export type ConnectorKind = 'builtin' | 'mcp' | 'api';

/** A hosted MCP server, or a local one spawned over stdio. */
export interface McpServerConfig {
  transport: 'streamableHttp' | 'stdio';
  url?: string;
  headers?: Record<string, string>;
  command?: string;
  args?: string[];
  framing?: 'auto' | 'contentLength' | 'lineDelimitedJson';
  authHeader?: boolean;
}

/** How an added API authenticates. Drives the credential form and real calls. */
export interface ApiAuthSpec {
  scheme: 'none' | 'bearer' | 'apiKey' | 'basic';
  in?: 'header' | 'query';
  name?: string;
}

export interface ApiConnectorConfig {
  baseUrl: string;
  specUrl?: string;
  spec?: Record<string, unknown>;
  auth: ApiAuthSpec;
  tokenKey?: string;
  usernameKey?: string;
}

/** The stored definition of a connector the user added. */
export interface CustomConnectorDef {
  id: string;
  name: string;
  description: string;
  category: ConnectorCategory;
  kind: 'mcp' | 'api';
  mcp?: McpServerConfig;
  api?: ApiConnectorConfig;
  createdAt: string;
  updatedAt: string;
}

/** What an added connector contributes, once it has been probed. */
export interface ConnectorInventory {
  tools?: string[];
  operations?: string[];
  specTitle?: string;
  specVersion?: string;
}

/** The result of reading a spec without saving anything. */
export interface SpecPreview {
  specTitle: string;
  dialect: string;
  specVersion: string;
  specBaseUrl: string | null;
  fetchedFrom: string | null;
  tried: string[];
  operationCount: number;
  operations: {
    method: string;
    path: string;
    operationId: string;
    summary: string;
    destructive: boolean;
    deprecated: boolean;
  }[];
}

export interface ConnectorView {
  id: string;
  name: string;
  category: ConnectorCategory;
  description: string;
  discovery: 'binary' | 'configDir' | 'path' | 'remote';
  capabilities: string[];
  auth: AuthSpec;
  /** `builtin` unless the user added this at runtime. */
  kind: ConnectorKind;
  /** The stored definition, for an added connector â€” what the edit form loads. */
  custom?: CustomConnectorDef;
  inventory?: ConnectorInventory;
  state: {
    enabled: boolean;
    /** Masked placeholders only â€” real values never leave the server. */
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
    /** Which required settings are absent, named individually. */
    missing: string[];
    /** `null` when no password is stored; `false` when it is not app-password shaped. */
    appPasswordLooksRight: boolean | null;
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
  /** Things worth knowing about this write, e.g. that Thunderbird was open. */
  warnings: string[];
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
 * panel renders â€” it arrives whole on `state` events, so a reconnect never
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

// ------------------------------------------------------------------ tokens

/**
 * Scopes are paths, not roles: a token grants access to a surface.
 *
 * The vault is three scopes because the three acts differ in what they can
 * destroy: reading a note changes nothing, capturing one cannot overwrite
 * anything, and editing one in place can replace its whole body.
 */
export type TokenScope =
  | 'bus:read'
  | 'bus:write'
  | 'vault:read'
  | 'vault:write'
  | 'vault:edit'
  | 'chat'
  | 'mcp'
  | 'inbox';

/** A minted credential. The secret itself is never stored, so it is not here. */
export interface TokenSummary {
  id: string;
  name: string;
  scopes: TokenScope[];
  /** Binds the token to one agent, for inbox access. Null means unbound. */
  agent: string | null;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  uses: number;
  /** True for the legacy mcp-token file, which cannot be revoked from here. */
  legacy?: boolean;
}

/** One access record, written by the gate â€” which is what sees the traffic. */
export interface TokenAuditEntry {
  ts: string;
  tokenId: string;
  tokenName: string;
  scope: string;
  status: number;
  ip: string;
}

export interface TokensView {
  agents?: { address: string; name: string }[];
  scopes: TokenScope[];
  tokens: TokenSummary[];
  audit: TokenAuditEntry[];
  files: { tokens: string; legacy: string; audit: string };
}

/** The one response that carries a secret, and only because it must be copied. */
export interface MintedToken {
  token: string;
  record: TokenSummary;
  note: string;
}

// --------------------------------------------------------------------- bus

/** How recently a registered name was seen on the bus. */
export type BusActivity = 'live' | 'idle' | 'stale' | 'unseen';

/** One row of the roster: a registered name and whether it is still around. */
export interface BusRosterEntry {
  agent: string;
  role?: string;
  model?: string;
  /** Unix seconds, as the bus writes it. */
  ts?: number;
  activity: BusActivity;
  registered?: boolean;
  label?: string;
  /** When the name was last seen; null when no frame carried a timestamp. */
  lastSeenAt: string | null;
  lastMessageId: number | null;
}

/**
 * A name the bus still holds that connecture declines to republish. The bus
 * cannot unregister, so a name that ever registered is permanent; retiring it
 * here is the only lever, and it is reversible.
 */
export interface BusRetiredName {
  name: string;
  note: string | null;
  /** Null when the name is suppressed by the environment baseline, not the store. */
  retiredAt: string | null;
}

export interface BusRoster {
  bus: string;
  endpoint: string | null;
  agents: BusRosterEntry[];
  retired: BusRetiredName[];
  /** Registration records the bus holds behind the rows, repeats included. */
  events: number;
}

/**
 * One frame from the bus. Two shapes exist and both must be handled:
 * `type: 'register'` carries `agent` and **no `from`**, while a message carries
 * `from` and a body. Everything optional, because the bus is additive-optional.
 */
export interface BusMessage {
  id?: number;
  type?: string;
  from?: string;
  to?: string;
  topic?: string;
  text?: string;
  payload?: unknown;
  /** Unix seconds, as the bus writes it. */
  ts?: number;
  /** The actor on a registration frame. */
  agent?: string;
  role?: string;
  model?: string;
  [k: string]: unknown;
}

/** A window of bus frames, as the read API returns it. */
export interface BusWindow {
  bus: string;
  endpoint: string | null;
  agents: BusRosterEntry[];
  messages: BusMessage[];
  retired: BusRetiredName[];
  events: number;
  degraded?: boolean;
  source?: string;
  error?: string;
}

export interface MeshSeat {
  agent: string;
  role: string;
  harness: string;
  subscribed: boolean;
  pending: number;
  implicit: boolean;
}

export interface MeshLink {
  state: 'up' | 'down' | 'unknown';
  lastOkAt: string | null;
  lastError: string | null;
  outbox: { queued: number; oldestQueuedAt: string | null };
  features: string[];
}

export interface MeshView {
  api?: string;
  link: MeshLink;
  seats: MeshSeat[];
  inbox: { loop: { running: boolean; intervalMs: number | null }; subscriptions: number };
}

export interface MeshListenResult {
  agent: string;
  count: number;
  messages: InboxMessage[];
}

export interface CollectSeat {
  agent: string;
  role: string;
  status: 'wrote' | 'replied' | 'silent';
  lines: string[];
  sources: string[];
}

export interface CollectResult {
  ok?: boolean;
  week: { since: string; until: string; tz: string };
  asked: boolean;
  thread: string;
  askedAt: string;
  seats: CollectSeat[];
  days: { date: string; lines: string[] }[];
  silent: string[];
  markdown: string;
}

export interface MeshSendResult {
  ok: boolean;
  kind?: string;
  intercepted?: string;
  collect?: CollectResult;
  delivered?: boolean;
  queued?: boolean;
  id?: number | null;
  mid?: string;
  message?: BusMessage;
  link?: string;
}

/**
 * A frame as the archive stores it: the bus frame plus the archive's own cursor.
 *
 * `seq` is what `since` and `until` refer to, never the bus's `id` â€” the bus
 * re-issues those after a restart, so a cursor built on them goes dead.
 */
export interface ArchivedFrame extends BusMessage {
  seq: number;
}

/** Retained history, as `GET /api/bus/archive` returns it. */
export interface BusArchiveView {
  messages: ArchivedFrame[];
  kept: number;
  capacity: number;
  oldestSeq: number | null;
  newestSeq: number | null;
  /** Bus id restarts visible in the retained log. Derived, so a reload keeps it. */
  resets: number;
  /** Frames skipped for having no id, counted per server process. */
  skipped: number;
  archive: {
    running: boolean;
    intervalMs: number | null;
    kept: number;
    capacity: number;
    file: string;
    newestSeq: number | null;
    resets: number;
    skipped: number;
    lastAt: string | null;
    last: { read: number; added: number; skipped: number; reset: boolean } | null;
  };
}

// ------------------------------------------------------------------- inbox

/**
 * One retained message, as the delivery layer stores it.
 *
 * Not a bus frame: `busId` is the bus's id for the message it came from, and the
 * rest is what the delivery layer knows about handing it over â€” which is why
 * this is read from `/api/inbox` rather than from the bus itself.
 */
export interface InboxMessage {
  busId: number;
  from: string | null;
  to: string | null;
  topic: string | null;
  text: string;
  ts: number | null;
  payload?: unknown;
  receivedAt: string;
  /** Push outcome, for an agent that has a channel. Null until attempted. */
  delivery: {
    attempts: number;
    lastError: string | null;
    deliveredAt: string | null;
    nextAttemptAt: number | null;
  };
}

/** An agent registered to receive what concerns it. */
export interface InboxSubscription {
  agent: string;
  /** Other names the same agent answers to â€” the roster may know it as another. */
  aliases: string[];
  /** POST each new message here. */
  webhook?: string;
  /** Run this per message, with the message JSON on stdin. */
  command?: string;
  /** Restrict to these topics. Empty means every topic. */
  topics: string[];
  /** Whether broadcasts (`to: "*"`) are wanted. */
  broadcasts: boolean;
  createdAt: string;
}

/** Counts without bodies, for the subscriber list. */
export interface InboxAgent {
  agent: string;
  aliases: string[];
  pending: number;
  cursor: number;
  channels: string[];
}

export interface InboxTickReport {
  read: number;
  added: number;
  pushed: number;
  failed: number;
  notes: string[];
}

/** Everything the inbox tab renders, in one read. */
export interface InboxView {
  loop: {
    running: boolean;
    intervalMs: number | null;
    lastAt: string | null;
    last: InboxTickReport | null;
  };
  agents: InboxAgent[];
  subscriptions: InboxSubscription[];
}

/** One agent's retained mail, oldest first. */
export interface InboxReadResult {
  agent: string;
  count: number;
  messages: InboxMessage[];
}

// ------------------------------------------------------------------- setup

/**
 * The entry shape Muse's own settings file uses. Note `type`, not `transport`:
 * Muse's file and MSP's `config.mcpServers` are two different surfaces.
 */
export interface MuseMcpEntry {
  type: 'streamable-http' | 'stdio';
  url?: string;
  command?: string;
  args?: string[];
  mode?: 'optional' | 'required';
}

export interface SetupStep {
  title: string;
  body: string;
}

/**
 * Everything the setup page renders, read from the machine by the server so the
 * instructions cannot describe a step that is already done.
 */
export interface SetupView {
  muse: {
    path: string;
    exists: boolean;
    parseError: string | null;
    legacyKeyPresent: boolean;
    mounted: boolean;
    entry: MuseMcpEntry | null;
    servers: string[];
    /** The published endpoint, registered separately from the loopback mount. */
    remote: {
      name: string;
      registered: boolean;
      ready: boolean;
      blockedBy: string | null;
    };
    /** The exact block to paste, for editing by hand. */
    fragment: { mcpServers: Record<string, MuseMcpEntry> };
    serverName: string;
    toolPrefix: string;
    fileHint: string;
    restartHint: string;
  };
  bus: {
    connectorId: string;
    connectorName: string;
    enabled: boolean;
    keyPresent: boolean;
    url: string;
    /** null when the bus could not be reached at all. */
    ok: boolean | null;
    message: string;
    tools: { name: string; title: string }[];
  };
  web: {
    publicUrl: string | null;
    remoteUrl: string | null;
    /** For readers that cannot send headers; the token is shown as a placeholder. */
    fetchUrlTemplate: string | null;
    /** The published read API; null until a public URL exists. */
    readApi: {
      docsUrl: string;
      specUrl: string;
      /** One markdown URL an agent can read to build a connector from. */
      briefUrl: string;
      agentsUrl: string;
      messagesUrlTemplate: string;
    } | null;
    steps: SetupStep[];
    warnings: string[];
  };
  transport: {
    mcpUrl: string;
    stdioEntrypoint: string;
    stdioReady: boolean;
  };
  delivery: {
    running: boolean;
    intervalMs: number | null;
    lastAt: string | null;
    last: { read: number; added: number; pushed: number; failed: number } | null;
    subscribers: {
      agent: string;
      /** Other names the same agent is addressed by. */
      aliases: string[];
      pending: number;
      channels: string[];
    }[];
    tools: { name: string; title: string }[];
  };
  tunnel: {
    /** Whether the gate has a token to require. The value itself never leaves the machine. */
    tokenPresent: boolean;
    tokenPath: string;
    command: string;
    /** The tools a published token may call, as the server's own policy has it. */
    publishedTools: string[];
    /** What a token carrying bus:write adds on top of the read set. */
    publishedWriteTools: string[];
    /** What the vault scopes add: reading, capturing, editing the owner's notes. */
    publishedVaultTools: string[];
    publishedToolsUnrestricted: boolean;
  };
}

/**
 * A rotation result. `token` is the one secret the UI ever receives, and only
 * because a person has to paste it into an agent that this machine cannot reach.
 */
export interface RotateTokenResult {
  ok: boolean;
  token: string;
  hadPrevious: boolean;
  tokenPath: string;
  /** Whether the registered remote mount was rewritten to use the new token. */
  museUpdated: boolean;
  museNote: string;
  muse: unknown;
}

export interface MuseInstallResult {
  path: string;
  wrote: boolean;
  created: boolean;
  alreadyMounted: boolean;
  backup: string | null;
  migratedLegacy: string[];
  entry: MuseMcpEntry;
  refused: string | null;
  muse: SetupView['muse'];
}

// ------------------------------------------------------------------ system

/** How a part of the stack reads on the status board. */
export type SystemRunState = 'up' | 'down' | 'unknown';

/** The parts of a card the server owns: state, the probe's sentence, controls. */
export interface SystemPartView {
  state: SystemRunState;
  /** One plain sentence about the current state, written by the probe. */
  detail: string;
  /** The exact command a start would run, so it can be read before pressing. */
  command: string | null;
  canStart: boolean;
  canStop: boolean;
  blockedBy: string | null;
  pid: number | null;
}

export interface SystemBusView extends SystemPartView {
  url: string;
  keyPresent: boolean;
  /** Registered names, deduplicated. Null when the bus could not be read. */
  agents: number | null;
}

export interface SystemGateView extends SystemPartView {
  port: number;
  upstream: string;
  tokenPresent: boolean;
}

/** Everything the status board renders, in one read. */
export interface SystemView {
  verdict: { ok: boolean; headline: string; detail: string };
  app: { port: number; uptimeSeconds: number };
  bus: SystemBusView;
  gate: SystemGateView;
  tunnel: { publicUrl: string | null; reachable: boolean | null };
  delivery: { running: boolean; intervalMs: number | null; pending: number };
  archive: { running: boolean; kept: number; capacity: number };
  mcp: { url: string; stdioReady: boolean };
  muse: { mounted: boolean; path: string | null };
}

/** Which part a control acts on. Only these two are processes we can start. */
export type SystemPartId = 'bus' | 'gate';
export type SystemAction = 'start' | 'stop' | 'restart';

export interface SystemControlResult {
  ok: boolean;
  action: SystemAction;
  message: string;
  view: SystemView;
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


// ---------------------------------------------------------------- stayple

export type StaypleHarness =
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

export interface StaypleEmployee {
  id: string;
  name: string;
  harness: StaypleHarness;
  role: string;
  department: string;
  busName: string | null;
  /** Employee id this seat reports to. Null is the top of the line. */
  reportsTo: string | null;
  status: 'active' | 'parked' | 'retired';
  hiredAt: string;
  notes: string;
}

export interface StaypleGoal {
  id: string;
  title: string;
  detail: string;
  status: 'open' | 'met';
}

export interface StaypleTicket {
  id: string;
  title: string;
  brief: string;
  department: string;
  assigneeId: string | null;
  goalId: string | null;
  status: 'open' | 'assigned' | 'in_progress' | 'review' | 'done' | 'blocked';
  gate: 'none' | 'human';
  evidence: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Live only when the archive has a recent frame for this seat. */
export interface StaypleSeatWire {
  employeeId: string;
  busName: string | null;
  pulse: 'live' | 'silent';
  lastSeenAt: string | null;
  listening: boolean;
}

export interface StaypleView {
  company: { name: string; motto: string; mission: string; foundedAt: string; departments: string[] };
  goals: StaypleGoal[];
  employees: StaypleEmployee[];
  tickets: StaypleTicket[];
  log: { at: string; kind: string; detail: string }[];
  counts: { employees: number; parked: number; open: number; done: number; gated: number; goals?: number };
  wire: { source: 'archive'; liveWindowMs: number; seats: StaypleSeatWire[] };
}
