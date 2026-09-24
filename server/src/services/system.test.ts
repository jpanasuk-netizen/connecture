import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';
import {
  busCommand,
  gatePart,
  parseCommand,
  pidLooksLike,
  portStateForError,
  probePort,
  readManagedPid,
  stopManaged,
  systemView,
  waitForExit,
  type BusSystemView,
  type GateSystemView,
  type SystemDeps,
} from './system.js';
import { gateTokenPath } from './gate-token.js';

/**
 * The status board's own logic, which is the part that has to be right whether or
 * not this machine happens to have a bus running.
 *
 * The probes are covered by typechecking and by hand against the real machine;
 * what is tested here is everything that could silently do the wrong thing —
 * splitting a command into argv, refusing to stop a pid that is no longer ours,
 * and deriving the verdict from the parts rather than from a hard-coded string.
 */

describe('parseCommand', () => {
  it('splits a plain command into argv', () => {
    expect(parseCommand('python3 /home/x/aibus/bus_server.py')).toEqual({
      command: 'python3',
      args: ['/home/x/aibus/bus_server.py'],
    });
  });

  it('honours double quotes, which is how a Windows path survives', () => {
    expect(parseCommand('"C:\\Program Files\\Python\\python.exe" bus_server.py')).toEqual({
      command: 'C:\\Program Files\\Python\\python.exe',
      args: ['bus_server.py'],
    });
  });

  it('honours single quotes', () => {
    expect(parseCommand("python3 '/a dir/b.py' --flag")).toEqual({
      command: 'python3',
      args: ['/a dir/b.py', '--flag'],
    });
  });

  it('collapses runs of whitespace rather than emitting empty arguments', () => {
    expect(parseCommand('  python3    a.py  ')).toEqual({ command: 'python3', args: ['a.py'] });
  });

  it('returns null for an empty or whitespace-only line', () => {
    expect(parseCommand('')).toBeNull();
    expect(parseCommand('   ')).toBeNull();
  });
});

describe('pidLooksLike', () => {
  it('reports null rather than guessing when /proc cannot be read', () => {
    // A pid that cannot exist, so the read fails and the answer is "cannot tell".
    expect(pidLooksLike(2_147_483_646, 'bus_server.py')).toBeNull();
  });
});

describe('readManagedPid and stopManaged', () => {
  let home: string;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'connecture-system-'));
    process.env.CONNECTURE_HOME = home;
  });

  afterEach(() => {
    delete process.env.CONNECTURE_HOME;
    rmSync(home, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it('reads back the pid it recorded', () => {
    mkdirSync(join(home, 'run'), { recursive: true });
    writeFileSync(join(home, 'run', 'bus.pid'), '4242\n');
    expect(readManagedPid('bus')).toBe(4242);
  });

  it('reports no pid when it never started the part', () => {
    expect(readManagedPid('gate')).toBeNull();
  });

  it('refuses to stop a part it did not start, and explains why', () => {
    const result = stopManaged('bus', 'bus_server.py');
    expect(result.stopped).toBe(false);
    expect(result.pid).toBeNull();
    expect(result.detail).toContain('did not start');
  });

  it('waits for the process to actually exit, not just for its port to close', async () => {
    // Two separate endings, and the pid file has to wait for this one.
    await expect(waitForExit(process.pid, 200)).resolves.toBe(false);
    await expect(waitForExit(2_147_483_646, 200)).resolves.toBe(true);
  });

  it('does not kill a pid that has been recycled by another process', () => {
    mkdirSync(join(home, 'run'), { recursive: true });
    // This process's own pid, but the needle names a script it is definitely not.
    writeFileSync(join(home, 'run', 'gate.pid'), `${process.pid}\n`);
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => true);

    const result = stopManaged('gate', 'definitely-not-this-process.py');

    expect(result.stopped).toBe(false);
    expect(result.detail).toContain('pid was reused');
    expect(kill).not.toHaveBeenCalled();
    // The stale pid file is cleared, so the board stops offering a Stop button.
    expect(readManagedPid('gate')).toBeNull();
  });
});

describe('gatePart', () => {
  // The suite points CONNECTURE_HOME at a throwaway directory before any module
  // loads, and `gate-token` resolves its path then — so the token to write is the
  // one it will actually read, not a directory of this test's own choosing.
  afterEach(() => {
    rmSync(gateTokenPath(), { force: true });
  });

  it('will not offer to start a gate with no password, because it would refuse anyway', async () => {
    // `mcp-gate` exits with "Refusing to start open" when no token file exists.
    // Offering the button regardless would just produce a dead process and a log
    // line the reader would have to interpret.
    rmSync(gateTokenPath(), { force: true });
    const part = await gatePart();
    expect(part.tokenPresent).toBe(false);
    expect(part.canStart).toBe(false);
    expect(part.blockedBy).toContain('will not start without a password');
    expect(part.blockedBy).toContain('Setup page');
  });

  it('offers the start once a password exists', async () => {
    writeFileSync(gateTokenPath(), 'ct_test\n', { mode: 0o600 });
    const part = await gatePart();
    expect(part.tokenPresent).toBe(true);
    expect(part.canStart).toBe(true);
    expect(part.blockedBy).toBeNull();
  });
});

describe('probePort', () => {
  it('answers `closed` for a port nothing could be listening on', async () => {
    // Port 1 is privileged and never bound by this suite, so the refusal is
    // immediate and definitive.
    await expect(probePort(1)).resolves.toBe('closed');
  });

  it('treats only a refusal as proof that nothing is there', () => {
    // The false alarm this probe exists to avoid: the probe shares the event
    // loop of the server it reports on, so a busy loop can make a healthy port
    // look dead. Anything short of a refusal has to read as "could not tell".
    expect(portStateForError('ECONNREFUSED')).toBe('closed');
    expect(portStateForError('ETIMEDOUT')).toBe('unknown');
    expect(portStateForError('EHOSTUNREACH')).toBe('unknown');
    expect(portStateForError('ECONNRESET')).toBe('unknown');
    expect(portStateForError(undefined)).toBe('unknown');
  });
});

describe('busCommand', () => {
  afterEach(() => {
    delete process.env.CONNECTURE_BUS_START;
    delete process.env.CONNECTURE_PYTHON;
    delete process.env.CONNECTURE_BUS_DIR;
    delete process.env.AIBUS_DIR;
  });

  it('uses an operator command when one is configured, and passes the bus port', () => {
    process.env.CONNECTURE_BUS_START = 'my-bus --fast';
    const cmd = busCommand();
    expect(cmd?.command).toBe('my-bus');
    expect(cmd?.args).toEqual(['--fast']);
    expect(cmd?.display).toBe('my-bus --fast');
    expect(cmd?.env?.AIBUS_PORT).toBeTruthy();
  });

  it('is null when the line is empty after trimming, so no button is offered', () => {
    process.env.CONNECTURE_BUS_START = '   ';
    // Falls through to the path search; on a machine with no ~/aibus this is null.
    const cmd = busCommand();
    expect(cmd === null || cmd.command === (process.env.CONNECTURE_PYTHON ?? 'python3')).toBe(true);
  });

  it('offers the bus that ships in this checkout when nothing else is configured', () => {
    const cmd = busCommand();
    expect(cmd?.args[0]?.endsWith(join('bus', 'bus_server.py'))).toBe(true);
    expect(cmd?.command).toBe(process.env.CONNECTURE_PYTHON ?? 'python3');
    // The key every agent already holds lives in ~/aibus, so the default start
    // has to leave the bus reading from there rather than from the repository.
    expect(cmd?.env?.AIBUS_DIR).toBe(join(homedir(), 'aibus'));
  });

  it('prefers a bus named by CONNECTURE_BUS_DIR over the bundled one', () => {
    const dir = mkdtempSync(join(tmpdir(), 'connecture-bus-'));
    writeFileSync(join(dir, 'bus_server.py'), '# a stub, which is all resolution needs\n');
    process.env.CONNECTURE_BUS_DIR = dir;
    try {
      const cmd = busCommand();
      expect(cmd?.args).toEqual([join(dir, 'bus_server.py')]);
      expect(cmd?.cwd).toBe(dir);
      // Keys follow the tree the operator named, instead of forking into ~/aibus.
      expect(cmd?.env?.AIBUS_DIR).toBe(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ------------------------------------------------------------------ verdict

function busPart(over: Partial<BusSystemView> = {}): BusSystemView {
  return {
    state: 'up',
    detail: 'hermes-aibus is answering on port 8787.',
    command: 'python3 /home/x/aibus/bus_server.py',
    canStart: true,
    canStop: true,
    blockedBy: null,
    pid: 100,
    url: 'http://127.0.0.1:8787',
    keyPresent: true,
    agents: 3,
    ...over,
  };
}

function gatePartView(over: Partial<GateSystemView> = {}): GateSystemView {
  return {
    state: 'up',
    detail: 'something is listening on port 8790.',
    command: 'node mcp-gate.mjs',
    canStart: true,
    canStop: false,
    blockedBy: null,
    pid: null,
    port: 8790,
    upstream: 'http://127.0.0.1:8765',
    tokenPresent: true,
    ...over,
  };
}

function deps(over: Partial<SystemDeps> = {}): SystemDeps {
  return {
    bus: async () => busPart(),
    gate: async () => gatePartView(),
    publicUrl: () => null,
    tunnel: async () => null,
    delivery: () => ({ running: true, intervalMs: 5000, pending: 0 }),
    archive: () => ({ running: true, kept: 12, capacity: 5000 }),
    mcpUrl: 'http://127.0.0.1:8765/api/mcp',
    stdioReady: true,
    muse: () => ({ mounted: true, path: '/home/x/.config/muse/settings.json' }),
    port: 8765,
    startedAt: Date.now() - 60_000,
    ...over,
  };
}

describe('systemView', () => {
  it('goes green when every part that should be up is up', async () => {
    const view = await systemView(deps());
    expect(view.verdict.ok).toBe(true);
    expect(view.verdict.headline).toContain('Everything');
    // The count comes from the bus, not from the verdict string.
    expect(view.verdict.detail).toContain('3 helpers');
  });

  it('names the bus when it is down and a key exists', async () => {
    const view = await systemView(deps({ bus: async () => busPart({ state: 'down' }) }));
    expect(view.verdict.ok).toBe(false);
    expect(view.verdict.detail).toContain('The bus');
  });

  it('blames the missing key rather than the bus when there is none', async () => {
    const view = await systemView(
      deps({ bus: async () => busPart({ state: 'down', keyPresent: false, agents: null }) }),
    );
    expect(view.verdict.ok).toBe(false);
    expect(view.verdict.detail).toContain('The bus key');
  });

  it('does not complain about a gate with no public address, because none is needed', async () => {
    const view = await systemView(deps({ gate: async () => gatePartView({ state: 'down' }) }));
    expect(view.verdict.ok).toBe(true);
  });

  it('does complain about a dead gate once an address is published through it', async () => {
    const view = await systemView(
      deps({
        gate: async () => gatePartView({ state: 'down' }),
        publicUrl: () => 'https://connecture.example.com',
        tunnel: async () => false,
      }),
    );
    expect(view.verdict.ok).toBe(false);
    expect(view.verdict.detail).toContain('The gate');
    expect(view.tunnel.reachable).toBe(false);
  });

  it('does not turn a probe that could not answer into a problem', async () => {
    // The false-alarm guard: "could not tell" is not "down", and a banner that
    // fires on an unreadable probe is one nobody reads.
    const view = await systemView(
      deps({
        gate: async () => gatePartView({ state: 'unknown' }),
        publicUrl: () => 'https://connecture.example.com',
        tunnel: async () => null,
      }),
    );
    expect(view.verdict.ok).toBe(true);
    expect(view.gate.state).toBe('unknown');
  });

  it('counts both problems when both are down', async () => {
    const view = await systemView(
      deps({
        bus: async () => busPart({ state: 'down' }),
        gate: async () => gatePartView({ state: 'down' }),
        publicUrl: () => 'https://connecture.example.com',
        tunnel: async () => false,
      }),
    );
    expect(view.verdict.headline).toContain('2 things');
    expect(view.verdict.detail).toContain('and');
  });

  it('carries the app uptime and the parts through unchanged', async () => {
    const view = await systemView(deps({ startedAt: Date.now() - 120_000 }));
    expect(view.app.port).toBe(8765);
    expect(view.app.uptimeSeconds).toBeGreaterThanOrEqual(119);
    expect(view.archive.kept).toBe(12);
    expect(view.mcp.url).toContain('/api/mcp');
  });
});
