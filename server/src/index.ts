import express from 'express';
import cors from 'cors';
import { connectorsRouter } from './routes/connectors.js';
import { mspRouter } from './routes/msp.js';
import { mcpRouter } from './routes/mcp.js';
import { thunderbirdRouter } from './routes/thunderbird.js';
import { store } from './store.js';
import { CONNECTORS } from './registry.js';

const app = express();
const PORT = Number(process.env.PORT ?? 8765);

app.use(cors());
app.use(express.json({ limit: '1mb' }));

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, service: 'connecture', store: store.location });
});

app.use('/api/connectors', connectorsRouter);
app.use('/api/msp', mspRouter);
// MCP over streamable HTTP. Hosts mount this by name, and Muse takes it from
// `config.mcpServers` on session/start (not from settings.json, which ignores
// entries outside its own strict shape).
app.use('/api/mcp', mcpRouter);
app.use('/api/thunderbird', thunderbirdRouter);

// Express 5 forwards async rejections here automatically.
app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error('[connecture] unhandled:', message);
  res.status(500).json({ error: message });
});

// Keep state.json in step with the registry.
const pruned = store.prune(CONNECTORS.map((c) => c.id));
if (pruned.length > 0) {
  console.log(`pruned stale connector state: ${pruned.join(', ')}`);
}

app.listen(PORT, '127.0.0.1', () => {
  console.log(`connecture server on http://127.0.0.1:${PORT}`);
  console.log(`state: ${store.location}`);
});
