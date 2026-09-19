import type {
  ConnectorView,
  MuseApproval,
  MuseDrift,
  MuseModel,
  MuseSelfConnector,
  MuseSession,
  MuseStatus,
  MuseSubscriptionUsage,
  MuseTurnResult,
  MuseUserInput,
  MuseView,
  TbDiscovery,
  TbListResult,
  TbPlan,
  TbSendResult,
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

  // ------------------------------------------------------------- thunderbird

  thunderbirdDiscovery: () => json<TbDiscovery>('/thunderbird/discovery'),

  thunderbirdPlan: (batchSize?: number) =>
    json<TbPlan>(`/thunderbird/plan${batchSize ? `?batchSize=${batchSize}` : ''}`),

  thunderbirdCreateLists: (book?: string) =>
    json<TbListResult>('/thunderbird/lists', {
      method: 'POST',
      // The server requires an explicit confirmation to write to a profile.
      body: JSON.stringify({ confirm: true, book }),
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
};
