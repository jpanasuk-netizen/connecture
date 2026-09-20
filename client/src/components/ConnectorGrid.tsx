import type { ConnectorCategory, ConnectorView } from '../types';

const CATEGORY_LABEL: Record<ConnectorCategory, string> = {
  agent: 'Agents',
  knowledge: 'Knowledge',
  inference: 'Inference',
  platform: 'Platforms',
};

const CATEGORY_ORDER: ConnectorCategory[] = ['agent', 'knowledge', 'inference', 'platform'];

const STATUS_STYLE: Record<ConnectorView['status'], string> = {
  ready: 'bg-emerald-500/15 text-emerald-300 ring-emerald-500/30',
  'needs-auth': 'bg-amber-500/15 text-amber-300 ring-amber-500/30',
  'not-installed': 'bg-zinc-500/15 text-zinc-400 ring-zinc-500/30',
};

const STATUS_LABEL: Record<ConnectorView['status'], string> = {
  ready: 'ready',
  'needs-auth': 'needs auth',
  'not-installed': 'not installed',
};

interface Props {
  connectors: ConnectorView[];
  busyId: string | null;
  onToggle: (id: string, enabled: boolean) => void;
  onConfigure: (connector: ConnectorView) => void;
  /** Edit the definition of something the user added, rather than its secrets. */
  onEdit: (connector: ConnectorView) => void;
  onAdd: () => void;
  onTest: (id: string) => void;
}

export function ConnectorGrid({
  connectors,
  busyId,
  onToggle,
  onConfigure,
  onEdit,
  onAdd,
  onTest,
}: Props) {
  const grouped = CATEGORY_ORDER.map((category) => ({
    category,
    items: connectors.filter((c) => c.category === category),
  })).filter((g) => g.items.length > 0);

  const selected = connectors.filter((c) => c.state.enabled).length;

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-baseline gap-3">
          <h2 className="text-lg font-semibold tracking-tight">Connections</h2>
          <span className="text-sm text-zinc-400">
            {selected} of {connectors.length} selected
          </span>
        </div>
        <button
          type="button"
          onClick={onAdd}
          className="rounded-md bg-violet-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-violet-500"
        >
          Add a connection
        </button>
      </div>

      {grouped.map(({ category, items }) => (
        <section key={category} className="space-y-3">
          <h3 className="text-xs font-medium uppercase tracking-widest text-zinc-500">
            {CATEGORY_LABEL[category]}
          </h3>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {items.map((c) => {
              const busy = busyId === c.id;
              return (
                <article
                  key={c.id}
                  className={`flex flex-col gap-3 rounded-xl border p-4 transition ${
                    c.state.enabled
                      ? 'border-violet-500/50 bg-violet-500/5'
                      : 'border-zinc-800 bg-zinc-900/40 hover:border-zinc-700'
                  }`}
                >
                  <header className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <h4 className="truncate font-medium">{c.name}</h4>
                        {c.kind !== 'builtin' ? (
                          <span className="rounded bg-cyan-500/20 px-1.5 py-0.5 text-[10px] font-medium text-cyan-300">
                            {c.kind === 'api' ? 'your API' : 'your MCP'}
                          </span>
                        ) : c.implemented ? (
                          <span className="rounded bg-violet-500/20 px-1.5 py-0.5 text-[10px] font-medium text-violet-300">
                            live
                          </span>
                        ) : (
                          <span className="rounded bg-zinc-700/40 px-1.5 py-0.5 text-[10px] text-zinc-400">
                            auth only
                          </span>
                        )}
                      </div>
                      <span
                        className={`mt-1 inline-flex rounded-full px-2 py-0.5 text-[10px] font-medium ring-1 ring-inset ${STATUS_STYLE[c.status]}`}
                      >
                        {STATUS_LABEL[c.status]}
                      </span>
                    </div>
                    <label className="flex cursor-pointer select-none items-center gap-2">
                      <input
                        type="checkbox"
                        className="h-4 w-4 accent-violet-500"
                        checked={c.state.enabled}
                        onChange={(e) => onToggle(c.id, e.target.checked)}
                      />
                      <span className="sr-only">enable {c.name}</span>
                    </label>
                  </header>

                  <p className="text-sm leading-relaxed text-zinc-400">{c.description}</p>

                  {c.detected && (
                    <p className="truncate font-mono text-[11px] text-zinc-500" title={c.detected}>
                      {c.detected}
                    </p>
                  )}

                  {c.inventory && (
                    <p className="text-[11px] text-zinc-500">
                      {c.inventory.tools
                        ? `${c.inventory.tools.length} tool${c.inventory.tools.length === 1 ? '' : 's'}`
                        : c.inventory.operations
                          ? `${c.inventory.operations.length} request${c.inventory.operations.length === 1 ? '' : 's'}`
                          : null}
                      {c.inventory.specTitle ? ` · ${c.inventory.specTitle}` : ''}
                    </p>
                  )}

                  {c.capabilities.length > 0 && c.capabilities[0] !== 'unknown' && (
                    <div className="flex flex-wrap gap-1">
                      {c.capabilities.slice(0, 4).map((cap) => (
                        <span
                          key={cap}
                          className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-400"
                        >
                          {cap}
                        </span>
                      ))}
                    </div>
                  )}

                  <footer className="mt-auto flex items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => (c.kind === 'builtin' ? onConfigure(c) : onEdit(c))}
                      className="rounded-md bg-zinc-800 px-2.5 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-700"
                    >
                      {c.kind !== 'builtin'
                        ? 'Edit'
                        : c.auth.kind === 'oauth'
                          ? 'Sign in'
                          : c.auth.kind === 'apiKey' || c.auth.kind === 'localPath'
                            ? 'Configure'
                            : 'Details'}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => onTest(c.id)}
                      className="rounded-md border border-zinc-700 px-2.5 py-1.5 text-xs font-medium text-zinc-300 hover:bg-zinc-800 disabled:opacity-50"
                    >
                      {busy ? 'Testing…' : 'Test'}
                    </button>
                    {c.state.lastMessage && (
                      <span
                        className={`ml-auto truncate text-[10px] ${
                          c.state.lastStatus === 'ok' ? 'text-emerald-400' : 'text-amber-400'
                        }`}
                        title={c.state.lastMessage}
                      >
                        {c.state.lastStatus === 'ok' ? 'ok' : 'check'}
                      </span>
                    )}
                  </footer>
                </article>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}
