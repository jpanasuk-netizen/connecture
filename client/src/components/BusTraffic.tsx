import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import { clock } from '../format';
import type { BusMessage } from '../types';
import { MessageRow, actorOf } from './BusMessageRow';

/**
 * Live bus traffic.
 *
 * The bus has no push, so this is the documented poll-with-a-cursor loop rather
 * than anything clever: ask for frames newer than the highest id already seen,
 * append what comes back, and keep a bounded buffer so a tab left open for a day
 * does not grow without limit.
 *
 * Three decisions worth knowing:
 *
 *   - **The poll is unfiltered; the filter is applied here.** The cursor has to
 *     advance past *every* frame, not just the ones a filter matches — filtering
 *     server-side would leave the cursor sitting on an unmatched frame and the
 *     view would quietly stop updating. Filtering locally also makes typing in a
 *     filter instant.
 *   - **Newest first.** A monitor answers "what just happened", and putting the
 *     newest at the top means no scroll management while traffic arrives.
 *   - **`Pause` stops the polling, not the display.** Reading a busy bus should
 *     not be a race against the next tick.
 */

const POLL_MS = 3000;
/** The most the bus will hand back in one read. */
const WINDOW = 50;
/** Retained client-side, oldest dropped. Bounds a tab left open for hours. */
const MAX_KEPT = 500;

export function BusTraffic() {
  const [messages, setMessages] = useState<BusMessage[]>([]);
  const [bus, setBus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [paused, setPaused] = useState(false);
  const [lastPollAt, setLastPollAt] = useState<number | null>(null);
  const [from, setFrom] = useState('');
  const [topic, setTopic] = useState('');
  const [loaded, setLoaded] = useState(false);

  /** Highest id seen. A ref so a scheduled poll can never read a stale one. */
  const cursor = useRef<number | null>(null);
  /** A slow read must not overlap the next tick and double-append frames. */
  const inFlight = useRef(false);

  const poll = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    try {
      const window = await api.busMessages({
        limit: WINDOW,
        ...(cursor.current !== null ? { since: cursor.current } : {}),
      });
      setBus(window.bus);
      setError(null);
      setLastPollAt(Date.now());

      const batch = window.messages;
      let highest = cursor.current;
      for (const message of batch) {
        if (typeof message.id === 'number' && (highest === null || message.id > highest)) {
          highest = message.id;
        }
      }
      cursor.current = highest;

      if (batch.length > 0) {
        setMessages((prev) => {
          // Dedupe by id as a belt-and-braces measure: the cursor is exclusive,
          // so a repeat would mean a frame the bus numbered oddly.
          const seen = new Set(
            prev.map((m) => m.id).filter((id): id is number => typeof id === 'number'),
          );
          const additions = batch.filter((m) => m.id === undefined || !seen.has(m.id));
          if (additions.length === 0) return prev;
          const merged = [...prev, ...additions];
          return merged.length > MAX_KEPT ? merged.slice(merged.length - MAX_KEPT) : merged;
        });
      }
    } catch (err) {
      // Bus down or unconfigured is a state to show, not a crash; the server's
      // message already names the fix.
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      inFlight.current = false;
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    void poll();
  }, [poll]);

  useEffect(() => {
    if (paused) return;
    const timer = setInterval(() => void poll(), POLL_MS);
    return () => clearInterval(timer);
  }, [paused, poll]);

  /** Re-read the current window from scratch, cursor and all. */
  const reload = () => {
    cursor.current = null;
    setMessages([]);
    void poll();
  };

  const visible = useMemo(() => {
    const fromNeedle = from.trim().toLowerCase();
    const topicNeedle = topic.trim();
    return messages.filter((message) => {
      // Exact topic, case-insensitive actor — the same rules the server's own
      // filters use, so the two never disagree about what a filter means.
      if (topicNeedle !== '' && String(message.topic ?? '') !== topicNeedle) return false;
      if (fromNeedle !== '' && (actorOf(message) ?? '').toLowerCase() !== fromNeedle) return false;
      return true;
    });
  }, [messages, from, topic]);

  const newestFirst = useMemo(() => [...visible].reverse(), [visible]);
  const filtering = from.trim() !== '' || topic.trim() !== '';

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-zinc-800 bg-zinc-900/40 p-4">
        <span
          className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-medium ring-1 ring-inset ${
            error
              ? 'bg-amber-500/15 text-amber-300 ring-amber-500/30'
              : 'bg-emerald-500/15 text-emerald-300 ring-emerald-500/30'
          }`}
        >
          {error ? 'not reading' : paused ? 'paused' : 'watching'}
        </span>
        <span className="text-xs text-zinc-400">{bus ?? 'bus'}</span>
        <span className="text-xs text-zinc-600">
          {messages.length} frame{messages.length === 1 ? '' : 's'} buffered
          {lastPollAt !== null && !paused ? ` · last read ${clock(lastPollAt)}` : ''}
        </span>

        <span className="ml-auto flex items-center gap-2">
          <button
            type="button"
            onClick={() => setPaused((v) => !v)}
            className="rounded-md border border-zinc-700 px-2.5 py-1.5 text-xs font-medium text-zinc-300 hover:bg-zinc-800"
          >
            {paused ? 'Resume' : 'Pause'}
          </button>
          <button
            type="button"
            onClick={reload}
            className="rounded-md border border-zinc-700 px-2.5 py-1.5 text-xs font-medium text-zinc-300 hover:bg-zinc-800"
          >
            Reload
          </button>
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-2 text-xs text-zinc-500">
          from
          <input
            value={from}
            onChange={(e) => setFrom(e.target.value)}
            placeholder="any agent"
            className="w-36 rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs text-zinc-200 placeholder:text-zinc-600"
          />
        </label>
        <label className="flex items-center gap-2 text-xs text-zinc-500">
          topic
          <input
            value={topic}
            onChange={(e) => setTopic(e.target.value)}
            placeholder="any topic"
            className="w-36 rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs text-zinc-200 placeholder:text-zinc-600"
          />
        </label>
        {filtering && (
          <>
            <span className="text-xs text-zinc-500">
              {visible.length} of {messages.length} shown
            </span>
            <button
              type="button"
              onClick={() => {
                setFrom('');
                setTopic('');
              }}
              className="rounded-md px-2 py-1 text-xs text-zinc-500 hover:text-zinc-300"
            >
              Clear
            </button>
          </>
        )}
      </div>

      {error && (
        <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
          {error}
        </p>
      )}

      <div className="rounded-xl border border-zinc-800 bg-zinc-900/40">
        <div className="border-b border-zinc-800 px-3 py-2 text-[11px] text-zinc-500">
          Newest first. The bus keeps a rolling window of about {WINDOW} frames and has no
          push, so this polls every {POLL_MS / 1000}s and keeps the last {MAX_KEPT}.
        </div>

        {!loaded ? (
          <p className="px-3 py-6 text-center text-xs text-zinc-500">Reading the bus…</p>
        ) : newestFirst.length === 0 ? (
          <p className="px-3 py-6 text-center text-xs text-zinc-500">
            {messages.length === 0
              ? 'Nothing on the bus yet. Agents post only while they are running, so quiet is normal.'
              : 'No frames match this filter.'}
          </p>
        ) : (
          <ul className="max-h-[32rem] divide-y divide-zinc-800/70 overflow-y-auto">
            {newestFirst.map((message, index) => (
              <MessageRow key={message.id ?? `unlisted-${index}`} message={message} />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
