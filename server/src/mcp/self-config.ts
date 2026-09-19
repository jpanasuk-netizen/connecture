import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SessionMcpServerConfig } from '../protocol.js';

/** The server name Muse namespaces our tools under: `mcp__connecture__<tool>`. */
export const CONNECTURE_MCP_NAME = 'connecture';

/**
 * Where the stdio MCP entrypoint is. Resolved from the server root so it is
 * correct both under `tsx` (src/) and from a build (dist/).
 */
export function stdioEntrypoint(): string {
  const serverRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
  return join(serverRoot, 'dist', 'mcp', 'stdio.js');
}

/**
 * The real-shaped `SessionMcpServerConfig` for connecture itself.
 *
 * This is the sanctioned mount path (MSP ADR 32760 D1): `mcpServers` is a
 * config member of `session/start` and `session/resume`. It is deliberately
 * NOT written into Muse's `settings.json` — that surface has a strict shape
 * validator and silently ignores entries it does not recognize.
 *
 * `mode: 'optional'` is the right posture for a local convenience connector:
 * if connecture is not running, sessions still start.
 */
export function connectureMcpServer(opts: {
  port: number;
  transport?: 'streamableHttp' | 'stdio';
}): SessionMcpServerConfig {
  if (opts.transport === 'stdio') {
    return {
      transport: 'stdio',
      command: process.execPath,
      args: [stdioEntrypoint()],
      // Our stdio server emits newline-delimited JSON; pin it rather than
      // rely on auto-detection.
      framing: 'lineDelimitedJson',
      mode: 'optional',
    };
  }
  return {
    transport: 'streamableHttp',
    url: `http://127.0.0.1:${opts.port}/api/mcp`,
    mode: 'optional',
  };
}

/** The full `config` object handed to `session/start`. */
export function sessionConfigWithConnecture(opts: {
  port: number;
  transport?: 'streamableHttp' | 'stdio';
  /** Extra MCP servers to mount alongside connecture. */
  extra?: Record<string, SessionMcpServerConfig>;
}): { mcpServers: Record<string, SessionMcpServerConfig> } {
  return {
    mcpServers: {
      [CONNECTURE_MCP_NAME]: connectureMcpServer(opts),
      ...(opts.extra ?? {}),
    },
  };
}

/** Whether the stdio entrypoint has been built yet (it needs `npm run build`). */
export function stdioEntrypointReady(): boolean {
  return existsSync(stdioEntrypoint());
}
