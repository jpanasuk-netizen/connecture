import { useState } from 'react';
import { api } from '../api';
import type { ConnectorView, CustomConnectorDef, SpecPreview } from '../types';

/**
 * Add something that already exists — an API with an OpenAPI document, or an
 * MCP server — so connecture can offer it as tools.
 *
 * Two questions matter here: what is the address, and how does it let you in.
 * Everything about specs, transports and headers is real but secondary, so it
 * lives behind Advanced rather than in the main flow.
 */

type AuthScheme = 'none' | 'apiKey' | 'bearer' | 'basic';

const SCHEME_LABEL: Record<AuthScheme, string> = {
  none: 'It is open, no sign-in needed',
  apiKey: 'An API key',
  bearer: 'An access token',
  basic: 'A username and password',
};

interface Props {
  /** Present when editing; absent when adding. */
  existing?: ConnectorView | null;
  onClose: () => void;
  /** Called with the saved connector so the list can update in place. */
  onSaved: (connector: ConnectorView) => void;
}

export function AddConnectorDialog({ existing, onClose, onSaved }: Props) {
  const def: Partial<CustomConnectorDef> = existing?.custom ?? {};
  const editing = Boolean(existing);

  const [kind, setKind] = useState<'api' | 'mcp'>(def.kind ?? 'api');
  const [name, setName] = useState(existing?.name ?? '');
  const [address, setAddress] = useState(
    def.kind === 'mcp' ? (def.mcp?.url ?? '') : (def.api?.baseUrl ?? ''),
  );
  const [scheme, setScheme] = useState<AuthScheme>(
    def.kind === 'mcp' ? (def.mcp?.authHeader ? 'bearer' : 'none') : (def.api?.auth.scheme ?? 'none'),
  );
  const [secret, setSecret] = useState('');
  const [username, setUsername] = useState('');

  // Advanced: how the API is documented, and the non-address MCP details.
  const [advanced, setAdvanced] = useState(false);
  const [specUrl, setSpecUrl] = useState(def.api?.specUrl ?? '');
  const [pastedSpec, setPastedSpec] = useState('');
  const [command, setCommand] = useState(def.mcp?.command ?? '');
  const [headerName, setHeaderName] = useState(def.api?.auth.name ?? '');
  const [keyIn, setKeyIn] = useState<'header' | 'query'>(def.api?.auth.in ?? 'header');

  const [preview, setPreview] = useState<SpecPreview | null>(null);
  const [busy, setBusy] = useState<'check' | 'save' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const stdio = kind === 'mcp' && command.trim().length > 0;

  /** Credential values, keyed the way the server says it stores them. */
  function credentialsFor(connector: ConnectorView): Record<string, string> {
    const out: Record<string, string> = {};
    for (const field of connector.auth.fields) {
      if (field.kind === 'password' && secret) out[field.key] = secret;
      else if (field.kind === 'text' && username) out[field.key] = username;
    }
    return out;
  }

  function definition() {
    if (kind === 'mcp') {
      return {
        kind: 'mcp' as const,
        mcp: stdio
          ? {
              transport: 'stdio' as const,
              command: command.trim(),
              framing: 'lineDelimitedJson' as const,
            }
          : {
              transport: 'streamableHttp' as const,
              url: address.trim(),
              ...(scheme === 'bearer' ? { authHeader: true } : {}),
            },
      };
    }

    let spec: Record<string, unknown> | undefined;
    if (pastedSpec.trim()) {
      try {
        spec = JSON.parse(pastedSpec) as Record<string, unknown>;
      } catch {
        // Reported by the server with a better message than we could invent.
        spec = undefined;
      }
    }

    return {
      kind: 'api' as const,
      api: {
        baseUrl: address.trim(),
        ...(specUrl.trim() ? { specUrl: specUrl.trim() } : {}),
        ...(spec ? { spec } : {}),
        auth: {
          scheme,
          ...(scheme === 'apiKey'
            ? { in: keyIn, ...(headerName.trim() ? { name: headerName.trim() } : {}) }
            : {}),
        },
      },
    };
  }

  async function onCheck() {
    setBusy('check');
    setError(null);
    setPreview(null);
    try {
      const result = await api.previewSpec({
        ...(address.trim() ? { baseUrl: address.trim() } : {}),
        ...(specUrl.trim() ? { specUrl: specUrl.trim() } : {}),
        ...(pastedSpec.trim() ? { spec: pastedSpec } : {}),
      });
      setPreview(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  async function onSave() {
    setBusy('save');
    setError(null);
    try {
      const payload = { name: name.trim(), ...definition() };
      const { connector } = editing
        ? await api.updateConnector(existing!.id, payload)
        : await api.createConnector(payload);

      const credentials = credentialsFor(connector);
      if (Object.keys(credentials).length > 0) {
        await api.saveCredentials(connector.id, credentials);
      }

      // Probe straight away, so a wrong address is reported here rather than
      // discovered later as a connector that quietly does nothing.
      const { result, connector: probed } = await api.testConnector(connector.id);
      if (!result.ok) {
        setError(result.message);
        onSaved(probed);
        return;
      }
      onSaved(probed);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  const canSave =
    name.trim().length > 0 &&
    (kind === 'mcp' ? address.trim() || command.trim() : address.trim().length > 0) &&
    busy === null;

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/60 p-4 sm:items-center">
      <div className="w-full max-w-lg rounded-xl border border-zinc-800 bg-zinc-950 p-5 shadow-2xl">
        <header className="mb-4 flex items-start justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold">
              {editing ? 'Edit connection' : 'Add a connection'}
            </h2>
            <p className="mt-0.5 text-xs text-zinc-500">
              Point connecture at something you already use and its tools become available.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded px-1.5 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
            aria-label="Close"
          >
            ✕
          </button>
        </header>

        <div className="space-y-4">
          <label className="block">
            <span className="text-xs font-medium text-zinc-400">What should we call it?</span>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Acme CRM"
              className="mt-1 w-full rounded-md border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm outline-none focus:border-violet-500"
            />
          </label>

          <div>
            <span className="text-xs font-medium text-zinc-400">What is it?</span>
            <div className="mt-1 grid grid-cols-2 gap-2">
              {(
                [
                  ['api', 'An API', 'documented by OpenAPI'],
                  ['mcp', 'An MCP server', 'a hosted endpoint'],
                ] as const
              ).map(([value, label, hint]) => (
                <button
                  key={value}
                  type="button"
                  disabled={editing}
                  onClick={() => {
                    setKind(value);
                    setAddress('');
                    setPreview(null);
                    setError(null);
                  }}
                  className={`rounded-lg border px-3 py-2 text-left transition disabled:opacity-60 ${
                    kind === value
                      ? 'border-violet-500/60 bg-violet-500/10'
                      : 'border-zinc-800 hover:border-zinc-700'
                  }`}
                >
                  <span className="block text-sm font-medium">{label}</span>
                  <span className="block text-[11px] text-zinc-500">{hint}</span>
                </button>
              ))}
            </div>
          </div>

          {!stdio && (
            <label className="block">
              <span className="text-xs font-medium text-zinc-400">
                {kind === 'mcp' ? 'Server address' : 'API address'}
              </span>
              <input
                value={address}
                onChange={(e) => {
                  setAddress(e.target.value);
                  setPreview(null);
                }}
                placeholder={
                  kind === 'mcp' ? 'https://mcp.example.com/mcp' : 'https://api.example.com'
                }
                className="mt-1 w-full rounded-md border border-zinc-700 bg-zinc-900 px-3 py-2 font-mono text-xs outline-none focus:border-violet-500"
              />
            </label>
          )}

          <label className="block">
            <span className="text-xs font-medium text-zinc-400">How does it let you in?</span>
            <select
              value={scheme}
              onChange={(e) => setScheme(e.target.value as AuthScheme)}
              className="mt-1 w-full rounded-md border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm outline-none focus:border-violet-500"
            >
              {(Object.keys(SCHEME_LABEL) as AuthScheme[]).map((s) => (
                <option key={s} value={s}>
                  {SCHEME_LABEL[s]}
                </option>
              ))}
            </select>
          </label>

          {scheme === 'basic' && (
            <input
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="Username"
              autoComplete="off"
              className="w-full rounded-md border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm outline-none focus:border-violet-500"
            />
          )}

          {(scheme === 'apiKey' || scheme === 'bearer' || scheme === 'basic') && (
            <label className="block">
              <span className="text-xs font-medium text-zinc-400">
                {scheme === 'apiKey' ? 'API key' : scheme === 'basic' ? 'Password' : 'Access token'}
              </span>
              <input
                value={secret}
                onChange={(e) => setSecret(e.target.value)}
                type="password"
                autoComplete="off"
                placeholder={editing ? 'Leave blank to keep the one on file' : ''}
                className="mt-1 w-full rounded-md border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm outline-none focus:border-violet-500"
              />
              <span className="mt-1 block text-[11px] text-zinc-500">
                Stored on this machine only, and never sent back to this page.
              </span>
            </label>
          )}

          {kind === 'api' && (
            <button
              type="button"
              disabled={busy !== null}
              onClick={onCheck}
              className="rounded-md border border-zinc-700 px-3 py-1.5 text-xs font-medium text-zinc-300 hover:bg-zinc-800 disabled:opacity-50"
            >
              {busy === 'check' ? 'Looking…' : 'See what it offers'}
            </button>
          )}

          {preview && (
            <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-3 text-xs">
              <p className="font-medium text-emerald-300">
                {preview.specTitle} · {preview.operationCount} thing
                {preview.operationCount === 1 ? '' : 's'} you could ask for
              </p>
              <ul className="mt-2 space-y-0.5 font-mono text-[11px] text-zinc-400">
                {preview.operations.slice(0, 8).map((op) => (
                  <li key={op.operationId} className="truncate">
                    <span className={op.destructive ? 'text-amber-400' : 'text-zinc-500'}>
                      {op.method}
                    </span>{' '}
                    {op.path}
                    {op.summary ? <span className="text-zinc-500"> — {op.summary}</span> : null}
                  </li>
                ))}
              </ul>
              {preview.operationCount > 8 && (
                <p className="mt-1 text-[11px] text-zinc-500">
                  and {preview.operationCount - 8} more
                </p>
              )}
            </div>
          )}

          <details
            open={advanced}
            onToggle={(e) => setAdvanced((e.target as HTMLDetailsElement).open)}
            className="rounded-lg border border-zinc-800 px-3 py-2"
          >
            <summary className="cursor-pointer text-xs font-medium text-zinc-400">
              Advanced
            </summary>
            <div className="mt-3 space-y-3">
              {kind === 'api' ? (
                <>
                  <label className="block">
                    <span className="text-[11px] text-zinc-500">
                      OpenAPI document address — leave blank to look in the usual places
                    </span>
                    <input
                      value={specUrl}
                      onChange={(e) => {
                        setSpecUrl(e.target.value);
                        setPreview(null);
                      }}
                      placeholder="https://api.example.com/openapi.json"
                      className="mt-1 w-full rounded-md border border-zinc-700 bg-zinc-900 px-3 py-2 font-mono text-xs outline-none focus:border-violet-500"
                    />
                  </label>
                  <label className="block">
                    <span className="text-[11px] text-zinc-500">
                      No document to fetch? Paste it as JSON
                    </span>
                    <textarea
                      value={pastedSpec}
                      onChange={(e) => setPastedSpec(e.target.value)}
                      rows={3}
                      placeholder='{"openapi":"3.0.0", ...}'
                      className="mt-1 w-full resize-y rounded-md border border-zinc-700 bg-zinc-900 px-3 py-2 font-mono text-[11px] outline-none focus:border-violet-500"
                    />
                  </label>
                </>
              ) : (
                <label className="block">
                  <span className="text-[11px] text-zinc-500">
                    Not a hosted server? Give the command to run instead
                  </span>
                  <input
                    value={command}
                    onChange={(e) => setCommand(e.target.value)}
                    placeholder="npx -y @some/mcp-server"
                    className="mt-1 w-full rounded-md border border-zinc-700 bg-zinc-900 px-3 py-2 font-mono text-xs outline-none focus:border-violet-500"
                  />
                </label>
              )}

              {scheme === 'apiKey' && kind === 'api' && (
                <div className="grid grid-cols-2 gap-2">
                  <label className="block">
                    <span className="text-[11px] text-zinc-500">Header or query name</span>
                    <input
                      value={headerName}
                      onChange={(e) => setHeaderName(e.target.value)}
                      placeholder="X-API-Key"
                      className="mt-1 w-full rounded-md border border-zinc-700 bg-zinc-900 px-3 py-2 font-mono text-xs outline-none focus:border-violet-500"
                    />
                  </label>
                  <label className="block">
                    <span className="text-[11px] text-zinc-500">Send it as</span>
                    <select
                      value={keyIn}
                      onChange={(e) => setKeyIn(e.target.value as 'header' | 'query')}
                      className="mt-1 w-full rounded-md border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs outline-none focus:border-violet-500"
                    >
                      <option value="header">A header</option>
                      <option value="query">A query parameter</option>
                    </select>
                  </label>
                </div>
              )}
            </div>
          </details>

          {error && (
            <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
              {error}
            </p>
          )}
        </div>

        <footer className="mt-5 flex items-center justify-end gap-2">
          {existing?.custom && (
            <button
              type="button"
              onClick={async () => {
                try {
                  await api.removeConnector(existing.id);
                  onClose();
                } catch (err) {
                  setError(err instanceof Error ? err.message : String(err));
                }
              }}
              className="mr-auto rounded-md px-2.5 py-1.5 text-xs font-medium text-red-400 hover:bg-red-500/10"
            >
              Remove
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="rounded-md px-3 py-1.5 text-xs font-medium text-zinc-400 hover:text-zinc-200"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!canSave}
            onClick={onSave}
            className="rounded-md bg-violet-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-violet-500 disabled:opacity-40"
          >
            {busy === 'save' ? 'Connecting…' : editing ? 'Save' : 'Add connection'}
          </button>
        </footer>
      </div>
    </div>
  );
}
