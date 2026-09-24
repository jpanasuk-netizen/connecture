import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { busAgents, busConfig, busHealth } from './aibus.js';
import { gateTokenExists, gateTokenPath } from './gate-token.js';

/**
 * The status board, and the one lever for each part of it.
 *
 * Everything in this setup has the same failure mode: it is a separate process
 * on the same machine, nothing supervises it, and when it dies the only symptom
 * is that something quietly stops working. The bus died overnight and the gate
 * died some time after it, and both stayed dead until a person noticed an agent
 * could not see anything — which looks exactly like an empty roster, a bad key,
 * or a broken config from the outside.
 *
 * So this module answers the two questions the rest of the server cannot: *is
 * each part up* — by probing the thing itself, never by trusting a pid file —
 * and *can it be brought back*, by running the same command a person would.
 *
 * Two rules keep that from being dangerous:
 *
 * 1. **Nothing here runs a command a request supplied.** Commands are resolved
 *    from environment variables and known paths on this machine; a request may
 *    only name one of them by id. A route that spawned a caller's string would
 *    be a remote shell with extra steps.
 * 2. **Nothing here stops a process it did not start.** Stopping reads a pid out
 *    of a file this module wrote, and refuses if the process behind that pid is
 *    not the one it recorded — pids get recycled, and killing a stranger's
 *    process because its number came up is worse than leaving something running.
 */

/**
 * Where connecture keeps its own files.
 *
 * A function rather than a constant: `CONNECTURE_HOME` relocates everything the
 * server writes, and a module that captured it at import time would ignore a
 * value set by whatever loaded it.
 */
function homeDir(): string {
  return process.env.CONNECTURE_HOME ?? join(homedir(), '.connecture');
}

function runDir(): string {
  return join(homeDir(), 'run');
}

/** How long a start is given to actually begin answering. */
const START_TIMEOUT_MS = 12_000;
/** How often a start re-checks whether the port came up. */
const POLL_MS = 300;
/** How long a stop is given to let go of the port before a restart proceeds. */
const STOP_TIMEOUT_MS = 4_000;

/** The gate's own defaults, mirroring `scripts/mcp-gate.mjs`. */
const DEFAULT_GATE_PORT = 8790;
const DEFAULT_UPSTREAM = 'http://127.0.0.1:8765';
/** The bus's default, mirroring `services/aibus.ts`. */
const DEFAULT_BUS_PORT = 8787;

export type RunState = 'up' | 'down' | 'unknown';

/**
 * A resolved command, kept as argv rather than a shell string.
 *
 * `display` is what the UI shows, so a person can read exactly what a button
 * would run before pressing it — the difference between a control panel and a
 * box with a big red button on it.
 */
export interface Command {
  display: string;
  command: string;
  args: string[];
  cwd?: string;
  env?: Record<string, string>;
}

/** What a part is doing right now, as the board reports it. */
export interface PartView {
  /** Up when it answers, down when the probe is refused, unknown when unsure. */
  state: RunState;
  /** One plain sentence about the current state. */
  detail: string;
  /** The exact command a start would run, shown so it can be read first. */
  command: string | null;
  /** False when this machine has no way to start it; `blockedBy` says why. */
  canStart: boolean;
  /** False unless connecture started it, and may therefore stop it. */
  canStop: boolean;
  blockedBy: string | null;
  pid: number | null;
}

export interface BusSystemView extends PartView {
  url: string;
  keyPresent: boolean;
  /** Registered names, deduplicated. Null when the bus could not be read. */
  agents: number | null;
}

export interface GateSystemView extends PartView {
  port: number;
  upstream: string;
  tokenPresent: boolean;
}

export interface SystemView {
  verdict: { ok: boolean; headline: string; detail: string };
  app: { port: number; uptimeSeconds: number };
  bus: BusSystemView;
  gate: GateSystemView;
  tunnel: { publicUrl: string | null; reachable: boolean | null };
  delivery: { running: boolean; intervalMs: number | null; pending: number };
  archive: { running: boolean; kept: number; capacity: number };
  mcp: { url: string; stdioReady: boolean };
  muse: { mounted: boolean; path: string | null };
}

/** Everything the board reads, injected so a test never has to stand up a bus. */
export interface SystemDeps {
  bus: () => Promise<BusSystemView>;
  gate: () => Promise<GateSystemView>;
  /** The published address; injected so the verdict is testable without one. */
  publicUrl: () => string | null;
  tunnel: (url: string | null) => Promise<boolean | null>;
  delivery: () => { running: boolean; intervalMs: number | null; pending: number };
  archive: () => { running: boolean; kept: number; capacity: number };
  mcpUrl: string;
  stdioReady: boolean;
  muse: () => { mounted: boolean; path: string | null };
  port: number;
  startedAt: number;
}

// --------------------------------------------------------------------- util

/**
 * Split a configured command line into argv.
 *
 * Deliberately not a shell: the value comes from this machine's environment, and
 * handing it to `/bin/sh -c` would turn a typo in a path into arbitrary code
 * execution. Quotes and escapes are honoured because paths with spaces are the
 * norm on Windows, which is where the bus actually lives.
 */
export function parseCommand(line: string): { command: string; args: string[] } | null {
  const tokens: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  let started = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (quote === null && /\s/.test(ch)) {
      if (started) {
        tokens.push(current);
        current = '';
        started = false;
      }
      continue;
    }
    if (quote === null && (ch === '"' || ch === "'")) {
      quote = ch;
      started = true;
      continue;
    }
    if (quote !== null && ch === quote) {
      quote = null;
      continue;
    }
    // Inside double quotes a backslash only escapes another quote, a backslash,
    // or a dollar sign — which is what keeps `"C:\Program Files\python.exe"`
    // intact. Treating every backslash as an escape would eat Windows path
    // separators, and this machine's bus lives on a Windows path.
    if (ch === '\\' && quote === '"' && i + 1 < line.length) {
      const next = line[i + 1]!;
      if (next === '"' || next === '\\' || next === '$' || next === '`') {
        i += 1;
        current += next;
        continue;
      }
    }
    current += ch;
    started = true;
  }
  if (started) tokens.push(current);

  if (tokens.length === 0) return null;
  return { command: tokens[0]!, args: tokens.slice(1) };
}

/**
 * What a port probe actually established.
 *
 * Three answers, not two, and the third is the important one. This probe runs
 * *inside* the server the board is reporting on, so it shares that process's
 * event loop: while the loop is busy — a boot, an archive capture, a burst of
 * traffic — its own callbacks are delayed and a perfectly healthy port can
 * appear not to answer. Reporting that as "down" produced a false alarm the
 * first time the board ran, which for a health page is the worst possible bug:
 * a banner that cries wolf is one nobody reads.
 *
 * So a refusal is proof of absence, a connection is proof of presence, and
 * anything else — a timeout, or an error that is not a refusal — is `unknown`,
 * which is reported as "Not sure" and never as a problem.
 */
export type PortState = 'open' | 'closed' | 'unknown';

export function probePort(
  port: number,
  host = '127.0.0.1',
  timeoutMs = 1_500,
): Promise<PortState> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    const done = (value: PortState) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done('open'));
    // Only a refusal means nothing is bound; a timeout means this process could
    // not get its own answer in time.
    socket.once('timeout', () => done('unknown'));
    socket.once('error', (err) => done(portStateForError((err as NodeJS.ErrnoException).code)));
    socket.connect(port, host);
  });
}

/**
 * Which connect errors mean "nothing is there" rather than "could not ask".
 *
 * Split out because it is the decision the whole probe turns on, and it should
 * not need a network to test: only a refused connection is proof of absence.
 * Everything else — no route, a reset, a permission refusal — is silence, and
 * silence is reported as `unknown`.
 */
export function portStateForError(code: string | undefined): PortState {
  return code === 'ECONNREFUSED' ? 'closed' : 'unknown';
}

function pidFile(name: string): string {
  return join(runDir(), `${name}.pid`);
}

/** Where a part's output goes, so a start that fails is diagnosable. */
export function logFile(name: string): string {
  return join(runDir(), `${name}.log`);
}

/** The pid connecture recorded when it started this part, if it did. */
export function readManagedPid(name: string): number | null {
  try {
    const pid = Number(readFileSync(pidFile(name), 'utf8').trim());
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

/**
 * Whether a pid is still the process that was recorded for it.
 *
 * Pids are recycled, so a pid file is only a claim about the past. On Linux the
 * kernel's own `/proc/<pid>/cmdline` settles it; where that does not exist the
 * answer is `null` — "cannot tell" — never a guess in either direction.
 */
export function pidLooksLike(pid: number, needle: string): boolean | null {
  try {
    return readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes(needle);
  } catch {
    return null;
  }
}

function waitFor(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Whether a pid names a live process. `kill(pid, 0)` tests without signalling. */
export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM means it exists and is not ours, which is still alive.
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Forget a pid connecture recorded, for a start that died on the way up. */
export function clearManagedPid(name: string): void {
  rmSync(pidFile(name), { force: true });
}

/**
 * Wait for a process to actually be gone.
 *
 * A stop has two separate endings — the process let go of its port, and the
 * process exited — and they do not happen at the same moment. The port is what
 * a restart has to wait for; this is what the pid file has to wait for, or the
 * board keeps offering Stop for something already on its way out.
 */
export async function waitForExit(pid: number, timeoutMs = 3_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!pidAlive(pid)) return true;
    await waitFor(POLL_MS);
  }
  return !pidAlive(pid);
}

/** Wait for something to bind. An `unknown` probe keeps waiting rather than failing. */
export async function waitForPortOpen(port: number, timeoutMs = START_TIMEOUT_MS): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if ((await probePort(port)) === 'open') return true;
    await waitFor(POLL_MS);
  }
  return false;
}

/** Wait for a port to let go, so a restart cannot race the process it replaced. */
export async function waitForPortClosed(port: number, timeoutMs = STOP_TIMEOUT_MS): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if ((await probePort(port)) === 'closed') return true;
    await waitFor(POLL_MS);
  }
  return false;
}

// ------------------------------------------------------------------ running

/**
 * Start a command detached, with its output going to a log file.
 *
 * Detached and `unref`ed on purpose: the bus and the gate outlive a restart of
 * connecture, which is the point of running them as services at all. The log is
 * a file rather than a pipe, because a pipe this process never drains would fill
 * and block the child once it had written enough.
 */
export function startDetached(name: string, cmd: Command): number {
  mkdirSync(dirname(logFile(name)), { recursive: true, mode: 0o700 });
  const out = openSync(logFile(name), 'a');
  const child = spawn(cmd.command, cmd.args, {
    ...(cmd.cwd !== undefined ? { cwd: cmd.cwd } : {}),
    detached: true,
    stdio: ['ignore', out, out],
    env: { ...process.env, ...cmd.env },
  });
  if (child.pid === undefined) throw new Error(`could not start ${name}`);
  child.unref();
  writeFileSync(pidFile(name), `${child.pid}\n`, { mode: 0o600 });
  return child.pid;
}

/**
 * Stop a part connecture started.
 *
 * Returns a plain-English refusal rather than throwing when the pid file is gone
 * or no longer points at the right process — both are states the UI has to
 * explain, not errors.
 */
export function stopManaged(
  name: string,
  /** A substring of the process's own command line, used to check the pid. */
  needle: string,
): { stopped: boolean; pid: number | null; detail: string } {
  const pid = readManagedPid(name);
  if (pid === null) {
    return {
      stopped: false,
      pid: null,
      detail: `connecture did not start ${name === 'bus' ? 'the bus' : 'the gate'}, so it will not stop it`,
    };
  }

  if (pidLooksLike(pid, needle) === false) {
    rmSync(pidFile(name), { force: true });
    return {
      stopped: false,
      pid,
      detail: `process ${pid} is no longer the one connecture started (the pid was reused), so nothing was stopped`,
    };
  }

  try {
    process.kill(pid, 'SIGTERM');
  } catch (err) {
    rmSync(pidFile(name), { force: true });
    if ((err as NodeJS.ErrnoException).code === 'ESRCH') {
      return { stopped: false, pid, detail: `process ${pid} had already exited` };
    }
    throw err;
  }
  return { stopped: true, pid, detail: `asked process ${pid} to stop` };
}

// ----------------------------------------------------------------- commands

/** The gate script, resolved from this module so it works from `src` and `dist`. */
export function gateScript(): string | null {
  const here = dirname(fileURLToPath(import.meta.url));
  for (const candidate of [
    join(here, '..', '..', 'scripts', 'mcp-gate.mjs'),
    join(here, '..', '..', '..', 'scripts', 'mcp-gate.mjs'),
  ]) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

export function gatePort(): number {
  const raw = Number(process.env.CONNECTURE_GATE_PORT ?? DEFAULT_GATE_PORT);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_GATE_PORT;
}

export function gateUpstream(): string {
  return process.env.CONNECTURE_UPSTREAM?.trim() || `http://127.0.0.1:${process.env.PORT ?? '8765'}`;
}

/**
 * The gate's command, matching how `setup-tunnel.mjs` starts it.
 *
 * Spawned with this process's own node binary rather than "node" from PATH, so a
 * version manager that only put node on the shell's path cannot make the button
 * fail with a command-not-found.
 */
export function gateCommand(): Command | null {
  const script = gateScript();
  if (script === null) return null;
  const port = gatePort();
  const upstream = gateUpstream();
  const tokenFile = gateTokenPath();
  return {
    display: `node ${script} --port ${port} --upstream ${upstream} --token-file ${tokenFile}`,
    command: process.execPath,
    args: [script, '--port', String(port), '--upstream', upstream, '--token-file', tokenFile],
  };
}

/** The port the configured bus URL points at, for probing without the key. */
export function busPort(): number {
  try {
    const port = Number(new URL(busConfig().url).port);
    return Number.isFinite(port) && port > 0 ? port : DEFAULT_BUS_PORT;
  } catch {
    return DEFAULT_BUS_PORT;
  }
}

/**
 * The bus server that ships with this checkout, if it is there.
 *
 * Resolved from this module so it works from `src` and `dist` alike, exactly the
 * way `gateScript` does. This is the copy a fresh install gets: the bus used to be
 * a Python service that lived *beside* the repository, handed over as a bundle
 * outside it, so a new machine had no bus at all and a dead one had nothing to
 * restart it from.
 */
export function busScript(): string | null {
  const here = dirname(fileURLToPath(import.meta.url));
  for (const candidate of [
    join(here, '..', '..', 'bus', 'bus_server.py'),
    join(here, '..', '..', '..', 'bus', 'bus_server.py'),
  ]) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/**
 * Where the bus keeps `bus_keys.json` and `bus_store.jsonl`.
 *
 * `~/aibus` by default, because that is where a key handed to an agent already
 * lives — moving it would silently re-key every agent on the machine. A
 * deployment that keeps the bus somewhere else says so once, and both the start
 * command and the probe follow the same variable.
 */
export function busDataDir(): string {
  return (
    process.env.CONNECTURE_BUS_DIR?.trim() ||
    process.env.AIBUS_DIR?.trim() ||
    join(homedir(), 'aibus')
  );
}

/**
 * How the bus would be started here.
 *
 * Resolution order, first match wins:
 *
 * 1. `CONNECTURE_BUS_START` — an operator's command, parsed as argv, not shell.
 * 2. `CONNECTURE_BUS_DIR/bus_server.py` — the same tree, named explicitly.
 * 3. `server/bus/bus_server.py` — the copy that ships in this checkout.
 * 4. `~/aibus/bus_server.py` — the layout `scripts/start-bus.sh` deploys to.
 *
 * Nothing matching is a normal answer, not a failure: the board says so and names
 * the variable that would fix it, rather than offering a button that cannot work.
 */
export function busCommand(): Command | null {
  const port = busPort();
  // The bus takes its port and its data directory from the environment, so a
  // deployment on another port — or one whose keys live elsewhere — is started
  // that way rather than wherever the defaults happened to point.
  const env = { AIBUS_PORT: String(port), AIBUS_DIR: busDataDir() };

  const configured = process.env.CONNECTURE_BUS_START?.trim();
  if (configured) {
    const parsed = parseCommand(configured);
    if (parsed === null) return null;
    return { display: configured, ...parsed, env };
  }

  const python = process.env.CONNECTURE_PYTHON?.trim() || 'python3';
  const explicit = process.env.CONNECTURE_BUS_DIR?.trim() ?? '';
  const scripts = [
    explicit === '' ? null : join(explicit, 'bus_server.py'),
    busScript(),
    join(homedir(), 'aibus', 'bus_server.py'),
  ];

  for (const script of scripts) {
    if (script !== null && existsSync(script)) {
      return {
        display: `${python} ${script}  (port ${port})`,
        command: python,
        args: [script],
        cwd: dirname(script),
        env,
      };
    }
  }
  return null;
}

// ------------------------------------------------------------------- probes

export async function busPart(): Promise<BusSystemView> {
  const cfg = busConfig();
  const command = busCommand();
  const pid = readManagedPid('bus');
  const part: BusSystemView = {
    state: 'unknown',
    detail: '',
    command: command?.display ?? null,
    canStart: command !== null,
    canStop: pid !== null,
    blockedBy: null,
    pid,
    url: cfg.url,
    keyPresent: cfg.key !== '',
    agents: null,
  };

  try {
    const health = await busHealth();
    part.state = 'up';
    part.detail = `${health.bus} is answering on port ${health.port ?? '—'}.`;
    if (cfg.key !== '') {
      try {
        const info = await busAgents();
        // Deduplicated: the bus reports registration *events*, so a name that
        // re-registered appears again and would be counted twice.
        part.agents = new Set(info.agents.map((a) => a.agent).filter(Boolean)).size;
      } catch {
        // Reachable but unreadable, which is a wrong key rather than a dead bus.
        part.agents = null;
      }
    }
  } catch (err) {
    part.state = 'down';
    part.detail = err instanceof Error ? err.message : String(err);
  }

  if (command === null) {
    part.blockedBy =
      'connecture found no bus to start here — neither CONNECTURE_BUS_START nor a bundled ' +
      'server/bus/bus_server.py. Point it at the command that works with CONNECTURE_BUS_START, ' +
      'or keep starting it by hand.';
  } else if (cfg.key === '') {
    part.blockedBy = 'no bus key is stored, so nothing can use the bus even once it is running.';
  }
  return part;
}

export async function gatePart(): Promise<GateSystemView> {
  const port = gatePort();
  const command = gateCommand();
  const probe = await probePort(port);
  const pid = readManagedPid('gate');

  const tokenPresent = gateTokenExists();
  // The gate refuses to start with nothing to require — "Refusing to start
  // open" — so offering a Start button here would only produce a dead process
  // and a confusing log line. The honest answer names the step that unblocks it.
  const blockedBy =
    command === null
      ? 'the gate script could not be found in this checkout.'
      : !tokenPresent
        ? 'the gate will not start without a password, because that would leave it open to anyone. Set one with “Rotate the token” on the Setup page, then come back.'
        : null;

  return {
    state: probe === 'open' ? 'up' : probe === 'closed' ? 'down' : 'unknown',
    detail:
      probe === 'open'
        ? `something is listening on port ${port}, so the tunnel has somewhere to hand requests.`
        : probe === 'closed'
          ? `nothing is listening on port ${port}, so a tunnel pointed here answers 502 to every caller.`
          : `could not tell whether anything is listening on port ${port} just now.`,
    command: command?.display ?? null,
    canStart: command !== null && tokenPresent,
    canStop: pid !== null,
    blockedBy,
    pid,
    port,
    upstream: gateUpstream(),
    tokenPresent,
  };
}

/**
 * Whether the published address actually answers.
 *
 * This is the one check that covers the whole chain at once — DNS, Cloudflare,
 * cloudflared, the gate, and connecture behind it — so a green light here means
 * an agent out on the internet can really get in, not merely that a local port
 * is bound. The docs page is the probe because it is the one published path that
 * needs no token.
 */
export async function probeTunnel(publicUrl: string | null): Promise<boolean | null> {
  if (publicUrl === null) return null;
  try {
    const res = await fetch(`${publicUrl}/bus/docs`, {
      signal: AbortSignal.timeout(8_000),
      redirect: 'manual',
    });
    return res.ok;
  } catch (err) {
    // Same distinction as `probePort`: failing to get an answer in time is not
    // evidence that the address is down, only that this process could not
    // finish the question. A definite network failure is evidence.
    const name = err instanceof Error ? err.name : '';
    if (name === 'TimeoutError' || name === 'AbortError') return null;
    return false;
  }
}

/** The published URL, from the environment first, then what setup recorded. */
export function publicUrl(): string | null {
  const fromEnv = process.env.CONNECTURE_PUBLIC_URL?.trim();
  if (fromEnv) return fromEnv.replace(/\/+$/, '');
  try {
    const recorded = readFileSync(join(homeDir(), 'tunnel', 'public-url'), 'utf8').trim();
    return recorded === '' ? null : recorded.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

// -------------------------------------------------------------------- board

/**
 * Assemble the board.
 *
 * The verdict is derived, never written: it is green only when every part that
 * should be up is up. The bus is the one exception — a machine with no bus key
 * at all is not broken, it just has no crew, and a banner that read "something is
 * wrong" every time would train a reader to ignore it.
 */
export async function systemView(deps: SystemDeps): Promise<SystemView> {
  const url = deps.publicUrl();
  const [bus, gate, reachable] = await Promise.all([deps.bus(), deps.gate(), deps.tunnel(url)]);
  const delivery = deps.delivery();
  const archive = deps.archive();
  const muse = deps.muse();

  const problems: string[] = [];
  if (bus.state === 'down') problems.push(bus.keyPresent ? 'the bus' : 'the bus key');
  if (gate.state === 'down' && url !== null) problems.push('the gate');

  const ok = problems.length === 0;
  const verdict = ok
    ? {
        ok: true,
        headline: 'Everything that should be running is running.',
        detail:
          bus.agents === null
            ? 'Nothing needs your attention right now.'
            : `${bus.agents} helper${bus.agents === 1 ? '' : 's'} can talk to each other right now.`,
      }
    : {
        ok: false,
        headline: `${problems.length === 1 ? 'One thing needs' : `${problems.length} things need`} your help.`,
        detail: `${problems.join(' and ').replace(/^./, (c) => c.toUpperCase())} ${
          problems.length === 1 ? 'is' : 'are'
        } not working. Each card below says what it is and what it does.`,
      };

  return {
    verdict,
    app: {
      port: deps.port,
      uptimeSeconds: Math.max(0, Math.round((Date.now() - deps.startedAt) / 1000)),
    },
    bus,
    gate,
    tunnel: { publicUrl: url, reachable },
    delivery,
    archive,
    mcp: { url: deps.mcpUrl, stdioReady: deps.stdioReady },
    muse,
  };
}
