import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../api';
import type { TbBatch, TbDiscovery, TbListResult, TbPlan, TbSendResult } from '../types';

interface Props {
  /** Opens the connector's credential dialog (Gmail app password, caps, footer). */
  onConfigure: () => void;
}

/** How many recipients to render before asking for an explicit reveal. */
const PREVIEW_LIMIT = 60;

export function ThunderbirdPanel({ onConfigure }: Props) {
  const [discovery, setDiscovery] = useState<TbDiscovery | null>(null);
  const [plan, setPlan] = useState<TbPlan | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  const [revealAll, setRevealAll] = useState(false);

  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [confirmText, setConfirmText] = useState('');
  const [lastSend, setLastSend] = useState<TbSendResult | null>(null);
  const [sending, setSending] = useState(false);

  const [listResult, setListResult] = useState<TbListResult | null>(null);
  const [writingLists, setWritingLists] = useState(false);
  const [smtpCheck, setSmtpCheck] = useState<{ ok: boolean; message: string } | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [testing, setTesting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [d, p] = await Promise.all([api.thunderbirdDiscovery(), api.thunderbirdPlan()]);
      setDiscovery(d);
      setPlan(p);
      setSelectedIndex((prev) => prev ?? p.batches[0]?.index ?? null);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // A different batch invalidates the typed confirmation.
  useEffect(() => {
    setConfirmText('');
  }, [selectedIndex]);

  const profile = discovery?.profiles.find((p) => p.isDefault) ?? discovery?.profiles[0] ?? null;
  const running = discovery?.profiles.some((p) => p.running) ?? false;
  const localBook = profile?.addressBooks.find((b) => !b.synced) ?? null;
  const selected: TbBatch | null = useMemo(
    () => plan?.batches.find((b) => b.index === selectedIndex) ?? null,
    [plan, selectedIndex],
  );

  const sending_ = discovery?.sending;
  const requiredPhrase =
    selected && sending_?.user ? `SEND ${selected.count} TO ${sending_.user}` : '';
  const phraseMatches = confirmText.trim() === requiredPhrase && requiredPhrase !== '';
  const usedPct = sending_ ? Math.min(100, (sending_.usedLast24h / sending_.dailyCap) * 100) : 0;

  const runDry = async () => {
    if (!selected) return;
    setSending(true);
    setError(null);
    try {
      const res = await api.thunderbirdSend({
        batchIndex: selected.index,
        subject,
        body,
        dryRun: true,
      });
      setLastSend(res);
      setNotice(
        `Dry run OK — nothing transmitted. ${res.result.attempted} recipients would go in one BCC message.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
    }
  };

  const runSend = async () => {
    if (!selected || !phraseMatches) return;
    setSending(true);
    setError(null);
    try {
      const res = await api.thunderbirdSend({
        batchIndex: selected.index,
        subject,
        body,
        dryRun: false,
        confirm: confirmText.trim(),
      });
      setLastSend(res);
      if (res.result.sent > 0) {
        setNotice(`Sent to ${res.result.sent} recipients. Message id ${res.result.messageId ?? '—'}.`);
        setConfirmText('');
        await load();
      } else {
        setError(res.result.refusedReason ?? 'send refused');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
    }
  };

  const createLists = async () => {
    // Thunderbird being open is a risk, not a prohibition: it keeps address
    // books in memory and can flush over these rows. Passing this through is
    // what turns the button into an explicit "write anyway".
    const writeAnyway = running;
    setWritingLists(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.thunderbirdCreateLists(localBook?.file, writeAnyway);
      setListResult(res);
      setNotice(
        [
          `Created ${res.listsCreated.length} list(s) in ${res.book} (${res.cardsCreated} cards added, ${res.cardsReused} reused). Backup: ${res.backupPath}`,
          ...(res.warnings ?? []),
        ].join('\n'),
      );
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setWritingLists(false);
    }
  };

  /** One message to the owner, so sending can be proven without mailing contacts. */
  const sendTest = async () => {
    setTesting(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.thunderbirdSendTest();
      setSmtpCheck({ ok: res.ok, message: res.message });
      if (res.ok) {
        setNotice(`${res.message}. Check the inbox for ${res.to} — no contacts were included.`);
      } else {
        setError(res.message);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setTesting(false);
    }
  };

  const verifySmtp = async () => {
    setVerifying(true);
    try {
      setSmtpCheck(await api.thunderbirdVerifySmtp());
    } catch (err) {
      setSmtpCheck({ ok: false, message: err instanceof Error ? err.message : String(err) });
    } finally {
      setVerifying(false);
    }
  };

  if (loading) return <p className="text-sm text-zinc-500">Reading Thunderbird address books…</p>;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold tracking-tight">Thunderbird</h2>
          <p className="text-xs text-zinc-500">
            Address books read from a staged copy · batches capped per provider limit
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium ring-1 ring-inset ${
              running
                ? 'bg-amber-500/15 text-amber-300 ring-amber-500/30'
                : 'bg-emerald-500/15 text-emerald-300 ring-emerald-500/30'
            }`}
          >
            <span className={`h-1.5 w-1.5 rounded-full ${running ? 'bg-amber-400' : 'bg-emerald-400'}`} />
            {running ? 'Thunderbird open — writes may be overwritten' : 'Thunderbird closed'}
          </span>
          <button
            type="button"
            onClick={onConfigure}
            className="rounded-md bg-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-700"
          >
            Gmail settings
          </button>
          <button
            type="button"
            onClick={() => void load()}
            className="rounded-md border border-zinc-700 px-3 py-1.5 text-xs text-zinc-300 hover:bg-zinc-800"
          >
            Refresh
          </button>
        </div>
      </div>

      {error && (
        <p className="rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-xs break-words text-red-300">
          {error}
        </p>
      )}
      {notice && !error && (
        <p className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs break-words text-emerald-200">
          {notice}
        </p>
      )}
      {discovery?.notes.map((n) => (
        <p key={n} className="rounded-lg border border-zinc-700 bg-zinc-900/60 p-3 text-xs text-zinc-400">
          {n}
        </p>
      ))}

      {/* ---------------------------------------------------------- send state */}
      <section className="grid gap-4 sm:grid-cols-3">
        <div className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-4">
          <p className="text-[10px] uppercase tracking-widest text-zinc-500">Sending account</p>
          <p className="mt-1 font-mono text-sm text-zinc-200">
            {sending_?.configured ? sending_.user : 'not configured'}
          </p>
          <div className="mt-2 flex items-center gap-2">
            <button
              type="button"
              onClick={verifySmtp}
              disabled={verifying || !sending_?.configured}
              className="rounded-md border border-zinc-700 px-2 py-1 text-[11px] text-zinc-300 hover:bg-zinc-800 disabled:opacity-40"
            >
              {verifying ? 'Checking…' : 'Verify SMTP'}
            </button>
            <button
              type="button"
              onClick={sendTest}
              disabled={testing || !sending_?.configured}
              className="rounded-md border border-zinc-700 px-2 py-1 text-[11px] text-zinc-300 hover:bg-zinc-800 disabled:opacity-40"
              title="Sends one message to your own address. No contacts are included."
            >
              {testing ? 'Sending…' : 'Email me a test'}
            </button>
            {smtpCheck && (
              <span className={`text-[11px] ${smtpCheck.ok ? 'text-emerald-400' : 'text-amber-400'}`}>
                {smtpCheck.ok ? 'ok' : 'failed'}
              </span>
            )}
          </div>
          {smtpCheck && !smtpCheck.ok && (
            <p className="mt-2 text-[11px] break-words text-amber-300">{smtpCheck.message}</p>
          )}
          {sending_ && !sending_.configured && (
            <p className="mt-2 text-[11px] text-zinc-500">
              {sending_.missing.length > 0
                ? `Still needed: ${sending_.missing.join(', ')} — add it under Gmail settings.`
                : 'Add the missing setting under Gmail settings.'}
              {sending_.missing.some((m) => m.includes('app')) && (
                <>
                  {' '}
                  Google app passwords are 16 letters from{' '}
                  <a
                    href="https://myaccount.google.com/apppasswords"
                    target="_blank"
                    rel="noreferrer"
                    className="text-violet-300 underline"
                  >
                    myaccount.google.com/apppasswords
                  </a>{' '}
                  (2-step verification required) — not your account password.
                </>
              )}
            </p>
          )}
          {sending_?.configured && sending_.appPasswordLooksRight === false && (
            <p className="mt-2 text-[11px] break-words text-amber-300">
              That password is not shaped like a Google app password (16 letters), so Gmail will
              reject the login. Create one at{' '}
              <a
                href="https://myaccount.google.com/apppasswords"
                target="_blank"
                rel="noreferrer"
                className="underline"
              >
                myaccount.google.com/apppasswords
              </a>
              .
            </p>
          )}
        </div>

        <div className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-4">
          <p className="text-[10px] uppercase tracking-widest text-zinc-500">Recipients</p>
          <p className="mt-1 text-sm text-zinc-200">
            {plan?.totalRecipients ?? 0} unique
            <span className="ml-2 text-[11px] text-zinc-500">
              {plan?.duplicatesRemoved ?? 0} dupes · {plan?.invalid.length ?? 0} invalid
            </span>
          </p>
          <p className="mt-1 text-[11px] text-zinc-500">
            {plan?.batches.length ?? 0} batch(es) at ≤{plan?.batchSize ?? 0} per message
          </p>
        </div>

        <div className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-4">
          <p className="text-[10px] uppercase tracking-widest text-zinc-500">Daily allowance</p>
          <p className="mt-1 text-sm text-zinc-200">
            {sending_?.usedLast24h ?? 0} / {sending_?.dailyCap ?? 0}
            <span className="ml-2 text-[11px] text-zinc-500">{sending_?.remainingToday ?? 0} left</span>
          </p>
          <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-zinc-800">
            <div
              className={`h-full rounded-full ${usedPct > 80 ? 'bg-amber-500' : 'bg-violet-500'}`}
              style={{ width: `${usedPct}%` }}
            />
          </div>
          {(plan?.overDailyCap ?? 0) > 0 && (
            <p className="mt-2 text-[11px] text-amber-300">
              Exceeds today&apos;s cap — needs {plan?.daysNeeded} days at one batch per day.
            </p>
          )}
        </div>
      </section>

      {/* ------------------------------------------------------------ warnings */}
      {plan && plan.warnings.length > 0 && (
        <ul className="space-y-1 rounded-xl border border-amber-500/25 bg-amber-500/5 p-3">
          {plan.warnings.map((w) => (
            <li key={w} className="text-[11px] leading-relaxed text-amber-200">
              {w}
            </li>
          ))}
        </ul>
      )}

      {/* --------------------------------------------------------- address books */}
      <section className="space-y-3">
        <h3 className="text-xs font-medium uppercase tracking-widest text-zinc-500">
          Address books {discovery?.root ? `— ${discovery.root}` : ''}
        </h3>
        <div className="overflow-x-auto rounded-xl border border-zinc-800">
          <table className="w-full text-left text-xs">
            <thead className="bg-zinc-900/60 text-[10px] uppercase tracking-wider text-zinc-500">
              <tr>
                <th className="px-3 py-2">Profile</th>
                <th className="px-3 py-2">Book</th>
                <th className="px-3 py-2 text-right">Cards</th>
                <th className="px-3 py-2 text-right">Emails</th>
                <th className="px-3 py-2 text-right">Lists</th>
                <th className="px-3 py-2">Writable</th>
              </tr>
            </thead>
            <tbody>
              {discovery?.profiles.flatMap((p) =>
                p.addressBooks.map((b) => (
                  <tr key={`${p.name}-${b.file}`} className="border-t border-zinc-800/70">
                    <td className="px-3 py-2 text-zinc-400">
                      {p.name}
                      {p.isDefault && <span className="ml-1 text-violet-400">default</span>}
                    </td>
                    <td className="px-3 py-2 font-mono text-zinc-300">{b.file}</td>
                    <td className="px-3 py-2 text-right text-zinc-400">{b.cards}</td>
                    <td className="px-3 py-2 text-right text-zinc-200">{b.withEmail}</td>
                    <td className="px-3 py-2 text-right text-zinc-400">{b.lists}</td>
                    <td className="px-3 py-2">
                      {b.synced ? (
                        <span className="rounded bg-zinc-700/40 px-1.5 py-0.5 text-[10px] text-zinc-400">
                          no — CardDAV synced
                        </span>
                      ) : (
                        <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] text-emerald-300">
                          yes — local
                        </span>
                      )}
                    </td>
                  </tr>
                )),
              )}
            </tbody>
          </table>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={createLists}
            disabled={writingLists || !localBook}
            className={`rounded-md px-3 py-1.5 text-xs font-medium text-white disabled:opacity-40 ${
              running ? 'bg-amber-600 hover:bg-amber-500' : 'bg-violet-600 hover:bg-violet-500'
            }`}
          >
            {writingLists
              ? 'Writing…'
              : running
                ? `Write anyway into ${localBook?.file ?? 'local book'}`
                : `Create mailing lists in ${localBook?.file ?? 'local book'}`}
          </button>
          <span className={`text-[11px] ${running ? 'text-amber-300' : 'text-zinc-500'}`}>
            {running
              ? 'Thunderbird is open. It can flush its own copy of the book over these rows — restart it before relying on the lists, and re-check them afterwards. A backup is still taken first.'
              : !localBook
                ? 'No local (non-synced) book to write into.'
                : 'A timestamped backup is taken before anything is written.'}
          </span>
        </div>
        {listResult && (
          <p className="text-[11px] text-zinc-400">
            {listResult.listsCreated.map((l) => `${l.name} = ${l.members} members`).join(' · ')}
          </p>
        )}
      </section>

      {/* -------------------------------------------------------------- batches */}
      <section className="grid gap-6 lg:grid-cols-[minmax(0,240px)_minmax(0,1fr)]">
        <div className="space-y-2">
          <h3 className="text-xs font-medium uppercase tracking-widest text-zinc-500">
            Batches ({plan?.batches.length ?? 0})
          </h3>
          <div className="max-h-80 space-y-2 overflow-y-auto pr-1">
            {plan?.batches.length === 0 && (
              <p className="text-sm text-zinc-500">No recipients with an email address found.</p>
            )}
            {plan?.batches.map((b) => (
              <button
                key={b.index}
                type="button"
                onClick={() => {
                  setSelectedIndex(b.index);
                  setRevealAll(false);
                  setLastSend(null);
                }}
                className={`w-full rounded-lg border p-3 text-left transition ${
                  selectedIndex === b.index
                    ? 'border-violet-500/50 bg-violet-500/5'
                    : 'border-zinc-800 bg-zinc-900/40 hover:border-zinc-700'
                }`}
              >
                <div className="flex items-baseline justify-between gap-2">
                  <span className="truncate text-sm font-medium">{b.label}</span>
                  <span className="shrink-0 text-[10px] text-zinc-500">{b.count}</span>
                </div>
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-4">
          {!selected ? (
            <p className="text-sm text-zinc-500">Select a batch.</p>
          ) : (
            <>
              <div className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-4">
                <div className="flex items-center justify-between">
                  <h4 className="text-sm font-medium">
                    {selected.label} — {selected.count} recipients
                  </h4>
                  {selected.count > PREVIEW_LIMIT && (
                    <button
                      type="button"
                      onClick={() => setRevealAll((v) => !v)}
                      className="text-[11px] text-violet-400 hover:underline"
                    >
                      {revealAll ? 'Collapse' : `Show all ${selected.count}`}
                    </button>
                  )}
                </div>
                <div className="mt-2 max-h-40 overflow-y-auto rounded-lg border border-zinc-800 bg-black/30 p-2 font-mono text-[11px] text-zinc-400">
                  {(revealAll ? selected.recipients : selected.recipients.slice(0, PREVIEW_LIMIT)).map(
                    (r) => (
                      <div key={r.email} className="truncate" title={r.email}>
                        {r.name ? `${r.name} — ` : ''}
                        {r.email}
                      </div>
                    ),
                  )}
                  {!revealAll && selected.count > PREVIEW_LIMIT && (
                    <div className="pt-1 text-zinc-600">
                      … {selected.count - PREVIEW_LIMIT} more hidden
                    </div>
                  )}
                </div>
              </div>

              <div className="space-y-3 rounded-xl border border-zinc-800 bg-zinc-900/40 p-4">
                <h4 className="text-xs font-medium uppercase tracking-widest text-zinc-500">
                  Compose
                </h4>
                <input
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                  placeholder="Subject"
                  className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm outline-none focus:border-violet-500"
                />
                <textarea
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                  rows={6}
                  placeholder="Message body"
                  className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm outline-none focus:border-violet-500"
                />
                <p className="text-[11px] text-zinc-500">
                  Recipients go in <strong>BCC</strong> with you in To, so nobody sees the others&apos;
                  addresses. Message footer comes from the connector&apos;s optional{' '}
                  <code className="text-zinc-400">MAIL_FOOTER</code> setting.
                </p>

                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={runDry}
                    disabled={sending}
                    className="rounded-md border border-zinc-700 px-3 py-1.5 text-xs text-zinc-300 hover:bg-zinc-800 disabled:opacity-40"
                  >
                    {sending ? 'Working…' : 'Dry run'}
                  </button>
                  <span className="text-[11px] text-zinc-500">
                    Nothing is transmitted by a dry run.
                  </span>
                </div>
              </div>

              <div className="space-y-3 rounded-xl border border-red-500/25 bg-red-500/5 p-4">
                <h4 className="text-xs font-medium uppercase tracking-widest text-red-300">
                  Send for real
                </h4>
                <p className="text-[11px] leading-relaxed text-red-200/90">
                  This transmits {selected.count} recipients through Gmail in one BCC message and
                  consumes {selected.count} of your {sending_?.dailyCap ?? 0} daily allowance. It
                  cannot be recalled. Type the phrase to unlock the button.
                </p>
                <code className="block rounded bg-black/40 px-2 py-1 font-mono text-[11px] break-all text-zinc-300">
                  {requiredPhrase || 'configure a sending address first'}
                </code>
                <input
                  value={confirmText}
                  onChange={(e) => setConfirmText(e.target.value)}
                  placeholder="type the phrase exactly"
                  className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 font-mono text-xs outline-none focus:border-red-500"
                />
                <button
                  type="button"
                  onClick={runSend}
                  disabled={!phraseMatches || sending || !subject || !body || !sending_?.configured}
                  className="rounded-md bg-red-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-500 disabled:opacity-30"
                >
                  {sending ? 'Sending…' : `Send ${selected.count} now`}
                </button>
              </div>
            </>
          )}

          {lastSend && (
            <div className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-4 text-[11px] text-zinc-400">
              <p className="mb-1 text-xs font-medium text-zinc-300">Last attempt</p>
              <p>
                batch {lastSend.batch.label} · dryRun={String(lastSend.result.dryRun)} · sent=
                {lastSend.result.sent} · refused={lastSend.result.refused}
                {lastSend.result.messageId ? ` · id ${lastSend.result.messageId}` : ''}
              </p>
              {lastSend.result.refusedReason && (
                <p className="mt-1 text-amber-300">{lastSend.result.refusedReason}</p>
              )}
              <p className="mt-1 text-zinc-600">log: {lastSend.result.logPath}</p>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
