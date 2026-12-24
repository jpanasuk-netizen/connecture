import { busAgents, busRegister } from './aibus.js';
import { seatNames } from './bus-mesh.js';
import { seatKey } from './seats.js';

export async function registerEngineering(active = seatNames(), read = busAgents, register = busRegister) {
  const present = new Set((await read()).agents.map((row) => seatKey(row.agent ?? '')));
  const seats = new Set(active.map(seatKey));
  const missing = ['commandcode', 'hermes-bot', 'kiro'].filter(
    (name) => seats.has(name) && !present.has(name),
  );
  await Promise.all(
    missing.map((name) =>
      register({ name, note: 'Connecture engineering inbox. Verify the client separately.' }),
    ),
  );
}
