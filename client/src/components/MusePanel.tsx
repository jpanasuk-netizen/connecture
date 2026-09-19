import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import type {
  MuseApproval,
  MuseApprovalChoice,
  MuseHostEvent,
  MuseModel,
  MuseSelfConnector,
  MuseSession,
  MuseStatus,
  MuseSubscriptionUsage,
  MuseUserInput,
  MuseView,
} from '../types';
import { MuseItemRow } from './MuseTranscript';

/**
 * The Muse tab, deliberately kept to one question: what do you want to say?
 *
 * It connects itself on open, picks the newest readable chat, and sends turns
 * on Enter. Approvals and input prompts appear inline as ordinary
 * allow/deny buttons. Everything that is only useful when something breaks —
 * the protocol handshake, cursors, wire frames, transports — lives behind the
 * one "Advanced" toggle at the bottom.
 */

interface EventLine {
  at: string;
  channel: 'notification' | 'serverRequest' | 'stderr';
  method: string;
  detail?: string;
}

function chatName(s: MuseSession): string {
  const raw = s.title ?? s.firstUserPrompt ?? s.name ?? s.sessionId.slice(0, 8);
  const oneLine = raw.replace(/\s+/g, ' ').trim();
  return oneLine.length > 60 ? `${oneLine.slice(0, 60)}…` : oneLine;
}

/** Plain words for the host's own choices; the raw label stays as the tooltip. */
function choiceLabel(c: MuseApprovalChoice): string {
  const denied = c.decision.startsWith('denied') || c.decision === 'abort';
  if (denied) {
    if (c.scope === 'localPersistent') return 'Never allow';
    if (c.scope === 'session') return "Don't allow in this chat";
    return "Don't allow";
  }
  if (c.scope === 'localPersistent') return 'Always allow';
  if (c.scope === 'session') return 'Allow for this chat';
  return 'Allow once';
}

function isDenial(c: MuseApprovalChoice): boolean {
  return c.decision.startsWith('denied') || c.decision === 'abort';
}

/** One sentence a non-technical person can act on. */
function askSummary(a: MuseApproval): { title: string; detail?: string } {
  const s = a.subject ?? { kind: 'unknown' };
  switch (s.kind) {
    case 'shell':
      return { title: 'Muse wants to run a command', detail: s.command };
    case 'fileAccess':
      return {
        title: s.access === 'write' ? 'Muse wants to change a file' : 'Muse wants to read a file',
        detail: s.path,
      };
    case 'network':
      return {
        title: 'Muse wants to connect to the internet',
        detail: s.host ? `${s.host}${s.port ? `:${s.port}` : ''}` : s.target,
      };
    case 'process':
      return { title: 'Muse wants to talk to another program', detail: s.target ?? s.command };
    case 'unixSocket':
      return { title: 'Muse wants to use a local socket', detail: s.path ?? s.target };
    case 'tool':
      return {
        title: `Muse wants to use ${s.toolName ?? a.toolName ?? 'a tool'}`,
        detail: s.command,
      };
    default:
      return { title: 'Muse is asking for permission', detail: s.command ?? s.path ?? s.target };
  }
}

function Card({
  children,
  tone,
}: {
  children: React.ReactNode;
  tone: 'ask' | 'question';
}) {
  return (
    <div
      className={`rounded-xl border p-3 ${
        tone === 'ask' ? 'border-amber-500/40 bg-amber-500/5' : 'border-cyan-500/40 bg-cyan-500/5'
      }`}
    >
      {children}
    </div>
  );
}

export function MusePanel() {
  const [status, setStatus] = useState<MuseStatus | null>(null);
  const [sessions, setSessions] = useState<MuseSession[]>([]);
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [views, setViews] = useState<Record<string, MuseView>>({});
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  /** null = still connecting on open. */
  const [phase, setPhase] = useState<'connecting' | 'ready' | 'failed'>('connecting');
  const [problem, setProblem] = useState<string | null>(null);
  const [hostNote, setHostNote] = useState<MuseHostEvent | null>(null);
  const [unreadable, setUnreadable] = useState<Record<string, string>>({});
  const [showAdvanced, setShowAdvanced] = useState(false);

  // Advanced-only state, loaded lazily so the simple path never waits on it.
  const [models, setModels] = useState<MuseModel[]>([]);
  const [usage, setUsage] = useState<MuseSubscriptionUsage | null>(null);
  const [selfConnector, setSelfConnector] = useState<MuseSelfConnector | null>(null);
  const [events, setEvents] = useState<EventLine[]>([]);
  const [workspaceRoot, setWorkspaceRoot] = useState('');
  const [transport, setTransport] = useState<'streamableHttp' | 'stdio'>('streamableHttp');
  const [ifBusy, setIfBusy] = useState('queue');

  const threadRef = useRef<HTMLDivElement>(null);
  const wireRef = useRef<HTMLDivElement>(null);

  const view = currentId ? views[currentId] : undefined;
  const messages = view?.items ?? [];
  const asks = view?.approvals ?? [];
  const questions = view?.userInputs ?? [];
  const currentSession = sessions.find((s) => s.sessionId === currentId) ?? null;

  const loadSessions = useCallback(async (): Promise<MuseSession[]> => {
    const { sessions: list } = await api.museSessions(30);
    setSessions(list ?? []);
    return list ?? [];
  }, []);

  /** Open a chat; returns false when the host refuses to read it. */
  const openChat = useCallback(async (sessionId: string): Promise<boolean> => {
    try {
      const [read, pending] = await Promise.all([
        api.museSession(sessionId),
        api.museSessionPending(sessionId).catch(() => ({ approvals: [], userInputs: [] })),
      ]);
      setViews((prev) => ({
        ...prev,
        [sessionId]: { ...read.view, approvals: pending.approvals, userInputs: pending.userInputs },
      }));
      setUnreadable((prev) => {
        if (!prev[sessionId]) return prev;
        const next = { ...prev };
        delete next[sessionId];
        return next;
      });
      setCurrentId(sessionId);
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setUnreadable((prev) => ({ ...prev, [sessionId]: message }));
      return false;
    }
  }, []);

  const connect = useCallback(async () => {
    setPhase('connecting');
    setProblem(null);
    try {
      const first = await api.museStatus();
      if (!first.running) await api.museStart();
      const s = await api.museStatus();
      setStatus(s);

      const list = await loadSessions();
      // Land on the newest chat that can actually be opened, so opening the tab
      // never greets you with a host refusal.
      let opened = false;
      for (const session of list.slice(0, 5)) {
        if (await openChat(session.sessionId)) {
          opened = true;
          break;
        }
      }
      if (!opened && list.length > 0) {
        setCurrentId(list[0].sessionId);
      }
      setPhase('ready');
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
      setPhase('failed');
    }
  }, [loadSessions, openChat]);

  // Autoconnect: the tab connects itself rather than asking you to.
  useEffect(() => {
    void connect();
  }, [connect]);

  // Live updates. The server keeps the transcript, so a dropped connection
  // costs nothing but the missed frames.
  useEffect(() => {
    const es = new EventSource('/api/msp/events');
    es.addEventListener('state', (e) => {
      try {
        const v = JSON.parse((e as MessageEvent).data) as MuseView;
        setViews((prev) => ({ ...prev, [v.sessionId]: { ...prev[v.sessionId], ...v } }));
      } catch {
        /* ignore malformed frame */
      }
    });
    es.addEventListener('host', (e) => {
      try {
        const frame = JSON.parse((e as MessageEvent).data) as MuseHostEvent;
        setHostNote(frame);
        if (frame.state === 'ready' || frame.state === 'back') void loadSessions();
      } catch {
        /* ignore */
      }
    });
    const push = (channel: EventLine['channel'], raw: string) => {
      try {
        const parsed = JSON.parse(raw) as { method?: string; text?: string; params?: unknown };
        setEvents((prev) =>
          [
            ...prev.slice(-199),
            {
              at: new Date().toLocaleTimeString(),
              channel,
              method: parsed.method ?? channel,
              detail:
                parsed.text ??
                (parsed.params ? JSON.stringify(parsed.params).slice(0, 200) : undefined),
            },
          ],
        );
      } catch {
        /* ignore */
      }
    };
    es.addEventListener('notification', (e) => push('notification', (e as MessageEvent).data));
    es.addEventListener('serverRequest', (e) => push('serverRequest', (e as MessageEvent).data));
    es.addEventListener('stderr', (e) => push('stderr', (e as MessageEvent).data));
    es.onerror = () => {
      /* EventSource reconnects by itself */
    };
    return () => es.close();
  }, [loadSessions]);

  // Advanced detail, only once someone asks for it.
  useEffect(() => {
    if (!showAdvanced) return;
    void api.museModels().then((m) => setModels(m.models ?? [])).catch(() => setModels([]));
    void api.museUsage().then((u) => setUsage(u.usage)).catch(() => setUsage(null));
    void api.museSelfConnector().then(setSelfConnector).catch(() => setSelfConnector(null));
  }, [showAdvanced]);

  useEffect(() => {
    const el = threadRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length, currentId, asks.length, questions.length]);

  useEffect(() => {
    const el = wireRef.current;
    if (el && showAdvanced) el.scrollTop = el.scrollHeight;
  }, [events.length, showAdvanced]);

  const send = async () => {
    const text = draft.trim();
    if (!currentId || !text || busy) return;
    setDraft('');
    setBusy(true);
    try {
      await api.museTurn(currentId, text, { ifBusy });
      setProblem(null);
    } catch (err) {
      setDraft(text); // never lose what you typed
      setProblem(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const newChat = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const res = await api.museStartSession({
        ...(workspaceRoot ? { workspaceRoot } : {}),
        transport,
        approvalMode: 'promptUnmatched',
        mountConnecture: true,
      });
      await loadSessions();
      if (res.session?.sessionId) {
        setViews((prev) => ({
          ...prev,
          [res.session.sessionId]: {
            sessionId: res.session.sessionId,
            viewCursor: null,
            items: [],
            approvals: [],
            userInputs: [],
            status: res.session.status ?? 'idle',
            attention: [],
            todos: null,
            goal: null,
            model: null,
            usage: { cumulative: null, last: null },
            context: null,
            gaps: [],
            seeded: true,
            updatedAt: Date.now(),
          },
        }));
        setCurrentId(res.session.sessionId);
      }
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const decide = async (approval: MuseApproval, choiceId: string) => {
    setBusy(true);
    try {
      await api.museDecide(approval.approvalId, { sessionId: approval.sessionId, choiceId });
      setProblem(null);
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const answer = async (input: MuseUserInput, answers: unknown[]) => {
    setBusy(true);
    try {
      await api.museAnswerInput(input.sessionId, { userInputId: input.userInputId, answers });
      setProblem(null);
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const decline = async (input: MuseUserInput) => {
    setBusy(true);
    try {
      await api.museCancelInput(input.sessionId, input.userInputId, 'declined');
      setProblem(null);
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const resync = async () => {
    if (!currentId) return;
    setBusy(true);
    try {
      const res = await api.museRefreshState(currentId);
      setViews((prev) => ({ ...prev, [currentId]: res.view }));
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const setMode = async (mode: string) => {
    if (!currentId) return;
    setBusy(true);
    try {
      await api.museSetApprovalMode(currentId, mode);
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const pendingTotal = useMemo(() => asks.length + questions.length, [asks.length, questions.length]);

  // ---------------------------------------------------------------- render

  if (phase === 'connecting') {
    return (
      <div className="flex min-h-[50vh] flex-col items-center justify-center gap-2">
        <div className="h-5 w-5 animate-spin rounded-full border-2 border-zinc-700 border-t-violet-500" />
        <p className="text-sm text-zinc-400">Connecting to Muse…</p>
      </div>
    );
  }

  if (phase === 'failed') {
    return (
      <div className="mx-auto flex min-h-[50vh] max-w-md flex-col items-center justify-center gap-3 text-center">
        <p className="text-sm text-zinc-300">Couldn’t reach Muse.</p>
        <p className="text-xs text-zinc-500">{problem}</p>
        <button
          type="button"
          onClick={() => void connect()}
          className="rounded-lg bg-violet-600 px-4 py-2 text-sm font-medium text-white hover:bg-violet-500"
        >
          Try again
        </button>
      </div>
    );
  }

  return (
    <div className="mx-auto flex h-[calc(100vh-9rem)] max-w-3xl flex-col">
      {/* ------------------------------------------------------------ header */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3">
        <div className="flex min-w-0 items-center gap-2">
          <h2 className="text-base font-semibold">Muse</h2>
          <span className="inline-flex items-center gap-1.5 text-[11px] text-zinc-500">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
            {status?.host ? `connected · ${status.host.version}` : 'connected'}
          </span>
          {hostNote?.state === 'restarting' && (
            <span className="text-[11px] text-amber-400">reconnecting…</span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <select
            value={currentId ?? ''}
            onChange={(e) => void openChat(e.target.value)}
            className="max-w-[16rem] rounded-lg border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-xs text-zinc-200"
            title="Switch chat"
          >
            {!currentId && <option value="">Choose a chat…</option>}
            {sessions.map((s) => (
              <option key={s.sessionId} value={s.sessionId}>
                {chatName(s)}
                {unreadable[s.sessionId] ? ' (unavailable)' : ''}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => void newChat()}
            disabled={busy}
            className="rounded-lg bg-violet-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-violet-500 disabled:opacity-50"
          >
            New chat
          </button>
        </div>
      </div>

      {problem && (
        <div className="mb-2 flex items-start justify-between gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
          <span className="break-words">{problem}</span>
          <button type="button" onClick={() => setProblem(null)} className="shrink-0">
            ✕
          </button>
        </div>
      )}

      {/* ------------------------------------------------------------ thread */}
      <div
        ref={threadRef}
        className="flex-1 space-y-2.5 overflow-y-auto rounded-xl border border-zinc-800 bg-zinc-900/30 px-4 py-4"
      >
        {messages.length === 0 && asks.length === 0 && (
          <div className="flex h-full flex-col items-center justify-center gap-1 text-center">
            <p className="text-sm text-zinc-400">
              {currentId ? 'Say something to get started.' : 'No chats yet.'}
            </p>
            <p className="text-xs text-zinc-600">
              {currentId
                ? 'Muse can read and edit files here, and will ask before anything risky.'
                : 'Start a new chat to talk to Muse.'}
            </p>
          </div>
        )}

        {messages.map((item) => (
          <MuseItemRow key={item.itemId} item={item} />
        ))}

        {/* Approvals sit in the conversation, where the pause actually happens. */}
        {asks.map((approval) => {
          const { title, detail } = askSummary(approval);
          return (
            <Card key={approval.approvalId} tone="ask">
              <p className="text-sm font-medium text-amber-100">{title}</p>
              {detail && (
                <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-black/50 p-2 font-mono text-[11px] text-zinc-200">
                  {detail}
                </pre>
              )}
              <div className="mt-2.5 flex flex-wrap gap-2">
                {approval.availableChoices.map((choice) => (
                  <button
                    key={choice.choiceId}
                    type="button"
                    disabled={busy}
                    title={choice.label}
                    onClick={() => void decide(approval, choice.choiceId)}
                    className={`rounded-lg px-3 py-1.5 text-xs font-medium disabled:opacity-50 ${
                      isDenial(choice)
                        ? 'border border-zinc-700 text-zinc-300 hover:bg-zinc-800'
                        : 'bg-emerald-600 text-white hover:bg-emerald-500'
                    }`}
                  >
                    {choiceLabel(choice)}
                  </button>
                ))}
                {approval.availableChoices.length === 0 && (
                  <span className="text-xs text-zinc-500">
                    No answer options were provided for this request.
                  </span>
                )}
              </div>
              {approval.rawArgs && (
                <details className="mt-2">
                  <summary className="cursor-pointer text-[10px] text-zinc-500">
                    what exactly was asked
                  </summary>
                  <pre className="mt-1 max-h-40 overflow-auto rounded bg-black/50 p-2 font-mono text-[10px] text-zinc-400">
                    {approval.rawArgs}
                  </pre>
                </details>
              )}
            </Card>
          );
        })}

        {questions.map((input) => (
          <InputCard
            key={input.userInputId}
            input={input}
            busy={busy}
            onAnswer={answer}
            onDecline={decline}
          />
        ))}
      </div>

      {/* --------------------------------------------------------- composer */}
      <div className="mt-3">
        <div className="flex items-end gap-2 rounded-xl border border-zinc-800 bg-zinc-900/40 p-2">
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void send();
              }
            }}
            rows={1}
            placeholder={currentId ? 'Message Muse…' : 'Start a new chat first'}
            disabled={!currentId}
            className="max-h-40 min-h-[2.25rem] flex-1 resize-y bg-transparent px-2 py-1.5 text-sm text-zinc-100 outline-none placeholder:text-zinc-600 disabled:opacity-50"
          />
          <button
            type="button"
            onClick={() => void send()}
            disabled={busy || !draft.trim() || !currentId}
            className="rounded-lg bg-violet-600 px-4 py-2 text-xs font-medium text-white hover:bg-violet-500 disabled:opacity-40"
          >
            Send
          </button>
        </div>
        {pendingTotal > 0 && (
          <p className="mt-1 text-center text-[11px] text-amber-400">
            Muse is waiting on your answer above.
          </p>
        )}
      </div>

      {/* --------------------------------------------------------- advanced */}
      <button
        type="button"
        onClick={() => setShowAdvanced((v) => !v)}
        className="mt-3 self-center text-[11px] text-zinc-600 hover:text-zinc-400"
      >
        {showAdvanced ? '▾' : '▸'} Advanced
      </button>

      {showAdvanced && (
        <div className="mt-2 max-h-72 space-y-3 overflow-y-auto rounded-xl border border-zinc-800 bg-zinc-900/40 p-3 text-[11px]">
          <dl className="grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-4">
            <div>
              <dt className="text-zinc-500">Server</dt>
              <dd className="font-mono text-zinc-300">
                {status?.host ? `${status.host.name} ${status.host.version}` : '—'}
              </dd>
            </div>
            <div>
              <dt className="text-zinc-500">Durability</dt>
              <dd className="font-mono text-zinc-300">{status?.host?.durability ?? '—'}</dd>
            </div>
            <div>
              <dt className="text-zinc-500">Schema</dt>
              <dd
                className={`font-mono ${status?.drift.drift ? 'text-amber-400' : 'text-zinc-300'}`}
                title={status?.host?.schemaFingerprint}
              >
                v{status?.host?.schemaVersion ?? '—'}
                {status?.drift.drift ? ' · drift' : ''}
              </dd>
            </div>
            <div>
              <dt className="text-zinc-500">MCP mount</dt>
              <dd
                className={`font-mono ${status?.host?.capabilitySessionMcp ? 'text-emerald-300' : 'text-amber-300'}`}
              >
                {status?.host?.capabilitySessionMcp ? 'granted' : 'not granted'}
              </dd>
            </div>
          </dl>

          {status?.drift.drift && (
            <p className="rounded border border-amber-500/30 bg-amber-500/10 p-2 text-amber-200">
              Muse updated itself, so the checked-in schema bundle is stale. Re-export it before
              trusting new fields.
            </p>
          )}

          <div className="flex flex-wrap items-end gap-3">
            <label className="text-zinc-500">
              Permissions in this chat
              <select
                value={currentSession?.approvalMode?.mode ?? 'promptUnmatched'}
                onChange={(e) => void setMode(e.target.value)}
                className="mt-0.5 block rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-zinc-300"
              >
                <option value="promptUnmatched">Ask me before anything risky</option>
                <option value="onRequest">Only when Muse asks</option>
                <option value="allowAll">Don’t ask, allow everything</option>
                <option value="denyUnmatched">Deny anything not pre-approved</option>
              </select>
            </label>
            <label className="text-zinc-500">
              If Muse is already working
              <select
                value={ifBusy}
                onChange={(e) => setIfBusy(e.target.value)}
                className="mt-0.5 block rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-zinc-300"
              >
                <option value="queue">Queue my message</option>
                <option value="steer">Interrupt with it</option>
                <option value="reject">Refuse to send</option>
              </select>
            </label>
            <label className="text-zinc-500">
              New chats open in
              <input
                value={workspaceRoot}
                onChange={(e) => setWorkspaceRoot(e.target.value)}
                placeholder="home folder"
                className="mt-0.5 block w-56 rounded border border-zinc-700 bg-zinc-900 px-2 py-1 font-mono text-zinc-200 placeholder:text-zinc-600"
              />
            </label>
            <label className="text-zinc-500">
              Mount connecture over
              <select
                value={transport}
                onChange={(e) => setTransport(e.target.value as 'streamableHttp' | 'stdio')}
                className="mt-0.5 block rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-zinc-300"
              >
                <option value="streamableHttp">http</option>
                <option value="stdio">stdio</option>
              </select>
            </label>
          </div>

          {(view?.gaps.length ?? 0) > 0 && (
            <p className="rounded border border-amber-500/30 bg-amber-500/10 p-2 text-amber-200">
              {view!.gaps.length} gap(s) in the stream — this transcript may be missing messages.
              <button
                type="button"
                onClick={() => void resync()}
                className="ml-2 underline hover:no-underline"
              >
                Fill from history
              </button>
            </p>
          )}

          {view?.context && (
            <p className="text-zinc-500">
              Context: {view.context.usedTokens.toLocaleString()}
              {view.context.windowTokens ? ` / ${view.context.windowTokens.toLocaleString()}` : ''}{' '}
              tokens · pressure {view.context.pressure}
              {view.usage.cumulative
                ? ` · session total ${view.usage.cumulative.totalTokens.toLocaleString()}`
                : ''}
            </p>
          )}

          {usage && (
            <p className="text-zinc-500">
              Subscription: {usage.window.usedPercent}% of the current window ({usage.tier}),{' '}
              {usage.weekly.usedPercent}% weekly.
            </p>
          )}

          <p className="text-zinc-500">
            Models: {models.length ? models.map((m) => m.modelId).join(', ') : '—'}
          </p>

          <details>
            <summary className="cursor-pointer text-zinc-500">
              What connecture mounts into a session
            </summary>
            <pre className="mt-1 overflow-auto rounded bg-black/50 p-2 font-mono text-[10px] text-zinc-400">
              {selfConnector
                ? JSON.stringify(
                    { streamableHttp: selfConnector.streamableHttp, stdio: selfConnector.stdio },
                    null,
                    2,
                  )
                : 'loading…'}
            </pre>
          </details>

          <details>
            <summary className="cursor-pointer text-zinc-500">
              Raw protocol frames ({events.length})
            </summary>
            <div
              ref={wireRef}
              className="mt-1 max-h-40 overflow-y-auto rounded bg-black/50 p-2 font-mono text-[10px] leading-relaxed"
            >
              {events.length === 0 && <p className="text-zinc-600">nothing yet</p>}
              {events.map((e, i) => (
                <div key={i} className="flex gap-2">
                  <span className="shrink-0 text-zinc-600">{e.at}</span>
                  <span
                    className={
                      e.channel === 'stderr'
                        ? 'shrink-0 text-amber-400'
                        : e.channel === 'serverRequest'
                          ? 'shrink-0 text-cyan-400'
                          : 'shrink-0 text-violet-400'
                    }
                  >
                    {e.method}
                  </span>
                  {e.detail && <span className="truncate text-zinc-500">{e.detail}</span>}
                </div>
              ))}
            </div>
          </details>
        </div>
      )}
    </div>
  );
}

/** One question from Muse, answerable with buttons. */
function InputCard({
  input,
  busy,
  onAnswer,
  onDecline,
}: {
  input: MuseUserInput;
  busy: boolean;
  onAnswer: (input: MuseUserInput, answers: unknown[]) => void;
  onDecline: (input: MuseUserInput) => void;
}) {
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [text, setText] = useState<Record<string, string>>({});

  const tap = (questionId: string, label: string, single: boolean) => {
    setPicked((prev) => {
      const current = prev[questionId] ?? [];
      if (single) return { ...prev, [questionId]: [label] };
      return {
        ...prev,
        [questionId]: current.includes(label)
          ? current.filter((l) => l !== label)
          : [...current, label],
      };
    });
  };

  const submit = () => {
    onAnswer(
      input,
      input.questions.map((q) => {
        const selected = picked[q.questionId] ?? [];
        if (selected.length > 1) return { questionId: q.questionId, selectedLabels: selected };
        if (selected.length === 1) return { questionId: q.questionId, selectedLabel: selected[0] };
        return { questionId: q.questionId, freeText: text[q.questionId] ?? '' };
      }),
    );
  };

  return (
    <Card tone="question">
      <p className="text-sm font-medium text-cyan-100">Muse needs an answer</p>
      <div className="mt-2 space-y-3">
        {input.questions.map((q) => {
          const single = (q.selection?.mode ?? 'single') === 'single';
          return (
            <div key={q.questionId}>
              <p className="text-xs text-zinc-200">{q.question}</p>
              {(q.choices?.length ?? 0) > 0 ? (
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {q.choices!.map((c) => {
                    const active = (picked[q.questionId] ?? []).includes(c.label);
                    return (
                      <button
                        key={c.label}
                        type="button"
                        title={c.description}
                        onClick={() => tap(q.questionId, c.label, single)}
                        className={`rounded-lg px-3 py-1.5 text-xs ${
                          active
                            ? 'bg-cyan-600 text-white'
                            : 'border border-zinc-700 text-zinc-300 hover:bg-zinc-800'
                        }`}
                      >
                        {c.label}
                      </button>
                    );
                  })}
                </div>
              ) : (
                <input
                  value={text[q.questionId] ?? ''}
                  onChange={(e) => setText((p) => ({ ...p, [q.questionId]: e.target.value }))}
                  className="mt-1.5 w-full rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-200"
                />
              )}
            </div>
          );
        })}
      </div>
      <div className="mt-2.5 flex gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={submit}
          className="rounded-lg bg-cyan-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-cyan-500 disabled:opacity-50"
        >
          Send answer
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => onDecline(input)}
          className="rounded-lg border border-zinc-700 px-3 py-1.5 text-xs text-zinc-300 hover:bg-zinc-800 disabled:opacity-50"
        >
          Skip
        </button>
      </div>
    </Card>
  );
}
