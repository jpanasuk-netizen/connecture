/** Connecture domain types. */

export type ConnectorCategory = 'agent' | 'knowledge' | 'inference' | 'platform';

/** Runtime status of a connector, computed fresh on each read. */
export type ConnectorStatus = 'ready' | 'needs-auth' | 'not-installed';

/** How a connector is discovered on this machine. */
export type DiscoveryKind = 'binary' | 'configDir' | 'path' | 'remote';

export type AuthKind = 'none' | 'local' | 'apiKey' | 'oauth' | 'localPath';

export interface AuthField {
  /** Env-style key the value is stored under. */
  key: string;
  label: string;
  kind: 'text' | 'password' | 'url' | 'textarea';
  required?: boolean;
  placeholder?: string;
  help?: string;
}

export interface AuthSpec {
  kind: AuthKind;
  fields: AuthField[];
  /** OAuth scopes, for the ones that need a registered app. */
  scopes?: string[];
  docsUrl?: string;
  /** Human note shown in the login dialog — usually the blocker to resolve. */
  note?: string;
  /**
   * A credentials bundle at this path can populate this connector in one click.
   * The API also accepts an explicit override path.
   */
  pasteImportPath?: string;
}

export interface ConnectorDef {
  id: string;
  name: string;
  category: ConnectorCategory;
  description: string;
  discovery: DiscoveryKind;
  /** Filesystem hints used to detect an existing local install. */
  probes?: string[];
  capabilities: string[];
  auth: AuthSpec;
}

/**
 * How a connector was created.
 *
 * `builtin` connectors are compiled into the registry; `mcp` and `api`
 * connectors are data the user added at runtime, pointed at something that
 * already exists rather than something this repo knows about in advance.
 */
export type ConnectorKind = 'builtin' | 'mcp' | 'api';

/**
 * A user-supplied MCP server.
 *
 * MCP's stdio transport is newline-delimited JSON-RPC (not LSP's
 * Content-Length framing), so `framing` only matters for stdio servers that do
 * something unusual.
 */
export interface McpServerConfig {
  transport: 'streamableHttp' | 'stdio';
  /** streamableHttp: the endpoint that accepts one JSON-RPC frame per POST. */
  url?: string;
  /** Non-secret headers to send with every request. */
  headers?: Record<string, string>;
  /** stdio: executable to spawn. */
  command?: string;
  args?: string[];
  framing?: 'auto' | 'contentLength' | 'lineDelimitedJson';
  /**
   * When set, the stored credential is sent as `Authorization: Bearer <value>`.
   * Most hosted MCP servers authenticate this way; free-form `headers` covers
   * the rest without a redeploy.
   */
  authHeader?: boolean;
}

/** How an API authenticates. Drives both the credential form and real calls. */
export interface ApiAuthSpec {
  scheme: 'none' | 'bearer' | 'apiKey' | 'basic';
  /** `apiKey` only: send in a header (default) or a query parameter. */
  in?: 'header' | 'query';
  /** `apiKey` only: header/parameter name, default `X-API-Key`. */
  name?: string;
}

export interface ApiConnectorConfig {
  /** Origin every operation path is resolved against. */
  baseUrl: string;
  /** Where the OpenAPI document lives, when it is not discovered automatically. */
  specUrl?: string;
  /** An inline OpenAPI document, for specs that are not fetchable. */
  spec?: Record<string, unknown>;
  auth: ApiAuthSpec;
  /** Credential keys, defaulted per scheme so callers rarely set them. */
  tokenKey?: string;
  usernameKey?: string;
}

/** A connector the user added at runtime. Persisted, never compiled. */
export interface CustomConnectorDef {
  id: string;
  name: string;
  description: string;
  category: ConnectorCategory;
  kind: 'mcp' | 'api';
  /** Present when `kind` is `mcp`. */
  mcp?: McpServerConfig;
  /** Present when `kind` is `api`. */
  api?: ApiConnectorConfig;
  createdAt: string;
  updatedAt: string;
}

export interface ConnectorState {
  enabled: boolean;
  /** Stored server-side only; never returned to the client in full. */
  credentials: Record<string, string>;
  lastCheckedAt?: string;
  lastStatus?: 'ok' | 'error' | 'unknown';
  lastMessage?: string;
}

export interface ConnectorView extends ConnectorDef {
  state: ConnectorState;
  status: ConnectorStatus;
  /** What we actually found, e.g. a resolved binary path. */
  detected?: string;
  /** Whether this build ships a working implementation (vs. auth-only stub). */
  implemented: boolean;
  /** `builtin` unless the user added this at runtime. */
  kind: ConnectorKind;
  /** The stored definition, for `mcp`/`api` connectors — so the GUI can edit it. */
  custom?: CustomConnectorDef;
  /** MCP servers we successfully handshook with, or API operations found. */
  inventory?: { tools?: string[]; operations?: string[]; specTitle?: string; specVersion?: string };
}
