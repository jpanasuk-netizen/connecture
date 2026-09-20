import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../api';
import { when } from '../format';
import type { ArchivedFrame, BusArchiveView } from '../types';
import { MessageRow, actorOf } from './BusMessageRow';

/**
 * Retained bus history.
 *
 * The live view can only ever show the bus's rolling window, so a frame that
 * scrolled past before you opened the tab is invisible there however long you
 * leave it running. This reads the archive instead: captured on the server, on
 * disk, readable long after the bus has forgotten the frame.
 *
 * It is deliberately **not** polled. History changes slowly, a timer would fight
 * whatever you are reading, and re-fetching to render the same frames is work
 * for nothing. `Refresh` and `Older` are the two moves.
 *
 * Paging runs *backwards* on the archive's own `seq`, because browsing starts at
 * the newest end and walks backwards — which is why the archive needed an
 * `until`, not just a `since`.
 */

/** Frames per page. The archive will not return more than 500 in one read. */
const PAGE = 100;

export function BusHistory() {
  const [view, setView] = useState<BusArchiveView | null>(null);
  const [frames, setFrames] = useState<ArchivedFrame[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [reachedStart, setReachedStart] = useState(false);
  const [from, setFrom] = useState('');
  const [topic, setTopic] = useState('');

  /** The newest page: what you see when you open the tab. */
  const load = useCallback(async () => {
    setLoading(true);
    try {
      const page = await api.busArchive({ limit: PAGE });
      setView(page);
      setFrames(page.messages);
      setReachedStart(page.messages.length < PAGE);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setView(null);
      setFrames([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  /** One page further back, appended below what is already shown. */
  const older = async () => {
    if (loading || frames.length === 0) return;
    setLoading(true);
    try {
      const page = await api.busArchive({ until: frames[0].seq - 1, limit: PAGE });
      setView(page);
      setFrames((prev) => {
        // `until` is inclusive and we asked for one below the oldest held, so
        // there should be no overlap — dedupe anyway rather than trust it.
        const seen = new Set(prev.map((f) => f.seq));
        return [...page.messages.filter((f) => !seen.has(f.seq)), ...prev];
      });
      // A short page means the retained history ran out.
      setReachedStart(page.messages.length < PAGE);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  const visible = useMemo(() => {
    const fromNeedle = from.trim().toLowerCase();
    const topicNeedle = topic.trim();
    return frames.filter((frame) => {
      // Same rules as the live view and the server's own filters: topic exact,
      // actor case-insensitive, so none of the three can disagree.
      if (topicNeedle !== '' && String(frame.topic ?? '') !== topicNeedle) return false;
      if (fromNeedle !== '' && (actorOf(frame) ?? '').toLowerCase() !== fromNeedle) return false;
      return true;
    });
  }, [frames, from, topic]);

  const newestFirst = useMemo(() => [...visible].reverse(), [visible]);
  const filtering = from.trim() !== '' || topic.trim() !== '';

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-zinc-800 bg-zinc-900/40 p-4">
        <span className="inline-flex rounded-full bg-violet-500/15 px-2 py-0.5 text-[10px] font-medium text-violet-300 ring-1 ring-inset ring-violet-500/30">
          retained
        </span>
        <span className="text-xs text-zinc-400">
          {view ? `${view.kept} of ${view.capacity} frame${view.capacity === 1 ? '' : 's'} kept` : 'reading'}
        </span>
        {view && view.archive.lastAt !== null && (
          <span className="text-xs text-zinc-600">· last capture {when(view.archive.lastAt)}</span>
        )}
        {view !== null && view.resets > 0 && (
          // Worth surfacing: it explains why two different frames share a bus id.
          <span className="text-xs text-zinc-600">
            · {view.resets} bus restart{view.resets === 1 ? '' : 's'} seen
          </span>
        )}

        <span className="ml-auto flex items-center gap-2">
          <button
            type="button"
            onClick={() => void older()}
            disabled={loading || reachedStart || frames.length === 0}
            className="rounded-md border border-zinc-700 px-2.5 py-1.5 text-xs font-medium text-zinc-300 hover:bg-zinc-800 disabled:opacity-40"
          >
            {loading ? 'Reading…' : reachedStart ? 'Start of history' : 'Older'}
          </button>
          <button
            type="button"
            onClick={() => void load()}
            disabled={loading}
            className="rounded-md border border-zinc-700 px-2.5 py-1.5 text-xs font-medium text-zinc-300 hover:bg-zinc-800 disabled:opacity-40"
          >
            Refresh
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
              {visible.length} of {frames.length} shown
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
        <div className="border-b border-zinc-800 px-3 py-2 text-[11px] leading-relaxed text-zinc-500">
          Newest first, read from <span className="font-mono">{view?.archive.file ?? 'the archive'}</span>.
          Capture is <strong className="font-medium text-zinc-400">best-effort</strong>: a frame only
          ever exists inside the bus&rsquo;s window, so a burst faster than the capture tick is missed
          and nothing can bring it back. This is for reading, never for replaying &mdash; new
          subscribers still start at the present.
          {view !== null && view.skipped > 0 && (
            <>
              {' '}
              {view.skipped} frame{view.skipped === 1 ? '' : 's'} skipped for having no id, since a
              repeat could not be told from a new one.
            </>
          )}
        </div>

        {newestFirst.length === 0 ? (
          <p className="px-3 py-6 text-center text-xs text-zinc-500">
            {frames.length === 0
              ? loading
                ? 'Reading the archive…'
                : 'Nothing captured yet. The server archives the bus window every few seconds.'
              : 'No frames match this filter.'}
          </p>
        ) : (
          <ul className="max-h-[32rem] divide-y divide-zinc-800/70 overflow-y-auto">
            {newestFirst.map((frame) => (
              <MessageRow key={frame.seq} message={frame} />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
