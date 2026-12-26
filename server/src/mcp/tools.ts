import type { McpToolDefinition, McpToolResult } from './protocol.js';
import { CHAT_TOOLS, WATERCOOLER_TOOLS, isChatTool, isWatercoolerTool, runChatTool, runWatercoolerTool } from '../messages/tools.js';
import { listConnectors, testConnector } from '../services/connectors.js';
import { CONNECTORS } from '../registry.js';
import { customStore } from '../custom.js';
import { callApiTool, generatedTools, resolveApiTool } from '../services/api-connector.js';
import { callProxiedTool, proxiedTools, resolveProxiedTool } from '../services/mcp-connector.js';
import {
  captureNote,
  editNote,
  readVault,
  searchVault,
} from '../services/vault.js';

/**
 * The tool surface exposed to any MCP host that mounts connecture.
 *
 * Three sources feed one list:
 *   1. the builtin tools below, which operate on the hub itself;
 *   2. an operation per OpenAPI endpoint on every enabled API connector;
 *   3. every tool on every enabled MCP connector, namespaced by connector id.
 *
 * The last two are derived at request time rather than compiled, which is the
 * entire point: pointing connecture at a service it has never heard of makes
 * that service callable without a code change.
 */

export const BUILTIN_TOOLS: McpToolDefinition[] = [
 {name:'connecture_bridge_status',title:'Last Bridge receipt',description:'Read the last manually sampled desktop service indicators. No logs, prompts or control actions.',inputSchema:{type:'object',properties:{},additionalProperties:false}},
  {
    name: 'connecture_list_connectors',
    title: 'List connectors',
    description:
      'List every connection (agents, knowledge, platforms, plus any API or MCP servers added at runtime) with its live status and whether it is enabled.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'connecture_test_connector',
    title: 'Test a connector',
    description:
      'Run a live probe against one connector by id. For muse this performs a real MSP handshake; for cloudflare it validates the token and account; for an added connector it handshakes the MCP server or fetches and parses the OpenAPI document.',
    inputSchema: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'Connector id, e.g. muse, obsidian, cloudflare.',
          enum: [...CONNECTORS.map((c) => c.id), ...customStore.ids()],
        },
      },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'connecture_enabled_connectors',
    title: 'Enabled connectors',
    description: 'Return only the connectors the user has switched on.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'connecture_thunderbird_plan',
    title: 'Thunderbird recipient batches',
    description:
      'Read Thunderbird address books, pool every contact with an address, and split them into sendable batches (default 499 per message, so a message stays under Gmail’s 500-recipient cap). Read-only: it never writes to the profile and never sends.',
    inputSchema: {
      type: 'object',
      properties: {
        batchSize: {
          type: 'number',
          description: 'Recipients per batch. Clamped to the provider per-message cap. Default 499.',
        },
        includeRecipients: {
          type: 'boolean',
          description: 'Include the recipient list in each batch. Default false, since it is personal data.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'connecture_muse_sessions',
    title: 'Muse sessions',
    description: 'List recent Muse (Meta) agent sessions, newest first.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: 'Max sessions to return (1-200). Default 20.' },
      },
      additionalProperties: false,
    },
  },

  // ------------------------------------------------------------------ the vault
  // The obsidian connector has always described itself as "search and write
  // notes" while only counting markdown files. These three are that claim: the
  // notes are the fleet's shared memory, so reading them and adding to them are
  // capabilities in their own right, with their own scopes.

  {
    name: 'connecture_vault_read',
    title: 'Read the vault',
    description:
      'Read the owner’s vault — the fleet’s markdown notes. Pass `query` to search note text, `path` to read one note or list one folder, or neither to list the vault root. Notes carry YAML frontmatter that acts as graph edges (author, created, supports, contradicts, supersedes), which is returned parsed as well as in place. Read-only, and the answer names the vault root it came from, since connecture may be pointed at a mirror rather than the vault itself.',
    inputSchema: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description:
            'Vault-relative path to a note (e.g. 40-Content/X_DAILY_QUEUE.md) or a folder. Absolute paths and `..` are refused.',
        },
        query: {
          type: 'string',
          description: 'Case-insensitive substring to search note text for, with line numbers.',
        },
        limit: {
          type: 'number',
          description: 'Max notes or matches to return (1-200). Default 20.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'connecture_vault_write',
    title: 'Capture a note',
    description:
      'Capture a NEW note in the vault, as a dated markdown file with edge frontmatter, defaulting to the 00-Inbox/ folder the fleet’s loop collects from. This is the only way to add a note: it refuses a filename that already exists rather than overwriting someone’s writing, so capture twice and you get two notes. To change a note that exists, use connecture_vault_edit.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Note name; becomes the filename, dated and slugified.' },
        body: { type: 'string', description: 'Markdown body. May be empty, for a stub to fill in later.' },
        folder: {
          type: 'string',
          description: 'Vault-relative folder. Default `00-Inbox`.',
        },
        author: {
          type: 'string',
          description: 'Author recorded in the frontmatter. Use your own agent name.',
        },
        supports: {
          type: 'array',
          items: { type: 'string' },
          description: 'Notes this one supports, as edge frontmatter. Bare names are wrapped in [[ ]].',
        },
        contradicts: {
          type: 'array',
          items: { type: 'string' },
          description: 'Notes this one contradicts.',
        },
        supersedes: {
          type: 'array',
          items: { type: 'string' },
          description: 'Notes this one replaces.',
        },
      },
      required: ['name'],
      additionalProperties: false,
    },
  },
  {
    name: 'connecture_vault_edit',
    title: 'Edit a note',
    description:
      'Change a note that already exists in the vault. The default mode appends a new section, which cannot destroy text. mode `replace` overwrites the whole body and throws the previous one away, so it has to be asked for by name. Appending lands as an uncommitted edit in the vault’s git tree, which is how the change stays visible before anything is committed — the fleet’s own rule drafts note edits through its loop for exactly that reason.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Vault-relative path to the note, e.g. 00-Inbox/2026-09-21-note.md' },
        text: { type: 'string', description: 'The markdown to append, or the entire new body when replacing.' },
        mode: {
          type: 'string',
          enum: ['append', 'replace'],
          description: 'Default `append`. `replace` discards the existing body.',
        },
        heading: {
          type: 'string',
          description: 'Heading for an appended section. Default `<author>, <date>`.',
        },
        author: { type: 'string', description: 'Who is editing. Use your own agent name.' },
      },
      required: ['path', 'text'],
      additionalProperties: false,
    },
  },

  // ------------------------------------------------- the hermes-aibus crew
  // These are how one agent reaches the others. Without them an agent can see
  // that the bus exists but has no way to say anything on it.

  {
    name: 'connecture_bus_agents',
    title: 'Who is on the bus',
    description:
      'List known seats and registered agents on the local hermes-aibus message bus, with their role, model and activity. Unseen seats have not registered or spoken yet. Agents marked idle are registered but have no traffic in the current window; `retired` names are held back from the roster. Use this to find who to hand work to.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'connecture_bus_read',
    title: 'Read the bus',
    description:
      'Read recent messages from the hermes-aibus bus, oldest first. Covers hand-offs, task claims and status posts from every registered agent.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: 'How many recent messages to return (1-200). Default 200.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'connecture_bus_send',
    title: 'Post to the bus',
    description:
      'Post a message to the hermes-aibus bus so other agents can see it. Use `to: "*"` to broadcast. Everyone registered on the bus can read this, so keep it to hand-offs and status.',
    inputSchema: {
      type: 'object',
      properties: {
        from: { type: 'string', description: 'Who is posting. Use your own agent name.' },
        text: { type: 'string', description: 'The message body.' },
        replyTo: {type:'integer', minimum:1, description:'When replying, use the original bus message id and send to its sender.'},
        thread: {type:'string', minLength:1, maxLength:64, description:'When replying, copy the original thread exactly.'},
        to: { type: 'string', description: 'Recipient agent name, or `*` to broadcast. Default `*`.' },
        topic: {
          type: 'string',
          description: 'Channel name, conventionally `task/<name>`, `status`, `handoff`, or `watercooler` to publish a short board note. Default `default`.'},
        payload: {
          type: 'object',
          description:
            'Optional structured detail. Put anything a reader must act on precisely here (paths, status codes, blockers) rather than only in the prose.',
        },
      },
      required: ['from', 'text'],
      additionalProperties: false,
    },
  },
  {
    name: 'connecture_week_collect',
    title: 'Collect the week from the bots',
    description:
      'Harvest a weekly roundup. Reads the archive and Stayple first, then optionally posts one collect/week frame and waits a short beat. It does not DM every seat. Use this when asked to collect information from the bots or write the week card. Returns markdown plus per-seat status. Canned “desk is live” replies do not count. Local only.',
    inputSchema: {
      type: 'object',
      properties: {
        from: { type: 'string', description: 'Who is asking. Default `desk`.' },
        since: { type: 'string', description: 'YYYY-MM-DD America/Chicago start. Default six days ago.' },
        until: { type: 'string', description: 'YYYY-MM-DD America/Chicago end. Default today.' },
        ask: {
          type: 'boolean',
          description: 'Default true: one collect frame on the wire after harvest. False is harvest only.',
        },
        waitMs: {
          type: 'number',
          description: 'How long to wait for live replies after asking, 0–30000. Default 8000.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'connecture_bus_register',
    title: 'Register on the bus',
    description:
      'Announce an agent on the hermes-aibus bus so it appears in the roster. Registering twice is harmless — it just re-logs the announcement.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Agent name, e.g. Muse.' },
        role: { type: 'string', description: 'Default `agent`.' },
        model: { type: 'string', description: 'Optional model this agent runs.' },
        note: { type: 'string', description: 'Optional note shown to other agents.' },
      },
      required: ['name'],
      additionalProperties: false,
    },
  },
  {
    name: 'connecture_inbox_read',
    title: 'Read messages addressed to me',
    description:
      'Take everything the delivery layer has filed for this agent: messages addressed to it by name, plus broadcasts it subscribed to, and nothing else. Reading consumes the messages by default, so the same hand-off is not acted on twice — pass ack: false to look without taking. This is the way to find out what was sent to you while you were not running, including messages the bus itself has already aged out of its window.',
    inputSchema: {
      type: 'object',
      properties: {
        agent: {
          type: 'string',
          description:
            'Whose mail to read. Must match the name used when subscribing. Defaults to CONNECTURE_AGENT_NAME, or `connecture`.',
        },
        limit: { type: 'integer', description: 'At most this many, newest kept. Defaults to all.' },
        ack: {
          type: 'boolean',
          description: 'Default true: mark the returned messages as taken. False leaves them pending.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'connecture_inbox_subscribe',
    title: 'Subscribe an agent to the bus',
    description:
      'Register an agent with the delivery layer so that messages concerning it are retained and, optionally, pushed. Without this an agent only ever sees the bus when it happens to read it — and anything it missed inside the bus window is gone.',
    inputSchema: {
      type: 'object',
      properties: {
        agent: { type: 'string', description: 'Agent name, e.g. Muse. Required.' },
        aliases: {
          type: 'array',
          items: { type: 'string' },
          description:
            'Other names this same agent is addressed by, e.g. ["freebuff"] for something the roster calls Buffy. Mail to any of them lands in this one inbox; without it, a message sent to the other name is filed for nobody.',
        },
        webhook: { type: 'string', description: 'Optional http(s) URL to POST each new message to.' },
        command: {
          type: 'string',
          description:
            'Optional local command to run for each new message, with the message JSON on stdin. For agents with no API of their own.',
        },
        topics: {
          type: 'array',
          items: { type: 'string' },
          description: 'Restrict to these topics. Empty or omitted means every topic.',
        },
        broadcasts: {
          type: 'boolean',
          description: 'Default true. False means only messages addressed to this agent by name.',
        },
        history: {
          type: 'string',
          enum: ['none', 'window'],
          description:
            'Default `none`, which starts at the present. `window` also files whatever the bus still has, so only use it when stale instructions are harmless.',
        },
      },
      required: ['agent'],
      additionalProperties: false,
    },
  },
  // Messages: how an agent sees what every chat is doing, and pitches in.
  // The gate sets the chat identity from the presenting token.
  ...CHAT_TOOLS,
  ...WATERCOOLER_TOOLS,
];

export interface ToolListing {
  tools: McpToolDefinition[];
  /** Enabled connectors that could not be read, so the gap is visible. */
  failures: { id: string; error: string }[];
  counts: { builtin: number; api: number; mcp: number };
}

/**
 * `allowProxy: false` stops this process re-exporting other MCP servers.
 *
 * Set when the caller is itself a connecture proxy, which is what keeps a
 * connector pointing back at this endpoint from recursing forever.
 */
export interface ToolOptions {
  museAgent?: () => string | null;
  allowProxy?: boolean;
  /** 'public' for a request that came through the gate. Absent means the local mount. */
  scope?: 'full' | 'public';
  /** The agent the presenting token is bound to, on a published request. */
  agent?: string | null;
}

/**
 * Who a chat tool acts as.
 *
 * On the local mount the caller says (`as`) and is believed, as with the bus
 * tools. Through the gate that would let any token holder speak as anyone, so
 * there the identity is the token's bound agent and whatever `as` the caller
 * sent is discarded — not checked against the binding, discarded, so there is
 * no value of it that changes who is speaking.
 */
export function chatArgs(args: Record<string, unknown>, opts: ToolOptions): Record<string, unknown> {
  if (opts.scope !== 'public') return opts.agent && args.as === undefined ? { ...args, as: opts.agent } : args;
  if (!opts.agent) {
    throw new Error(
      'this token is not bound to an agent, so there is nobody for it to speak as. Mint a token with the chat scope and an agent name, and use that.',
    );
  }
  return { ...args, as: opts.agent };
}

/**
 * The full tool list: builtins plus everything the added connectors expose.
 *
 * Builtins are always present even if every added connector is broken, and a
 * failure is reported alongside the list rather than replacing it.
 */
export async function listTools(opts: ToolOptions = {}): Promise<ToolListing> {
  const allowProxy = opts.allowProxy !== false;
  const [api, mcp] = await Promise.all([
    generatedTools(),
    allowProxy ? proxiedTools() : Promise.resolve({ tools: [], failures: [] }),
  ]);
  const builtin = opts.museAgent?.() ? BUILTIN_TOOLS : BUILTIN_TOOLS.filter((t) => !isWatercoolerTool(t.name));
  return {
    tools: [...builtin, ...api.tools.map((t) => t.tool), ...mcp.tools.map((t) => t.tool)],
    failures: [...api.failures, ...mcp.failures],
    counts: {
      builtin: builtin.length,
      api: api.tools.length,
      mcp: mcp.tools.length,
    },
  };
}

/**
 * Cheap test for whether a name could belong to an added connector.
 *
 * Every derived tool is named `connecture_<connectorId>_...`, so this avoids
 * fetching specs or respawning an MCP server just to answer "no such tool".
 */
function couldBeDerived(name: string): boolean {
  return customStore.ids().some((id) => name.startsWith(`connecture_${id}_`));
}

export async function isKnownTool(name: string, opts: ToolOptions = {}): Promise<boolean> {
  if (BUILTIN_TOOLS.some((t) => t.name === name)) return true;
  if (!couldBeDerived(name)) return false;
  const { tools } = await generatedTools();
  if (tools.some((t) => t.tool.name === name)) return true;
  if (opts.allowProxy === false) return false;
  const { tools: proxied } = await proxiedTools();
  return proxied.some((t) => t.tool.name === name);
}

/**
 * Which agent an inbox call is about.
 *
 * A host should not have to know the name its agent was subscribed under, so
 * CONNECTURE_AGENT_NAME supplies a default; an explicit argument always wins.
 */
function resolveAgent(value: unknown): string {
  if (typeof value === 'string' && value.trim() !== '') return value.trim();
  const configured = process.env.CONNECTURE_AGENT_NAME;
  return configured && configured.trim() !== '' ? configured.trim() : 'connecture';
}

function text(body: unknown): McpToolResult {
  return {
    content: [
      {
        type: 'text',
        text: typeof body === 'string' ? body : JSON.stringify(body, null, 2),
      },
    ],
  };
}

function errorText(message: string): McpToolResult {
  return { content: [{ type: 'text', text: message }], isError: true };
}

/**
 * A remote MCP tool's reply is already a tool result, so pass it through
 * rather than nesting it in another layer of content.
 */
function asToolResult(value: unknown): McpToolResult {
  if (value && typeof value === 'object' && Array.isArray((value as McpToolResult).content)) {
    return value as McpToolResult;
  }
  return text(value);
}

/** Execute a tool call. Never throws — failures come back as isError results. */
export async function callTool(
  name: string,
  args: Record<string, unknown>,
  opts: ToolOptions = {},
): Promise<McpToolResult> {
  try {
    if(name==='connecture_bridge_status'){
      if(opts.scope==='public'&&(!opts.agent||!process.env.CONNECTURE_BRIDGE_AGENT||opts.agent!==process.env.CONNECTURE_BRIDGE_AGENT))return errorText('Bridge access is disabled for this identity.');
      const {messages}=await import('../messages/runtime.js');
      const {bridgeStatus}=await import('../services/bridge.js');
      return text(bridgeStatus(messages().store.db))
    }
    if (isWatercoolerTool(name)) {
      const { messages } = await import('../messages/runtime.js');
      const agent = opts.museAgent?.();
      if (!agent) return errorText('The Watercooler requires an active agent credential with mcp and chat scopes.');
      return text(await runWatercoolerTool(messages(), name, args, agent));
    }
    if (isChatTool(name)) {
      // Loaded on first use: the conversation store is opened by the runtime,
      // and a process that never touches a chat tool should not open it.
      const { messages } = await import('../messages/runtime.js');
      return text(await runChatTool(messages(), name, chatArgs(args, opts)));
    }
    const builtin = await runBuiltin(name, args);
    if (builtin) return builtin;

    // Derived tools: an OpenAPI operation, then a tool on someone's MCP server.
    // API operations are plain HTTP and cannot recurse; only proxying can.
    if (couldBeDerived(name)) {
      const api = await resolveApiTool(name);
      if (api) return text(await callApiTool(api.def, api.op, args));

      if (opts.allowProxy !== false) {
        const proxied = await resolveProxiedTool(name);
        if (proxied) {
          return asToolResult(await callProxiedTool(proxied.def, proxied.remoteName, args));
        }
      }
    }

    return errorText(`unknown tool: ${name}`);
  } catch (err) {
    return errorText(err instanceof Error ? err.message : String(err));
  }
}

/** Run one of the compiled-in tools, or undefined when `name` is not one. */
async function runBuiltin(
  name: string,
  args: Record<string, unknown>,
): Promise<McpToolResult | undefined> {
  switch (name) {
    case 'connecture_list_connectors': {
      const connectors = listConnectors();
      const derived = connectors.filter((c) => c.kind !== 'builtin');
      return text({
        total: connectors.length,
        ready: connectors.filter((c) => c.status === 'ready').length,
        enabled: connectors.filter((c) => c.state.enabled).length,
        added: derived.length,
        connectors: connectors.map((c) => ({
          id: c.id,
          name: c.name,
          kind: c.kind,
          category: c.category,
          status: c.status,
          enabled: c.state.enabled,
          implemented: c.implemented,
          detected: c.detected ?? null,
          ...(c.inventory ? { inventory: c.inventory } : {}),
        })),
      });
    }

    case 'connecture_enabled_connectors': {
      const enabled = listConnectors().filter((c) => c.state.enabled);
      return text({
        count: enabled.length,
        connectors: enabled.map((c) => ({ id: c.id, name: c.name, kind: c.kind, status: c.status })),
      });
    }

    case 'connecture_test_connector': {
      const id = typeof args.id === 'string' ? args.id : '';
      if (!id) return errorText('id is required');
      if (!CONNECTORS.some((c) => c.id === id) && !customStore.has(id)) {
        return errorText(`unknown connector: ${id}`);
      }
      const result = await testConnector(id);
      return text({ id, ok: result.ok, message: result.message });
    }

    case 'connecture_thunderbird_plan': {
      const size = Number(args.batchSize ?? 499);
      const includeRecipients = args.includeRecipients === true;
      const { discoverThunderbird, collectContacts, planBatches } = await import(
        '../services/thunderbird.js'
      );

      const discovery = await discoverThunderbird();
      if (discovery.profiles.length === 0) {
        return errorText(discovery.notes.join('; ') || 'no Thunderbird profile found');
      }

      const { contacts, perBook } = await collectContacts(discovery);
      const plan = planBatches(contacts, {
        batchSize: Number.isFinite(size) ? size : undefined,
      });

      return text({
        books: discovery.profiles.flatMap((p) =>
          p.addressBooks.map((b) => ({
            profile: p.name,
            file: b.file,
            cards: b.cards,
            withEmail: b.withEmail,
            synced: b.synced,
          })),
        ),
        perBook,
        totalRecipients: plan.totalRecipients,
        duplicatesRemoved: plan.duplicatesRemoved,
        invalid: plan.invalid.length,
        batchSize: plan.batchSize,
        batchCount: plan.batches.length,
        overDailyCap: plan.overDailyCap,
        daysNeeded: plan.daysNeeded,
        warnings: plan.warnings,
        batches: plan.batches.map((b) => ({
          index: b.index,
          label: b.label,
          count: b.count,
          ...(includeRecipients ? { recipients: b.recipients } : {}),
        })),
      });
    }

    case 'connecture_vault_read': {
      if (typeof args.query === 'string' && args.query.trim() !== '') {
        return text(searchVault({ query: args.query, limit: Number(args.limit), folder: args.path }));
      }
      return text(readVault({ path: args.path, limit: Number(args.limit) }));
    }

    case 'connecture_vault_write': {
      return text(
        captureNote({
          name: args.name,
          body: args.body,
          folder: args.folder,
          author: args.author,
          supports: args.supports,
          contradicts: args.contradicts,
          supersedes: args.supersedes,
        }),
      );
    }

    case 'connecture_vault_edit': {
      return text(
        editNote({
          path: args.path,
          text: args.text,
          mode: args.mode,
          heading: args.heading,
          author: args.author,
        }),
      );
    }

    case 'connecture_muse_sessions': {
      const raw = Number(args.limit ?? 20);
      const limit = Number.isFinite(raw) ? Math.min(Math.max(raw, 1), 200) : 20;
      const { MspHost } = await import('../services/msp-client.js');
      const host = new MspHost();
      try {
        await host.start();
        const res = await host.request<{
          sessions: {
            sessionId: string;
            name?: string;
            title?: string;
            turnCount: number;
            status: string;
            updatedAt: string;
          }[];
        }>('session/list', { limit });
        return text({
          count: res.sessions?.length ?? 0,
          sessions: (res.sessions ?? []).map((s) => ({
            sessionId: s.sessionId,
            name: s.name ?? null,
            title: s.title ?? null,
            turns: s.turnCount,
            status: s.status,
            updatedAt: s.updatedAt,
          })),
        });
      } finally {
        await host.stop();
      }
    }

    // ------------------------------------------------------- hermes-aibus

    case 'connecture_bus_agents': {
      const { busAgents, busRead } = await import('../services/aibus.js');
      const { BUS_MAX_WINDOW, rosterView } = await import('../services/bus-summary.js');
      const { roster: rosterStore } = await import('../services/roster.js');
      const options = { retired: rosterStore.list(), knownSeats: true };
      const snapshot = await Promise.all([busAgents(), busRead(BUS_MAX_WINDOW)])
        .then(([info, window]) => ({
          bus: info.bus, downstream: info.endpoint, degraded: false,
          view: rosterView(info.agents, window, options),
        }))
        .catch(async () => {
          const { degradedWindow } = await import('../services/bus-mesh.js');
          return {
            bus: 'hermes-aibus', downstream: null, degraded: true,
            view: rosterView([], degradedWindow(BUS_MAX_WINDOW).messages.filter(message => !message.queued), options),
          };
        });
      const { bus, downstream, degraded, view } = snapshot;
      return text({
        bus,
        downstream,
        degraded,
        count: view.agents.length,
        agents: view.agents.map((a) => ({
          agent: a.agent,
          role: a.role ?? null,
          model: a.model ?? null,
          label: a.label ?? a.agent,
          registered: a.registered,
          registeredAt: a.ts ?? null,
          activity: a.activity,
          lastSeenAt: a.lastSeenAt,
          lastMessageId: a.lastMessageId,
        })),
        retired: view.retired.map((r) => ({ name: r.name, note: r.note })),
        registrationEvents: view.events,
      });
    }

    case 'connecture_bus_read': {
      const raw = Number(args.limit ?? 200);
      const limit = Number.isFinite(raw) ? Math.min(Math.max(raw, 1), 200) : 200;
      const { busRead } = await import('../services/aibus.js');
      const messages = await busRead(limit);
      return text({
        count: messages.length,
        messages: messages.map((m) => ({
          id: m.id ?? null,
          thread: m.thread ?? null,
          replyTo: m.replyTo ?? null,
          type: m.type ?? 'message',
          from: m.from ?? m.agent ?? null,
          to: m.to ?? null,
          topic: m.topic ?? null,
          text: m.text ?? '',
          payload: m.payload ?? null,
          ts: m.ts ?? null,
        })),
      });
    }

    case 'connecture_week_collect': {
      const { collectWeek } = await import('../services/bus-collect.js');
      const result = await collectWeek({
        from: typeof args.from === 'string' ? args.from : undefined,
        since: typeof args.since === 'string' ? args.since : undefined,
        until: typeof args.until === 'string' ? args.until : undefined,
        ask: args.ask !== false,
        waitMs: args.waitMs !== undefined ? Number(args.waitMs) : undefined,
      });
      return text({ ok: true, intercepted: 'collect', ...result });
    }

    case 'connecture_bus_send': {
      const from = typeof args.from === 'string' ? args.from.trim() : '';
      const body = typeof args.text === 'string' ? args.text.trim() : '';
      if (!from) return errorText('from is required — say which agent is posting');
      if (!body) return errorText('text is required');

      const { parseSend } = await import('../services/bus-write.js');
      const parsed = parseSend(args);
      if (!parsed.ok) return errorText(parsed.error);
      const dest = parsed.value.to ?? '*';
      const { looksLikeCollect, collectWeek } = await import('../services/bus-collect.js');
      if (!parsed.value.replyTo && !parsed.value.thread && looksLikeCollect(body) && (dest === '*' || dest.toLowerCase() === 'broadcast')) {
        const result = await collectWeek({ from, ask: true });
        return text({ ok: true, intercepted: 'collect', ...result });
      }

      // Let the in-process inbox and Messages hear the same confirmed post
      // immediately. Keep the tool's existing error response on a bus outage.
      const { busLink } = await import('../services/bus-link.js');
      const { message: posted } = await busLink.send(parsed.value, { queueOnFailure: false });
      return text({ ok: true, id: posted.id ?? null, from: posted.from ?? from, to: posted.to ?? '*' });
    }

    case 'connecture_bus_register': {
      const name = typeof args.name === 'string' ? args.name.trim() : '';
      if (!name) return errorText('name is required');
      const { busRegister } = await import('../services/aibus.js');
      return text(
        await busRegister({
          name,
          ...(typeof args.role === 'string' && args.role.trim() ? { role: args.role.trim() } : {}),
          ...(typeof args.model === 'string' && args.model.trim() ? { model: args.model.trim() } : {}),
          ...(typeof args.note === 'string' && args.note.trim() ? { note: args.note.trim() } : {}),
        }),
      );
    }

    // ---------------------------------------------------- delivery / inbox

    case 'connecture_inbox_read': {
      const { delivery, renderInboxText } = await import('../services/delivery.js');
      const agent = resolveAgent(args.agent);
      if (delivery.get(agent) === null) {
        const known = delivery.list().map((s) => s.agent);
        return errorText(
          `"${agent}" is not subscribed to delivery, so nothing has been filed for it. ` +
            (known.length > 0
              ? `Subscribed agents: ${known.join(', ')}.`
              : 'Nothing is subscribed yet — call connecture_inbox_subscribe first.'),
        );
      }
      const limit = Number.isFinite(Number(args.limit)) ? Number(args.limit) : undefined;
      const messages = delivery.inbox(agent, { limit });
      // Consume by default: a hand-off that keeps coming back is how the same
      // task gets executed repeatedly.
      const take = args.ack !== false;
      if (take && messages.length > 0) delivery.ack(agent, messages[messages.length - 1].busId);
      return text({
        agent,
        count: messages.length,
        consumed: take,
        remaining: delivery.inbox(agent).length,
        text: renderInboxText(agent, messages),
        messages,
      });
    }

    case 'connecture_inbox_subscribe': {
      const { delivery } = await import('../services/delivery.js');
      const agent = typeof args.agent === 'string' ? args.agent.trim() : '';
      if (!agent) return errorText('agent is required');
      const webhook = typeof args.webhook === 'string' ? args.webhook.trim() : '';
      if (webhook) {
        try {
          const url = new URL(webhook);
          if (url.protocol !== 'http:' && url.protocol !== 'https:') {
            return errorText(`webhook must be http or https, got ${url.protocol}`);
          }
        } catch {
          return errorText(`webhook is not a URL: ${webhook}`);
        }
      }
      const subscription = delivery.subscribe({
        agent,
        ...(Array.isArray(args.aliases) ? { aliases: args.aliases.map(String) } : {}),
        ...(webhook ? { webhook } : {}),
        ...(typeof args.command === 'string' && args.command.trim()
          ? { command: args.command.trim() }
          : {}),
        ...(Array.isArray(args.topics) ? { topics: args.topics.map(String) } : {}),
        ...(args.broadcasts !== undefined ? { broadcasts: args.broadcasts !== false } : {}),
        history: args.history === 'window' ? 'window' : 'none',
      });
      // Same as the HTTP route: settle the starting point now, so a message the
      // agent posts or receives immediately after subscribing is not skipped.
      await delivery.primeFromBus(subscription.agent);
      return text({
        ok: true,
        subscription,
        pending: delivery.inbox(agent).length,
        note:
          'Messages concerning this agent are now retained until it takes them, and the bus window ' +
          'no longer decides whether they survive.',
      });
    }

    default:
      return undefined;
  }
}
