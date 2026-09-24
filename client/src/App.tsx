import { useCallback, useEffect, useState } from 'react';
import { api } from './api';
import type { ConnectorView } from './types';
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

// Status first, and the landing tab: "is anything wrong" is the question a
// person actually arrives with, and every other tab assumes the answer is no.
const TABS = ['stayple', 'status', 'connectors', 'setup', 'muse', 'bus', 'inbox', 'thunderbird'] as const;
type Tab = (typeof TABS)[number];

function isTab(value: string): value is Tab {
  return (TABS as readonly string[]).includes(value);
}

/** Tab lives in the URL hash, so a refresh keeps you put and tabs are shareable. */
function tabFromHash(): Tab {
  const raw = window.location.hash.replace(/^#/, '');
  return isTab(raw) ? raw : 'status';
}

export function App() {
  const [tab, setTab] = useState<Tab>(tabFromHash);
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

  useEffect(() => {
    void load();
  }, [load]);

  // Keep the hash and the active tab in step, in both directions.
  useEffect(() => {
    const onHashChange = () => setTab(tabFromHash());
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  const selectTab = (next: Tab) => {
    setTab(next);
    if (tabFromHash() !== next) window.location.hash = next;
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

  return (
    <div className="mx-auto flex min-h-full max-w-6xl flex-col gap-6 px-5 py-6">
      <header className="flex flex-wrap items-center justify-between gap-4 border-b border-zinc-800 pb-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">
            Connecture
            {enabled > 0 && (
              <span className="ml-2 rounded-full bg-violet-500/20 px-2 py-0.5 text-[11px] font-medium text-violet-300">
                {enabled} connected
              </span>
            )}
          </h1>
          <p className="mt-0.5 text-xs text-zinc-500">
            FreeBuff Â· chat with Muse, and connect the tools you already use
          </p>
        </div>
        <nav className="flex gap-1 rounded-lg border border-zinc-800 p-1">
          {TABS.map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => selectTab(t)}
              className={`rounded-md px-3 py-1.5 text-xs font-medium capitalize transition ${
                tab === t ? 'bg-zinc-800 text-zinc-100' : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              {t}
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
            âœ•
          </button>
        </div>
      )}

      <main className="flex-1">
        {!loaded ? (
          <p className="text-sm text-zinc-500">Loading connectorsâ€¦</p>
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
