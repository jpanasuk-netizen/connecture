import type { Data } from './Headquarters';
import type { View } from './MissionControl';
import { reviewTargets } from './approval';
export function readiness(a: View['agents'][number], online: boolean) {
  if (a.busy) return 'Working';
  if (!a.direct && !online) return 'Bus offline';
  if (!a.ready) return 'Unavailable';
  if (a.error) return 'Check failed';
  if (a.success && Date.now() - a.success < 300000) return 'Online';
  if (a.seen && Date.now() - a.seen < 300000) return 'Seen on bus';
  if (a.registered === false) return 'Unregistered';
  return 'Unverified';
}
export function FleetChecks({
  view,
  h,
  run,
}: {
  view: View;
  h: Data;
  run: (action: string, p: object) => Promise<any>;
}) {
  const sample = h.world?.checks[0];
  return (
    <section className="cq-world">
      <header>
        <h2>Fleet checks</h2>
        <small>{view.agents.filter((x) => x.certified).length} seats have passed a reply challenge</small>
      </header>
      <p>
        Connecture Bus · port {view.busPort ?? 'unknown'} · {view.online ? 'Authenticated' : 'Unavailable'} ·{' '}
        {view.agents.filter((a) => a.registered).length} registered bus seats
      </p>
      {!view.online && (
        <p>
          Compare Connecture Bus settings with the service’s AIBUS_PORT. The default is 8787. Hermes can be
          offline independently.
        </p>
      )}
      <article>
        <h3>Local certification</h3>
        <p>Samples host services and requests one randomized reply from Loyal. No remote model calls.</p>
        <button disabled={h.paused} onClick={() => run('studio', { bridge: true, op: 'check', probe: true })}>
          Run local checks
        </button>
        {sample && (
          <>
            <p>
              {new Date(sample.at).toLocaleString()} ·{' '}
              {sample.probe?.ready
                ? 'Loyal verified'
                : sample.probe
                  ? 'Challenge failed or blocked'
                  : 'No reply check'}{' '}
              · Oracle {sample.oracle ? 'found' : 'missing'} · Search{' '}
              {sample.search ? 'configured' : 'unavailable'}
            </p>
            <p>
              {sample.windows &&
                'Windows CPU ' + sample.windows.cpu + '% · ' + sample.windows.freeMiB + ' MiB free · '}
              {sample.pressure || 'No pressure reported'} · {sample.gpu.join(' / ')}
            </p>
          </>
        )}
      </article>
      <p>
        Registration, recent traffic and a verified reply are separate signals. A challenge verifies a
        response only. Provider checks can consume paid tokens.
      </p>
      <div className="cq-rooms">
        {view.agents.map((a) => (
          <article key={a.id}>
            <small>{readiness(a, view.online)}</small>
            <h3>{a.name}</h3>
            <p>{a.role?.owns || a.id}</p>
            <p>
              Last challenge passed · {a.certified ? new Date(a.certified).toLocaleString() : 'No record'}
            </p>
            {a.error && <p>{a.error}</p>}
            <button
              disabled={!a.ready || a.busy || h.paused || (!a.id.startsWith('local:') && h.studio.offline)}
              onClick={() => {
                if (
                  reviewTargets(
                    [a.id],
                    'Return one random code',
                    'Verify reply delivery. No project data is included.',
                  )
                )
                  run('test', { id: a.id });
              }}
            >
              Check reply
            </button>
          </article>
        ))}
      </div>
    </section>
  );
}
