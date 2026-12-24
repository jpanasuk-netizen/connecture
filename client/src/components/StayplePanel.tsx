import { useCallback, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { api } from '../api';
import { MuseBoard } from './MuseBoard';
import type { StaypleEmployee, StaypleTicket, StaypleView } from '../types';

/**
 * Stayple board.
 *
 * Mission and goals sit above the work. The org strip is reporting lines, and
 * each seat is live only when the wire has seen them. Checkout is one seat:
 * a ticket already in progress cannot be taken by a second one.
 */

const HARNESSES = ['hermes', 'openclaw', 'claude-code', 'commandcode', 'codex', 'grok', 'muse', 'devin', 'mimo', 'local', 'custom'] as const;

function Badge({ tone, children }: { tone: string; children: ReactNode }) {
  return (
    <span className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-medium ring-1 ring-inset ${tone}`}>
      {children}
    </span>
  );
}

function seenLabel(iso: string | null): string {
  if (!iso) return 'no frame';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return 'no frame';
  const min = Math.max(0, Math.round((Date.now() - ms) / 60_000));
  if (min < 1) return 'just now';
  if (min < 60) return `${min}m ago`;
  const hr = Math.round(min / 60);
  if (hr < 48) return `${hr}h ago`;
  return `${Math.round(hr / 24)}d ago`;
}

function SeatChip({
  employee,
  pulse,
  seen,
}: {
  employee: StaypleEmployee;
  pulse: 'live' | 'silent';
  seen: string | null;
}) {
  const live = pulse === 'live';
  return (
    <div className={`flex items-center gap-2 rounded-lg border border-zinc-800 bg-black/40 px-2.5 py-1.5 ${live ? 'glow-teal' : ''}`}>
      <span className={live ? 'pulse-dot' : 'h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400/80'} />
      <div className="min-w-0">
        <div className="truncate text-xs font-medium text-zinc-100">
          {employee.name}
          {employee.status === 'parked' ? <span className="ml-1 text-[10px] text-zinc-500">bench</span> : null}
        </div>
        <div className="mono text-[10px] uppercase tracking-wider text-zinc-500">
          {employee.role}
          {' · '}
          <span className={live ? 'text-teal-300' : 'text-amber-300'}>{live ? 'live' : 'silent'}</span>
          {' · '}
          {seenLabel(seen)}
        </div>
      </div>
    </div>
  );
}

function OrgStrip({ view }: { view: StaypleView }) {
  const byId = new Map(view.employees.map((e) => [e.id, e]));
  const wire = new Map(view.wire.seats.map((s) => [s.employeeId, s]));
  const shown = view.employees.filter((e) => e.status !== 'retired');

  const childrenOf = (id: string, trail: Set<string>) =>
    shown.filter((e) => e.reportsTo === id && !trail.has(e.id));

  const isRoot = (e: StaypleEmployee) => {
    if (!e.reportsTo || e.reportsTo === e.id) return true;
    const boss = byId.get(e.reportsTo);
    if (!boss || boss.status === 'retired') return true;
    const seen = new Set<string>([e.id]);
    let cursor: StaypleEmployee | undefined = boss;
    while (cursor) {
      if (seen.has(cursor.id)) {
        const names = [...seen].map((id) => byId.get(id)?.name ?? id);
        names.sort((a, b) => a.localeCompare(b));
        return e.name === names[0];
      }
      seen.add(cursor.id);
      if (!cursor.reportsTo) return false;
      const next: StaypleEmployee | undefined = byId.get(cursor.reportsTo);
      if (!next || next.status === 'retired') return false;
      cursor = next;
    }
    return true;
  };

  const roots = shown.filter(isRoot);

  const chip = (e: StaypleEmployee) => {
    const pulse = wire.get(e.id);
    return <SeatChip employee={e} pulse={pulse?.pulse ?? 'silent'} seen={pulse?.lastSeenAt ?? null} />;
  };

  const branch = (e: StaypleEmployee, trail: string[]): ReactNode => {
    const kids = childrenOf(e.id, new Set([...trail, e.id]));
    return (
      <div key={e.id} className="flex items-center gap-2">
        {chip(e)}
        {kids.length > 0 && (
          <div className="flex flex-col gap-1.5 border-l border-teal-400/30 pl-2">
            {kids.map((child) => (
              <div key={child.id} className="flex items-center gap-1.5">
                <span className="mono text-[10px] text-teal-400/50">├</span>
                {branch(child, [...trail, e.id])}
              </div>
            ))}
          </div>
        )}
      </div>
    );
  };

  return (
    <section className="wire-panel p-4">
      <div className="flex flex-wrap items-baseline gap-3">
        <h3 className="text-sm font-semibold tracking-wide text-zinc-100">Reporting line</h3>
        <p className="mono text-[10px] uppercase tracking-[0.18em] text-zinc-500">
          wire · {view.wire.source} · live means a frame inside {Math.round(view.wire.liveWindowMs / 60_000)}m
        </p>
      </div>
      <div className="mt-3 flex gap-4 overflow-x-auto pb-1">{roots.map((root) => branch(root, []))}</div>
    </section>
  );
}

export function StayplePanel() {
  const [view, setView] = useState<StaypleView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [hireName, setHireName] = useState('');
  const [hireHandle, setHireHandle] = useState('');
  const [hireHarness, setHireHarness] = useState<(typeof HARNESSES)[number]>('hermes');
  const [hireRole, setHireRole] = useState('');
  const [hireDept, setHireDept] = useState('Engineering');
  const [title, setTitle] = useState('');
  const [brief, setBrief] = useState('');
  const [gate, setGate] = useState<'none' | 'human'>('none');
  const [goalId, setGoalId] = useState('');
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
        busName: hireHandle.trim() || null,
        harness: hireHarness,
        role: hireRole,
        department: hireDept,
      });
      setHireName('');
      setHireHandle('');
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
      await api.staypleOpenTicket({
        title: title.trim(),
        brief,
        department: hireDept,
        gate,
        goalId: goalId || null,
      });
      setTitle('');
      setBrief('');
      setGate('none');
      setGoalId('');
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

  const checkout = async (t: StaypleTicket, assigneeId: string) => {
    if (!assigneeId) return;
    setBusy(t.id);
    try {
      await api.staypleCheckout(t.id, assigneeId);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const pointGoal = async (t: StaypleTicket, next: string) => {
    setBusy(t.id);
    try {
      await api.staypleGoal(t.id, next || null);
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

  const linkAgent = async (employee: StaypleEmployee, handle: string) => {
    if (!handle.trim()) return;
    setBusy(employee.id);
    try {
      await api.staypleLink(employee.id, handle.trim());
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

  const nameOf = (id: string | null) => view?.employees.find((e) => e.id === id)?.name ?? '—';
  const goalOf = (id: string | null) => view?.goals.find((g) => g.id === id)?.title ?? null;
  const liveCount = view?.wire.seats.filter((s) => s.pulse === 'live').length ?? 0;
  const silentCount = view?.wire.seats.filter((s) => s.pulse === 'silent').length ?? 0;
  const active = (view?.employees ?? []).filter((e) => e.status === 'active');

  return (
    <div className="space-y-4">
      <header className="wire-panel glow-teal p-4">
        <div className="mono text-[10px] uppercase tracking-[0.22em] text-teal-300/80">Stayple · company</div>
        <a className="float-right text-sm text-teal-300" href="#missions">Mission Control →</a>
        <h2 className="mt-1 text-lg font-semibold text-zinc-100">{view?.company.name ?? 'Stayple'}</h2>
        <p className="mt-1 text-sm text-zinc-200">{view?.company.mission ?? 'Loading the mission…'}</p>
        <p className="mt-1 text-[11px] text-zinc-500">{view?.company.motto}</p>
        {view && (
          <div className="mt-3 flex flex-wrap gap-2 text-[11px]">
            <Badge tone="bg-teal-400/15 text-teal-200 ring-teal-400/30">{liveCount} live</Badge>
            <Badge tone="bg-amber-500/15 text-amber-300 ring-amber-500/30">{silentCount} silent</Badge>
            <Badge tone="bg-teal-400/10 text-teal-100 ring-teal-400/20">{view.counts.employees} active</Badge>
            <Badge tone="bg-zinc-500/15 text-zinc-400 ring-zinc-500/30">{view.counts.parked} parked</Badge>
            <Badge tone="bg-zinc-500/15 text-zinc-300 ring-zinc-500/30">{view.counts.open} open</Badge>
            <Badge tone="bg-amber-500/15 text-amber-300 ring-amber-500/30">{view.counts.gated} human-gated</Badge>
            <Badge tone="bg-teal-400/10 text-teal-200 ring-teal-400/20">{view.counts.done} shipped</Badge>
          </div>
        )}
      </header>

      {view && <MuseBoard log={view.log} />}

      {error && (
        <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-2 text-xs text-amber-200">{error}</div>
      )}

      {view && (
        <section className="wire-panel p-4">
          <h3 className="text-sm font-semibold tracking-wide text-amber-200">Goals</h3>
          <ul className="mt-2 space-y-1.5">
            {view.goals.map((g) => {
              const n = view.tickets.filter((t) => t.goalId === g.id && t.status !== 'done').length;
              return (
                <li key={g.id} className="flex flex-wrap items-baseline gap-2 text-xs">
                  <span className="mono text-amber-300">▸</span>
                  <span className="font-medium text-zinc-100">{g.title}</span>
                  <span className="text-zinc-500">{g.detail}</span>
                  <span className="mono text-[10px] text-zinc-600">{n} open</span>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {view && <OrgStrip view={view} />}

      <section className="wire-panel p-4">
        <h3 className="text-sm font-medium text-zinc-200">Recruit</h3>
        <p className="mt-1 text-[11px] text-zinc-500">Add the agent’s local handle to connect it to Messages and the AI Watercooler. Bind its own token in <a className="text-teal-300 underline" href="#setup">Setup</a>.</p>
        <div className="mt-3 flex flex-wrap items-end gap-2">
          <input
            value={hireName}
            onChange={(e) => setHireName(e.target.value)}
            placeholder="name"
            className="w-40 rounded-md border border-zinc-700 bg-black/40 px-2 py-1 text-xs text-zinc-200"
          />
          <input
            value={hireHandle}
            onChange={e => setHireHandle(e.target.value)}
            maxLength={48} aria-label="New agent handle"
            placeholder="agent handle (optional)"
            className="w-44 rounded-md border border-zinc-700 bg-black/40 px-2 py-1 text-xs text-zinc-200"
          />
          <select
            value={hireHarness}
            onChange={(e) => setHireHarness(e.target.value as (typeof HARNESSES)[number])}
            className="rounded-md border border-zinc-700 bg-black/40 px-2 py-1 text-xs text-zinc-200"
          >
            {HARNESSES.map((h) => (
              <option key={h} value={h}>
                {h}
              </option>
            ))}
          </select>
          <input
            value={hireRole}
            onChange={(e) => setHireRole(e.target.value)}
            placeholder="role"
            className="w-40 rounded-md border border-zinc-700 bg-black/40 px-2 py-1 text-xs text-zinc-200"
          />
          <select
            value={hireDept}
            onChange={(e) => setHireDept(e.target.value)}
            className="rounded-md border border-zinc-700 bg-black/40 px-2 py-1 text-xs text-zinc-200"
          >
            {(view?.company.departments ?? ['Engineering']).map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={busy === 'hire' || !hireName.trim()}
            onClick={() => void hire()}
            className="rounded-md bg-teal-400/90 px-3 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-teal-300 disabled:opacity-40"
          >
            {busy === 'hire' ? 'Recruiting…' : 'Recruit'}
          </button>
        </div>
        <div className="mt-3 divide-y divide-zinc-800/80">
          {(view?.employees ?? []).map((e) => (
            <div key={e.id} className="flex flex-wrap items-center gap-2 py-2 text-xs">
              <span className="w-32 font-medium text-zinc-200">{e.name}</span>
              {e.busName ? <code className="text-teal-200">@{e.busName}</code> : e.status === 'active' && (
                <form className="flex gap-2" onSubmit={event => {
                  event.preventDefault();
                  void linkAgent(e, String(new FormData(event.currentTarget).get('handle') ?? ''));
                }}>
                  <input required maxLength={48} name="handle" aria-label={`Agent handle for ${e.name}`} placeholder="agent handle"
                    className="w-32 rounded border border-zinc-700 bg-black/40 px-2 py-1"/>
                  <button type="submit" disabled={busy === e.id} className="text-teal-300">Link agent</button>
                </form>
              )}
              <Badge tone="bg-teal-400/10 text-teal-200 ring-teal-400/25">{e.harness}</Badge>
              <span className="w-36 text-zinc-400">{e.role}</span>
              <span className="text-zinc-500">reports to {nameOf(e.reportsTo)}</span>
              <Badge
                tone={
                  e.status === 'active'
                    ? 'bg-teal-400/15 text-teal-200 ring-teal-400/30'
                    : 'bg-zinc-500/15 text-zinc-400 ring-zinc-500/30'
                }
              >
                {e.status}
              </Badge>
              <button
                type="button"
                disabled={busy === e.id}
                onClick={() => void park(e)}
                className="ml-auto rounded-md border border-zinc-700 px-2 py-0.5 text-[11px] text-zinc-300 hover:bg-zinc-800 disabled:opacity-50"
              >
                {e.status === 'parked' ? 'Back on the floor' : 'To the bench'}
              </button>
            </div>
          ))}
        </div>
      </section>

      <section className="wire-panel p-4">
        <h3 className="text-sm font-medium text-zinc-200">Work orders</h3>
        <p className="mt-1 text-[11px] text-zinc-500">
          One seat checks out. In progress stays with that seat. Shipping needs a receipt. Spend, send, and public post wait for a greenlight.
        </p>
        <div className="mt-3 space-y-2">
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="work order title"
            className="w-full rounded-md border border-zinc-700 bg-black/40 px-2 py-1 text-xs text-zinc-200"
          />
          <textarea
            value={brief}
            onChange={(e) => setBrief(e.target.value)}
            placeholder="memo — what shipped looks like"
            rows={2}
            className="w-full rounded-md border border-zinc-700 bg-black/40 px-2 py-1 text-xs text-zinc-200"
          />
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1 text-[11px] text-zinc-400">
              <input type="checkbox" checked={gate === 'human'} onChange={(e) => setGate(e.target.checked ? 'human' : 'none')} />
              needs corner-office sign-off (spend / send / post)
            </label>
            <select
              value={goalId}
              onChange={(e) => setGoalId(e.target.value)}
              className="rounded-md border border-zinc-700 bg-black/40 px-2 py-1 text-xs text-zinc-200"
            >
              <option value="">no goal</option>
              {(view?.goals ?? []).map((g) => (
                <option key={g.id} value={g.id}>
                  {g.title}
                </option>
              ))}
            </select>
            <select
              value={hireDept}
              onChange={(e) => setHireDept(e.target.value)}
              className="rounded-md border border-zinc-700 bg-black/40 px-2 py-1 text-xs text-zinc-200"
            >
              {(view?.company.departments ?? ['Engineering']).map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={busy === 'ticket' || !title.trim()}
              onClick={() => void openTicket()}
              className="rounded-md bg-amber-400/90 px-3 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-amber-300 disabled:opacity-40"
            >
              {busy === 'ticket' ? 'Opening…' : 'Open work order'}
            </button>
          </div>
        </div>

        <div className="mt-4 divide-y divide-zinc-800/80">
          {(view?.tickets ?? [])
            .slice()
            .reverse()
            .map((t) => {
              const locked = t.status === 'in_progress' && Boolean(t.assigneeId);
              return (
                <div key={t.id} className="space-y-1 py-2 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-zinc-200">{t.title}</span>
                    <Badge
                      tone={
                        t.status === 'done'
                          ? 'bg-teal-400/15 text-teal-200 ring-teal-400/30'
                          : t.status === 'in_progress'
                            ? 'bg-amber-500/15 text-amber-200 ring-amber-500/30'
                            : 'bg-zinc-500/15 text-zinc-300 ring-zinc-500/30'
                      }
                    >
                      {t.status === 'in_progress' ? 'checked out' : t.status}
                    </Badge>
                    {t.gate === 'human' && (
                      <Badge tone="bg-amber-500/15 text-amber-300 ring-amber-500/30">awaiting sign-off</Badge>
                    )}
                    <span className="text-zinc-500">desk: {nameOf(t.assigneeId)}</span>
                    {goalOf(t.goalId) && <span className="text-amber-200/80">goal: {goalOf(t.goalId)}</span>}
                  </div>
                  {t.brief && <p className="text-[11px] text-zinc-500">{t.brief}</p>}
                  {t.evidence && <p className="text-[11px] text-teal-300">evidence: {t.evidence}</p>}
                  {locked && (
                    <p className="mono text-[10px] uppercase tracking-wider text-amber-300/90">
                      locked to {nameOf(t.assigneeId)} — a second seat cannot check this out
                    </p>
                  )}
                  {t.status !== 'done' && (
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <select
                        value={t.assigneeId ?? ''}
                        disabled={locked || busy === t.id}
                        onChange={(e) => {
                          const emp = view?.employees.find((x) => x.id === e.target.value) ?? null;
                          void assign(t, emp);
                        }}
                        className="rounded-md border border-zinc-700 bg-black/40 px-2 py-0.5 text-[11px] text-zinc-200 disabled:opacity-50"
                      >
                        <option value="">unassigned</option>
                        {active.map((e) => (
                          <option key={e.id} value={e.id}>
                            {e.name} · {e.harness}
                          </option>
                        ))}
                      </select>
                      {!locked && (
                        <button
                          type="button"
                          disabled={busy === t.id || !t.assigneeId}
                          onClick={() => void checkout(t, t.assigneeId ?? '')}
                          className="rounded-md border border-teal-500/40 px-2 py-0.5 text-[11px] text-teal-200 hover:bg-teal-500/10 disabled:opacity-40"
                        >
                          Check out
                        </button>
                      )}
                      <select
                        value={t.goalId ?? ''}
                        disabled={busy === t.id}
                        onChange={(e) => void pointGoal(t, e.target.value)}
                        className="rounded-md border border-zinc-700 bg-black/40 px-2 py-0.5 text-[11px] text-zinc-200"
                      >
                        <option value="">no goal</option>
                        {(view?.goals ?? []).map((g) => (
                          <option key={g.id} value={g.id}>
                            {g.title}
                          </option>
                        ))}
                      </select>
                      <input
                        value={evidence[t.id] ?? ''}
                        onChange={(e) => setEvidence((p) => ({ ...p, [t.id]: e.target.value }))}
                        placeholder="receipt to file"
                        className="w-56 rounded-md border border-zinc-700 bg-black/40 px-2 py-0.5 text-[11px] text-zinc-200"
                      />
                      <button
                        type="button"
                        disabled={busy === t.id || !(evidence[t.id] ?? '').trim()}
                        onClick={() => void complete(t)}
                        className="rounded-md border border-teal-600 px-2 py-0.5 text-[11px] text-teal-300 hover:bg-teal-600/20 disabled:opacity-50"
                      >
                        Done + evidence
                      </button>
                      {t.gate === 'human' && (
                        <button
                          type="button"
                          disabled={busy === t.id}
                          onClick={() => void unblock(t)}
                          className="rounded-md border border-amber-600 px-2 py-0.5 text-[11px] text-amber-300 hover:bg-amber-600/20 disabled:opacity-50"
                        >
                          Jeremy: yes, unblock
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          {(view?.tickets ?? []).length === 0 && (
            <p className="py-3 text-[11px] text-zinc-600">Docket is empty. Open a work order — the floor is the point.</p>
          )}
        </div>
      </section>
    </div>
  );
}
