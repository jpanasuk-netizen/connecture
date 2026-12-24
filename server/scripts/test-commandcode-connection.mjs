import { randomUUID } from 'node:crypto';

const challenge = randomUUID().slice(0, 8);
const base = (process.env.CONNECTURE_URL || 'http://127.0.0.1:8765').replace(/\/+$/, '');

if (!process.env.COMMANDCODE_API_KEY) throw new Error('Set COMMANDCODE_API_KEY before running this test.');
if (!process.env.COMMANDCODE_MODEL) throw new Error('Set COMMANDCODE_MODEL before running this test.');

const request = async (path, init) => {
  const response = await fetch(`${base}${path}`, { ...init, signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`Connecture ${path} returned HTTP ${response.status}`);
  return response.json();
};

await request('/api/mesh/listen?seat=desk');
const sent = await request('/api/mesh/dm', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ from: 'desk', to: 'commandcode', topic: 'talk', text: `Respond with only this code: ${challenge}` }),
});
if (sent.queued || !sent.id) throw new Error('Connecture bus did not accept the test prompt.');

const deadline = Date.now() + 45_000;
while (Date.now() < deadline) {
  const inbox = await request('/api/mesh/listen?seat=desk&limit=200');
  const reply = inbox.messages?.find((message) =>
    message.from === 'commandcode' && message.to === 'desk' && message.replyTo === sent.id,
  );
  if (reply) {
    if (typeof reply.text !== 'string' || reply.text.trim() !== challenge) {
      throw new Error('Command Code did not return the requested challenge code; check the desk reply for details.');
    }
    console.log('Command Code replied through Connecture.');
    process.exit(0);
  }
  await new Promise((resolve) => setTimeout(resolve, 1000));
}
throw new Error('No Command Code reply appeared on the Connecture bus within 45 seconds.');
