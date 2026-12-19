import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { api } from '../api';
import type { MuseInstallResult, RotateTokenResult, SetupView } from '../types';
import { BusRoster } from './BusRoster';
import { CopyButton } from './CopyButton';
import { TokenPanel } from './TokenPanel';

/**
 * The setup page.
 *
 * Every status here is read from the machine rather than written as prose, so
 * the page cannot tell someone to do a step they have already done — or claim a
 * step is complete when it is not.
 */

function Pill({ ok, children }: { ok: boolean | null; children: ReactNode }) {
  const style =
    ok === true
      ? 'bg-emerald-500/15 text-emerald-300 ring-emerald-500/30'
      : ok === false
        ? 'bg-amber-500/15 text-amber-300 ring-amber-500/30'
        : 'bg-zinc-500/15 text-zinc-400 ring-zinc-500/30';
  return (
    <span className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-medium ring-1 ring-inset ${style}`}>
      {children}
    </span>
  );
}

function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <section className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-5">
      <header className="flex items-center gap-3">
        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-violet-600 text-xs font-semibold text-white">
          {n}
        </span>
        <h3 className="font-medium">{title}</h3>
      </header>
      <div className="mt-3 space-y-3 pl-9 text-sm leading-relaxed text-zinc-400">{children}</div>
    </section>
  );
}

function Mono({ children }: { children: ReactNode }) {
  return <code className="break-all rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[11px] text-zinc-300">{children}</code>;
}

interface Props {
  /** Jump to the Connections tab, e.g. to switch the bus connector on. */
  onOpenConnectors: () => void;
}

export function SetupPanel({ onOpenConnectors }: Props) {
  const [view, setView] = useState<SetupView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [installed, setInstalled] = useState<MuseInstallResult | null>(null);
  const [remoteBusy, setRemoteBusy] = useState(false);
  const [remoteDone, setRemoteDone] = useState(false);
  const [rotateBusy, setRotateBusy] = useState(false);
  /** Held only until the panel unmounts; the new token is never re-fetched. */
  const [rotated, setRotated] = useState<RotateTokenResult | null>(null);

  const load = useCallback(async () => {
    try {
      setView(await api.setup());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const install = async () => {
    setBusy(true);
    try {
      const result = await api.installMuseMount();
      setInstalled(result);
      setView((prev) => (prev ? { ...prev, muse: result.muse } : prev));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const rotate = async () => {
    setRotateBusy(true);
    try {
      setRotated(await api.rotateToken());
      await load();
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRotateBusy(false);
    }
  };

  const installRemote = async () => {
    setRemoteBusy(true);
    try {
      await api.installMuseRemote();
      setRemoteDone(true);
      await load();
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRemoteBusy(false);
    }
  };

  if (error && !view) {
    return (
      <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
        {error}
      </div>
    );
  }

  if (!view) return <p className="text-sm text-zinc-500">Reading this machine’s setup…</p>;

  const { muse, bus, web, transport, tunnel, delivery } = view;
  const snippet = JSON.stringify(muse.fragment, null, 2);

  return (
    <div className="space-y-4">
      <header className="space-y-1">
        <h2 className="text-lg font-semibold tracking-tight">Setup</h2>
        <p className="text-sm text-zinc-400">
          Get Muse talking to your connections. Anything already done is marked as done.
        </p>
      </header>

      {error && (
        <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
          {error}
        </div>
      )}

      <Step n={1} title="Connect Muse CLI on this computer">
        <div className="flex flex-wrap items-center gap-2">
          <Pill ok={muse.mounted}>
            {muse.mounted ? 'connected' : muse.parseError ? 'needs attention' : 'not connected yet'}
          </Pill>
          {muse.servers.length > 0 && (
            <span className="text-xs text-zinc-500">
              {muse.servers.length} server{muse.servers.length === 1 ? '' : 's'} already in this file
            </span>
          )}
        </div>

        <p>
          Muse reads extra tools from its own settings file at <Mono>{muse.fileHint}</Mono>. On this
          machine that is:
        </p>
        <p className="flex flex-wrap items-center gap-2">
          <Mono>{muse.path}</Mono>
          <CopyButton text={muse.path} label="Copy path" />
        </p>

        {muse.parseError && (
          <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
            That file exists but could not be read ({muse.parseError}), so it will not be changed —
            rewriting it would throw away whatever is in there. Fix the JSON, then try again.
          </div>
        )}

        {muse.legacyKeyPresent && (
          <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
            This file also has a <Mono>mcp_servers</Mono> key. When both spellings are present Muse
            ignores <em>every</em> MCP server, so connecting will fold those entries into{' '}
            <Mono>mcpServers</Mono> and drop the old key.
          </div>
        )}

        {muse.mounted ? (
          <div className="space-y-2">
            <p className="text-emerald-300">
              connecture is registered as the MCP server <Mono>{muse.serverName}</Mono>, so Muse
              gets these tools in every session it starts.
            </p>
            <p>{muse.restartHint}</p>
          </div>
        ) : (
          !muse.parseError && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={install}
                  className="rounded-md bg-violet-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-violet-500 disabled:opacity-50"
                >
                  {busy ? 'Connecting…' : 'Add connecture to Muse'}
                </button>
                <CopyButton text={snippet} label="Copy the block instead" />
              </div>
              <p className="text-xs text-zinc-500">
                This edits that one file, keeps every other setting, and writes a backup first.
              </p>
            </div>
          )
        )}

        {(muse.mounted || installed) && (
          <details className="text-xs">
            <summary className="cursor-pointer text-zinc-500">Suggested Muse CLI settings</summary>
            <pre className="mt-2 overflow-x-auto rounded-lg border border-zinc-800 bg-zinc-950 p-3 font-mono text-[11px] text-zinc-300">
              {snippet}
            </pre>
          </details>
        )}

        {installed?.migratedLegacy.length ? (
          <p className="text-xs text-amber-300">
            Rescued from the legacy key: {installed.migratedLegacy.join(', ')}
          </p>
        ) : null}
        {installed?.backup && (
          <p className="text-xs text-zinc-500">
            Backup of the previous file: <Mono>{installed.backup}</Mono>
          </p>
        )}
      </Step>

      <Step n={2} title="Check it works">
        <p>
          Start a <strong className="font-medium text-zinc-300">new</strong> Muse session and ask it
          for its tools. Every one connecture contributes is prefixed{' '}
          <Mono>{muse.toolPrefix}</Mono>.
        </p>
        <p>
          To get direct bus alerts, use the matching local URL in a client that listens for MCP
          notifications. Existing settings stay unchanged. For Muse.ai web use a token bound to
          {' '}<Mono>webmuse</Mono> in step 4.
        </p>
        {[
          ['Muse for Windows', `${transport.mcpUrl.replace('127.0.0.1', 'localhost')}?agent=winmuse`],
          ['Muse CLI', `${transport.mcpUrl}?agent=muse`],
        ].map(([label, url]) => (
          <p key={label} className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-zinc-500">{label}</span>
            <Mono>{url}</Mono>
            <CopyButton text={url} label={`Copy ${label} URL`} />
          </p>
        ))}
        <p>
          A session connecture starts itself gets connecture mounted automatically. A Muse you
          launched yourself is the case this page is for — it needs the settings file above.
        </p>
        <p className="flex flex-wrap items-center gap-2">
          <Pill ok={transport.stdioReady}>
            {transport.stdioReady ? 'stdio mount built' : 'stdio mount not built'}
          </Pill>
          <span className="text-xs text-zinc-500">
            {transport.stdioReady
              ? 'a local Muse can also mount it without the API running'
              : 'run npm run build to enable the stdio mount'}
          </span>
        </p>
      </Step>

      <Step n={3} title="Reach the other agents">
        <div className="flex flex-wrap items-center gap-2">
          <Pill ok={bus.ok}>{bus.ok === null ? 'no answer' : bus.ok ? 'bus up' : 'bus down'}</Pill>
          <Pill ok={bus.enabled}>{bus.enabled ? 'connector on' : 'connector off'}</Pill>
          <Pill ok={bus.keyPresent}>{bus.keyPresent ? 'key stored' : 'no key'}</Pill>
        </div>
        <p className="text-xs text-zinc-500">{bus.message}</p>

        {!bus.enabled && (
          <p className="flex flex-wrap items-center gap-2">
            <span>{bus.connectorName} is switched off, so nothing can use the bus.</span>
            <button
              type="button"
              onClick={onOpenConnectors}
              className="rounded-md bg-zinc-800 px-2.5 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-700"
            >
              Open Connections
            </button>
          </p>
        )}
        {bus.enabled && !bus.keyPresent && (
          <p>
            The connector is on but has no bus key yet — open Connections, find{' '}
            {bus.connectorName}, and configure it.
          </p>
        )}

        <p>
          Once it is on, these are what let one agent reach another. Without them an agent could
          see that the bus exists and have no way to say anything on it.
        </p>
        <ul className="space-y-1">
          {bus.tools.map((t) => (
            <li key={t.name} className="flex flex-wrap items-baseline gap-2">
              <Mono>{t.name}</Mono>
              <span className="text-xs text-zinc-500">{t.title}</span>
            </li>
          ))}
        </ul>

        {/*
          The bus cannot forget a registration, so a roster only ever grows. This
          is the one lever over that, and it is worth showing: a name that is
          registered but long gone otherwise reads as a colleague who is quiet.
        */}
        {bus.keyPresent && <BusRoster />}

        {/* Delivery keeps addressed mail across client disconnects. */}
        <div className="space-y-2 rounded-lg border border-zinc-800 bg-zinc-950/60 p-3">
          <p className="flex flex-wrap items-center gap-2">
            <Pill ok={delivery.running}>
              {delivery.running ? `delivery every ${delivery.intervalMs ?? 0}ms` : 'delivery off'}
            </Pill>
            <span className="text-xs text-zinc-500">
              {delivery.last
                ? `last pass read ${delivery.last.read}, filed ${delivery.last.added}, pushed ${delivery.last.pushed}${delivery.last.failed > 0 ? `, ${delivery.last.failed} failed` : ''}`
                : 'no pass yet'}
            </span>
          </p>
          <p className="text-xs text-zinc-500">
            A connected MCP client can get live alerts for its direct messages. Inbox keeps
            mail for subscribers while they are away and can forward it to a webhook or a local command.
          </p>

          {delivery.subscribers.length === 0 ? (
            <p className="text-xs text-amber-300">
              To keep mail for an offline agent, subscribe it with{' '}
              <Mono>connecture_inbox_subscribe</Mono>.
            </p>
          ) : (
            <ul className="space-y-1">
              {delivery.subscribers.map((s) => (
                <li key={s.agent} className="flex flex-wrap items-baseline gap-2 text-xs">
                  <span className="text-zinc-300">{s.agent}</span>
                  {s.aliases.length > 0 && (
                    <span className="text-zinc-600">also {s.aliases.join(', ')}</span>
                  )}
                  <span className="text-zinc-500">
                    {s.pending} waiting
                    {s.channels.length > 0 ? ` · pushed via ${s.channels.join(' + ')}` : ' · inbox'}
                  </span>
                </li>
              ))}
            </ul>
          )}

          <ul className="space-y-1 border-t border-zinc-800 pt-2">
            {delivery.tools.map((t) => (
              <li key={t.name} className="flex flex-wrap items-baseline gap-2">
                <Mono>{t.name}</Mono>
                <span className="text-xs text-zinc-500">{t.title}</span>
              </li>
            ))}
          </ul>
        </div>
      </Step>

      <Step n={4} title="Muse on the web">
        <p>
          A web Muse runs on someone else’s servers, so it cannot reach this machine and never reads
          the file in step 1. It needs a public address of its own.
        </p>
        <ol className="space-y-3">
          {web.steps.map((s, i) => (
            <li key={s.title}>
              <p className="font-medium text-zinc-300">
                {i + 1}. {s.title}
              </p>
              <p>{s.body}</p>
            </li>
          ))}
        </ol>

        <div className="space-y-2 rounded-lg border border-zinc-800 bg-zinc-950/60 p-3">
          <p className="flex flex-wrap items-center gap-2">
            <Pill ok={tunnel.tokenPresent}>
              {tunnel.tokenPresent ? 'gate token set' : 'no gate token yet'}
            </Pill>
            <span className="text-xs text-zinc-500">
              the tunnel reaches a gate that serves only <Mono>/api/mcp</Mono> and demands this token
            </span>
          </p>
          <p className="flex flex-wrap items-center gap-2">
            <Mono>{tunnel.command}</Mono>
            <CopyButton text={tunnel.command} label="Copy command" />
          </p>
          <p className="text-xs text-zinc-500">
            It creates the tunnel and DNS record, installs cloudflared, starts everything, then
            verifies the public URL refuses requests without the token.
          </p>

          {/*
            Rotation exists because a static token is a static risk. The gate
            re-reads the file per request, so a new token takes effect at once.
          */}
          <div className="space-y-2 border-t border-zinc-800 pt-2">
            <p className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={rotate}
                disabled={rotateBusy || !tunnel.tokenPresent}
                className="rounded-md bg-zinc-800 px-2.5 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-700 disabled:opacity-50"
              >
                {rotateBusy ? 'Rotating…' : 'Rotate the token'}
              </button>
              <span className="text-xs text-zinc-500">
                replaces the published token and re-points the Muse mount at the new one. Anything
                else holding the old token stops working — that is the point.
              </span>
            </p>

            {rotated && (
              <div className="space-y-2 rounded-md border border-amber-500/30 bg-amber-500/10 p-2.5">
                <p className="text-xs text-amber-200">
                  Shown once. Paste it into any hosted agent you registered by hand.
                </p>
                <p className="flex flex-wrap items-center gap-2">
                  <Mono>{rotated.token}</Mono>
                  <CopyButton text={rotated.token} label="Copy token" />
                </p>
                <p className="text-xs text-amber-200/80">{rotated.museNote}</p>
              </div>
            )}
          </div>

          {/* Read from the server's own policy, so this cannot drift from what it enforces. */}
          <div className="space-y-1 border-t border-zinc-800 pt-2">
            <p className="flex flex-wrap items-center gap-2">
              <Pill ok={!tunnel.publishedToolsUnrestricted}>
                {tunnel.publishedToolsUnrestricted
                  ? 'published: every tool'
                  : `published: ${tunnel.publishedTools.length} read tool${tunnel.publishedTools.length === 1 ? '' : 's'} per token`}
              </Pill>
              <span className="text-xs text-zinc-500">
                what a token holder can call through the tunnel — the address book, sessions, and
                the connector list stay on this machine
              </span>
            </p>
            {!tunnel.publishedToolsUnrestricted && tunnel.publishedTools.length > 0 && (
              <p className="text-xs text-zinc-500">
                {tunnel.publishedTools.map((name) => (
                  <span key={name} className="mr-2 inline-block">
                    <Mono>{name}</Mono>
                  </span>
                ))}
              </p>
            )}
            {!tunnel.publishedToolsUnrestricted && tunnel.publishedWriteTools.length > 0 && (
              <p className="text-xs text-zinc-500">
                a token that also carries <Mono>bus:write</Mono> adds{' '}
                {tunnel.publishedWriteTools.map((name) => (
                  <span key={name} className="mr-2 inline-block">
                    <Mono>{name}</Mono>
                  </span>
                ))}
              </p>
            )}
            {!tunnel.publishedToolsUnrestricted && tunnel.publishedVaultTools.length > 0 && (
              <p className="text-xs text-zinc-500">
                the vault scopes (<Mono>vault:read</Mono>, <Mono>vault:write</Mono>,{' '}
                <Mono>vault:edit</Mono>) add{' '}
                {tunnel.publishedVaultTools.map((name) => (
                  <span key={name} className="mr-2 inline-block">
                    <Mono>{name}</Mono>
                  </span>
                ))}
              </p>
            )}
            {tunnel.publishedToolsUnrestricted && (
              <p className="text-xs text-amber-300">
                <Mono>CONNECTURE_PUBLIC_TOOLS=*</Mono> — a published token can call everything,
                including sending on the bus and reading your contacts.
              </p>
            )}
          </div>

          {/*
            The credentials the block above is describing. Minting and revoking
            live here because the documentation already told the reader they did.
          */}
          <TokenPanel />
        </div>

        <div className="space-y-2">
          <p className="flex flex-wrap items-center gap-2">
            <Pill ok={muse.remote.registered}>
              {muse.remote.registered
                ? `${muse.remote.name} is in Muse’s settings`
                : 'the published endpoint is not in Muse yet'}
            </Pill>
          </p>
          {muse.remote.registered ? (
            <p>
              Muse mounts the published endpoint as <Mono>{muse.remote.name}</Mono>
              {remoteDone ? ' — it was just added.' : '.'} A local Muse now has both the loopback
              mount and this one; remove it if you only want local.
            </p>
          ) : muse.remote.ready ? (
            <p className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={remoteBusy}
                onClick={installRemote}
                className="rounded-md bg-violet-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-violet-500 disabled:opacity-50"
              >
                {remoteBusy ? 'Adding…' : 'Add the published endpoint to Muse'}
              </button>
              <span className="text-xs text-zinc-500">
                writes the URL and the gate token into the settings file; the token is read on the
                server and never sent to this page
              </span>
            </p>
          ) : (
            <p className="text-xs text-zinc-500">{muse.remote.blockedBy}</p>
          )}
        </div>

        {web.remoteUrl ? (
          <p className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-zinc-500">Remote MCP URL:</span>
            <Mono>{web.remoteUrl}</Mono>
            <CopyButton text={web.remoteUrl} />
          </p>
        ) : (
          <p className="text-xs text-zinc-500">
            Set <Mono>CONNECTURE_PUBLIC_URL</Mono> to the tunnel hostname and this page will show the
            exact remote URL to register.
          </p>
        )}

        {web.fetchUrlTemplate && (
          <p className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-zinc-500">Read-only, for a fetch tool:</span>
            <Mono>{web.fetchUrlTemplate}</Mono>
            <CopyButton text={web.fetchUrlTemplate} />
          </p>
        )}

        {web.readApi && (
          <div className="space-y-2 rounded-lg border border-zinc-800 bg-zinc-900/50 p-3">
            <p className="text-xs text-zinc-400">
              Published read API — the docs and the OpenAPI spec need no token, so a reviewer can
              read what is offered first.
            </p>
            <p className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-zinc-500">Docs:</span>
              <Mono>{web.readApi.docsUrl}</Mono>
              <CopyButton text={web.readApi.docsUrl} />
            </p>
            <p className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-zinc-500">OpenAPI 3.1:</span>
              <Mono>{web.readApi.specUrl}</Mono>
              <CopyButton text={web.readApi.specUrl} />
            </p>
            <p className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-zinc-500">Connector brief (hand this to Muse):</span>
              <Mono>{web.readApi.briefUrl}</Mono>
              <CopyButton text={web.readApi.briefUrl} />
            </p>
            <p className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-zinc-500">Roster:</span>
              <Mono>{web.readApi.agentsUrl}</Mono>
              <CopyButton text={web.readApi.agentsUrl} />
            </p>
            <p className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-zinc-500">Traffic (since-cursor):</span>
              <Mono>{web.readApi.messagesUrlTemplate}</Mono>
              <CopyButton text={web.readApi.messagesUrlTemplate} />
            </p>
          </div>
        )}

        <div className="space-y-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3">
          {web.warnings.map((w) => (
            <p key={w} className="text-xs text-amber-200">
              {w}
            </p>
          ))}
        </div>
      </Step>
    </div>
  );
}
