import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  inspectMuseSettings,
  installMuseMount,
  installMuseServer,
  museRemoteEntry,
  museSettingsPath,
} from './muse-setup.js';

/**
 * These run against a real file tree, because the interesting behaviour is all
 * in how an existing settings file is treated: which keys survive, what happens
 * to the legacy key, and what is refused. A mocked fs would assert nothing about
 * any of that.
 */

let root: string;
const savedXdg = process.env.XDG_CONFIG_HOME;

function seed(contents: string): void {
  mkdirSync(join(root, 'muse'), { recursive: true });
  writeFileSync(join(root, 'muse', 'settings.json'), contents);
}

function read(): Record<string, unknown> {
  return JSON.parse(readFileSync(museSettingsPath(), 'utf8')) as Record<string, unknown>;
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'connecture-muse-'));
  process.env.XDG_CONFIG_HOME = root;
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  if (savedXdg === undefined) delete process.env.XDG_CONFIG_HOME;
  else process.env.XDG_CONFIG_HOME = savedXdg;
});

describe('muse settings path', () => {
  it('honours XDG_CONFIG_HOME, which is the path Muse documents', () => {
    expect(museSettingsPath()).toBe(join(root, 'muse', 'settings.json'));
  });
});

describe('inspectMuseSettings', () => {
  it('reports a missing file without inventing a mount', () => {
    const seen = inspectMuseSettings();
    expect(seen.exists).toBe(false);
    expect(seen.mounted).toBe(false);
    expect(seen.parseError).toBeNull();
    expect(seen.servers).toEqual([]);
  });

  it('finds the mount and reports the other servers alongside it', () => {
    seed(
      JSON.stringify({
        schema_version: 1,
        mcpServers: {
          github: { type: 'stdio', command: 'npx' },
          connecture: { type: 'streamable-http', url: 'http://127.0.0.1:8765/api/mcp' },
        },
      }),
    );
    const seen = inspectMuseSettings();
    expect(seen.mounted).toBe(true);
    expect(seen.servers).toEqual(['github', 'connecture']);
    expect(seen.entry?.url).toBe('http://127.0.0.1:8765/api/mcp');
  });

  it('flags the legacy key, which makes Muse drop every server it lists', () => {
    seed(JSON.stringify({ mcp_servers: { old: { type: 'stdio' } } }));
    const seen = inspectMuseSettings();
    expect(seen.legacyKeyPresent).toBe(true);
    // The legacy key is not the one Muse reads, so it is not a mount.
    expect(seen.mounted).toBe(false);
  });

  it('surfaces a malformed file instead of pretending it is empty', () => {
    seed('{ "provider": "meta",, }');
    const seen = inspectMuseSettings();
    expect(seen.exists).toBe(true);
    expect(seen.parseError).not.toBeNull();
    expect(seen.mounted).toBe(false);
  });
});

describe('installMuseMount', () => {
  it('creates the file when Muse has none, with schema_version', () => {
    const result = installMuseMount(8765);
    expect(result.created).toBe(true);
    expect(result.wrote).toBe(true);
    expect(result.alreadyMounted).toBe(false);

    const doc = read();
    expect(doc.schema_version).toBe(1);
    expect(doc.mcpServers).toEqual({
      connecture: {
        type: 'streamable-http',
        url: 'http://127.0.0.1:8765/api/mcp?agent=muse',
        mode: 'optional',
      },
    });
  });

  it('preserves every existing key and every existing server', () => {
    seed(
      JSON.stringify({
        schema_version: 1,
        provider: 'meta',
        model: 'muse-spark-1.3-contributor',
        endpoint_transport: { base_url: 'https://example/v1', auth: 'bearer' },
        mcpServers: { github: { type: 'stdio', command: 'npx', args: ['-y', 'x'] } },
      }),
    );
    installMuseMount(8765);

    const doc = read();
    expect(doc.provider).toBe('meta');
    expect(doc.model).toBe('muse-spark-1.3-contributor');
    expect(doc.endpoint_transport).toEqual({ base_url: 'https://example/v1', auth: 'bearer' });
    const servers = doc.mcpServers as Record<string, unknown>;
    expect(servers.github).toEqual({ type: 'stdio', command: 'npx', args: ['-y', 'x'] });
    expect(Object.keys(servers)).toEqual(['github', 'connecture']);
  });

  it('leaves an existing connecture entry exactly as Muse defined it', () => {
    const original = {
      schema_version: 1,
      // A stdio mount someone set up by hand must not be replaced with ours.
      mcpServers: { connecture: { type: 'stdio', command: 'node', args: ['x.js'] } },
    };
    seed(JSON.stringify(original));

    const result = installMuseMount(8765);
    expect(result.alreadyMounted).toBe(true);
    expect(result.wrote).toBe(false);
    expect(result.backup).toBeNull();
    expect(read()).toEqual(original);
  });

  it('migrates the legacy key rather than leaving both, which would break Muse', () => {
    seed(
      JSON.stringify({
        mcp_servers: {
          github: { type: 'stdio', command: 'npx' },
          shared: { type: 'stdio', command: 'legacy-wins-nowhere' },
        },
        mcpServers: { shared: { type: 'stdio', command: 'current' } },
      }),
    );

    const result = installMuseMount(8765);
    const doc = read();

    expect('mcp_servers' in doc).toBe(false);
    expect(result.migratedLegacy).toEqual(['github']);
    expect(result.alreadyMounted).toBe(false);

    const servers = doc.mcpServers as Record<string, unknown>;
    // The rescued entry survives, and the camelCase definition wins the clash.
    expect(servers.github).toEqual({ type: 'stdio', command: 'npx' });
    expect(servers.shared).toEqual({ type: 'stdio', command: 'current' });
    expect(Object.keys(servers)).toContain('connecture');
  });

  it('refuses to touch a file it cannot parse', () => {
    const broken = '{ "provider": "meta",, }';
    seed(broken);

    const result = installMuseMount(8765);
    expect(result.refused).not.toBeNull();
    expect(result.wrote).toBe(false);
    expect(readFileSync(museSettingsPath(), 'utf8')).toBe(broken);
  });

  it('backs up an existing file before changing it', () => {
    seed(JSON.stringify({ schema_version: 1, provider: 'meta' }));

    const result = installMuseMount(8765);
    expect(result.backup).toBeTruthy();
    expect(existsSync(result.backup as string)).toBe(true);
    expect(JSON.parse(readFileSync(result.backup as string, 'utf8'))).toEqual({
      schema_version: 1,
      provider: 'meta',
    });
  });

  it('keeps the file permissions, since settings can hold tokens', () => {
    seed(JSON.stringify({ schema_version: 1 }));
    // 0600 is what Muse uses when the file carries credentials.
    chmodSync(museSettingsPath(), 0o600);

    installMuseMount(8765);
    expect(statSync(museSettingsPath()).mode & 0o777).toBe(0o600);
  });

  it('is idempotent — a second run changes nothing', () => {
    installMuseMount(8765);
    const first = readFileSync(museSettingsPath(), 'utf8');

    const second = installMuseMount(8765);
    expect(second.alreadyMounted).toBe(true);
    expect(second.wrote).toBe(false);
    expect(readFileSync(museSettingsPath(), 'utf8')).toBe(first);
  });

  it('writes the URL for the port it was given, not a fixed one', () => {
    installMuseMount(9999);
    const servers = read().mcpServers as Record<string, { url: string }>;
    expect(servers.connecture?.url).toBe('http://127.0.0.1:9999/api/mcp?agent=muse');
  });
});

/**
 * Rotation is the one case that must overwrite an existing entry. The first
 * version of it did not, and reported success anyway — leaving a mount pointing
 * at a token that had just been invalidated.
 */
describe('replacing an existing entry', () => {
  const remote = (token: string) => museRemoteEntry('https://c.example.com/api/mcp', token);

  it('refuses by default, so a hand-made mount is never clobbered', () => {
    installMuseServer('connecture-remote', remote('ct_old'));
    const second = installMuseServer('connecture-remote', remote('ct_new'));
    expect(second.alreadyMounted).toBe(true);
    expect(second.wrote).toBe(false);
    expect(second.replaced).toBe(false);
    const servers = read().mcpServers as Record<string, { headers: Record<string, string> }>;
    expect(servers['connecture-remote'].headers.Authorization).toBe('Bearer ct_old');
  });

  it('overwrites when asked, and says so', () => {
    installMuseServer('connecture-remote', remote('ct_old'));
    const second = installMuseServer('connecture-remote', remote('ct_new'), { replace: true });
    expect(second.wrote).toBe(true);
    expect(second.replaced).toBe(true);
    expect(second.alreadyMounted).toBe(false);
    const servers = read().mcpServers as Record<string, { headers: Record<string, string> }>;
    expect(servers['connecture-remote'].headers.Authorization).toBe('Bearer ct_new');
  });

  it('keeps a backup of the file it replaced, and the other servers', () => {
    seed(JSON.stringify({ schema_version: 1, provider: 'meta', mcpServers: { other: { url: 'x' } } }));
    installMuseServer('connecture-remote', remote('ct_old'));
    const replaced = installMuseServer('connecture-remote', remote('ct_new'), { replace: true });
    expect(replaced.backup).not.toBeNull();
    expect(existsSync(replaced.backup as string)).toBe(true);
    const doc = read();
    expect(doc.provider).toBe('meta');
    const servers = doc.mcpServers as Record<string, unknown>;
    expect(Object.keys(servers).sort()).toEqual(['connecture-remote', 'other']);
  });

  it('reports replaced: false when the entry did not exist', () => {
    const result = installMuseServer('connecture-remote', remote('ct_new'), { replace: true });
    expect(result.wrote).toBe(true);
    expect(result.replaced).toBe(false);
    expect(result.created).toBe(true);
  });
});
