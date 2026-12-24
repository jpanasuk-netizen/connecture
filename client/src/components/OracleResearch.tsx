import { useState } from 'react';
export type OracleState = {
  local: string[];
  oracle: boolean;
  web: boolean;
  searchProvider: string;
  research: {
    model: string;
    question: string;
    query: string;
    answer: string;
    evidenceOnly?: boolean;
    elapsedMs?: number;
    usage?: {promptTokens?:number; completionTokens?:number; reportedTotal?:number; finishReason?:string};
    at: number;
    sources: { title: string; excerpt: string; url?: string }[];
  }[];
};
const field = 'w-full rounded-lg border border-zinc-700 bg-zinc-950 p-2 text-zinc-100';
export function OracleResearch({
  view,
  pending,
  run,
}: {
  view: OracleState & { agents: {id:string; busy:boolean; success?:number; error?:string}[] };
  pending: boolean;
  run: (id: string, args: object) => Promise<void>;
}) {
  const [model, setModel] = useState(''),
    [question, setQuestion] = useState(''),
    [query, setQuery] = useState('');
  const [brain, setBrain] = useState(true),
    [web, setWeb] = useState(false),
    [working, setWorking] = useState(false);
  const selected = model || view.local[0];
  const agent = view.agents.find(a => a.id === 'local:' + selected);
  const status = agent?.busy ? 'Waiting for a reply' : agent?.error ? 'Last request failed: ' + agent.error
    : agent?.success ? 'Last successful reply: ' + new Date(agent.success).toLocaleString()
    : 'Endpoint detected. No verified chat reply yet.';
  return (
    <section className="wire-panel space-y-4 p-5">
      <header className="flex flex-wrap justify-between gap-2">
        <h3 className="font-semibold text-white">Oracle · Local research</h3>
        <div className="text-xs text-teal-200">
          {view.local.length} local models · Oracle {view.oracle ? 'connected' : 'offline'} · Search{' '}
          {view.searchProvider} · {view.web ? 'available' : 'unavailable'}
        </div>
      </header>
      {agent && <p role="status" className={agent.error ? "text-amber-300" : "text-zinc-400"}>{status}</p>}
      {!view.local.length && (
        <p>
          Start Loyal in OfflineAI-Hub (8095) or a local Ollama chat model (11434). Connecture refreshes
          automatically.
        </p>
      )}
      {!view.oracle && (
        <p>
          Set CONNECTURE_ORACLE_ROOT to your{' '}
          <a
            className="underline"
            href="https://github.com/jpanasuk-netizen/oracle"
            target="_blank"
            rel="noreferrer"
          >
            Oracle checkout
          </a>
          , or clone it alongside Connecture.
        </p>
      )}
      {!view.web && (
        <p className="text-xs text-zinc-400">
          {view.searchProvider === 'SearXNG' ? 'Open the Connecture shortcut to start Ubuntu SearXNG on port 18081.' : 'For optional web search, set OLLAMA_API_KEY on the server and restart.'}
        </p>
      )}
      {view.local.length > 0 && (
        <form
          className="space-y-3"
          onSubmit={async (e) => {
            e.preventDefault();
            setWorking(true);
            try {
              await run('local:' + selected, {
                question,
                oracle: view.oracle && brain,
                query: web ? query : '',
              });
            } finally {
              setWorking(false);
            }
          }}
        >
          <label className="block">
            Local model
            <select className={field} value={selected} onChange={(e) => setModel(e.target.value)}>
              {view.local.map((m) => (
                <option key={m}>{m}</option>
              ))}
            </select>
          </label>
          <textarea
            className={field}
            aria-label="Research question"
            required
            maxLength={1000}
            placeholder="What should the local model investigate?"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
          />
          <div className="flex flex-wrap gap-4">
            <label>
              <input
                type="checkbox"
                checked={brain && view.oracle}
                disabled={!view.oracle}
                onChange={(e) => setBrain(e.target.checked)}
              />{' '}
              Read Oracle Brain
            </label>
            <label>
              <input
                type="checkbox"
                checked={web}
                disabled={!view.web}
                onChange={(e) => setWeb(e.target.checked)}
              />{' '}
              Search the web
            </label>
          </div>
          {web && (
            <label className="block">
              Only this phrase goes to {view.searchProvider} and its search providers. Keep private details out.
              <input
                className={field}
                required
                maxLength={300}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Public search phrase"
              />
            </label>
          )}
          <button
            disabled={
              pending ||
              agent?.busy || !view.local.includes(selected) ||
              !question.trim() ||
              (web && (!query.trim() || !view.web))
            }
            className="rounded-lg bg-teal-300 px-4 py-2 font-medium text-zinc-950 disabled:opacity-40"
          >
            {working ? 'Researching…' : 'Ask local model'}
          </button>
          <p className="text-xs text-zinc-400">
            The last 20 reports stay in the local database. Nothing is posted to the bus. Check the sources
            before relying on the answer.
          </p>
        </form>
      )}
      {view.research.map((r, i) => (
        <details key={r.at} open={i === 0} className="rounded-lg border border-zinc-800 p-3">
          <summary className="cursor-pointer break-words text-teal-200">{r.question}</summary>
          <p className="my-2 text-xs text-zinc-400">
            {r.model} · {new Date(r.at).toLocaleString()} {r.query && ' · Search · ' + r.query}
          </p>
          {r.elapsedMs != null && <p className="mb-2 text-xs text-zinc-400">
            {(r.elapsedMs / 1000).toFixed(2)} s
            {r.usage && <> · Prompt {r.usage.promptTokens ?? '—'} · Completion {r.usage.completionTokens ?? '—'}
              {' · '}Reported total {r.usage.reportedTotal ?? '—'} · Finish {r.usage.finishReason ?? 'unknown'}
              {r.usage.promptTokens != null && r.usage.completionTokens != null && r.usage.reportedTotal != null &&
                r.usage.promptTokens + r.usage.completionTokens !== r.usage.reportedTotal &&
                <strong className="text-amber-300"> · Token counts disagree</strong>}
            </>}
          </p>}
          {r.sources.some(s => !s.url && /\bSTALE\b/i.test(s.excerpt)) &&
            <p className="text-amber-300">A source marks information as stale. Check the verification date before relying on it.</p>}
          {r.evidenceOnly && <strong role="status" className="text-amber-300">Sources only · No model answer</strong>}
          <p className="whitespace-pre-wrap break-words">{r.answer}</p>
          {r.sources.map((s, j) => (
            <details className="mt-2 text-xs" key={j}>
              <summary className="cursor-pointer break-words">
                [{j + 1}] {s.title}
              </summary>
              <p className="my-2 whitespace-pre-wrap break-words">{s.excerpt}</p>
              {s.url && (
                <a
                  className="break-all text-teal-200 underline"
                  href={s.url}
                  target="_blank"
                  rel="noreferrer"
                >
                  {s.url}
                </a>
              )}
            </details>
          ))}
        </details>
      ))}
    </section>
  );
}
