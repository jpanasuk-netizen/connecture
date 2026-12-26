// Local service certification. No remote challenge, agent registration or web query.
import { execFileSync } from 'node:child_process';
const port = Number(process.env.PORT || 8765);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid port');
const base = 'http://127.0.0.1:' + port + '/api/missions';
async function load(path = '', body) {
  const r = await fetch(base + path, {
    headers: { 'X-Connecture-Control': '1', 'Content-Type': 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(160000),
    ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
  });
  if (!r.ok) throw Error('Mission Control HTTP ' + r.status);
  return r.json();
}
try {
  const before = await load('/hq');
  const probe = process.argv.includes('--probe');
  const plan = process.argv.includes('--plan');
  const view = await load();
  if ((probe || plan) && !view.agents.some((a) => a.id.startsWith('local:Loyal 6GB')))
    throw Error('Start Loyal in OfflineAI-Hub before probing');
  await load('', { action: 'studio', bridge: true, op: 'check', probe });
  let planVerified = false;
  if (plan) {
    try {
      const { result } = await load('', {
        action: 'studio', bridge: true, op: 'propose',
        goal: 'Draft a local checklist for a desktop health review. Use only Loyal. Do not run checks.',
      });
      planVerified = Array.isArray(result) && result.length > 0 && result.length <= 8 &&
        result.every((step) => step.condition === 'approved' && !step.approved && step.agent.startsWith('local:Loyal 6GB'));
    } catch { /* Keep the remaining diagnostic results on planning failure. */ }
  }
  const after = await load('/hq');
  const sample = after.world.checks[0];
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const checks = {
    revision: sample.native?.revision === head,
    api: !!sample.native?.api,
    client: !!sample.native?.client,
    gate: !!sample.native?.gate,
    busAuthenticated: !!view.online,
    oracle: sample.oracle,
    search: sample.search,
    loyalHealth: sample.loyal,
    remoteMeterUnchanged: before.meter.day === after.meter.day && before.meter.calls === after.meter.calls,
    retiredAbsent: !view.agents.some((a) =>
      /^(xiaomi)?mimo(desktop)?$/.test(a.id.toLowerCase().replace(/[^a-z]/g, '')),
    ),
    ...(plan ? { planVerified } : {}),
    ...(probe ? { replyVerified: sample.probe?.ready === true } : {}),
  };
  console.log(
    JSON.stringify(
      {
        head,
        checks,
        busPort: view.busPort,
        seats: view.agents.length,
        previouslyChallenged: view.agents.filter((a) => a.certified).length,
        pressure: sample.pressure || null,
        probeMs: sample.probe?.ms,
      },
      null,
      2,
    ),
  );
  if (!Object.values(checks).every(Boolean)) process.exitCode = 1;
} catch (error) {
  console.error('Certification incomplete.', error.message);
  process.exitCode = 1;
}
