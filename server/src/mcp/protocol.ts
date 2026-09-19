/**
 * Model Context Protocol — the subset needed to act as an MCP *server*
 * (so Muse, Grok, AutoClaw, and MiMo can mount connecture as a connector)
 * and as an MCP *client*.
 *
 * Wire format is JSON-RPC 2.0, newline-delimited over stdio, or
 * POSTed at a single HTTP endpoint for the streamable-HTTP transport.
 */

/** Newest first; we negotiate down to whatever the client asks for. */
export const SUPPORTED_PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'] as const;

export const DEFAULT_PROTOCOL_VERSION = '2025-06-18';

export const MCP_ERROR = {
  parseError: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internalError: -32603,
} as const;

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: number | string;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcSuccess {
  jsonrpc: '2.0';
  id: number | string;
  result: unknown;
}

export interface JsonRpcFailure {
  jsonrpc: '2.0';
  id: number | string | null;
  error: { code: number; message: string; data?: unknown };
}

export type JsonRpcResponse = JsonRpcSuccess | JsonRpcFailure;

export interface McpToolDefinition {
  name: string;
  title?: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface McpTextContent {
  type: 'text';
  text: string;
}

export interface McpToolResult {
  content: McpTextContent[];
  isError?: boolean;
}

export interface McpServerInfo {
  name: string;
  version: string;
  title?: string;
}

export interface McpClientInfo {
  name?: string;
  version?: string;
}

/** Build a JSON-RPC success frame. */
export function ok(id: number | string, result: unknown): JsonRpcSuccess {
  return { jsonrpc: '2.0', id, result };
}

/** Build a JSON-RPC error frame. */
export function fail(
  id: number | string | null,
  code: number,
  message: string,
  data?: unknown,
): JsonRpcFailure {
  return { jsonrpc: '2.0', id, error: { code, message, ...(data !== undefined ? { data } : {}) } };
}

/** Negotiate the protocol version, preferring the client's request. */
export function negotiateVersion(requested: unknown): string {
  if (typeof requested === 'string' && (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested)) {
    return requested;
  }
  return DEFAULT_PROTOCOL_VERSION;
}
