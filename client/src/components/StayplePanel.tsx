import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import type { StaypleEmployee, StaypleTicket, StaypleView } from '../types';

/**
 * Stayple â€” HQ.
 *
 * Paperclip's idea, ours by name: every harness is an employee, work is a
 * ticket, and Done needs a receipt. Human-gated tickets (spend / send / post)
 * stay blocked until Jeremy unblocks them.
 */

const HARNESSES = ['hermes', 'openclaw', 'claude-code', 'codex', 'grok', 'muse', 'devin', 'mimo', 'local', 'custom'] as const;

function Badge({ tone, children }: { tone: string; children: React.ReactNode }) {
  return (
    <span className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-medium ring-1 ring-inset ${tone}`}>
      {children}
    </span>
  );
}

export function StayplePanel() {
  const [view, setView] = useState<StaypleView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [hireName, setHireName] = useState('');
  const [hireHarness, setHireHarness] = useState<(typeof HARNESSES)[number]>('hermes');
  const [hireRole, setHireRole] = useState('');
  const [hireDept, setHireDept] = useState('Engineering');
  const [title, setTitle] = useState('');
  const [brief, setBrief] = useState('');
  const [gate, setGate] = useState<'none' | 'human'>('none');
  const [evidence, setEvidence] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    try {
      setView(await api.stayple());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Live: HQ board refreshes every 5s so a hire/assignment from
  // another tab or from the bus shows up without a manual reload.
  useEffect(() => {
    const id = window.setInterval(() => void load(), 5000);
    return () => window.clearInterval(id);
  }, [load]);

  const hire = async () => {
    if (!hireName.trim()) return;
    setBusy('hire');
    try {
      await api.staypleHire({
        name: hireName.trim(),
        harness: hireHarness,
        role: hireRole,
        department: hireDept,
      });
      setHireName('');
      setHireRole('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const openTicket = async () => {
    if (!title.trim()) return;
    setBusy('ticket');
    try {
      await api.staypleOpenTicket({ title: title.trim(), brief, department: hireDept, gate });
      setTitle('');
      setBrief('');
      setGate('none');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const assign = async (t: StaypleTicket, emp: StaypleEmployee | null) => {
    setBusy(t.id);
    try {
      await api.staypleAssign(t.id, emp?.id ?? null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const complete = async (t: StaypleTicket) => {
    const ev = (evidence[t.id] ?? '').trim();
    setBusy(t.id);
    try {
      await api.staypleComplete(t.id, ev, t.gate === 'human');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const unblock = async (t: StaypleTicket) => {
    setBusy(t.id);
    try {
      await api.staypleUnblock(t.id, 'Jeremy');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const park = async (e: StaypleEmployee) => {
    setBusy(e.id);
    try {
      if (e.status === 'parked') await api.staypleRehire(e.id);
      else await api.stayplePark(e.id, 'parked from the board');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const nameOf = (id: string | null) => view?.employees.find((e) => e.id === id)?.name ?? 'â€”';

  return (
    <div className="space-y-4">
      <header className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-4">
        <h2 className="text-lg font-semibold text-zinc-100">
          {view?.company.name ?? 'Stayple'}
          <span className="ml-2 text-[11px] font-normal text-zinc-500">HQ</span>
        </h2>
        <p className="mt-1 text-xs text-zinc-400">{view?.company.motto}</p>
        {view && (
          <div className="mt-3 flex flex-wrap gap-2 text-[11px]">
            <Badge tone="bg-emerald-500/15 text-emerald-300 ring-emerald-500/30">{view.counts.employees} active</Badge>
            <Badge tone="bg-zinc-500/15 text-zinc-400 ring-zinc-500/30">{view.counts.parked} parked</Badge>
            <Badge tone="bg-violet-500/15 text-violet-300 ring-violet-500/30">{view.counts.open} open work</Badge>
            <Badge tone="bg-amber-500/15 text-amber-300 ring-amber-500/30">{view.counts.gated} human-gated</Badge>
            <Badge tone="bg-sky-500/15 text-sky-300 ring-sky-500/30">{view.counts.done} done</Badge>
          </div>
        )}
      </header>

      {error && (
        <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-2 text-xs text-amber-200">{error}</div>
      )}

      {/* hire */}
      <section className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-4">
        <h3 className="text-sm font-medium text-zinc-200">Recruit</h3>
        <p className="mt-1 text-[11px] text-zinc-500">
          Any harness can join as an employee â€” Hermes, OpenClaw, Claude Code, Codex, Grok, Muse, local.
        </p>
        <div className="mt-3 flex flex-wrap items-end gap-2">
          <input value={hireName} onChange={(e) => setHireName(e.target.value)} placeholder="name"
            className="w-40 rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs text-zinc-200" />
          <select value={hireHarness} onChange={(e) => setHireHarness(e.target.value as typeof HARNESSES[number])}
            className="rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs text-zinc-200">
            {HARNESSES.map((h) => <option key={h} value={h}>{h}</option>)}
          </select>
          <input value={hireRole} onChange={(e) => setHireRole(e.target.value)} placeholder="role"
            className="w-40 rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs text-zinc-200" />
          <select value={hireDept} onChange={(e) => setHireDept(e.target.value)}
            className="rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs text-zinc-200">
            {(view?.company.departments ?? ['Engineering']).map((d) => <option key={d} value={d}>{d}</option>)}
          </select>
          <button type="button" disabled={busy === 'hire' || !hireName.trim()} onClick={() => void hire()}
            className="rounded-md bg-violet-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-violet-500 disabled:opacity-50">
            {busy === 'hire' ? 'Recruitingâ€¦' : 'Recruit'}
          </button>
        </div>
      </section>

      {/* roster */}
      <section className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-4">
        <h3 className="text-sm font-medium text-zinc-200">Org chart</h3>
        <div className="mt-2 divide-y divide-zinc-800/80">
          {(view?.employees ?? []).map((e) => (
            <div key={e.id} className="flex flex-wrap items-center gap-2 py-2 text-xs">
              <span className="w-32 font-medium text-zinc-200">{e.name}</span>
              <Badge tone="bg-violet-500/15 text-violet-300 ring-violet-500/30">{e.harness}</Badge>
              <span className="w-36 text-zinc-400">{e.role}</span>
              <span className="w-24 text-zinc-500">{e.department}</span>
              <Badge tone={e.status === 'active' ? 'bg-emerald-500/15 text-emerald-300 ring-emerald-500/30' : 'bg-zinc-500/15 text-zinc-400 ring-zinc-500/30'}>
                {e.status}
              </Badge>
              <button type="button" disabled={busy === e.id} onClick={() => void park(e)}
                className="ml-auto rounded-md border border-zinc-700 px-2 py-0.5 text-[11px] text-zinc-300 hover:bg-zinc-800 disabled:opacity-50">
                {e.status === 'parked' ? 'Back on the floor' : 'To the bench'}
              </button>
            </div>
          ))}
        </div>
      </section>

      {/* work */}
      <section className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-4">
        <h3 className="text-sm font-medium text-zinc-200">Work orders</h3>
        <p className="mt-1 text-[11px] text-zinc-500">
          Shipping needs a receipt. Spend / send / public post waits for the corner office to greenlight it.
        </p>
        <div className="mt-3 space-y-2">
          <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="work order title"
            className="w-full rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs text-zinc-200" />
          <textarea value={brief} onChange={(e) => setBrief(e.target.value)} placeholder="memo â€” what â€œshippedâ€ looks like"
            rows={2} className="w-full rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs text-zinc-200" />
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1 text-[11px] text-zinc-400">
              <input type="checkbox" checked={gate === 'human'} onChange={(e) => setGate(e.target.checked ? 'human' : 'none')} />
              needs corner-office sign-off (spend / send / post)
            </label>
            <select value={hireDept} onChange={(e) => setHireDept(e.target.value)}
              className="rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs text-zinc-200">
              {(view?.company.departments ?? ['Engineering']).map((d) => <option key={d} value={d}>{d}</option>)}
            </select>
            <button type="button" disabled={busy === 'ticket' || !title.trim()} onClick={() => void openTicket()}
              className="rounded-md bg-violet-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-violet-500 disabled:opacity-50">
              {busy === 'ticket' ? 'Openingâ€¦' : 'Open work order'}
            </button>
          </div>
        </div>

        <div className="mt-4 divide-y divide-zinc-800/80">
          {(view?.tickets ?? []).slice().reverse().map((t) => (
            <div key={t.id} className="space-y-1 py-2 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-zinc-200">{t.title}</span>
                <Badge tone={t.status === 'done' ? 'bg-emerald-500/15 text-emerald-300 ring-emerald-500/30' : 'bg-violet-500/15 text-violet-300 ring-violet-500/30'}>
                  {t.status}
                </Badge>
                {t.gate === 'human' && (
                  <Badge tone="bg-amber-500/15 text-amber-300 ring-amber-500/30">awaiting sign-off</Badge>
                )}
                <span className="text-zinc-500">desk: {nameOf(t.assigneeId)}</span>
              </div>
              {t.brief && <p className="text-[11px] text-zinc-500">{t.brief}</p>}
              {t.evidence && <p className="text-[11px] text-emerald-400">evidence: {t.evidence}</p>}
              {t.status !== 'done' && (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <select
                    value={t.assigneeId ?? ''}
                    onChange={(e) => {
                      const emp = view?.employees.find((x) => x.id === e.target.value) ?? null;
                      void assign(t, emp);
                    }}
                    className="rounded-md border border-zinc-700 bg-zinc-900 px-2 py-0.5 text-[11px] text-zinc-200"
                  >
                    <option value="">unassigned</option>
                    {(view?.employees ?? []).filter((e) => e.status === 'active').map((e) => (
                      <option key={e.id} value={e.id}>{e.name} Â· {e.harness}</option>
                    ))}
                  </select>
                  <input
                    value={evidence[t.id] ?? ''}
                    onChange={(e) => setEvidence((p) => ({ ...p, [t.id]: e.target.value }))}
                    placeholder="receipt to file"
                    className="w-56 rounded-md border border-zinc-700 bg-zinc-900 px-2 py-0.5 text-[11px] text-zinc-200"
                  />
                  <button type="button" disabled={busy === t.id || !(evidence[t.id] ?? '').trim()}
                    onClick={() => void complete(t)}
                    className="rounded-md border border-emerald-600 px-2 py-0.5 text-[11px] text-emerald-300 hover:bg-emerald-600/20 disabled:opacity-50">
                    Done + evidence
                  </button>
                  {t.gate === 'human' && (
                    <button type="button" disabled={busy === t.id} onClick={() => void unblock(t)}
                      className="rounded-md border border-amber-600 px-2 py-0.5 text-[11px] text-amber-300 hover:bg-amber-600/20 disabled:opacity-50">
                      Jeremy: yes, unblock
                    </button>
                  )}
                </div>
              )}
            </div>
          ))}
          {(view?.tickets ?? []).length === 0 && (
            <p className="py-3 text-[11px] text-zinc-600">Docket is empty. Open a work order â€” the floor is the point.</p>
          )}
        </div>
      </section>
    </div>
  );
}
