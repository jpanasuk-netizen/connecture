import { busAgents, busRegister } from './aibus.js';
import { seatKey, SEATS } from './seats.js';
import { MUSE_SEATS } from './muse-seats.js';
import { stayple } from './stayple.js';
import { hiddenAgents } from './bus-summary.js';

const standard = new Set([
  'commandcode',
  'hermes-bot',
  'kiro',
  'openai',
  'chatgpt',
  'grok',
  ...MUSE_SEATS.map((x) => x.seat),
  ...SEATS.filter((x) => x.grokButton).map((x) => x.seat),
]);

export function managedSeats(employees = stayple.view().employees) {
  const hidden = new Set(hiddenAgents().map(seatKey));
  const names = new Map<string, string>();
  for (const emp of employees) {
    if (emp.status !== 'active' || !emp.busName) continue;
    const id = seatKey(emp.busName);
    if (!hidden.has(id) && (standard.has(id) || emp.harness === 'grok')) names.set(id, emp.busName);
  }
  return [...names.values()];
}

export async function registerEngineering(active = managedSeats(), read = busAgents, register = busRegister) {
  const present = new Set((await read()).agents.map((row) => seatKey(row.agent ?? '')));
  const missing = [...new Set(active.map(seatKey))].filter((name) => !present.has(name));
  // A failure on one client must not prevent checking the rest.
  let failed = 0;
  for (const name of missing) {
    try {
      await register({ name, note: 'Connecture bus inbox. Verify the client separately.' });
    } catch {
      failed++;
    }
  }
  if (failed) throw Error('Some bus registrations failed');
}
