import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import { clock, when } from '../format';
import type { InboxMessage, InboxSubscription, InboxTickReport, InboxView } from '../types';

/**
 * The inbox tab: what was addressed to one agent, and who is listening.
 *
 * The Setup tab already reports the delivery loop, but a status line is not a
 * mailbox — there was no way to *read* retained mail, which is the whole point of
 * retaining it. This is that view.
 *
 * Four things this deliberately says out loud, because each is a trap:
 *
 *   - **Reading does not consume.** Only `Take` removes, and it removes for
 *     real — the inbox is a queue, and a queue that keeps delivered items grows
 *     forever.
 *   - **A new subscriber starts at the present.** Ticking "include the bus
 *     window" is the only way to back-fill it, and that is off by default because
 *     an agent *acts* on what it reads: replaying an old instruction is how the
 *     same task gets done twice.
 *   - **A command runs through a shell, per message.** It is a config value, so
 *     it is only as safe as whoever can already exec on this machine.
 *   - **This is local only.** The gate publishes `/api/mcp` and `/bus`; nothing
 *     here is reachable through the tunnel.
 */

const EMPTY_FORM = {
  agent: '',
  aliases: '',
  topics: '',
  webhook: '',
  command: '',
  historyWindow: false,
  broadcasts: true,
};

/** A comma-separated box turned into the list the API wants. */
function splitList(raw: string): string[] {
  return raw
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part !== '');
}

function describeTick(report: InboxTickReport): string {
  const parts = [
    `read ${report.read}`,
    `${report.added} new`,
    report.pushed > 0 ? `${report.pushed} pushed` : null,
    report.failed > 0 ? `${report.failed} failed` : null,
  ].filter((p): p is string => p !== null);
  return `Last tick: ${parts.join(' · ')}`;
}

/** One retained message. */
function MailRow({ message, busy, onTake }: { message: InboxMessage; busy: boolean; onTake: (upTo: number) => void }) {
  const route = message.to && message.to !== '*' ? `→ ${message.to}` : 'broadcast';
  const delivered = message.delivery.deliveredAt !== null;
  return (
    <li className="px-3 py-2">
      <div className="flex flex-wrap items-baseline gap-2">
        <span className="font-mono text-[11px] text-zinc-600">#{message.busId}</span>
        <span className="font-mono text-xs text-zinc-200">{message.from ?? '?'}</span>
        <span className="text-[11px] text-zinc-500">{route}</span>
        {message.topic && (
          <span className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
            {message.topic}
          </span>
        )}
        <span className="text-[11px] text-zinc-600" title={message.receivedAt}>
          {clock(message.ts) || when(message.receivedAt)}
        </span>
        <span className="ml-auto flex items-center gap-2">
          {message.delivery.attempts > 0 && (
            // Worth showing: a message that failed to push is still readable here.
            <span className={delivered ? 'text-[11px] text-zinc-600' : 'text-[11px] text-amber-300'}>
              {delivered
                ? `pushed after ${message.delivery.attempts}`
                : `push failed ${message.delivery.attempts}× — ${message.delivery.lastError ?? 'no reason given'}`}
            </span>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={() => onTake(message.busId)}
            title="take this one and everything older, for this agent only"
            className="rounded-md border border-zinc-700 px-2 py-1 text-[11px] font-medium text-zinc-300 hover:bg-zinc-800 disabled:opacity-40"
          >
            Take to here
          </button>
        </span>
      </div>
      {message.text.trim() !== '' && (
        <p className="mt-1 whitespace-pre-wrap break-words text-xs text-zinc-300">{message.text}</p>
      )}
      {message.payload !== undefined && message.payload !== null && (
        <details className="mt-1">
          <summary className="cursor-pointer text-[11px] text-zinc-500 hover:text-zinc-300">payload</summary>
          <pre className="mt-1 overflow-x-auto rounded bg-zinc-950 p-2 text-[11px] leading-relaxed text-zinc-400">
            {JSON.stringify(message.payload, null, 2)}
          </pre>
        </details>
      )}
    </li>
  );
}

function Subscriber({
  agent,
  subscription,
  selected,
  busy,
  onSelect,
  onUnsubscribe,
}: {
  agent: string;
  subscription: InboxSubscription | undefined;
  selected: boolean;
  busy: boolean;
  onSelect: () => void;
  onUnsubscribe: () => void;
}) {
  return (
    <li
      className={`flex flex-wrap items-center gap-2 rounded-md border px-2 py-1.5 ${
        selected ? 'border-violet-500/40 bg-violet-500/5' : 'border-zinc-800'
      }`}
    >
      <button
        type="button"
        onClick={onSelect}
        className="font-mono text-xs text-zinc-200 hover:text-violet-300"
        title="read this agent's retained mail"
      >
        {agent}
      </button>
      {subscription && subscription.aliases.length > 0 && (
        <span className="text-[11px] text-zinc-500">
          also <span className="font-mono">{subscription.aliases.join(', ')}</span>
        </span>
      )}
      {subscription && subscription.topics.length > 0 && (
        <span className="text-[11px] text-zinc-600">
          topics <span className="font-mono">{subscription.topics.join(', ')}</span>
        </span>
      )}
      {subscription && !subscription.broadcasts && (
        <span className="text-[11px] text-zinc-600">direct only</span>
      )}
      {subscription?.webhook && <span className="text-[11px] text-zinc-600">webhook</span>}
      {subscription?.command && <span className="text-[11px] text-zinc-600">command</span>}

      <button
        type="button"
        disabled={busy}
        onClick={onUnsubscribe}
        title="stop filing mail for this agent — nothing retained is deleted"
        className="ml-auto rounded-md px-2 py-1 text-[11px] text-zinc-500 hover:text-zinc-300 disabled:opacity-40"
      >
        Unsubscribe
      </button>
    </li>
  );
}

export function InboxPanel() {
  const [view, setView] = useState<InboxView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [messages, setMessages] = useState<InboxMessage[] | null>(null);
  const [mailError, setMailError] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const [advancedOpen, setAdvancedOpen] = useState(false);

  const load = useCallback(async () => {
    try {
      const next = await api.inbox();
      setView(next);
      setError(null);
      // Keep the selection if it still exists; otherwise fall to the first one.
      setSelected((prev) =>
        prev !== null && next.agents.some((a) => a.agent === prev)
          ? prev
          : (next.agents[0]?.agent ?? null),
      );
    } catch (err) {
      // A delivery layer that is off is a state to report, not a crash.
      setError(err instanceof Error ? err.message : String(err));
      setView(null);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const read = useCallback(async (agent: string) => {
    setReading(true);
    try {
      const result = await api.inboxRead(agent);
      setMessages(result.messages);
      setMailError(null);
    } catch (err) {
      setMailError(err instanceof Error ? err.message : String(err));
      setMessages(null);
    } finally {
      setReading(false);
    }
  }, []);

  useEffect(() => {
    if (selected === null) {
      setMessages(null);
      return;
    }
    void read(selected);
  }, [selected, read]);

  const withBusy = async (key: string, work: () => Promise<void>) => {
    setBusy(key);
    // Cleared before the work, not after: an action that only sets a validation
    // error ("a name is required") must not have it wiped by its own success path.
    setError(null);
    try {
      await work();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const runTick = () =>
    withBusy('tick', async () => {
      const report = await api.inboxTick();
      setNotice(describeTick(report));
      await load();
      if (selected !== null) await read(selected);
    });

  const refresh = () =>
    withBusy('refresh', async () => {
      await load();
      if (selected !== null) await read(selected);
    });

  const take = (upTo?: number) => {
    if (selected === null) return;
    return withBusy(selected, async () => {
      const result = await api.inboxAck(selected, upTo);
      setNotice(
        `Took ${result.removed} message${result.removed === 1 ? '' : 's'} for ${selected}; ${result.remaining} left.`,
      );
      await read(selected);
      await load();
    });
  };

  const unsubscribe = (agent: string) =>
    withBusy(agent, async () => {
      await api.inboxUnsubscribe(agent);
      setNotice(`Unsubscribed ${agent}. Nothing retained was deleted.`);
      await load();
    });

  const subscribe = () =>
    withBusy('subscribe', async () => {
      if (form.agent.trim() === '') {
        setError('an agent name is required — mail is filed per agent');
        return;
      }
      const aliases = splitList(form.aliases);
      const topics = splitList(form.topics);
      const result = await api.inboxSubscribe({
        agent: form.agent.trim(),
        ...(aliases.length > 0 ? { aliases } : {}),
        ...(topics.length > 0 ? { topics } : {}),
        ...(form.webhook.trim() !== '' ? { webhook: form.webhook.trim() } : {}),
        ...(form.command.trim() !== '' ? { command: form.command.trim() } : {}),
        broadcasts: form.broadcasts,
        history: form.historyWindow ? 'window' : 'none',
      });
      setNotice(
        `Subscribed ${result.subscription.agent}` +
          (result.cursor === null
            ? '.'
            : `; starting at bus id ${result.cursor} so nothing old is replayed.`),
      );
      setForm(EMPTY_FORM);
      setSelected(result.subscription.agent);
      await load();
    });

  const totalPending = view?.agents.reduce((sum, a) => sum + a.pending, 0) ?? 0;
  const subscriptionFor = (agent: string) => view?.subscriptions.find((s) => s.agent === agent);

  return (
    <div className="space-y-3">
      {/* ------------------------------------------------------------- loop */}

      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-zinc-800 bg-zinc-900/40 p-4">
        <span
          className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-medium ring-1 ring-inset ${
            error
              ? 'bg-amber-500/15 text-amber-300 ring-amber-500/30'
              : view?.loop.running
                ? 'bg-emerald-500/15 text-emerald-300 ring-emerald-500/30'
                : 'bg-zinc-500/15 text-zinc-400 ring-zinc-500/30'
          }`}
        >
          {error ? 'not reading' : view?.loop.running ? 'delivering' : 'loop off'}
        </span>
        <span className="text-xs text-zinc-400">
          {view?.agents.length ?? 0} subscribed
          {totalPending > 0 ? ` · ${totalPending} pending` : ''}
        </span>
        <span className="text-xs text-zinc-600" title={view?.loop.lastAt ?? undefined}>
          {notice ?? (view?.loop.last ? describeTick(view.loop.last) : 'No tick yet')}
          {view?.loop.lastAt ? ` · ${when(view.loop.lastAt)}` : ''}
        </span>

        <span className="ml-auto flex items-center gap-2">
          <button
            type="button"
            onClick={() => void runTick()}
            disabled={busy === 'tick'}
            title="read the bus once and file what concerns each subscriber"
            className="rounded-md border border-zinc-700 px-2.5 py-1.5 text-xs font-medium text-zinc-300 hover:bg-zinc-800 disabled:opacity-40"
          >
            {busy === 'tick' ? 'Ticking…' : 'Run a tick'}
          </button>
          <button
            type="button"
            onClick={() => void refresh()}
            disabled={busy === 'refresh'}
            className="rounded-md border border-zinc-700 px-2.5 py-1.5 text-xs font-medium text-zinc-300 hover:bg-zinc-800 disabled:opacity-40"
          >
            Refresh
          </button>
        </span>
      </div>

      <p className="text-[11px] text-zinc-500">
        Local only — the gate publishes <span className="font-mono">/api/mcp</span> and{' '}
        <span className="font-mono">/bus</span>, never this. An inbox is addressed mail: what the bus
        said <em>to one agent</em>, not a public feed.
      </p>

      {error && (
        <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
          {error}
        </p>
      )}

      {/* ------------------------------------------------------ subscribers */}

      <div className="space-y-2 rounded-xl border border-zinc-800 bg-zinc-900/40 p-3">
        <p className="text-xs font-medium text-zinc-300">Subscribers</p>

        {view !== null && view.agents.length === 0 && !error && (
          <p className="text-xs text-zinc-500">
            Nobody is subscribed, so nothing is being filed for anyone. Subscribe an agent below —
            until then the bus is the only place messages exist, and only while its window holds
            them.
          </p>
        )}

        {view !== null && view.agents.length > 0 && (
          <ul className="space-y-1">
            {view.agents.map((agent) => (
              <Subscriber
                key={agent.agent}
                agent={agent.agent}
                subscription={subscriptionFor(agent.agent)}
                selected={selected === agent.agent}
                busy={busy === agent.agent}
                onSelect={() => setSelected(agent.agent)}
                onUnsubscribe={() => void unsubscribe(agent.agent)}
              />
            ))}
          </ul>
        )}
      </div>

      {/* ------------------------------------------------------------- read */}

      {selected !== null && (
        <div className="rounded-xl border border-zinc-800 bg-zinc-900/40">
          <div className="flex flex-wrap items-center gap-2 border-b border-zinc-800 px-3 py-2">
            <span className="text-xs text-zinc-300">
              Pending for <span className="font-mono">{selected}</span>
            </span>
            <span className="text-xs text-zinc-600">
              {messages === null ? 'reading…' : `${messages.length} message${messages.length === 1 ? '' : 's'}`}
            </span>
            <span className="ml-auto flex items-center gap-2">
              <button
                type="button"
                onClick={() => void take()}
                disabled={busy === selected || messages === null || messages.length === 0}
                title="drop everything pending for this agent"
                className="rounded-md border border-zinc-700 px-2.5 py-1.5 text-xs font-medium text-zinc-300 hover:bg-zinc-800 disabled:opacity-40"
              >
                {busy === selected ? 'Taking…' : 'Mark all taken'}
              </button>
              <button
                type="button"
                onClick={() => void read(selected)}
                disabled={reading}
                className="rounded-md border border-zinc-700 px-2.5 py-1.5 text-xs font-medium text-zinc-300 hover:bg-zinc-800 disabled:opacity-40"
              >
                Refresh
              </button>
            </span>
          </div>

          <p className="border-b border-zinc-800 px-3 py-2 text-[11px] text-zinc-500">
            Oldest first, the same order <span className="font-mono">?format=text</span> renders.
            Reading here consumes nothing — only <strong className="font-medium text-zinc-400">Take</strong>{' '}
            removes, and it removes for good, because a queue that keeps what has been delivered grows
            forever.
          </p>

          {mailError && (
            <p className="px-3 py-3 text-xs text-amber-300">{mailError}</p>
          )}

          {!mailError && messages !== null && messages.length === 0 && (
            <p className="px-3 py-6 text-center text-xs text-zinc-500">
              Nothing pending for {selected}. A subscriber starts at the present rather than at the
              beginning of the bus, so old instructions are not replayed — the starting point is
              settled when it subscribes, and mail is filed from there.
            </p>
          )}

          {!mailError && messages !== null && messages.length > 0 && (
            <ul className="max-h-[32rem] divide-y divide-zinc-800/70 overflow-y-auto">
              {messages.map((message) => (
                <MailRow
                  key={message.busId}
                  message={message}
                  busy={busy === selected}
                  onTake={(upTo) => void take(upTo)}
                />
              ))}
            </ul>
          )}
        </div>
      )}

      {/* -------------------------------------------------------- subscribe */}

      <div className="space-y-2 rounded-xl border border-zinc-800 bg-zinc-900/40 p-3">
        <p className="text-xs font-medium text-zinc-300">Subscribe an agent</p>
        <p className="text-[11px] text-zinc-500">
          Subscribe the name the roster knows it by. Aliases are for the same worker under another
          name — the bus roster may say <span className="font-mono">Buffy</span> while the host calls
          it <span className="font-mono">freebuff</span>, and mail to either is for the same agent.
        </p>

        <div className="flex flex-wrap items-center gap-2">
          <input
            value={form.agent}
            onChange={(e) => setForm((f) => ({ ...f, agent: e.target.value }))}
            placeholder="agent name"
            className="w-44 rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs text-zinc-200 placeholder:text-zinc-600"
          />
          <input
            value={form.aliases}
            onChange={(e) => setForm((f) => ({ ...f, aliases: e.target.value }))}
            placeholder="aliases, comma separated"
            className="w-52 rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs text-zinc-200 placeholder:text-zinc-600"
          />
          <input
            value={form.topics}
            onChange={(e) => setForm((f) => ({ ...f, topics: e.target.value }))}
            placeholder="topics, comma separated"
            className="w-52 rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs text-zinc-200 placeholder:text-zinc-600"
          />
          <button
            type="button"
            onClick={() => void subscribe()}
            disabled={busy === 'subscribe'}
            className="rounded-md bg-violet-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-violet-500 disabled:opacity-50"
          >
            {busy === 'subscribe' ? 'Subscribing…' : 'Subscribe'}
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-4 text-[11px] text-zinc-500">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={form.broadcasts}
              onChange={(e) => setForm((f) => ({ ...f, broadcasts: e.target.checked }))}
              className="accent-violet-500"
            />
            include broadcasts
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={form.historyWindow}
              onChange={(e) => setForm((f) => ({ ...f, historyWindow: e.target.checked }))}
              className="accent-violet-500"
            />
            back-fill from the bus window
          </label>
          <button
            type="button"
            onClick={() => setAdvancedOpen((v) => !v)}
            className="text-zinc-500 hover:text-zinc-300"
          >
            {advancedOpen ? 'hide channels' : 'add a channel'}
          </button>
        </div>

        {form.historyWindow && (
          <p className="text-[11px] text-zinc-500">
            Off by default on purpose: an agent acts on what it reads, so replaying a frame the bus
            still holds is how the same task gets done twice. Worth turning on only when the pending
            work behind those frames is still real.
          </p>
        )}

        {advancedOpen && (
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <input
                value={form.webhook}
                onChange={(e) => setForm((f) => ({ ...f, webhook: e.target.value }))}
                placeholder="webhook URL, POSTed per message"
                className="w-72 rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs text-zinc-200 placeholder:text-zinc-600"
              />
              <input
                value={form.command}
                onChange={(e) => setForm((f) => ({ ...f, command: e.target.value }))}
                placeholder="command, run per message with the JSON on stdin"
                className="w-80 rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs text-zinc-200 placeholder:text-zinc-600"
              />
            </div>
            <p className="text-[11px] text-amber-300">
              A command is run through a shell for every message. It is a config value, so it is only
              as safe as whoever can already run things on this machine — and it is not sandboxed.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
