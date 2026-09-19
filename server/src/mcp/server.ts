import {
  DEFAULT_PROTOCOL_VERSION,
  MCP_ERROR,
  fail,
  negotiateVersion,
  ok,
  type JsonRpcRequest,
  type JsonRpcResponse,
  type McpServerInfo,
} from './protocol.js';
import { TOOLS, callTool, isKnownTool } from './tools.js';

const SERVER_INFO: McpServerInfo = {
  name: 'connecture',
  title: 'Connecture connector hub',
  version: '0.1.0',
};

/**
 * A transport-agnostic MCP server.
 *
 * `handle` takes one JSON-RPC frame and returns a response, or null when the
 * frame was a notification (which by spec gets no reply). Callers are
 * responsible for framing: newline-delimited JSON over stdio, or one HTTP
 * request per frame.
 */
export function createMcpServer() {
  let initialized = false;

  async function handle(msg: unknown): Promise<JsonRpcResponse | null> {
    if (!msg || typeof msg !== 'object') {
      return fail(null, MCP_ERROR.invalidRequest, 'not a JSON-RPC object');
    }
    const req = msg as JsonRpcRequest;
    const id = req.id ?? null;
    const method = typeof req.method === 'string' ? req.method : '';

    if (!method) {
      return fail(id, MCP_ERROR.invalidRequest, 'missing method');
    }

    // Notifications carry no id and must not be answered.
    const isNotification = req.id === undefined;

    switch (method) {
      case 'initialize': {
        initialized = true;
        const params = (req.params ?? {}) as Record<string, unknown>;
        return ok(id as number | string, {
          protocolVersion: negotiateVersion(params.protocolVersion),
          capabilities: { tools: { listChanged: false } },
          serverInfo: SERVER_INFO,
          instructions:
            'Connecture exposes the configured connector hub. Use connecture_list_connectors first to discover what is available.',
        });
      }

      case 'notifications/initialized':
      case 'initialized':
        return null;

      case 'ping':
        return ok(id as number | string, {});

      case 'tools/list':
        return ok(id as number | string, { tools: TOOLS });

      case 'tools/call': {
        if (!initialized) {
          return fail(id, MCP_ERROR.invalidRequest, 'server not initialized');
        }
        const params = (req.params ?? {}) as Record<string, unknown>;
        const name = typeof params.name === 'string' ? params.name : '';
        if (!name) return fail(id, MCP_ERROR.invalidParams, 'tools/call requires a name');
        if (!isKnownTool(name)) {
          return fail(id, MCP_ERROR.invalidParams, `unknown tool: ${name}`);
        }
        const args =
          params.arguments && typeof params.arguments === 'object'
            ? (params.arguments as Record<string, unknown>)
            : {};
        const result = await callTool(name, args);
        return ok(id as number | string, result);
      }

      // Resources and prompts are not offered, but answering cleanly beats a
      // method-not-found for hosts that probe the full surface.
      case 'resources/list':
        return ok(id as number | string, { resources: [] });
      case 'prompts/list':
        return ok(id as number | string, { prompts: [] });

      default:
        if (isNotification) return null;
        return fail(id, MCP_ERROR.methodNotFound, `method not found: ${method}`);
    }
  }

  return { handle, serverInfo: SERVER_INFO, protocolVersion: DEFAULT_PROTOCOL_VERSION };
}

export type McpServer = ReturnType<typeof createMcpServer>;
