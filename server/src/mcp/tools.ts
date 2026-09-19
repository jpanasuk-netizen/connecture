import type { McpToolDefinition, McpToolResult } from './protocol.js';
import { listConnectors, testConnector } from '../services/connectors.js';
import { CONNECTORS } from '../registry.js';

/**
 * The tool surface exposed to any MCP host that mounts connecture.
 * Names are prefixed so they do not collide with a host's own tools.
 */
export const TOOLS: McpToolDefinition[] = [
  {
    name: 'connecture_list_connectors',
    title: 'List connectors',
    description:
      'List every configured connection (agents, knowledge, platforms) with its live status and whether it is enabled.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'connecture_test_connector',
    title: 'Test a connector',
    description:
      'Run a live probe against one connector by id. For muse this performs a real MSP handshake; for cloudflare it validates the token and account.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Connector id, e.g. muse, obsidian, cloudflare.', enum: CONNECTORS.map((c) => c.id) },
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
];

const TOOL_NAMES = new Set(TOOLS.map((t) => t.name));

export function isKnownTool(name: string): boolean {
  return TOOL_NAMES.has(name);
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

/** Execute a tool call. Never throws — failures come back as isError results. */
export async function callTool(
  name: string,
  args: Record<string, unknown>,
): Promise<McpToolResult> {
  try {
    switch (name) {
      case 'connecture_list_connectors': {
        const connectors = listConnectors();
        return text({
          total: connectors.length,
          ready: connectors.filter((c) => c.status === 'ready').length,
          enabled: connectors.filter((c) => c.state.enabled).length,
          connectors: connectors.map((c) => ({
            id: c.id,
            name: c.name,
            category: c.category,
            status: c.status,
            enabled: c.state.enabled,
            implemented: c.implemented,
            detected: c.detected ?? null,
          })),
        });
      }

      case 'connecture_enabled_connectors': {
        const enabled = listConnectors().filter((c) => c.state.enabled);
        return text({
          count: enabled.length,
          connectors: enabled.map((c) => ({ id: c.id, name: c.name, status: c.status })),
        });
      }

      case 'connecture_test_connector': {
        const id = typeof args.id === 'string' ? args.id : '';
        if (!id) return errorText('id is required');
        if (!CONNECTORS.some((c) => c.id === id)) {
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

      default:
        return errorText(`unknown tool: ${name}`);
    }
  } catch (err) {
    return errorText(err instanceof Error ? err.message : String(err));
  }
}
