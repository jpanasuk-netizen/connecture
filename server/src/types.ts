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
}
