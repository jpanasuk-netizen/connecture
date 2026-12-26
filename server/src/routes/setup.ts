import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Router } from 'express';
import { BUILTIN_TOOLS } from '../mcp/tools.js';
import { CONNECTURE_MCP_NAME, stdioEntrypoint, stdioEntrypointReady } from '../mcp/self-config.js';
import {
  PUBLIC_VAULT_TOOLS,
  PUBLIC_WRITE_TOOLS,
  publicAllowsEverything,
  publicAllowlist,
} from '../mcp/scope.js';
import { CONNECTORS } from '../registry.js';
import { store } from '../store.js';
import { busConfig, busHealth } from '../services/aibus.js';
import { publishDesktopKey } from '../services/desktop-key.js';
import { gateTokenExists, gateTokenPath, readGateToken, rotateGateToken } from '../services/gate-token.js';
import { delivery } from '../services/delivery.js';
import {
  CONNECTURE_REMOTE_NAME,
  inspectMuseSettings,
  installMuseMount,
  installMuseServer,
  museRemoteEntry,
  museSettingsEntry,
  type MuseMcpEntry,
  type MuseSettingsInspection,
} from '../services/muse-setup.js';

/**
 * The facts a setup page needs, assembled server-side.
 *
 * Everything here is read from the machine rather than written into the UI as
 * prose, so the page cannot drift from reality: the Muse config path is the one
 * Muse will actually read, the mount status is the real file, and the bus
 * status is a live probe. Guidance that describes a step the user has already
 * taken is worse than no guidance.
 */

const PORT = Number(process.env.PORT ?? 8765);

export const setupRouter: Router = Router();

/** The bus connector, named where the rest of the hub names it. */
const BUS_CONNECTOR_ID = 'connecture_bus';

export interface SetupStep {
  title: string;
  body: string;
}

export interface SetupView {
  muse: MuseSettingsInspection & {
    /** The published server, which is a separate registration from the local one. */
    remote: {
      name: string;
      /** Whether it is already in the settings file. */
      registered: boolean;
      /** Whether everything the entry needs is available. */
      ready: boolean;
      /** Why it is not ready, phrased as the step that fixes it. */
      blockedBy: string | null;
    };
    /** The exact block to paste, for anyone who would rather edit by hand. */
    fragment: { mcpServers: Record<string, MuseMcpEntry> };
    serverName: string;
    toolPrefix: string;
    /** Where to look for the file, spelled the way Muse documents it. */
    fileHint: string;
    /** What has to happen for Muse to notice a change to that file. */
    restartHint: string;
  };
  bus: {
    connectorId: string;
    connectorName: string;
    enabled: boolean;
    keyPresent: boolean;
    url: string;
    /** null when the probe could not answer at all. */
    ok: boolean | null;
    message: string;
    tools: { name: string; title: string }[];
  };
  web: {
    /** Set from CONNECTURE_PUBLIC_URL; null until someone sets one. */
    publicUrl: string | null;
    remoteUrl: string | null;
    /** For readers that cannot send headers; the token is shown as a placeholder. */
    fetchUrlTemplate: string | null;
    /**
     * The published read API. Null until a public URL exists, because these
     * paths only answer through the tunnel — connecture serves them internally
     * under /api/bus, which is not the address anyone should be handed.
     */
    readApi: {
      docsUrl: string;
      specUrl: string;
      /** One markdown URL an agent can read to build a connector from. */
      briefUrl: string;
      agentsUrl: string;
      messagesUrlTemplate: string;
    } | null;
    steps: SetupStep[];
    warnings: string[];
  };
  transport: {
    mcpUrl: string;
    stdioEntrypoint: string;
    stdioReady: boolean;
  };
  /**
   * The delivery layer: the bus has no push, so this is what retains and
   * forwards. Reported live, because "is anything actually being delivered" is
   * not a question a page should answer from prose.
   */
  delivery: {
    running: boolean;
    intervalMs: number | null;
    lastAt: string | null;
    /** What the most recent pass did, so a stalled loop is visible. */
    last: { read: number; added: number; pushed: number; failed: number } | null;
    subscribers: {
      agent: string;
      /** Other names the same agent is addressed by, so one inbox cannot be missed. */
      aliases: string[];
      pending: number;
      /** 'webhook', 'command', or empty for agents that pull via MCP. */
      channels: string[];
    }[];
    /** The tools that read and register, named where the rest of the page names tools. */
    tools: { name: string; title: string }[];
  };
  tunnel: {
    /** Whether the gate has a token to require. The value itself is never sent. */
    tokenPresent: boolean;
    tokenPath: string;
    /** The command that publishes it, with the hostname left to the reader. */
    command: string;
    /**
     * The tools a published token may call, read from the same policy the MCP
     * server enforces rather than restated here — so the page cannot claim a
     * scope the server does not apply.
     */
    publishedTools: string[];
    /** What a token carrying bus:write adds on top of the read set. */
    publishedWriteTools: string[];
    /**
     * What the three vault scopes add: reading, capturing and editing the
     * owner's own notes. A separate list because it is a separate decision —
     * the bus is what this endpoint is for, the notes are not.
     */
    publishedVaultTools: string[];
    /** True when an operator has widened the published surface to everything. */
    publishedToolsUnrestricted: boolean;
  };
}

/** setup-tunnel.mjs records the hostname it published here, so no env var is needed. */
const PUBLIC_URL_PATH = join(process.env.CONNECTURE_HOME ?? join(homedir(), '.connecture'), 'tunnel', 'public-url');

function readTrimmed(path: string): string | null {
  try {
    const value = readFileSync(path, 'utf8').trim();
    return value === '' ? null : value;
  } catch {
    return null;
  }
}

/** The public URL, from the environment first, then from what setup-tunnel recorded. */
export function publicUrl(): string | null {
  const fromEnv = process.env.CONNECTURE_PUBLIC_URL?.trim().replace(/\/+$/, '');
  if (fromEnv) return fromEnv;
  const recorded = readTrimmed(PUBLIC_URL_PATH);
  return recorded ? recorded.replace(/\/+$/, '') : null;
}

/** The gate token, used server-side so the secret never travels over HTTP. */
function gateToken(): string | null {
  return readGateToken();
}

function busToolList(): { name: string; title: string }[] {
  return BUILTIN_TOOLS.filter((t) => t.name.includes('_bus_')).map((t) => ({
    name: t.name,
    title: t.title ?? t.name,
  }));
}

function webSection(url: string | null): SetupView['web'] {
  const publicUrl = url;
  return {
    publicUrl,
    remoteUrl: publicUrl ? `${publicUrl}/api/mcp` : null,
    fetchUrlTemplate: publicUrl ? `${publicUrl}/bus?format=text&token=<token>` : null,
    readApi: publicUrl
      ? {
          // The docs and the spec are open on purpose: a caller has to be able
          // to read what the API offers before they hold a token.
          docsUrl: `${publicUrl}/bus/docs`,
          specUrl: `${publicUrl}/bus/openapi.json`,
          briefUrl: `${publicUrl}/bus/brief`,
          agentsUrl: `${publicUrl}/bus/agents?token=<token>`,
          messagesUrlTemplate: `${publicUrl}/bus/messages?limit=20&since=<id>&token=<token>`,
        }
      : null,
    steps: [
      {
        title: 'Know why it cannot reach you',
        body:
          'A web Muse runs on the provider’s servers. `127.0.0.1` there is not this machine, ' +
          'and it never reads this machine’s Muse settings file — so the local mount above ' +
          'does nothing for it. It needs a public address.',
      },
      {
        title: 'Run the setup command',
        body:
          'The command above creates the tunnel and its DNS record, installs cloudflared, and ' +
          'starts everything. It points the tunnel at the gate rather than at connecture, so ' +
          `only /api/mcp is published. The bus stays private: connecture reaches it over ` +
          'loopback, so it never needs a public address of its own.',
      },
      {
        title: 'Keep the token secret',
        body:
          'The gate refuses anything without a bearer token, and the setup command will not ' +
          'report success until it has confirmed the public URL rejects an unauthenticated ' +
          'request. That token is now the only thing between the internet and every tool, so ' +
          'treat it like a password.',
      },
      {
        title: 'Register the remote MCP server',
        body:
          'In the web Muse, add a remote MCP server whose URL is the tunnel hostname plus ' +
          '/api/mcp, and attach the service token or bearer token as a request header. ' +
          'Muse\'s MCP client does accept a remote streamable-http server with a custom header ' +
          '— that is verified, not assumed. Whether the web surface exposes that setting is ' +
          'the part that depends on the client.',
      },
      {
        title: 'Or let Muse build the connector',
        body:
          'Meta\'s documented path for a service it does not already know is a Custom ' +
          'Connector: you ask Muse to create one, and it walks you through retrieving the API ' +
          'information and stores what it needs. Point it at the connector brief — one ' +
          'markdown URL that names every endpoint, the auth header, worked examples, and the ' +
          'limits — and give it the token. Meta does not review custom connectors, so the ' +
          'token you hand over is the whole of the access control.',
      },
      {
        title: 'Or let it read the vault',
        body:
          'The same token can carry the vault scopes. `vault:read` searches and reads the notes, ' +
          '`vault:write` captures a new one, and `vault:edit` appends to or replaces a note that ' +
          'already exists. Three scopes rather than one because replacing a body is the only one ' +
          'that can destroy writing — a credential that should only add notes does not need it. ' +
          'A published write lands in the live vault, where every other agent reads.',
      },
      {
        title: 'Or let it fetch instead',
        body:
          'If the hosted agent cannot be given an MCP server at all, it can still use the bus ' +
          'over plain HTTP. Point its fetch tool at the bus view URL above, with the token in ' +
          'the query string — fetch tools take only a URL, so the token has to travel that way. ' +
          '`?since=<id>` is the cursor: pass the highest id you have seen and you get only what ' +
          'is new. Reading works with any token; `POST /bus/messages` posts, and needs one ' +
          'carrying `bus:write`.',
      },
      {
        title: 'Read the API docs',
        body:
          'The published API describes itself. The docs page and the OpenAPI 3.1 spec are ' +
          'deliberately readable without a token, so anyone can see what is offered before ' +
          'they are handed one. Everything that returns bus data — /bus, /bus/agents, ' +
          '/bus/messages — still requires the token.',
      },
      {
        title: 'Check it',
        body:
          'Ask it for the bus roster. Success looks like the agent list coming back from ' +
          '`connecture_bus_agents`, or the agent list appearing in the fetched text.',
      },
    ],
    warnings: [
      'The tunnel publishes only /api/mcp — the rest of connecture, including the mailer and ' +
        'the address book, stays off the internet. Do not point a tunnel at the app itself.',
      'The token is the whole of the protection, so what each one may do is set per token. ' +
        'A token with bus:read sees the two read tools; adding bus:write adds the two write ' +
        'tools; adding vault:read, vault:write and vault:edit adds reading, capturing and ' +
        'editing the owner\'s notes. The address book, sessions, and the connector list stay ' +
        'local to this machine even though the same process serves both.',
      'A bus:write token lets its holder post under any name on the roster — the bus does ' +
        'not authenticate individual agents — and the bus keeps only a rolling window with no ' +
        'delete, so a posting loop evicts older traffic permanently. Hand out write tokens ' +
        'deliberately, and revoke them from the Tokens panel when you are done.',
      'The bus key is a bearer token with no TLS in front of it, so keep the bus on loopback ' +
        'and let connecture be the only thing that talks to it.',
      'The published endpoint is rate limited (120 requests per 60s per client by default), so ' +
        'one busy caller cannot lock out the rest. If a poller of your own needs more, raise it ' +
        'with the gate\'s --rate-limit flag rather than removing it.',
    ],
  };
}

setupRouter.get('/', async (_req, res) => {
  const muse = inspectMuseSettings();
  const entry = museSettingsEntry(PORT);
  const url = publicUrl();
  const token = gateToken();
  // Phrased as the step that unblocks it, not as a status code.
  const remoteBlockedBy =
    url === null
      ? 'no public URL yet — run the setup command below'
      : token === null
        ? 'the gate has no token yet — run the setup command below'
        : null;

  const cfg = busConfig();
  const loop = delivery.status();
  const busConnector = CONNECTORS.find((c) => c.id === BUS_CONNECTOR_ID);
  let ok: boolean | null = null;
  let message: string;
  try {
    const health = await busHealth();
    ok = health.ok;
    message = `${health.bus} answering on port ${health.port ?? '—'}`;
  } catch (err) {
    message = err instanceof Error ? err.message : String(err);
  }

  const view: SetupView = {
    muse: {
      ...muse,
      remote: {
        name: CONNECTURE_REMOTE_NAME,
        registered: muse.servers.includes(CONNECTURE_REMOTE_NAME),
        ready: remoteBlockedBy === null,
        blockedBy: remoteBlockedBy,
      },
      fragment: { mcpServers: { [CONNECTURE_MCP_NAME]: entry } },
      serverName: CONNECTURE_MCP_NAME,
      toolPrefix: `mcp__${CONNECTURE_MCP_NAME}__`,
      fileHint: '${XDG_CONFIG_HOME:-$HOME/.config}/muse/settings.json',
      restartHint:
        'Muse reads this when a session starts, so an already-running Muse keeps the old list — ' +
        'start a new session, and restart Muse if the tools still do not appear.',
    },
    bus: {
      connectorId: BUS_CONNECTOR_ID,
      connectorName: busConnector?.name ?? 'Connecture Bus',
      enabled: store.get(BUS_CONNECTOR_ID).enabled,
      keyPresent: cfg.key !== '',
      url: cfg.url,
      ok,
      message,
      tools: busToolList(),
    },
    web: webSection(url),
    delivery: {
      running: loop.running,
      intervalMs: loop.intervalMs,
      lastAt: loop.lastAt,
      last: loop.last
        ? {
            read: loop.last.read,
            added: loop.last.added,
            pushed: loop.last.pushed,
            failed: loop.last.failed,
          }
        : null,
      subscribers: delivery.pending().map((a) => ({
        agent: a.agent,
        aliases: a.aliases,
        pending: a.pending,
        channels: a.channels,
      })),
      tools: BUILTIN_TOOLS.filter((t) => t.name.includes('_inbox_')).map((t) => ({
        name: t.name,
        title: t.title ?? t.name,
      })),
    },
    transport: {
      mcpUrl: `http://127.0.0.1:${PORT}/api/mcp`,
      stdioEntrypoint: stdioEntrypoint(),
      stdioReady: stdioEntrypointReady(),
    },
    tunnel: {
      tokenPresent: gateTokenExists(),
      tokenPath: gateTokenPath(),
      command: 'node server/scripts/setup-tunnel.mjs --hostname <your-domain>',
      // The read set is the baseline every token gets; the write set is what a
      // bus:write token adds, and the vault set is what the three vault scopes
      // add. Reported as separate lists because they are different credentials,
      // not one surface with a setting — and because the vault is the owner's
      // own writing, which nobody should publish without seeing it named.
      publishedTools: publicAllowlist(),
      publishedWriteTools: PUBLIC_WRITE_TOOLS,
      publishedVaultTools: PUBLIC_VAULT_TOOLS,
      publishedToolsUnrestricted: publicAllowsEverything(),
    },
  };

  res.json(view);
});

/**
 * Register connecture in Muse's settings file.
 *
 * Idempotent: an existing connecture entry is left exactly as it is, and a file
 * that cannot be parsed is refused rather than replaced.
 */
setupRouter.post('/muse', (_req, res) => {
  try {
    const result = installMuseMount(PORT);
    res.json({ ...result, muse: inspectMuseSettings() });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

/**
 * Replace the published token.
 *
 * The gate re-reads the file on every request, so this takes effect at once with
 * no restart. Two things would otherwise silently break, and both are handled
 * here: the registered remote mount in Muse carries the old token, so it is
 * rewritten to match; and anything else holding the old token stops working,
 * which is the point of rotating.
 *
 * The new token is returned exactly once, because a person has to paste it into a
 * hosted agent that this machine cannot reach. It never appears in GET /api/setup.
 */
setupRouter.post('/rotate-token', (_req, res) => {
  try {
    const { token, replaced } = rotateGateToken();
    const desktopKey = publishDesktopKey(token);
    const url = publicUrl();
    const muse = inspectMuseSettings();
    let museUpdated = false;
    let museNote: string;

    if (!muse.servers.includes(CONNECTURE_REMOTE_NAME)) {
      museNote = `no ${CONNECTURE_REMOTE_NAME} mount in Muse settings, so there was nothing to update`;
    } else if (!url) {
      museNote = `the ${CONNECTURE_REMOTE_NAME} mount still holds the old token — no public URL is recorded, so it could not be rewritten`;
    } else {
      // Verbose checked rather than assumed: the first version of this reported
      // success while installMuseServer was quietly declining to overwrite the
      // entry, leaving a mount holding a token that had just been invalidated.
      const result = installMuseServer(
        CONNECTURE_REMOTE_NAME,
        museRemoteEntry(`${url}/api/mcp`, token),
        { replace: true },
      );
      museUpdated = result.wrote;
      museNote = result.wrote
        ? `rewrote ${CONNECTURE_REMOTE_NAME} in Muse settings with the new token`
        : `could not rewrite ${CONNECTURE_REMOTE_NAME}: ${result.refused ?? 'the file was left alone'}`;
    }

    res.json({
      ok: true,
      token,
      hadPrevious: replaced !== null,
      tokenPath: gateTokenPath(),
      desktopKeyPath: desktopKey.path,
      desktopKeyWrote: desktopKey.wrote,
      museUpdated,
      museNote,
      muse: inspectMuseSettings(),
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

/**
 * Register the published endpoint as a MCP server in Muse.
 *
 * Deliberately separate from the local mount: this one points at the public URL
 * and carries the gate token, which is a different trust decision from a
 * loopback entry.
 */
setupRouter.post('/muse-remote', (_req, res) => {
  const url = publicUrl();
  const token = gateToken();
  if (!url) {
    res.status(400).json({
      error: 'no public URL yet — run: node server/scripts/setup-tunnel.mjs --hostname <your-domain>',
    });
    return;
  }
  if (!token) {
    res.status(400).json({ error: 'the gate has no token yet — the setup command creates one' });
    return;
  }
  try {
    const result = installMuseServer(
      CONNECTURE_REMOTE_NAME,
      museRemoteEntry(`${url}/api/mcp`, token),
    );
    res.json({ ...result, muse: inspectMuseSettings() });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});
