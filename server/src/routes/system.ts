import { Router } from 'express';
import { BUILTIN_TOOLS } from '../mcp/tools.js';
import { stdioEntrypointReady } from '../mcp/self-config.js';
import { delivery } from '../services/delivery.js';
import { archive } from '../services/bus-archive.js';
import { inspectMuseSettings } from '../services/muse-setup.js';
import {
  busCommand,
  busPart,
  busPort,
  clearManagedPid,
  gateCommand,
  gatePart,
  gatePort,
  pidAlive,
  probeTunnel,
  publicUrl,
  startDetached,
  stopManaged,
  systemView,
  waitForExit,
  waitForPortClosed,
  waitForPortOpen,
  type SystemView,
} from '../services/system.js';

/**
 * The status board and its controls.
 *
 * Local only, and deliberately so: the gate publishes `/api/mcp` and `/bus` and
 * nothing else, so no request arriving through the tunnel can reach this router.
 * That matters more here than anywhere else in the server — this is the one
 * surface that starts and stops processes on the host, and it is the one surface
 * a token must never be able to reach.
 *
 * The write routes take an action *name*, never a command. What actually runs is
 * resolved on this machine in `services/system.ts`.
 */

export const systemRouter: Router = Router();

const STARTED_AT = Date.now();
const PORT = Number(process.env.PORT ?? 8765);

/** The MCP tools the mount carries, so the board can say how many are reachable. */
const TOOL_COUNT = BUILTIN_TOOLS.length;

/** Everything the board reads, gathered here so the service stays injectable. */
function view(): Promise<SystemView> {
  return systemView({
    bus: busPart,
    gate: gatePart,
    publicUrl,
    tunnel: probeTunnel,
    delivery: () => {
      const status = delivery.status();
      return {
        running: status.running,
        intervalMs: status.intervalMs,
        pending: delivery.pending().reduce((sum, a) => sum + a.pending, 0),
      };
    },
    archive: () => {
      const status = archive.status();
      return { running: status.running, kept: status.kept, capacity: status.capacity };
    },
    mcpUrl: `http://127.0.0.1:${PORT}/api/mcp`,
    stdioReady: stdioEntrypointReady(),
    muse: () => {
      const settings = inspectMuseSettings();
      return { mounted: settings.mounted, path: settings.path };
    },
    port: PORT,
    startedAt: STARTED_AT,
  });
}

systemRouter.get('/', async (_req, res) => {
  try {
    res.json(await view());
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

/** The parts with a control, and how each one is probed once it is up. */
const PARTS = {
  bus: {
    port: busPort,
    command: busCommand,
    /** A substring of the process's own command line, for the pid check. */
    needle: 'bus_server.py',
    /** The port takes a moment to appear, so give the probe room. */
    startTimeoutMs: 12_000,
    unknownCommand:
      'connecture does not know how to start the bus on this machine — set CONNECTURE_BUS_START',
  },
  gate: {
    port: gatePort,
    command: gateCommand,
    needle: 'mcp-gate',
    startTimeoutMs: 8_000,
    unknownCommand: 'the gate script could not be found in this checkout',
  },
} as const;

type PartId = keyof typeof PARTS;
type Action = 'start' | 'stop' | 'restart';

const ACTIONS: readonly Action[] = ['start', 'stop', 'restart'];

function isPart(value: string): value is PartId {
  return value in PARTS;
}

function isAction(value: string): value is Action {
  return (ACTIONS as readonly string[]).includes(value);
}

systemRouter.post('/:part/:action', async (req, res) => {
  const { part, action } = req.params as { part: string; action: string };
  if (!isPart(part) || !isAction(action)) {
    res.status(404).json({ error: `no such control: ${part}/${action}` });
    return;
  }

  const config = PARTS[part];
  const label = part === 'bus' ? 'the bus' : 'the gate';

  try {
    if (action === 'stop' || action === 'restart') {
      const result = stopManaged(part, config.needle);
      if (!result.stopped) {
        // A part someone else started is not this panel's to kill, and saying so
        // is more useful than a generic failure.
        res.status(409).json({ error: result.detail, view: await view() });
        return;
      }
      // Wait for the port to actually let go, so a restart does not race the old
      // process for it and lose with "address already in use".
      await waitForPortClosed(config.port());
      // Once it has actually exited, forget it. Otherwise the board keeps
      // offering Stop for a process that is already dead, and pressing it again
      // reads as a failed stop rather than a refusal.
      if (result.pid !== null) {
        await waitForExit(result.pid);
        if (!pidAlive(result.pid)) clearManagedPid(part);
      }
      if (action === 'stop') {
        res.json({ ok: true, action, message: `${label} stopped. ${result.detail}`, view: await view() });
        return;
      }
    }

    const command = config.command();
    if (command === null) {
      res.status(409).json({ error: config.unknownCommand, view: await view() });
      return;
    }

    const pid = startDetached(part, command);
    const up = await waitForPortOpen(config.port(), config.startTimeoutMs);

    // A start that died on the way up must not leave a pid file behind: the
    // board would keep offering Stop for a process that is already gone, and the
    // next Start would be refused as "already running" by the same ghost.
    const exited = !up && !pidAlive(pid);
    if (exited) clearManagedPid(part);

    const message = up
      ? `${label} started as process ${pid} and is answering on port ${config.port()}.`
      : exited
        ? `process ${pid} started and then exited — ${part}.log says why. Nothing is running now.`
        : `process ${pid} is alive but nothing is answering on port ${config.port()} yet — check ${part}.log.`;
    res.json({ ok: up, action, message, view: await view() });
  } catch (err) {
    // The board comes back even on failure, so the UI never has to guess what
    // the state became after a control it pressed.
    res.status(500).json({ error: err instanceof Error ? err.message : String(err), view: await view() });
  }
});

/** How many MCP tools the mount carries — the board shows it as a readiness fact. */
systemRouter.get('/tools', (_req, res) => {
  res.json({ count: TOOL_COUNT, names: BUILTIN_TOOLS.map((t) => t.name) });
});
