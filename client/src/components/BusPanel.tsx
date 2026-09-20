import { useState } from 'react';
import { BusTraffic } from './BusTraffic';
import { BusHistory } from './BusHistory';

/**
 * The bus tab: what is happening now, or what happened earlier.
 *
 * Two views rather than one because they answer different questions and read
 * different sources — the live window straight off the bus, the history off the
 * archive on disk — and the second one has to be asked for rather than polled.
 * Both render frames through the same `MessageRow`, so a frame never looks like
 * two different things depending on which view you are in.
 */

const MODES = ['live', 'history'] as const;
type Mode = (typeof MODES)[number];
function isMode(value: string | null): value is Mode {
  return value !== null && (MODES as readonly string[]).includes(value);
}

/**
 * The starting mode, from `?mode=`.
 *
 * Read once, not bound: the tab lives in the hash and the tab's own routing
 * already owns that, so making this two-way would put two things in charge of
 * the same URL. It exists so "open the history" is a link someone can keep.
 */
function initialMode(): Mode {
  const requested = new URLSearchParams(window.location.search).get('mode');
  return isMode(requested) ? requested : 'live';
}

export function BusPanel() {
  const [mode, setMode] = useState<Mode>(initialMode);

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-1 rounded-lg border border-zinc-800 p-1">
        {MODES.map((m) => (
          <button
            key={m}
            type="button"
            onClick={() => setMode(m)}
            className={`rounded-md px-3 py-1.5 text-xs font-medium capitalize transition ${
              mode === m ? 'bg-zinc-800 text-zinc-100' : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            {m}
          </button>
        ))}
        <span className="ml-2 pr-2 text-[11px] text-zinc-600">
          {mode === 'live'
            ? 'polling the bus window'
            : 'reading what the archive kept'}
        </span>
      </div>

      {mode === 'live' ? <BusTraffic /> : <BusHistory />}
    </div>
  );
}
