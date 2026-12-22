import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import { when } from '../format';
import type { BusActivity, BusRoster as BusRosterView, BusRosterEntry } from '../types';

/**
 * The bus roster, with a liveness read and the retire lever.
 *
 * The bus cannot unregister — `DELETE` answers `501` — so a name that ever
 * registered is permanent, including one someone tried and abandoned. This is
 * the control that stops connecture republishing such a name, and because it is
 * reversible the button is safe to press: the bus keeps the record either way,
 * so nothing is actually destroyed.
 *
 * Liveness comes from the timestamps the bus stamps on every frame, so a name
 * that is present but long gone reads as `stale` instead of looking like a
 * colleague who is simply quiet.
 */

const ACTIVITY_STYLE: Record<BusActivity, string> = {
  live: 'bg-emerald-500/15 text-emerald-300 ring-emerald-500/30',
  idle: 'bg-amber-500/15 text-amber-300 ring-amber-500/30',
  unseen: 'bg-zinc-500/10 text-zinc-400 ring-zinc-500/20',
  stale: 'bg-zinc-500/15 text-zinc-400 ring-zinc-500/30',
};

const ACTIVITY_HINT: Record<BusActivity, string> = {
  live: 'seen in the last 10 minutes',
  idle: 'seen, but quiet for over 10 minutes',
  unseen: 'known seat — no registration or bus traffic observed yet',
  stale: 'no traffic for over 6 hours — the name is registered, the agent is not around',
};

function Activity({ value }: { value: BusActivity }) {
  return (
    <span
      title={ACTIVITY_HINT[value]}
      className={`inline-flex shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium ring-1 ring-inset ${ACTIVITY_STYLE[value]}`}
    >
      {value}
    </span>
  );
}

/** Role and model, when the bus recorded them. */
function RoleModel({ entry }: { entry: BusRosterEntry }) {
  const bits = [entry.role, entry.model].filter((v): v is string => typeof v === 'string' && v !== '');
  if (bits.length === 0) return null;
  return <span className="text-xs text-zinc-500">{bits.join(' · ')}</span>;
}

export function BusRoster() {
  const [view, setView] = useState<BusRosterView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  /** The name being retired, so a reason can be given before it is acted on. */
  const [retiring, setRetiring] = useState<string | null>(null);
  const [note, setNote] = useState('');

  const load = useCallback(async () => {
    try {
      setView(await api.busRoster());
      setError(null);
    } catch (err) {
      // The bus being unreachable or unconfigured is a state to report, not a
      // crash: the server's message already names the fix.
      setError(err instanceof Error ? err.message : String(err));
      setView(null);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const retire = async (name: string) => {
    setBusy(name);
    try {
      await api.retireBusAgent(name, note.trim() === '' ? undefined : note.trim());
      setRetiring(null);
      setNote('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const restore = async (name: string) => {
    setBusy(name);
    try {
      await api.unretireBusAgent(name);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-2 rounded-lg border border-zinc-800 bg-zinc-950/60 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium text-zinc-300">Roster</span>
          {view && (
            <span className="text-xs text-zinc-500">
              {view.agents.length} visible
              {view.agents.some(entry => entry.registered !== undefined) ? ` · ${view.agents.filter(entry => entry.registered).length} registered` : ''}
              {view.retired.length > 0 ? ` · ${view.retired.length} held back` : ''}
              {view.events > view.agents.filter(entry => entry.registered !== false).length + view.retired.length
                ? ` · ${view.events} registration records`
                : ''}
            </span>
          )}
        </p>
        <button
          type="button"
          onClick={() => void load()}
          className="rounded-md border border-zinc-700 px-2.5 py-1 text-xs font-medium text-zinc-300 hover:bg-zinc-800"
        >
          Refresh
        </button>
      </div>

      {error && <p className="text-xs text-amber-300">{error}</p>}

      {view && view.agents.length === 0 && !error && (
        <p className="text-xs text-zinc-500">Nobody is registered on the bus.</p>
      )}

      {view && view.agents.length > 0 && (
        <ul className="divide-y divide-zinc-800/70">
          {view.agents.map((entry) => (
            <li key={entry.agent} className="flex flex-wrap items-center gap-2 py-1.5">
              <Activity value={entry.activity} />
              <span className="font-medium text-xs text-zinc-200">{entry.label ?? entry.agent}</span>
              {entry.label && entry.label !== entry.agent && <span className="font-mono text-xs text-zinc-400">@{entry.agent}</span>}
              <RoleModel entry={entry} />
              <span className="text-[11px] text-zinc-600" title={entry.lastSeenAt ?? undefined}>
                {when(entry.lastSeenAt)}
              </span>

              <span className="ml-auto flex items-center gap-2">
                {retiring === entry.agent ? (
                  <>
                    <input
                      value={note}
                      onChange={(e) => setNote(e.target.value)}
                      placeholder="reason (optional)"
                      className="w-40 rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs text-zinc-200 placeholder:text-zinc-600"
                    />
                    <button
                      type="button"
                      disabled={busy === entry.agent}
                      onClick={() => void retire(entry.agent)}
                      className="rounded-md bg-zinc-800 px-2.5 py-1 text-xs font-medium text-zinc-200 hover:bg-zinc-700 disabled:opacity-50"
                    >
                      {busy === entry.agent ? 'Retiring…' : 'Confirm'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setRetiring(null);
                        setNote('');
                      }}
                      className="rounded-md px-2 py-1 text-xs text-zinc-500 hover:text-zinc-300"
                    >
                      Cancel
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setRetiring(entry.agent);
                      setNote('');
                    }}
                    // Retiring is only worth offering for a name that is not
                    // around. A live one is working, and hiding it would just
                    // make it look broken.
                    disabled={entry.activity === 'live'}
                    title={
                      entry.activity === 'live'
                        ? 'still active — nothing to clean up'
                        : 'stop republishing this name'
                    }
                    className="rounded-md border border-zinc-700 px-2.5 py-1 text-xs font-medium text-zinc-300 hover:bg-zinc-800 disabled:opacity-40"
                  >
                    Retire
                  </button>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}

      {view && view.retired.length > 0 && (
        <div className="space-y-1 rounded-md border border-zinc-800/70 bg-zinc-900/40 p-2">
          <p className="text-[11px] text-zinc-500">
            Held back from the roster. Registration records cannot be removed from the bus;
            this only changes what Connecture publishes.
          </p>
          <ul className="divide-y divide-zinc-800/70">
            {view.retired.map((entry) => (
              <li key={entry.name} className="flex flex-wrap items-center gap-2 py-1">
                <span className="font-mono text-xs text-zinc-400 line-through">{entry.name}</span>
                {entry.note && <span className="text-[11px] text-zinc-500">{entry.note}</span>}
                {entry.retiredAt === null && (
                  <span className="text-[11px] text-zinc-600">via CONNECTURE_ROSTER_HIDE</span>
                )}
                <button
                  type="button"
                  disabled={busy === entry.name || entry.retiredAt === null}
                  title={
                    entry.retiredAt === null
                      ? 'set by the CONNECTURE_ROSTER_HIDE environment variable, so remove it there'
                      : 'restore this name to the published roster'
                  }
                  onClick={() => void restore(entry.name)}
                  className="ml-auto rounded-md border border-zinc-700 px-2.5 py-1 text-xs font-medium text-zinc-300 hover:bg-zinc-800 disabled:opacity-40"
                >
                  {busy === entry.name ? 'Restoring…' : 'Restore'}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
