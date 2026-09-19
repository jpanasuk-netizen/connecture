import { useEffect, useState } from 'react';
import type { ConnectorView } from '../types';

interface Props {
  connector: ConnectorView;
  onClose: () => void;
  onSave: (id: string, credentials: Record<string, string>) => Promise<void>;
  /** When provided, offers a one-click import from the paste drop-folder. */
  onImport?: (id: string) => Promise<void>;
}

export function AuthDialog({ connector, onClose, onSave, onImport }: Props) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Reset the form whenever a different connector is opened.
  useEffect(() => {
    setValues({});
    setError(null);
  }, [connector.id]);

  const isOauth = connector.auth.kind === 'oauth';
  const configured = connector.auth.fields.filter((f) => connector.state.credentials[f.key]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
      onClick={onClose}
      role="presentation"
    >
      <div
        className="max-h-[85vh] w-full max-w-lg overflow-y-auto rounded-xl border border-zinc-800 bg-zinc-900 p-5 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={`Configure ${connector.name}`}
      >
        <header className="mb-4 flex items-start justify-between gap-4">
          <div>
            <h3 className="text-base font-semibold">{connector.name}</h3>
            <p className="mt-0.5 text-xs uppercase tracking-wider text-zinc-500">
              {isOauth ? 'OAuth app credentials' : `${connector.auth.kind} setup`}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded px-2 py-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
            aria-label="Close"
          >
            ✕
          </button>
        </header>

        {connector.auth.note && (
          <p className="mb-4 rounded-lg border border-amber-500/25 bg-amber-500/10 p-3 text-xs leading-relaxed text-amber-200">
            {connector.auth.note}
          </p>
        )}

        {onImport && (
          <button
            type="button"
            disabled={importing}
            onClick={async () => {
              setImporting(true);
              setError(null);
              try {
                await onImport(connector.id);
              } catch (err) {
                setError(err instanceof Error ? err.message : String(err));
              } finally {
                setImporting(false);
              }
            }}
            className="mb-4 w-full rounded-md border border-zinc-700 px-3 py-2 text-xs text-zinc-200 hover:bg-zinc-800 disabled:opacity-50"
          >
            {importing ? 'Importing…' : 'Import from paste file'}
          </button>
        )}

        {isOauth && connector.auth.scopes && connector.auth.scopes.length > 0 && (
          <div className="mb-4">
            <h4 className="mb-1.5 text-xs font-medium uppercase tracking-wider text-zinc-500">
              Scopes requested
            </h4>
            <div className="flex flex-wrap gap-1">
              {connector.auth.scopes.map((scope) => (
                <code key={scope} className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-300">
                  {scope}
                </code>
              ))}
            </div>
          </div>
        )}

        {connector.auth.fields.length === 0 ? (
          <p className="text-sm text-zinc-400">
            No credentials needed — this connector uses authenticated state that already exists on
            this machine.
          </p>
        ) : (
          <form
            className="space-y-3"
            onSubmit={async (e) => {
              e.preventDefault();
              setSaving(true);
              setError(null);
              try {
                await onSave(connector.id, values);
                onClose();
              } catch (err) {
                setError(err instanceof Error ? err.message : String(err));
              } finally {
                setSaving(false);
              }
            }}
          >
            {connector.auth.fields.map((field) => {
              const alreadySet = Boolean(connector.state.credentials[field.key]);
              return (
                <div key={field.key}>
                  <label className="mb-1 block text-xs font-medium text-zinc-300" htmlFor={field.key}>
                    {field.label}
                    {field.required && <span className="ml-1 text-amber-400">*</span>}
                    {alreadySet && (
                      <span className="ml-2 text-[10px] font-normal text-emerald-400">
                        saved
                      </span>
                    )}
                  </label>
                  <input
                    id={field.key}
                    type={field.kind === 'password' ? 'password' : 'text'}
                    autoComplete="off"
                    placeholder={alreadySet ? '•••••••• (leave blank to keep)' : field.placeholder}
                    value={values[field.key] ?? ''}
                    onChange={(e) => setValues((v) => ({ ...v, [field.key]: e.target.value }))}
                    className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 font-mono text-sm outline-none focus:border-violet-500"
                  />
                  {field.help && <p className="mt-1 text-[11px] text-zinc-500">{field.help}</p>}
                </div>
              );
            })}

            {error && (
              <p className="rounded border border-red-500/30 bg-red-500/10 p-2 text-xs text-red-300">
                {error}
              </p>
            )}

            <div className="flex items-center justify-between gap-3 pt-2">
              {connector.auth.docsUrl ? (
                <a
                  href={connector.auth.docsUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="text-xs text-violet-400 hover:underline"
                >
                  Open developer portal ↗
                </a>
              ) : (
                <span />
              )}
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded-md border border-zinc-700 px-3 py-1.5 text-xs text-zinc-300 hover:bg-zinc-800"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-md bg-violet-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-violet-500 disabled:opacity-50"
                >
                  {saving ? 'Saving…' : 'Save'}
                </button>
              </div>
            </div>
          </form>
        )}

        {configured.length > 0 && (
          <p className="mt-4 border-t border-zinc-800 pt-3 text-[11px] text-zinc-500">
            Stored values: {configured.map((f) => f.key).join(', ')}
          </p>
        )}
      </div>
    </div>
  );
}
