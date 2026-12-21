import type {
  BusArchiveView,
  BusRetiredName,
  BusRoster,
  BusWindow,
  InboxReadResult,
  InboxSubscription,
  InboxTickReport,
  InboxView,
  CollectResult,
  MeshListenResult,
  MeshSendResult,
  MeshView,
  ConnectorView,
  MintedToken,
  TokenScope,
  TokensView,
  CustomConnectorDef,
  SpecPreview,
  MuseApproval,
  MuseDrift,
  MuseModel,
  MuseSelfConnector,
  MuseSession,
  MuseStatus,
  MuseSubscriptionUsage,
  MuseInstallResult,
  MuseTurnResult,
  RotateTokenResult,
  MuseUserInput,
  MuseView,
  SetupView,
  SystemControlResult,
  SystemAction,
  SystemPartId,
  SystemView,
  TbDiscovery,
  TbListResult,
  TbPlan,
  TbSendResult,
  StaypleView,
  StaypleEmployee,
  StaypleTicket,
} from './types';

const BASE = '/api';

async function json<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    headers: { 'Content-Type': 'application/json' },
    ...init,
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new Error(String(body.error ?? `${res.status} ${res.statusText}`));
  }
  return body as T;
}

export const api = {
  listConnectors: () => json<{ connectors: ConnectorView[] }>('/connectors'),

  setEnabled: (id: string, enabled: boolean) =>
    json<{ connector: ConnectorView }>(`/connectors/${id}/enabled`, {
      method: 'PUT',
      body: JSON.stringify({ enabled }),
    }),

  saveCredentials: (id: string, credentials: Record<string, string>) =>
    json<{ connector: ConnectorView }>(`/connectors/${id}/credentials`, {
      method: 'PUT',
      body: JSON.stringify({ credentials }),
    }),

  importCredentials: (id: string, path?: string) =>
    json<{ imported: string[]; connector: ConnectorView }>(`/connectors/${id}/import`, {
      method: 'POST',
      body: JSON.stringify({ path }),
    }),

  testConnector: (id: string) =>
    json<{ result: { ok: boolean; message: string }; connector: ConnectorView }>(
      `/connectors/${id}/test`,
      { method: 'POST' },
    ),

  // ------------------------------------------- connectors added at runtime

  /** Add an existing MCP server or an API documented by OpenAPI. */
  createConnector: (
    payload: Partial<CustomConnectorDef> & { enabled?: boolean },
  ) =>
    json<{ connector: ConnectorView }>('/connectors', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateConnector: (id: string, patch: Partial<CustomConnectorDef>) =>
    json<{ connector: ConnectorView; droppedCredentials: string[] }>(`/connectors/${id}`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),

  removeConnector: (id: string) =>
    json<{ removed: string }>(`/connectors/${id}`, { method: 'DELETE' }),

  /** Read a spec and report its operations, without storing anything. */
  previewSpec: (payload: { baseUrl?: string; specUrl?: string; spec?: unknown }) =>
    json<SpecPreview>('/connectors/preview', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  /** What an added API connector exposes, from its cached spec. */
  connectorSpec: (id: string, refresh = false) =>
    json<{ specTitle: string; operations: string[]; fetchedFrom: string | null; tried: string[] }>(
      `/connectors/${id}/spec${refresh ? '?refresh=1' : ''}`,
    ),

  // ------------------------------------------------------------------- muse

  museStatus: () => json<MuseStatus>('/msp/status'),
  museStart: () => json<{ ok: boolean; host: unknown }>('/msp/start', { method: 'POST' }),
  museStop: () => json<{ ok: boolean }>('/msp/stop', { method: 'POST' }),
  museSchema: () => json<MuseDrift>('/msp/schema'),
  museModels: () => json<{ models: MuseModel[] }>('/msp/models'),
  museSessions: (limit = 25) =>
    json<{ sessions: MuseSession[]; nextCursor: string | null }>(`/msp/sessions?limit=${limit}`),
  museSession: (id: string) =>
    json<{ session: MuseSession; viewCursor: string; history: { items?: unknown[] }; view: MuseView }>(
      `/msp/sessions/${id}`,
    ),

  /** Start a session, mounting connecture over the chosen MCP transport. */
  museStartSession: (payload: {
    workspaceRoot?: string;
    transport?: 'streamableHttp' | 'stdio';
    approvalMode?: string;
    modelId?: string;
    mountConnecture?: boolean;
  }) =>
    json<{ ok: boolean; mounted: string[]; session: MuseSession }>('/msp/sessions', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  museTurn: (id: string, text: string, opts?: { ifBusy?: string; displayText?: string }) =>
    json<MuseTurnResult>(`/msp/sessions/${id}/turn`, {
      method: 'POST',
      body: JSON.stringify({ text, ...(opts ?? {}) }),
    }),

  museSetApprovalMode: (id: string, mode: string) =>
    json<unknown>(`/msp/sessions/${id}/approval-mode`, {
      method: 'POST',
      body: JSON.stringify({ mode }),
    }),

  museApprovals: () =>
    json<{ approvals: MuseApproval[]; userInputs: MuseUserInput[] }>('/msp/pending'),

  /** Pull the prompts already parked on a session — re-opening the GUI must not hide them. */
  museSessionPending: (id: string) =>
    json<{ approvals: MuseApproval[]; userInputs: MuseUserInput[] }>(`/msp/sessions/${id}/pending`),

  /** Decide an approval. `requirementId` defaults to the folded stage token. */
  museDecide: (
    approvalId: string,
    payload: { sessionId: string; choiceId: string; feedback?: string },
  ) =>
    json<{ approvalId: string; status: string; terminal: boolean }>(
      `/msp/approvals/${approvalId}/decide`,
      { method: 'POST', body: JSON.stringify(payload) },
    ),

  museAnswerInput: (
    sessionId: string,
    payload: { userInputId: string; answers: unknown[] },
  ) =>
    json<{ userInputId: string; status: string }>(`/msp/sessions/${sessionId}/user-input`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  museCancelInput: (sessionId: string, userInputId: string, reason?: string) =>
    json<{ userInputId: string; status: string }>(`/msp/sessions/${sessionId}/user-input/cancel`, {
      method: 'POST',
      body: JSON.stringify({ userInputId, reason }),
    }),

  museUsage: () => json<{ usage: MuseSubscriptionUsage | null }>('/msp/usage'),

  museState: (id: string) => json<{ view: MuseView | null }>(`/msp/state/${id}`),

  /** Re-read history and re-anchor the fold — also the `view/gap` recovery path. */
  museRefreshState: (id: string) =>
    json<{ ok: boolean; view: MuseView }>(`/msp/state/${id}/refresh`, { method: 'POST' }),

  museSelfConnector: () => json<MuseSelfConnector>('/msp/self-connector'),

  // ------------------------------------------------------------------ tokens

  /** Named, scoped, revocable credentials. Local only — the gate serves none of this. */
  tokens: () => json<TokensView>('/tokens'),

  /**
   * Mint a token. The secret comes back once and is stored hashed, so this is
   * the only chance to copy it; there is no endpoint that reveals it again.
   */
  createToken: (payload: { name: string; scopes?: TokenScope[]; agent?: string }) =>
    json<MintedToken>('/tokens', { method: 'POST', body: JSON.stringify(payload) }),

  /** Revoke by id. The record is kept so audit lines still resolve to a name. */
  revokeToken: (id: string) =>
    json<{ ok: boolean; id: string; tokens: TokensView['tokens'] }>(
      `/tokens/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    ),

  // --------------------------------------------------------------------- bus

  /** The roster, with a liveness read per name and the names held back. */
  busRoster: () => json<BusRoster>('/bus/agents'),

  /**
   * A window of bus traffic, oldest first.
   *
   * `since` is the cursor: pass the highest id already seen and only newer
   * frames come back. The bus caps the window at 50. A frame with no id cannot
   * be proven new, so it is dropped once a cursor is set — which is why the
   * traffic view reads a full window before it starts polling.
   */
  busMessages: (opts?: { limit?: number; since?: number; topic?: string; from?: string }) => {
    const query = new URLSearchParams();
    if (opts?.limit !== undefined) query.set('limit', String(opts.limit));
    if (opts?.since !== undefined) query.set('since', String(opts.since));
    if (opts?.topic !== undefined) query.set('topic', opts.topic);
    if (opts?.from !== undefined) query.set('from', opts.from);
    const suffix = query.toString();
    return json<BusWindow>(`/bus/messages${suffix === '' ? '' : `?${suffix}`}`);
  },

  /**
   * Retained history, oldest first — frames the live window has already dropped.
   *
   * `since` reads forward and `until` reads backward, both on the archive's own
   * `seq`. History is browsed from the newest end, so `until` is what pages.
   */
  busArchive: (opts?: { since?: number; until?: number; limit?: number }) => {
    const query = new URLSearchParams();
    if (opts?.since !== undefined) query.set('since', String(opts.since));
    if (opts?.until !== undefined) query.set('until', String(opts.until));
    if (opts?.limit !== undefined) query.set('limit', String(opts.limit));
    const suffix = query.toString();
    return json<BusArchiveView>(`/bus/archive${suffix === '' ? '' : `?${suffix}`}`);
  },

  /**
   * Stop republishing a bus name. Not an unregister — the bus cannot forget one —
   * and reversible with `unretireBusAgent`. Local only: the gate publishes no
   * write beyond posting and registering, so this is never reachable remotely.
   */
  retireBusAgent: (name: string, note?: string) =>
    json<{ ok: boolean; retired: BusRetiredName; roster: BusRetiredName[] }>(
      `/bus/agents/${encodeURIComponent(name)}/retire`,
      { method: 'POST', body: JSON.stringify({ note }) },
    ),

  /** Put a retired name back on the published roster. */
  unretireBusAgent: (name: string) =>
    json<{ ok: boolean; name: string; roster: BusRetiredName[] }>(
      `/bus/agents/${encodeURIComponent(name)}/retire`,
      { method: 'DELETE' },
    ),

  // ------------------------------------------------------------------- inbox

  /**
   * The delivery loop, who is subscribed, and how much is waiting.
   *
   * Local only: the gate publishes `/api/mcp` and `/bus`, never this. An inbox
   * is addressed mail, not a public feed.
   */
  inbox: () => json<InboxView>('/inbox'),

  /** One agent's retained mail, oldest first. */
  inboxRead: (agent: string, opts?: { limit?: number; since?: number }) => {
    const query = new URLSearchParams();
    if (opts?.limit !== undefined) query.set('limit', String(opts.limit));
    if (opts?.since !== undefined) query.set('since', String(opts.since));
    const suffix = query.toString();
    return json<InboxReadResult>(
      `/inbox/${encodeURIComponent(agent)}${suffix === '' ? '' : `?${suffix}`}`,
    );
  },

  /**
   * Register an agent to receive what concerns it.
   *
   * `history: 'window'` opts into the bus's remaining back catalogue; omitting
   * it starts at the present. That default is deliberate: an agent acts on what
   * it reads, and replaying an old instruction is how a task gets done twice.
   */
  inboxSubscribe: (payload: {
    agent: string;
    aliases?: string[];
    topics?: string[];
    webhook?: string;
    command?: string;
    broadcasts?: boolean;
    history?: 'window' | 'none';
  }) =>
    json<{ subscription: InboxSubscription; cursor: number | null }>('/inbox/subscribe', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  inboxUnsubscribe: (agent: string) =>
    json<{ ok: boolean; agent: string }>(`/inbox/subscribe/${encodeURIComponent(agent)}`, {
      method: 'DELETE',
    }),

  /**
   * Run one tick now, so "did delivery work" is answerable without waiting.
   */
  inboxTick: () => json<InboxTickReport>('/inbox/tick', { method: 'POST' }),

  /**
   * Drop what has been taken. Without `upTo` the whole inbox is cleared; with it,
   * everything up to and including that bus id. A queue that keeps what has been
   * delivered is a queue that grows forever.
   */
  inboxAck: (agent: string, upTo?: number) =>
    json<{ ok: boolean; agent: string; removed: number; remaining: number }>(
      `/inbox/${encodeURIComponent(agent)}/ack`,
      { method: 'POST', body: JSON.stringify({ upTo }) },
    ),

  /**
   * Announce a helper on the bus.
   *
   * The bus has no per-agent authentication, so `name` is a claim rather than an
   * identity — anyone holding bus access can register any name. Repeats re-log
   * the same name instead of erroring.
   */
  busRegister: (payload: { name: string; role?: string; model?: string; note?: string }) =>
    json<{ ok: boolean; agent: string; endpoint: string | null }>('/bus/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  /** Broadcast or addressed send. Queues locally when the bus is down. */
  busSend: (payload: {
    from: string;
    text: string;
    to?: string;
    topic?: string;
    payload?: unknown;
  }) =>
    json<MeshSendResult>('/bus/messages', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // -------------------------------------------------------------------- mesh

  /** Seats, link state, outbox. Local only. */
  mesh: () => json<MeshView>('/mesh'),

  meshBootstrap: () => json<MeshView & { ok: boolean; subscribed: string[]; already: string[] }>(
    '/mesh/bootstrap',
    { method: 'POST' },
  ),

  meshReplay: () => json<{ state: string; drained: number }>('/mesh/replay', { method: 'POST' }),

  /** Point-to-point. Requires `to`. */
  meshDm: (payload: { from: string; to: string; text: string; topic?: string }) =>
    json<MeshSendResult>('/mesh/dm', { method: 'POST', body: JSON.stringify(payload) }),

  meshCollect: (payload?: { from?: string; since?: string; until?: string; ask?: boolean; waitMs?: number }) =>
    json<CollectResult>('/mesh/collect', { method: 'POST', body: JSON.stringify(payload ?? {}) }),

  meshLastCollect: () => json<CollectResult>('/mesh/collect'),

  meshListen: (seat: string, opts?: { since?: number; limit?: number }) => {
    const query = new URLSearchParams({ seat });
    if (opts?.since !== undefined) query.set('since', String(opts.since));
    if (opts?.limit !== undefined) query.set('limit', String(opts.limit));
    return json<MeshListenResult>(`/mesh/listen?${query.toString()}`);
  },

  // ------------------------------------------------------------------ system

  /**
   * The status board: is each part up, and can this machine start it.
   * Local only — the gate publishes neither this nor any other control.
   */
  system: () => json<SystemView>('/system'),

  /**
   * Start, stop, or restart one part.
   *
   * Takes an action name, never a command: what actually runs is resolved on the
   * server from this machine's own environment and known paths.
   */
  systemControl: (part: SystemPartId, action: SystemAction) =>
    json<SystemControlResult>(`/system/${part}/${action}`, { method: 'POST' }),

  // ------------------------------------------------------------------- setup

  /** What is actually configured on this machine, for the setup page. */
  setup: () => json<SetupView>('/setup'),

  /** Register connecture in Muse's settings file. Idempotent. */
  installMuseMount: () => json<MuseInstallResult>('/setup/muse', { method: 'POST' }),

  /**
   * Register the published endpoint as a second MCP server. The token is read
   * server-side, so it is never sent to the browser.
   */
  installMuseRemote: () => json<MuseInstallResult>('/setup/muse-remote', { method: 'POST' }),

  /**
   * Replace the published token and re-point the remote mount at it.
   *
   * The only call that returns a secret, because a person has to paste it into a
   * hosted agent this machine cannot reach. Shown once, never in GET /setup.
   */
  rotateToken: () => json<RotateTokenResult>('/setup/rotate-token', { method: 'POST' }),

  // ------------------------------------------------------------- thunderbird

  thunderbirdDiscovery: () => json<TbDiscovery>('/thunderbird/discovery'),

  thunderbirdPlan: (batchSize?: number) =>
    json<TbPlan>(`/thunderbird/plan${batchSize ? `?batchSize=${batchSize}` : ''}`),

  thunderbirdCreateLists: (book?: string, allowWhileRunning = false) =>
    json<TbListResult>('/thunderbird/lists', {
      method: 'POST',
      // The server requires an explicit confirmation to write to a profile.
      // `allowWhileRunning` is what makes the "write anyway" button possible.
      body: JSON.stringify({ confirm: true, book, allowWhileRunning }),
    }),

  thunderbirdSend: (payload: {
    batchIndex: number;
    subject: string;
    body: string;
    dryRun: boolean;
    confirm?: string;
  }) =>
    json<TbSendResult>('/thunderbird/send', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  thunderbirdVerifySmtp: () =>
    json<{ ok: boolean; message: string }>('/thunderbird/verify-smtp', { method: 'POST' }),

  /** One message, to the account owner only — never to a batch of contacts. */
  thunderbirdSendTest: (subject?: string, body?: string) =>
    json<{ ok: boolean; to: string; message: string; messageId?: string; logPath: string }>(
      '/thunderbird/send-test',
      { method: 'POST', body: JSON.stringify({ confirm: true, subject, body }) },
    ),

  // ---------------------------------------------------------------- stayple

  /** Company + employees + tickets + counts. */
  stayple: () => json<StaypleView>('/stayple'),

  staypleHire: (payload: {
    name: string;
    harness: string;
    role?: string;
    department?: string;
    busName?: string | null;
    notes?: string;
  }) => json<{ employee: StaypleEmployee }>('/stayple/employees', { method: 'POST', body: JSON.stringify(payload) }),

  stayplePark: (id: string, why?: string) =>
    json<{ employee: StaypleEmployee }>(`/stayple/employees/${id}/park`, { method: 'POST', body: JSON.stringify({ why }) }),

  staypleLink: (id: string, busName: string) =>
    json<{ employee: StaypleEmployee }>(`/stayple/employees/${id}`, { method: 'PATCH', body: JSON.stringify({ busName }) }),

  staypleRehire: (id: string) =>
    json<{ employee: StaypleEmployee }>(`/stayple/employees/${id}/rehire`, { method: 'POST', body: JSON.stringify({}) }),

  staypleOpenTicket: (payload: {
    title: string;
    brief?: string;
    department?: string;
    assigneeId?: string | null;
    goalId?: string | null;
    gate?: 'none' | 'human';
  }) => json<{ ticket: StaypleTicket }>('/stayple/tickets', { method: 'POST', body: JSON.stringify(payload) }),

  staypleAssign: (id: string, assigneeId: string | null) =>
    json<{ ticket: StaypleTicket }>(`/stayple/tickets/${id}/assign`, { method: 'POST', body: JSON.stringify({ assigneeId }) }),

  staypleCheckout: (id: string, assigneeId: string) =>
    json<{ ticket: StaypleTicket }>(`/stayple/tickets/${id}/checkout`, {
      method: 'POST',
      body: JSON.stringify({ assigneeId }),
    }),

  staypleGoal: (id: string, goalId: string | null) =>
    json<{ ticket: StaypleTicket }>(`/stayple/tickets/${id}/goal`, {
      method: 'POST',
      body: JSON.stringify({ goalId }),
    }),

  staypleStatus: (id: string, status: string) =>
    json<{ ticket: StaypleTicket }>(`/stayple/tickets/${id}/status`, { method: 'POST', body: JSON.stringify({ status }) }),

  staypleComplete: (id: string, evidence: string, humanApproved?: boolean) =>
    json<{ ticket: StaypleTicket }>(`/stayple/tickets/${id}/complete`, {
      method: 'POST',
      body: JSON.stringify({ evidence, humanApproved }),
    }),

  staypleUnblock: (id: string, by?: string) =>
    json<{ ticket: StaypleTicket }>(`/stayple/tickets/${id}/unblock`, { method: 'POST', body: JSON.stringify({ by }) }),

};
