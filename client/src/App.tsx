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

// Open directly into Ask Connecture. Explicit Messages and Bot links still open their own desks.
// `bots` is the classic desk it grew out of, and the other tabs are the house.
const TABS = ['messages', 'bots', 'missions', 'stayple', 'watercooler', 'status', 'connectors', 'setup', 'muse', 'bus', 'inbox', 'thunderbird'] as const;
type Tab = (typeof TABS)[number];

import { HomeLink, Rail } from './components/Navigation';

function isTab(value: string): value is Tab {
  return (TABS as readonly string[]).includes(value);
}

/**
 * The route lives in the URL hash. `#messages/<id>` opens a conversation,
 * `#messages/<id>/thread/<message>` a reply thread, and
 * `#bots/hermes-bot` is that seat on the classic desk. An empty hash opens Ask Connecture.
 */
export function routeFromHash(hash: string): { tab: Tab; bot: string | null; conversation: string | null; thread?: string } {
  const raw = hash.replace(/^#/, '').trim();
  if (!raw) return { tab: 'missions', bot: null, conversation: null };
  if (raw === 'messages' || raw.startsWith('messages/')) {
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
      if (next.tab === "missions") { setDialogFor(null); setAddingOpen(undefined); }
      if (next.tab !== 'messages' && next.tab !== 'bots') window.scrollTo(0,0);
      setTab(next.tab);
      setBot(next.bot);
      setConversation(next.conversation);
      setThread(next.thread);
    };
    const home = (event: KeyboardEvent) => {
      if (event.altKey && event.shiftKey && event.code === 'KeyM') {
        event.preventDefault();
        if (document.fullscreenElement) void document.exitFullscreen();
        document.querySelectorAll('dialog[open]').forEach(d => (d as HTMLDialogElement).close());
        location.hash = 'missions';
        window.scrollTo(0,0);
      }
    };
    window.addEventListener('keydown', home);
    window.addEventListener('hashchange', onHashChange);
    return () => {
      window.removeEventListener('hashchange', onHashChange);
      window.removeEventListener('keydown', home);
    };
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

  if (atCooler || tab === 'messages' || tab === 'bots') {
    return <div className="mc-satellite">
      <div className="mc-return"><HomeLink/><span>Connecture / {tab}</span></div>
      {atCooler ? <Suspense fallback={<p role="status" className="p-6">Opening Watercooler…</p>}><WatercoolerPage /></Suspense>
        : tab === 'messages' ? <MessagesApp conversationId={conversation} threadId={thread} onOpen={selectConversation}
          onOpenTab={id=>{if(isTab(id)) selectTab(id)}}/>
        : <BotDesk bot={bot} onSelectBot={selectBot} onOpenTab={id=>{if(isTab(id)) selectTab(id)}}/>}
    </div>;
  }

  return (
    <div className="cq-desktop mx-auto flex min-h-full flex-col gap-6 px-5 py-6">
      <Rail tab={tab} enabled={enabled}/>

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
