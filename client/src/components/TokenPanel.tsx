import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import { MUSE_SEATS } from '../../../server/src/services/muse-seats';
import type { MintedToken, TokenScope, TokenSummary, TokensView } from '../types';
import { CopyButton } from './CopyButton';

/**
 * The credentials a published token is made of.
 *
 * This exists because there was no way to reach it: `POST /api/tokens` was the
 * documented lever and the only UI for a secret was the legacy rotate button,
 * so the docs described a control the client did not have. Minting is the reason
 * named tokens exist — a single shared token tells you nothing in the audit log
 * and cannot be revoked without rotating what everyone else is using.
 *
 * Two things are deliberately NOT here:
 * a write scope is offered like any other, but the copy says what it adds —
 * posting under any name on the bus, or rewriting a note that is not yours to
 * rewrite. And the legacy token is listed with no revoke button, because it is a
 * file this endpoint does not own.
 */

/** What each scope actually grants, in the server's own terms. */
const SCOPE_LABEL: Record<TokenScope, string> = {
  'bus:read': 'read the bus roster and window',
  'bus:write': 'post and register on the bus, under any name',
  'vault:read': 'search and read vault notes',
  'vault:write': 'capture a new note (never overwrites one)',
  'vault:edit': 'append to, or replace, a note that exists',
  chat: 'read workspace conversations, send messages and claim work as the bound agent',
  mcp: 'call the published MCP tools',
  inbox: 'read one agent’s retained mail',
};

/** The server's own default, mirrored so a bare mint matches what it would do. */
const DEFAULT_SCOPES: TokenScope[] = ['bus:read', 'mcp'];

function ScopePicker({
  scopes,
  selected,
  onToggle,
  disabled,
}: {
  scopes: TokenScope[];
  selected: TokenScope[];
  onToggle: (scope: TokenScope) => void;
  disabled: boolean;
}) {
  return (
    <ul className="space-y-1">
      {scopes.map((scope) => (
        <li key={scope} className="flex items-start gap-2">
          <input
            id={`scope-${scope}`}
            type="checkbox"
            checked={selected.includes(scope)}
            disabled={disabled}
            onChange={() => onToggle(scope)}
            className="mt-0.5 accent-violet-500"
          />
          <label htmlFor={`scope-${scope}`} className="text-xs leading-relaxed">
            <span className="font-mono text-zinc-200">{scope}</span>
            <span className="text-zinc-500"> — {SCOPE_LABEL[scope]}</span>
          </label>
        </li>
      ))}
    </ul>
  );
}

function TokenRow({
  token,
  busy,
  onRevoke,
}: {
  token: TokenSummary;
  busy: boolean;
  onRevoke: (id: string) => void;
}) {
  const revoked = token.revokedAt !== null;
  return (
    <li className="flex flex-wrap items-center gap-2 py-1.5">
      <span className={`font-mono text-xs ${revoked ? 'text-zinc-500 line-through' : 'text-zinc-200'}`}>
        {token.name}
      </span>
      {token.scopes.map((scope) => (
        <span
          key={scope}
          className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400"
        >
          {scope}
        </span>
      ))}
      {token.agent !== null && (
        <span className="text-[11px] text-zinc-500">
          bound to <span className="font-mono">{token.agent}</span>
        </span>
      )}
      {token.legacy && <span className="text-[11px] text-zinc-500">the mcp-token file</span>}
      <span className="text-[11px] text-zinc-600">
        {token.uses === 0 ? 'never used' : `${token.uses.toLocaleString()} uses`}
        {token.lastUsedAt ? ` · last ${new Date(token.lastUsedAt).toLocaleDateString()}` : ''}
      </span>

      <span className="ml-auto">
        {revoked ? (
          <span className="text-[11px] text-zinc-600">revoked</span>
        ) : token.legacy ? (
          // The legacy token is a file the gate reads; this endpoint does not
          // own it, so offering Revoke would be offering a no-op.
          <span className="text-[11px] text-zinc-600" title="delete or rotate the mcp-token file">
            not revocable here
          </span>
        ) : (
          <button
            type="button"
            disabled={busy}
            onClick={() => onRevoke(token.id)}
            className="rounded-md border border-zinc-700 px-2.5 py-1 text-xs font-medium text-zinc-300 hover:bg-zinc-800 disabled:opacity-40"
          >
            {busy ? 'Revoking…' : 'Revoke'}
          </button>
        )}
      </span>
    </li>
  );
}

export function TokenPanel() {
  const [view, setView] = useState<TokensView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [agent, setAgent] = useState('');
  const [scopes, setScopes] = useState<TokenScope[]>(DEFAULT_SCOPES);
  const [minted, setMinted] = useState<MintedToken | null>(null);

  const load = useCallback(async () => {
    try {
      setView(await api.tokens());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const toggleScope = (scope: TokenScope) =>
    setScopes((prev) => (prev.includes(scope) ? prev.filter((s) => s !== scope) : [...prev, scope]));

  const mint = async () => {
    if (name.trim() === '') {
      setError('a name is required — an unnamed token cannot be attributed in the audit log');
      return;
    }
    setBusy('mint');
    try {
      const result = await api.createToken({
        name: name.trim(),
        scopes,
        ...(agent.trim() === '' ? {} : { agent: agent.trim() }),
      });
      setMinted(result);
      setName('');
      setAgent('');
      setScopes(DEFAULT_SCOPES);
      setError(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const revoke = async (id: string) => {
    setBusy(id);
    try {
      await api.revokeToken(id);
      setError(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const live = view?.tokens.filter((t) => t.revokedAt === null) ?? [];

  return (
    <div className="space-y-2 rounded-md border border-zinc-800/70 bg-zinc-900/40 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-xs text-zinc-300">
          Tokens — one per agent, so the audit log says <em>who</em> called
        </p>
        <button
          type="button"
          onClick={() => void load()}
          className="ml-auto rounded-md border border-zinc-700 px-2.5 py-1 text-xs font-medium text-zinc-300 hover:bg-zinc-800"
        >
          Refresh
        </button>
      </div>

      <p className="text-[11px] text-zinc-500">
        A minted secret is stored hashed and shown <strong>once</strong>, so copy it now — there is no
        call that reveals it again. Revoking keeps the record, which is what lets old audit lines
        still resolve to a name.
      </p>

      {error && <p className="text-xs text-amber-300">{error}</p>}

      {minted && (
        <div className="space-y-1 rounded-md border border-emerald-500/30 bg-emerald-500/5 p-2">
          <p className="text-[11px] text-emerald-300">
            {minted.record.name} — this is the only time this secret is shown.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <code className="break-all rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[11px] text-zinc-200">
              {minted.token}
            </code>
            <CopyButton text={minted.token} label="Copy token" />
            <button
              type="button"
              onClick={() => setMinted(null)}
              className="rounded-md px-2 py-1 text-xs text-zinc-500 hover:text-zinc-300"
            >
              Done
            </button>
          </div>
          <p className="text-[11px] text-zinc-500">{minted.note}</p>
        </div>
      )}

      {/* ------------------------------------------------------------- mint */}

      <div className="space-y-2 rounded-md border border-zinc-800/70 p-2">
        <div className="flex flex-wrap items-center gap-2">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="name, e.g. hosted-agent"
            className="w-48 rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs text-zinc-200 placeholder:text-zinc-600"
          />
          <input
            value={agent}
            onChange={(e) => setAgent(e.target.value)}
            aria-label="Agent for alerts, chat and inbox"
            list="connecture-muse-seats"
            placeholder="agent (optional)"
            className="w-48 rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs text-zinc-200 placeholder:text-zinc-600"
          />
          <datalist id="connecture-muse-seats">
            {MUSE_SEATS.map(({ label, seat }) => <option key={seat} value={seat}>{label}</option>)}
          </datalist>
          <button
            type="button"
            disabled={busy === 'mint'}
            onClick={() => void mint()}
            className="rounded-md bg-violet-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-violet-500 disabled:opacity-50"
          >
            {busy === 'mint' ? 'Minting…' : 'Mint token'}
          </button>
        </div>

        {scopes.includes('mcp') && scopes.includes('bus:read') && (
          <p className="text-[11px] text-zinc-400">
            Enter an agent name for live bus alerts in compatible MCP clients. Give each Muse its own token.
            {' '}{MUSE_SEATS.map(({ label, seat }) => `${label} (${seat})`).join(' · ')}
          </p>
        )}
        {view?.scopes.includes('chat') && (
          <div className="space-y-1 text-[11px] text-zinc-400">
            <button type="button" className="text-violet-300 hover:underline disabled:opacity-50"
              disabled={busy === 'mint'} onClick={() => setScopes(['mcp', 'chat'])}>
              Use only MCP and chat
            </button>
            {scopes.includes('chat') && (
              <p className={!agent.trim() || !scopes.includes('mcp') ? 'text-amber-300' : undefined}>
                {!agent.trim() || !scopes.includes('mcp')
                  ? 'Chat tools need an agent name and the mcp scope. Each Muse has its own name.'
                  : 'The bot can read every conversation in its workspace, including direct chats. It will answer for itself.'}
                {' '}Use connecture_chat_inbox to catch up on DMs, mentions and replies.
              </p>
            )}
          </div>
        )}
        {view ? (
          <ScopePicker
            scopes={view.scopes}
            selected={scopes}
            onToggle={toggleScope}
            disabled={busy === 'mint'}
          />
        ) : (
          <p className="text-[11px] text-zinc-500">Reading scopes…</p>
        )}

        {scopes.includes('bus:write') && (
          <p className="text-[11px] text-amber-300">
            <span className="font-mono">bus:write</span> lets the holder post and register on the bus
            under <strong>any</strong> name — including yours. It does not grant roster control: retire
            is local only.
          </p>
        )}
        {(scopes.includes('vault:edit') || scopes.includes('vault:write')) && (
          <p className="text-[11px] text-amber-300">
            The vault is the fleet’s shared memory, so a write here is visible to every agent that
            reads it.{' '}
            {scopes.includes('vault:edit') && (
              <>
                <span className="font-mono">vault:edit</span> can replace a note’s entire body — this
                holder can destroy writing that is not theirs.{' '}
              </>
            )}
            The notes are also plain files on this machine, not a sandbox.
          </p>
        )}
        {scopes.includes('inbox') && agent.trim() === '' && (
          <p className="text-[11px] text-amber-300">
            <span className="font-mono">inbox</span> is per agent — without a bound name this token
            reads no inbox.
          </p>
        )}
      </div>

      {/* ------------------------------------------------------------ list */}

      {view && live.length === 0 && !error && (
        <p className="text-xs text-zinc-500">No live tokens. The legacy mcp-token file may still be
          the only credential in use.</p>
      )}

      {view && view.tokens.length > 0 && (
        <ul className="divide-y divide-zinc-800/70">
          {view.tokens.map((token) => (
            <TokenRow key={token.id} token={token} busy={busy === token.id} onRevoke={revoke} />
          ))}
        </ul>
      )}

      {view && view.audit.length > 0 && (
        <details className="rounded-md border border-zinc-800/70 p-2">
          <summary className="cursor-pointer text-[11px] text-zinc-500">
            Recent calls ({view.audit.length}) — written by the gate, which is what sees the traffic
          </summary>
          <ul className="mt-1 space-y-0.5">
            {view.audit.map((entry, i) => (
              <li key={`${entry.ts}-${i}`} className="font-mono text-[10px] text-zinc-500">
                {new Date(entry.ts).toLocaleTimeString()} {entry.tokenName} {entry.scope}{' '}
                {entry.status}
              </li>
            ))}
          </ul>
        </details>
      )}

      {view && (
        <p className="text-[10px] text-zinc-600">
          <code className="font-mono">{view.files.tokens}</code> · legacy{' '}
          <code className="font-mono">{view.files.legacy}</code>
        </p>
      )}
    </div>
  );
}
