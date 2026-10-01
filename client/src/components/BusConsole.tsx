import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import { defaultWeek, looksLikeCollect } from '../collect';
import type { CollectResult, MeshView } from '../types';
import { BusHistory } from './BusHistory';
import { BusRoster } from './BusRoster';
import { BusTraffic } from './BusTraffic';
import { CopyButton } from './CopyButton';

/**
 * The bus tab: seats, a week collect, compose, live frames, archive.
 *
 * Saying "go collect all this information from the bots" in compose, or
 * pressing Collect week, harvests the archive and Stayple first, then asks
 * once on `collect/week`. It does not DM every seat.
 */

const week0 = defaultWeek();

export function BusConsole() {
  const [mesh, setMesh] = useState<MeshView | null>(null);
  const [meshError, setMeshError] = useState<string | null>(null);
  const [from, setFrom] = useState('desk');
  const [to, setTo] = useState('*');
  const [topic, setTopic] = useState('');
  const [text, setText] = useState('');
  const [since, setSince] = useState(week0.since);
  const [until, setUntil] = useState(week0.until);
  const [ask, setAsk] = useState(true);
  const [collect, setCollect] = useState<CollectResult | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadMesh = useCallback(async () => {
    try {
      setMesh(await api.mesh());
      setMeshError(null);
    } catch (err) {
      setMeshError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void loadMesh();
    const id = window.setInterval(() => void loadMesh(), 8000);
    return () => window.clearInterval(id);
  }, [loadMesh]);

  useEffect(() => {
    void api
      .meshLastCollect()
      .then(setCollect)
      .catch(() => undefined);
  }, []);

  const runCollect = async (payload?: { from?: string; since?: string; until?: string; ask?: boolean }) => {
    setBusy('collect');
    setError(null);
    setNotice(null);
    try {
      const result = await api.meshCollect({
        from: (payload?.from ?? from.trim()) || 'desk',
        since: payload?.since ?? since,
        until: payload?.until ?? until,
        ask: payload?.ask ?? ask,
      });
      setCollect(result);
      setNotice(
        result.asked
          ? `Harvested ${result.week.since}–${result.week.until}. Asked once on collect/week. Silent: ${result.silent.length}.`
          : `Harvested ${result.week.since}–${result.week.until} from the archive and Stayple. Did not ask the wire.`,
      );
      await loadMesh();
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setBusy(null);
    }
  };

  const send = async () => {
    const body = text.trim();
    if (body === '') return;
    const dest = to.trim() || '*';
    setBusy('send');
    setError(null);
    setNotice(null);
    try {
      if (looksLikeCollect(body) && (dest === '*' || dest.toLowerCase() === 'broadcast')) {
        const ok = await runCollect({ from: from.trim() || 'desk', since, until, ask });
        if (ok) setText('');
        return;
      }
      if (dest !== '*' && dest.toLowerCase() !== 'broadcast') {
        const result = await api.meshDm({
          from: from.trim() || 'desk',
          to: dest,
          text: body,
          topic: topic.trim() || undefined,
        });
        setNotice(result.queued ? `Queued to ${dest}` : `Delivered to ${dest} as #${result.id ?? '—'}`);
      } else {
        const result = await api.busSend({
          from: from.trim() || 'desk',
          to: dest,
          text: body,
          topic: topic.trim() || undefined,
        });
        if (result.collect) {
          setCollect(result.collect);
          setNotice(`Harvested ${result.collect.week.since}–${result.collect.week.until}.`);
        } else {
          setNotice(result.queued ? 'Queued on the outbox' : `On the wire as #${result.id ?? '—'}`);
        }
      }
      setText('');
      await loadMesh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const bootstrap = async () => {
    setBusy('boot');
    try {
      const view = await api.meshBootstrap();
      setMesh(view);
      setNotice(
        view.subscribed.length === 0
          ? `Seats already listening (${view.already.length}).`
          : `Subscribed ${view.subscribed.join(', ')}.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const link = mesh?.link.state ?? 'unknown';
  const collectHint = looksLikeCollect(text) && (to.trim() === '' || to.trim() === '*' || to.trim().toLowerCase() === 'broadcast');

  return (
    <div className="space-y-4">
      <section className="wire-panel p-4">
        <div className="flex flex-wrap items-center gap-3">
          <span className={`pulse-dot ${link === 'up' ? '' : link === 'down' ? 'down' : 'warn'}`} />
          <h2 className="text-sm font-semibold tracking-wide text-zinc-100">Mesh</h2>
          <span className="mono text-[11px] uppercase tracking-[0.16em] text-zinc-500">{link}</span>
          <span className="mono text-[11px] text-zinc-500">
            {mesh ? `${mesh.seats.length} seats · ${mesh.inbox.subscriptions} listening` : '…'}
          </span>
          {mesh?.link.outbox.queued ? (
            <span className="tag queued mono">{mesh.link.outbox.queued} queued</span>
          ) : null}
          <div className="ml-auto flex gap-2">
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void bootstrap()}
              className="rounded-md border border-teal-500/40 px-2.5 py-1 text-[11px] font-medium text-teal-200 hover:bg-teal-500/10 disabled:opacity-40"
            >
              Bootstrap seats
            </button>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void api.meshReplay().then(loadMesh)}
              className="rounded-md border border-zinc-700 px-2.5 py-1 text-[11px] text-zinc-300 hover:bg-zinc-800 disabled:opacity-40"
            >
              Replay outbox
            </button>
          </div>
        </div>
        {meshError && <p className="mt-2 text-xs text-rose-300">{meshError}</p>}
        {mesh && (
          <ul className="mt-3 flex flex-wrap gap-1.5">
            {mesh.seats.map((seat) => (
              <li key={seat.agent}>
                <button
                  type="button"
                  onClick={() => setTo(seat.agent)}
                  className="tag mono"
                  title={`${seat.role || 'seat'}${seat.subscribed ? '' : ' — not subscribed'}`}
                >
                  {seat.agent}
                  {seat.pending > 0 ? ` · ${seat.pending}` : ''}
                  {seat.subscribed ? '' : ' ○'}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="wire-panel glow-teal p-4">
        <div className="flex flex-wrap items-baseline gap-3">
          <h2 className="text-sm font-semibold tracking-wide text-teal-100">Week collect</h2>
          <p className="text-[11px] text-zinc-500">
            Harvest first, then one ask on the wire. Not a roll call.
          </p>
        </div>
        <div className="mt-3 flex flex-wrap items-end gap-2">
          <label className="text-[11px] text-zinc-500">
            Since
            <input
              type="date"
              value={since}
              onChange={(e) => setSince(e.target.value)}
              className="mt-1 block rounded-md border border-zinc-700 bg-black/40 px-2 py-1 font-mono text-xs text-zinc-100"
            />
          </label>
          <label className="text-[11px] text-zinc-500">
            Until
            <input
              type="date"
              value={until}
              onChange={(e) => setUntil(e.target.value)}
              className="mt-1 block rounded-md border border-zinc-700 bg-black/40 px-2 py-1 font-mono text-xs text-zinc-100"
            />
          </label>
          <label className="flex items-center gap-2 pb-1 text-[11px] text-zinc-400">
            <input type="checkbox" checked={ask} onChange={(e) => setAsk(e.target.checked)} />
            Ask once after harvest
          </label>
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => void runCollect()}
            className="rounded-md bg-teal-400/90 px-3 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-teal-300 disabled:opacity-40"
          >
            {busy === 'collect' ? 'Collecting…' : 'Collect week'}
          </button>
        </div>
        {collect && (
          <div className="mt-4 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="mono text-[11px] text-zinc-400">
                {collect.week.since} – {collect.week.until}
              </span>
              <span className="tag mono">{collect.asked ? 'asked once' : 'harvest only'}</span>
              {collect.silent.length > 0 && (
                <span className="tag queued mono">silent {collect.silent.length}</span>
              )}
              <span className="ml-auto">
                <CopyButton text={collect.markdown} label="Copy week card" />
              </span>
            </div>
            <ul className="flex flex-wrap gap-1.5">
              {collect.seats.map((seat) => (
                <li
                  key={seat.agent}
                  className={`tag mono ${
                    seat.status === 'replied' ? 'from' : seat.status === 'wrote' ? 'topic' : 'queued'
                  }`}
                  title={seat.lines.slice(0, 3).join(' · ') || 'silent this window'}
                >
                  {seat.agent} {seat.status}
                </li>
              ))}
            </ul>
            <pre className="max-h-80 overflow-auto rounded-md bg-black/50 p-3 font-mono text-[11px] leading-relaxed text-zinc-200">
              {collect.markdown}
            </pre>
          </div>
        )}
      </section>

      <section className="wire-panel p-4">
        <h2 className="text-sm font-semibold tracking-wide text-zinc-100">Compose</h2>
        <p className="mt-1 text-[11px] text-zinc-500">
          Address a seat to DM. Leave <span className="mono">*</span> to broadcast. A collect phrase
          harvests the week instead of posting chatter.
        </p>
        <div className="mt-3 grid gap-2 sm:grid-cols-3">
          <label className="text-[11px] text-zinc-500">
            From
            <input
              value={from}
              onChange={(e) => setFrom(e.target.value)}
              className="mt-1 w-full rounded-md border border-zinc-700 bg-black/40 px-2 py-1 font-mono text-xs text-zinc-100"
            />
          </label>
          <label className="text-[11px] text-zinc-500">
            To
            <input
              value={to}
              onChange={(e) => setTo(e.target.value)}
              placeholder="* or a seat"
              className="mt-1 w-full rounded-md border border-zinc-700 bg-black/40 px-2 py-1 font-mono text-xs text-zinc-100"
            />
          </label>
          <label className="text-[11px] text-zinc-500">
            Topic
            <input
              value={topic}
              onChange={(e) => setTopic(e.target.value)}
              className="mt-1 w-full rounded-md border border-zinc-700 bg-black/40 px-2 py-1 font-mono text-xs text-zinc-100"
            />
          </label>
        </div>
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={4}
          placeholder='go collect all this information from the bots'
          className="mt-2 w-full rounded-md border border-zinc-700 bg-black/40 px-3 py-2 text-sm text-zinc-100"
        />
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busy !== null || text.trim() === ''}
            onClick={() => void send()}
            className="rounded-md bg-amber-400/90 px-3 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-amber-300 disabled:opacity-40"
          >
            {busy === 'send' ? 'Sending…' : collectHint ? 'Collect week' : 'Send'}
          </button>
          {collectHint && <span className="text-[11px] text-teal-300">This will harvest the week, not spam the seats.</span>}
        </div>
        {notice && <p className="mt-2 text-xs text-teal-200">{notice}</p>}
        {error && <p className="mt-2 text-xs text-rose-300">{error}</p>}
      </section>

      <BusTraffic />
      <BusHistory />
      <BusRoster />
    </div>
  );
}
