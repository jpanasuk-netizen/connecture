#!/usr/bin/env node
/**
 * stdio MCP transport for connecture.
 *
 * This is what an `.mcp.json` entry spawns:
 *   { "connecture": { "command": "node", "args": ["<path>/dist/mcp/stdio.js"] } }
 *
 * One JSON-RPC frame per line on stdin; one per line on stdout.
 * Nothing else may ever be written to stdout — it is the protocol channel.
 * Diagnostics go to stderr.
 */
import { busNotifications } from '../services/bus-notifications.js';
import { watchChat } from '../messages/notifications.js';
import { activeAgent, ingestFrame, messages, trackBus } from '../messages/runtime.js';
import { museAgent } from '../services/tokens.js';
import { busNoticeFrame, chatNoticeFrame, createMcpServer } from './server.js';

const server = createMcpServer();
trackBus();
// Use the same explicit per-process identity as the local inbox tools.
const agent = process.env.CONNECTURE_AGENT_NAME?.trim();
let notices = true;
const setNotices = agent ? (enabled: boolean) => { notices = enabled; } : undefined;
let stop: (() => void) | undefined;

let buffer = '';
process.stdin.setEncoding('utf8');

process.stdin.on('data', (chunk: string) => {
  buffer += chunk;
  let idx: number;
  while ((idx = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, idx).trim();
    buffer = buffer.slice(idx + 1);
    if (!line) continue;
    void dispatch(line);
  }
});

process.stdin.on('end', () => process.exit(0));
process.on('SIGTERM', () => process.exit(0));
process.on('SIGINT', () => process.exit(0));

async function dispatch(line: string): Promise<void> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    write({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32700, message: 'parse error' },
    });
    return;
  }
  try {
    const response = await server.handle(parsed, {
      agent, setNotices, museAgent: () => activeAgent(museAgent(process.env.CONNECTURE_AGENT_TOKEN)),
    });
    if (response) write(response);
    const method = (parsed as { method?: string } | null)?.method;
    if (agent && !stop && (method === 'notifications/initialized' || method === 'initialized')) {
      const stopBus = busNotifications.watch(agent, (notice, frame) => {
        ingestFrame(frame);
        if (notices) write(busNoticeFrame(notice));
      });
      const stopChat = watchChat(messages(), agent, true, (notice) => {
        if (notices) write(chatNoticeFrame(notice));
      });
      stop = () => { stopBus(); stopChat(); };
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`connecture-mcp: ${message}\n`);
    const id = (parsed as { id?: number | string })?.id ?? null;
    write({ jsonrpc: '2.0', id, error: { code: -32603, message } });
  }
}

function write(frame: unknown): void {
  process.stdout.write(JSON.stringify(frame) + '\n');
}

process.stderr.write(
  `connecture-mcp ${server.serverInfo.version} ready (protocol ${server.protocolVersion})\n`,
);
