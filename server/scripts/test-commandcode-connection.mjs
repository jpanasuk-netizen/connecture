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
  body: JSON.stringify({ from: 'desk', to: 'commandcode', topic: 'talk', text: 'Reply with a short greeting.' }),
});
if (sent.queued || !sent.id) throw new Error('Connecture bus did not accept the test prompt.');

const deadline = Date.now() + 45_000;
while (Date.now() < deadline) {
  const inbox = await request('/api/mesh/listen?seat=desk&limit=200');
  const reply = inbox.messages?.find((message) =>
    message.from === 'commandcode' && message.replyTo === sent.id,
  );
  if (reply) {
    if (typeof reply.text !== 'string' || !reply.text.trim() || reply.text.startsWith('Command Code:')) {
      throw new Error('Command Code did not return a usable text reply; check the desk reply for details.');
    }
    console.log('Command Code replied through Connecture.');
    process.exit(0);
  }
  await new Promise((resolve) => setTimeout(resolve, 1000));
}
throw new Error('No Command Code reply appeared on the Connecture bus within 45 seconds.');
