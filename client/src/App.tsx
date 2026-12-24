import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { api } from './api';
import { parseDeskHash } from './bots';
import type { ConnectorView } from './types';
import { BotDesk } from './components/BotDesk';
import { ConnectorGrid } from './components/ConnectorGrid';
import { AuthDialog } from './components/AuthDialog';
import { AddConnectorDialog } from './components/AddConnectorDialog';
import { MusePanel } from './components/MusePanel';
import { ThunderbirdPanel } from './components/ThunderbirdPanel';
import { SetupPanel } from './components/SetupPanel';
import { BusPanel } from './components/BusPanel';
import { InboxPanel } from './components/InboxPanel';
import { StayplePanel } from './components/StayplePanel';
import { StatusPanel } from './components/StatusPanel';
import { MessagesApp } from './messages/MessagesApp';

const MissionControl = lazy(() => import('./components/MissionControl'));
const WatercoolerPage = lazy(() => import('./components/WatercoolerPage'));

// Messages is the front door: every seat, service and tenant is a conversation.
// `bots` is the classic desk it grew out of, and the other tabs are the house.
const TABS = ['messages', 'bots', 'missions', 'stayple', 'watercooler', 'status', 'connectors', 'setup', 'muse', 'bus', 'inbox', 'thunderbird'] as const;
type Tab = (typeof TABS)[number];

/** The tabs the house header lists. Messages and the desk have chrome of their own. */
const HOUSE_TABS = TABS.filter((tab) => tab !== 'messages');

function isTab(value: string): value is Tab {
  return (TABS as readonly string[]).includes(value);
}

/**
 * The route lives in the URL hash. `#messages/<id>` opens a conversation,
 * `#messages/<id>/thread/<message>` a reply thread, and
 * `#bots/hermes-bot` is that seat on the classic desk. An empty or unknown
 * hash is Messages.
 */
export function routeFromHash(hash: string): { tab: Tab; bot: string | null; conversation: string | null; thread?: string } {
  const raw = hash.replace(/^#/, '').trim();
  if (raw === '' || raw === 'messages' || raw.startsWith('messages/')) {
    const rest = raw.slice('messages/'.length);
    let conversation: string | null = null;
    if (raw.startsWith('messages/') && rest !== '') {
      try {
        const match = /^([^/]+)\/thread\/([^/]+)$/.exec(rest);
        if (match) return { tab: 'messages', bot: null, conversation: decodeURIComponent(match[1]), thread: decodeURIComponent(match[2]) };
        conversation = decodeURIComponent(rest);
      } catch {
        conversation = rest;
      }
    }
    return { tab: 'messages', bot: null, conversation };
  }
  const parsed = parseDeskHash(hash);
  if (!isTab(parsed.tab)) return { tab: 'messages', bot: null, conversation: null };
  return { tab: parsed.tab, bot: parsed.tab === 'bots' ? parsed.bot : null, conversation: null };
}

export function App() {
  const opened = routeFromHash(window.location.hash);
  const [tab, setTab] = useState<Tab>(opened.tab);
  const [bot, setBot] = useState<string | null>(opened.bot);
  const [conversation, setConversation] = useState<string | null>(opened.conversation);
  const [thread, setThread] = useState(opened.thread);
  const [connectors, setConnectors] = useState<ConnectorView[]>([]);
  const [dialogFor, setDialogFor] = useState<ConnectorView | null>(null);
  /** `undefined` = closed, `null` = adding, a connector = editing it. */
  const [addingOpen, setAddingOpen] = useState<ConnectorView | null | undefined>(undefined);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async () => {
    try {
      const { connectors: list } = await api.listConnectors();
      setConnectors(list);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoaded(true);
    }
  }, []);

  const atCooler = tab === 'watercooler';
  useEffect(() => {
    if (!atCooler) void load();
  }, [load, atCooler]);

  // Keep the hash and the active tab in step, in both directions.
  useEffect(() => {
    const onHashChange = () => {
      const next = routeFromHash(window.location.hash);
      setTab(next.tab);
      setBot(next.bot);
      setConversation(next.conversation);
      setThread(next.thread);
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  const selectTab = (next: Tab) => {
    setTab(next);
    if (next !== 'bots') setBot(null);
    if (next !== 'messages') setConversation(null);
    setThread(undefined);
    if (window.location.hash.replace(/^#/, '') !== next) window.location.hash = next;
  };

  const selectConversation = useCallback((id: string | null, message?: string) => {
    setTab('messages');
    setConversation(id);
    setThread(id ? message : undefined);
    const suffix = message ? `/thread/${encodeURIComponent(message)}` : '';
    const hash = id ? `messages/${encodeURIComponent(id)}${suffix}` : 'messages';
    if (window.location.hash.replace(/^#/, '') !== hash) window.location.hash = hash;
  }, []);

  const selectBot = (name: string | null) => {
    setTab('bots');
    setBot(name);
    const hash = name ? `bots/${encodeURIComponent(name)}` : 'bots';
    if (window.location.hash.replace(/^#/, '') !== hash) window.location.hash = hash;
  };

  const replace = (updated: ConnectorView) => {
    setConnectors((prev) => {
      const known = prev.some((c) => c.id === updated.id);
      return known ? prev.map((c) => (c.id === updated.id ? updated : c)) : [...prev, updated];
    });
  };

  const onToggle = async (id: string, enabled: boolean) => {
    setBusyId(id);
    try {
      const { connector } = await api.setEnabled(id, enabled);
      replace(connector);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const onSave = async (id: string, credentials: Record<string, string>) => {
    const { connector } = await api.saveCredentials(id, credentials);
    replace(connector);
    // Auto-select on successful credential capture, which is the obvious intent.
    if (!connector.state.enabled) {
      const { connector: enabled } = await api.setEnabled(id, true);
      replace(enabled);
    }
  };

  const onImport = async (id: string) => {
    const { connector } = await api.importCredentials(id);
    replace(connector);
  };

  const onTest = async (id: string) => {
    setBusyId(id);
    try {
      const { result, connector } = await api.testConnector(id);
      replace(connector);
      if (!result.ok) setError(`${connector.name}: ${result.message}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  /** Open the Thunderbird connector's credential dialog from its own tab. */
  const openThunderbirdSettings = () => {
    const c = connectors.find((x) => x.id === 'thunderbird');
    if (c) setDialogFor(c);
  };

  const enabled = connectors.filter((c) => c.state.enabled).length;
  // Re-resolve from the list so the dialog reflects post-save state.
  const dialogConnector = dialogFor
    ? (connectors.find((c) => c.id === dialogFor.id) ?? dialogFor)
    : null;

  if (atCooler) {
    return <Suspense fallback={<p role="status" className="p-6">Opening Watercooler…</p>}><WatercoolerPage /></Suspense>;
  }

  if (tab === 'messages') {
    return (
      <MessagesApp
        conversationId={conversation}
        threadId={thread}
        onOpen={selectConversation}
        onOpenTab={(id) => {
          if (isTab(id)) selectTab(id);
        }}
      />
    );
  }

  if (tab === 'bots') {
    return (
      <BotDesk
        bot={bot}
        onSelectBot={selectBot}
        onOpenTab={(id) => {
          if (isTab(id)) selectTab(id);
        }}
      />
    );
  }

  return (
    <div className="mx-auto flex min-h-full max-w-6xl flex-col gap-6 px-5 py-6">
      <header className="flex flex-wrap items-center justify-between gap-4 border-b border-zinc-800/80 pb-4">
        <div>
          <div className="mono text-[10px] uppercase tracking-[0.28em] text-teal-300/80">
            hermes-aibus · stayple mesh
          </div>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight">
            Connecture
            {enabled > 0 && (
              <span className="ml-2 rounded-full bg-teal-400/15 px-2 py-0.5 text-[11px] font-medium text-teal-200 ring-1 ring-teal-400/30">
                {enabled} connectors enabled
              </span>
            )}
          </h1>
          <p className="mt-0.5 text-xs text-zinc-500">
            FreeBuff · every seat talks. the outbox talks when the bus cannot.
          </p>
        </div>
        <nav className="flex flex-wrap gap-1 rounded-lg border border-zinc-800 bg-black/30 p-1">
          <button
            type="button"
            onClick={() => selectTab('messages')}
            className="rounded-md px-3 py-1.5 text-xs font-medium text-sky-300 transition hover:text-sky-100"
          >
            ‹ Messages
          </button>
          {HOUSE_TABS.map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => selectTab(t)}
              className={`rounded-md px-3 py-1.5 text-xs font-medium capitalize transition ${
                tab === t
                  ? 'bg-teal-400/15 text-teal-100 ring-1 ring-teal-400/30'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              {t === 'missions' ? 'Mission Control' : t}
            </button>
          ))}
        </nav>
      </header>

      {error && (
        <div className="flex items-start justify-between gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
          <span className="break-words">{error}</span>
          <button
            type="button"
            onClick={() => setError(null)}
            className="shrink-0 rounded px-1 text-amber-300 hover:bg-amber-500/20"
            aria-label="Dismiss"
          >
            dismiss
          </button>
        </div>
      )}

      <main className="flex-1">
        {!loaded ? (
          <p className="text-sm text-zinc-500">Loading connectors…</p>
        ) : tab === 'missions' ? (
          <Suspense fallback={<p role="status">Opening Mission Control…</p>}><MissionControl /></Suspense>
        ) : tab === 'stayple' ? (
          <StayplePanel />
        ) : tab === 'status' ? (
          <StatusPanel />
        ) : tab === 'connectors' ? (
          <ConnectorGrid
            connectors={connectors}
            busyId={busyId}
            onToggle={onToggle}
            onConfigure={setDialogFor}
            onEdit={(c) => setAddingOpen(c)}
            onAdd={() => setAddingOpen(null)}
            onTest={onTest}
          />
        ) : tab === 'setup' ? (
          <SetupPanel onOpenConnectors={() => selectTab('connectors')} />
        ) : tab === 'muse' ? (
          <MusePanel />
        ) : tab === 'bus' ? (
          <BusPanel />
        ) : tab === 'inbox' ? (
          <InboxPanel />
        ) : (
          <ThunderbirdPanel onConfigure={() => openThunderbirdSettings()} />
        )}
      </main>

      {dialogConnector && (
        <AuthDialog
          connector={dialogConnector}
          onClose={() => setDialogFor(null)}
          onSave={onSave}
          onImport={dialogConnector.auth.pasteImportPath ? onImport : undefined}
        />
      )}

      {addingOpen !== undefined && (
        <AddConnectorDialog
          existing={addingOpen}
          onClose={() => {
            setAddingOpen(undefined);
            // A removal happens inside the dialog, so re-read rather than guess.
            void load();
          }}
          onSaved={replace}
        />
      )}
    </div>
  );
}
