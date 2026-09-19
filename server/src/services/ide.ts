/**
 * Local IDE and agent discovery: VS Code (desktop, WSL server, and the Windows
 * client), Cline as a VS Code extension, and OpenCode.
 *
 * Only presence, paths, versions and counts are read. Credential files are
 * inspected for their **provider names** only — never their values.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** Windows user profiles visible from WSL. */
function windowsUsers(): string[] {
  const dir = '/mnt/c/Users';
  if (!existsSync(dir)) return [];
  try {
    return readdirSync(dir)
      .filter((u) => !/^(All Users|Default|Default User|Public|desktop\.ini)$/i.test(u))
      .map((u) => join(dir, u));
  } catch {
    return [];
  }
}

function safeList(dir: string): string[] {
  try {
    return readdirSync(dir).filter((e) => !e.startsWith('.'));
  } catch {
    return [];
  }
}

/** Extensions that make VS Code interesting to this hub. */
const AI_EXTENSION = /(cline|claude-dev|continue|copilot|mcp|opencode|ai-studio|codex|roo)/i;

export interface VscodeInstall {
  /** e.g. "linux desktop", "WSL server", "Windows client". */
  label: string;
  extensionsDir: string;
  extensionCount: number;
  /** AI/agent-related extensions, as `id-version`. */
  agentExtensions: string[];
  userSettingsDir: string | null;
}

function describe(label: string, extensionsDir: string, userSettingsDir: string | null): VscodeInstall | null {
  if (!existsSync(extensionsDir)) return null;
  const entries = safeList(extensionsDir).filter((e) => e !== 'extensions.json');
  return {
    label,
    extensionsDir,
    extensionCount: entries.length,
    agentExtensions: entries.filter((e) => AI_EXTENSION.test(e)).sort(),
    userSettingsDir: userSettingsDir && existsSync(userSettingsDir) ? userSettingsDir : null,
  };
}

export function findVscodeInstalls(): VscodeInstall[] {
  const home = homedir();
  const found: (VscodeInstall | null)[] = [
    describe('linux desktop', join(home, '.vscode', 'extensions'), join(home, '.config', 'Code', 'User')),
    describe(
      'WSL server',
      join(home, '.vscode-server', 'extensions'),
      join(home, '.vscode-server', 'data', 'User'),
    ),
  ];

  for (const user of windowsUsers()) {
    found.push(
      describe(
        `windows (${user.split('/').pop()})`,
        join(user, '.vscode', 'extensions'),
        join(user, 'AppData', 'Roaming', 'Code', 'User'),
      ),
    );
    found.push(
      describe(
        `windows cursor (${user.split('/').pop()})`,
        join(user, '.cursor', 'extensions'),
        join(user, 'AppData', 'Roaming', 'Cursor', 'User'),
      ),
    );
  }

  return found.filter((x): x is VscodeInstall => x !== null);
}

// ------------------------------------------------------------------- cline

/**
 * Cline's extension ids across its rename from "Claude Dev".
 *
 * The publisher+name part is a single non-capturing group on purpose: with a
 * capturing alternation the index of the version shifts, which is how an
 * earlier version of this reported "claude-dev" as the version string.
 */
const CLINE_EXTENSION = /^(saoudrizwan\.(?:claude-dev|cline))-(.+)$/;

export interface ClineInstall {
  id: string;
  version: string;
  path: string;
  /** Where the extension keeps its state inside VS Code. */
  globalStorage: string | null;
}

export function findCline(): ClineInstall[] {
  const out: ClineInstall[] = [];
  for (const install of findVscodeInstalls()) {
    for (const entry of safeList(install.extensionsDir)) {
      const m = CLINE_EXTENSION.exec(entry);
      if (!m) continue;
      const storage = install.userSettingsDir
        ? join(install.userSettingsDir, 'globalStorage', m[1])
        : null;
      out.push({
        id: m[1],
        version: m[2].replace(/-(win32|linux|darwin|alpine|universal).*$/i, ''),
        path: join(install.extensionsDir, entry),
        globalStorage: storage && existsSync(storage) ? storage : null,
      });
    }
  }
  return out;
}

// ----------------------------------------------------------------- opencode

export interface OpencodeInstall {
  configDir: string;
  dataDir: string | null;
  configFile: string | null;
  /** Skill names declared under the config dir. */
  skills: string[];
  /** Provider names from auth.json — names only, never values. */
  providers: string[];
  version: string | null;
}

function readProviderNames(authPath: string): string[] {
  if (!existsSync(authPath)) return [];
  try {
    const parsed = JSON.parse(readFileSync(authPath, 'utf8')) as Record<string, unknown>;
    return Object.keys(parsed);
  } catch {
    return [];
  }
}

export function findOpencode(): OpencodeInstall[] {
  const home = homedir();
  const candidates: { configDir: string; dataDir: string }[] = [
    { configDir: join(home, '.config', 'opencode'), dataDir: join(home, '.local', 'share', 'opencode') },
  ];
  for (const user of windowsUsers()) {
    candidates.push({
      configDir: join(user, '.config', 'opencode'),
      dataDir: join(user, '.local', 'share', 'opencode'),
    });
  }

  const out: OpencodeInstall[] = [];
  for (const { configDir, dataDir } of candidates) {
    if (!existsSync(configDir) && !existsSync(dataDir)) continue;

    const configFile =
      [join(configDir, 'opencode.json'), join(configDir, 'opencode.jsonc')].find((f) =>
        existsSync(f),
      ) ?? null;

    const skillsDir = join(configDir, 'skills');
    let version: string | null = null;
    const versionFile = join(configDir, 'version');
    if (existsSync(versionFile)) {
      try {
        version = readFileSync(versionFile, 'utf8').trim().slice(0, 32) || null;
      } catch {
        /* optional */
      }
    }

    out.push({
      configDir,
      dataDir: existsSync(dataDir) ? dataDir : null,
      configFile,
      skills: existsSync(skillsDir) ? safeList(skillsDir) : [],
      providers: readProviderNames(join(dataDir, 'auth.json')),
      version,
    });
  }
  return out;
}
