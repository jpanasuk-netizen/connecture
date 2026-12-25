import { useState } from 'react';
import type { View } from './MissionControl';
import type { HQ } from '../../../server/src/services/hq-data';
const btn = 'rounded-lg bg-teal-400/10 px-3 py-2 text-teal-200 disabled:opacity-40';
type Run = (action: string, params: object) => Promise<void>;
export function Spending({ h, run, name }: { h: HQ; run: Run; name: (id: string) => string }) {
  const m = h.meter;
  if (!m) return null;
  const ledger = h.ledger ?? [],
    limit = h.dailyRemote ?? 25;
  const active = ledger.filter((r) => r.status === 'running');
  return (
    <section className="my-4 rounded-xl border border-zinc-800 bg-black/30 p-4">
      <div className="grid gap-4 md:grid-cols-3">
        <div>
          <p className="text-xs uppercase tracking-widest text-teal-300">Local · unlimited</p>
          <b className="text-lg">{m.localTokens.toLocaleString()} reported tokens</b>
          <p>{m.localCalls} calls today</p>
        </div>
        <div>
          <p className="text-xs uppercase tracking-widest text-amber-200">Cloud + bus · Chicago day</p>
          <b className="text-lg">
            {m.calls} / {h.monitorOnly ? 'unlimited' : limit} calls
          </b>
          <div hidden={h.monitorOnly} className="my-1 h-1.5 overflow-hidden rounded bg-zinc-800">
            <div
              className={m.calls >= limit * 0.8 ? 'h-full bg-amber-400' : 'h-full bg-teal-400'}
              style={{ width: Math.min(100, limit ? (m.calls * 100) / limit : 100) + '%' }}
            />
          </div>
          <p>
            {m.tokens.toLocaleString()} reported tokens · ${m.cost.toFixed(4)} reported
          </p>
        </div>
        <div>
          <p className="text-xs uppercase tracking-widest text-zinc-400">Mission Control</p>
          <b>{active.length} in progress</b>
          <p>
            {m.missing} awaiting or missing token counts · {m.unpriced} remote calls without price
          </p>
        </div>
      </div>
      <div className="my-3 rounded-lg bg-zinc-900 p-3">
        <b>{h.monitorOnly ? 'Monitor only · unlimited usage' : 'Saved limits active'}</b>
        <p>Monitor only suspends daily, agent, estimated cost, project and Watercooler limits. Remote calls can incur charges. Approvals and offline mode still apply.</p>
        <button type="button" className={btn} onClick={()=>{
          if(h.monitorOnly || window.confirm('Suspend all Connecture usage limits on this server, including paid API and Watercooler allowances?'))
            run('monitorOnly',{enabled:!h.monitorOnly});
        }}>{h.monitorOnly?'Restore saved limits':'Enable monitor only'}</button>
      </div>
      {active.map((r) => (
        <p key={r.agent} className="mt-2 text-teal-200">
          {name(r.agent)} · {r.task} · {Math.max(0, Math.floor((Date.now() - r.at) / 1000))}s
        </p>
      ))}
      <details className="mt-3">
        <summary className="cursor-pointer">Call history and daily limit</summary>
        <form
          className="my-3 flex flex-wrap items-center gap-3"
          onSubmit={(ev) => {
            ev.preventDefault();
            run('dailyRemote', { limit: Number(new FormData(ev.currentTarget).get('limit')) });
          }}
        >
          <label>
            Daily remote attempts{' '}
            <input
              key={limit}
              type="number"
              className="w-24 rounded bg-zinc-800 p-2"
              name="limit"
              defaultValue={limit}
              min={0}
              max={10000}
              required
            />
          </label>
          <button className={btn}>{h.monitorOnly?'Restore limits and save':'Save limit'}</button>
          <button type="button" className={btn} onClick={() => run('dailyRemote', { limit: 0 })}>
            {h.monitorOnly?'Restore limits and use local calls only':'Local calls only'}
          </button>
        </form>
        <p className="text-xs text-zinc-400">
          Includes tests and failed attempts since this update. A call can use many tokens. Provider billing,
          direct chats, Watercooler and other apps are separate.
        </p>
        {ledger.map((r, i) => (
          <div key={i} className="my-2 border-t border-zinc-800 pt-2">
            <b>
              {name(r.agent)} · {r.status}
            </b>{' '}
            · {new Date(r.at).toLocaleString()} ·{' '}
            {r.tokens === undefined ? 'Tokens unreported' : r.tokens + ' tokens'} ·{' '}
            {r.cost === undefined ? 'Price unreported' : '$' + r.cost.toFixed(4)}
            <p>{r.task}</p>
          </div>
        ))}
      </details>
    </section>
  );
}
export function DecisionRoom({ view, run, paused }: { view: View; run: Run; paused: boolean }) {
  const [chosen, pick] = useState('');
  const cases = view.missions
    .filter((m) => ['review', 'approved', 'rejected'].includes(m.state))
    .sort((a, b) => Number(b.state === 'review') - Number(a.state === 'review'));
  const m = cases.find((c) => c.id === chosen) ?? cases[0];
  if (!m)
    return <p>When a team delivers its final answer, compare the replies and record your decision here.</p>;
  const d = m.dossier;
  function save() {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([JSON.stringify(m, null, 2)], { type: 'application/json' }));
    link.download = 'decision-' + m.id + '.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }
  return (
    <div className="space-y-4">
      <select
        aria-label="Decision"
        className="w-full rounded-lg bg-zinc-900 p-3"
        value={m.id}
        onChange={(ev) => pick(ev.target.value)}
      >
        {cases.map((c) => (
          <option key={c.id} value={c.id}>
            {c.state} · {c.goal}
          </option>
        ))}
      </select>
      <h3 className="text-lg font-semibold text-white">{m.goal}</h3>
      <div className="grid gap-3 lg:grid-cols-2">
        {m.outputs.map((text, i) => (
          <details
            key={m.agents[i]}
            open={i === m.outputs.length - 1}
            className="rounded-xl border border-zinc-800 p-4"
          >
            <summary className="cursor-pointer text-teal-200">
              {i + 1} · {view.agents.find((a) => a.id === m.agents[i])?.name ?? m.agents[i]}
            </summary>
            <p className="whitespace-pre-wrap pt-2">{text}</p>
          </details>
        ))}
      </div>
      {m.state === 'review' && (
        <>
          <button
            className={btn}
            disabled={paused || !view.local.some((x) => x.startsWith('Loyal '))}
            onClick={() => run('auditDecision', { id: m.id })}
          >
            {d ? 'Refresh' : 'Run'} evidence check · one local Loyal call
          </button>
          <p>
            Compares excerpts from replies, Oracle, this project’s indexed documents and similar saved
            research. No fresh web search.
          </p>
        </>
      )}
      {d && (
        <div className="space-y-3 rounded-xl border border-teal-500/30 p-4">
          <b>Loyal’s assessment · {new Date(d.at).toLocaleString()}</b>
          <p className="whitespace-pre-wrap">{d.answer}</p>
          <p className="text-amber-200">
            {d.sources.length
              ? 'Check each citation against the saved passage.'
              : 'No matching evidence found. Treat claims as unverified.'}
          </p>
          {d.sources.map((s, i) => (
            <details key={i}>
              <summary>
                [{i + 1}] {s.title}
              </summary>
              <p>{s.excerpt}</p>
              {s.url && <p>{s.url}</p>}
            </details>
          ))}
        </div>
      )}
      {m.state === 'review' ? (
        <form
          key={m.id}
          onSubmit={(ev) => {
            ev.preventDefault();
            const choice = (ev.nativeEvent as SubmitEvent).submitter?.getAttribute('value');
            if (choice && confirm('Record ' + choice + ' for this mission?'))
              run('verdict', {
                choice,
                reason: new FormData(ev.currentTarget).get('reason'),
                id: m.id,
                auditAt: d?.at ?? 0,
              });
          }}
        >
          <textarea
            className="w-full rounded-lg bg-zinc-900 p-3"
            name="reason"
            maxLength={800}
            placeholder="What evidence supports your decision?"
            required
          />
          <p>Records a local decision only. No publication, spending or vault changes.</p>
          <button className={btn} value="approve">
            Approve
          </button>{' '}
          <button className={btn} value="reject">
            Reject
          </button>
        </form>
      ) : (
        <p>
          {m.state} · {m.reason || 'No decision note recorded'}
        </p>
      )}
      <button className={btn} onClick={save}>
        Save private case file · JSON
      </button>
    </div>
  );
}
