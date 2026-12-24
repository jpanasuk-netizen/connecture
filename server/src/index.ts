import { missionRouter } from './routes/missions.js';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cors from 'cors';
import { connectorsRouter } from './routes/connectors.js';
import { mspRouter } from './routes/msp.js';
import { mcpRouter } from './routes/mcp.js';
import { thunderbirdRouter } from './routes/thunderbird.js';
import { setupRouter } from './routes/setup.js';
import { busRouter } from './routes/bus.js';
import { inboxRouter } from './routes/inbox.js';
import { tokensRouter } from './routes/tokens.js';
import { systemRouter } from './routes/system.js';
import { staypleRouter } from './routes/stayple.js';
import { meshRouter } from './routes/mesh.js';
import { connectRouter } from './routes/connect.js';
import { uiPage, uiRouter } from './routes/ui.js';
import { createMessagesRouter } from './routes/messages.js';
import { messages, startMessages } from './messages/runtime.js';
import { delivery } from './services/delivery.js';
import { busLink } from './services/bus-link.js';
import { bootstrapSeats } from './services/bus-mesh.js';
import { publishDesktopKey } from './services/desktop-key.js';
import { DEFAULT_INTERVAL_MS as DEFAULT_ARCHIVE_MS, archive } from './services/bus-archive.js';
import { store } from './store.js';
import { CONNECTORS } from './registry.js';
import { customStore } from './custom.js';

const app = express();
const PORT = Number(process.env.PORT ?? 8765);

// Same-host only. Dev Vite on 5173 is allowed; anything else must be this
// server's own origin. A public bind is never intended — see app.listen below.
const ALLOWED_ORIGINS = new Set([
  `http://localhost:${PORT}`,
  `http://127.0.0.1:${PORT}`,
  'http://localhost:5173',
  'http://127.0.0.1:5173',
]);
app.use(
  cors({
    origin: (origin, cb) => {
      if (!origin || ALLOWED_ORIGINS.has(origin)) cb(null, true);
      else cb(null, false);
    },
  }),
);
app.use(express.json({ limit: '1mb' }));

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, service: 'connecture', version: '1.0.0', store: store.location });
});

app.use('/api/connectors', connectorsRouter);
app.use('/api/msp', mspRouter);
// MCP over streamable HTTP. Hosts mount this by name. Sessions we start get it
// from `config.mcpServers` on session/start; a Muse the user launched themselves
// has to have it in its own settings file instead — see routes/setup.ts.
app.use('/api/mcp', mcpRouter);
app.use('/api/thunderbird', thunderbirdRouter);
app.use('/api/setup', setupRouter);
// Read-only bus view, for agents that can fetch a URL but cannot mount MCP.
app.use('/api/bus', busRouter);
// Delivery: subscriptions, retained mail, and manual ticks. Local only — the
// gate publishes neither this nor anything else that shows one agent's inbox.
app.use('/api/inbox', inboxRouter);
// Token management and audit. Local only, for the reason in routes/tokens.ts.
app.use('/api/tokens', tokensRouter);
// The status board, and the one control for each part of the stack. Local only,
// and never published: this is the surface that can start and stop processes, so
// no token may reach it. See routes/system.ts.
app.use('/api/system', systemRouter);
// Stayple — the company. Local only, same rule as /system: hire/fire/complete
// never go through the publish gate.
app.use('/api/stayple', staypleRouter);
// Mesh: DMs, listen, SSE, bootstrap. Local only — same rule as inbox.
app.use('/api/mesh', meshRouter);
// Connect: the public join page (gate publishes /connect -> /api/connect/public)
// and the local approval desk at /api/connect/desk. See routes/connect.ts.
app.use('/api/connect', connectRouter);
// Messages: every seat, service and tenant as a conversation. Local only — the
// gate forwards none of it, and the tenant a caller names is believed for that
// reason alone. See routes/messages.ts.
app.use('/api/messages', createMessagesRouter(messages()));
app.use('/api/missions', missionRouter(messages().store.db, new Set([...ALLOWED_ORIGINS, 'http://localhost:8786', 'http://127.0.0.1:8786'])));
// The owner's console. Local only: the gate forwards neither /ui nor /api/ui.
app.use('/api/ui', uiRouter);
app.get('/ui', uiPage);

// Serve the built GUI from this process when it exists, so a deployment is one
// command and one port instead of two dev servers. Absent in development, where
// Vite serves the client and proxies /api here — hence the existence check
// rather than an unconditional mount.
const clientDist = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'client', 'dist');
if (existsSync(join(clientDist, 'index.html'))) {
  app.use(express.static(clientDist));
  // Anything not under /api is the app. Registered after the routers, so it can
  // only ever catch what they did not — a fallback that cannot shadow the API.
  app.use((req, res, next) => {
    if (req.method !== 'GET' || req.path.startsWith('/api/')) return next();
    res.sendFile(join(clientDist, 'index.html'));
  });
}

// Express 5 forwards async rejections here automatically.
app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error('[connecture] unhandled:', message);
  res.status(500).json({ error: message });
});

// Keep state.json in step with the registry. Connectors added at runtime count
// as known: pruning against the builtin registry alone would delete every added
// connector's credentials on each boot.
const knownIds = [...CONNECTORS.map((c) => c.id), ...customStore.ids()];
const pruned = store.prune(knownIds);
if (pruned.length > 0) {
  console.log(`pruned stale connector state: ${pruned.join(', ')}`);
}

// The bus has no push, so something has to look for new messages. With nobody
// subscribed a tick returns before reading the bus, so this is free when unused.
// Set CONNECTURE_DELIVERY_MS=0 to turn it off entirely.
const DELIVERY_MS = Number(process.env.CONNECTURE_DELIVERY_MS ?? 5_000);
delivery.start(Number.isFinite(DELIVERY_MS) ? DELIVERY_MS : 5_000);

// Store-and-forward: a send must not die because hermes-aibus blinked.
// Frames accepted into the outbox are filed immediately so the addressee
// hears them now, not when the bus comes back.
busLink.on('frame', (message) => {
  try {
    const filed = delivery.fileFrame(message);
    if (filed.added > 0) {
      console.log(`[mesh] filed ${filed.added} → ${filed.agents.join(', ')}`);
    }
  } catch (err) {
    console.error(`[mesh] fileFrame failed: ${err instanceof Error ? err.message : String(err)}`);
  }
});
busLink.start();
// After the link, so the conversation store hears every frame the link accepts
// from here on, and before the seats are bootstrapped so nothing is missed.
startMessages();
if (process.env.CONNECTURE_LOYAL === '1') {
  for (const agent of ['ChatGPT', 'loyal'])
    if (!delivery.get(agent)) delivery.subscribe({ agent, broadcasts: false });
}
const boot = bootstrapSeats();
if(process.env.CONNECTURE_LOYAL==='1'){
  void import('./services/engineering-seats.js').then(({registerEngineering})=>registerEngineering())
    .catch(()=>console.warn('Engineering bus registration incomplete. Local inboxes are still available.'));
}
if (boot.subscribed.length > 0) {
  console.log(`[mesh] subscribed ${boot.subscribed.join(', ')}`);
}

// Durable history. Unlike delivery this does not return early when nothing is
// subscribed: the bus's window is the only place a frame ever exists, so
// capturing only while someone happens to be watching would not be history. This
// is therefore the one place connecture reads the bus while idle.
const ARCHIVE_SETTING = (process.env.CONNECTURE_ARCHIVE ?? '').toLowerCase();
const ARCHIVE_MS = Number(process.env.CONNECTURE_ARCHIVE_MS ?? DEFAULT_ARCHIVE_MS);
const ARCHIVE_ON = !['off', '0', 'false'].includes(ARCHIVE_SETTING);
if (ARCHIVE_ON) archive.start(Number.isFinite(ARCHIVE_MS) ? ARCHIVE_MS : DEFAULT_ARCHIVE_MS);

try {
  const desktopKey = publishDesktopKey();
  if (desktopKey.path) {
    console.log(
      desktopKey.wrote
        ? `desktop key: wrote ${desktopKey.path}`
        : `desktop key: ${desktopKey.reason} ${desktopKey.path}`,
    );
  } else {
    console.log('desktop key: no Windows desktop found, muse.api.key was not written');
  }
} catch (err) {
  console.error(`desktop key: write failed (${err instanceof Error ? err.message : 'error'})`);
}

app.listen(PORT, '127.0.0.1', () => {
  console.log(`connecture server on http://127.0.0.1:${PORT}`);
  console.log(`state: ${store.location}`);
  console.log(
    DELIVERY_MS > 0
      ? `delivery: polling every ${DELIVERY_MS}ms (${delivery.list().length} subscribed)`
      : 'delivery: polling disabled',
  );
  console.log(
    ARCHIVE_ON
      ? `archive: capturing every ${ARCHIVE_MS}ms (${archive.status().kept} frame(s) kept)`
      : 'archive: capture disabled',
  );
});
