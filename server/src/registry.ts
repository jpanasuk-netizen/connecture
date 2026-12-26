import { INFERENCE_PROVIDERS } from './services/inference-providers.js';
import type { ConnectorDef } from './types.js';

/**
 * The connector registry — every system the connecture can talk to.
 *
 * `probes` are checked against $HOME at runtime to decide ready vs not-installed.
 * `auth.kind` drives which login surface the GUI renders:
 *   none      — already authenticated on this machine (e.g. an existing OAuth token)
 *   local     — works offline, no credentials
 *   localPath — needs a filesystem path chosen by the user
 *   apiKey    — renders a credential form
 *   oauth     — needs a registered developer app + OAuth round trip
 */
export const CONNECTORS: ConnectorDef[] = [
  // ---------------------------------------------------------------- agents
  {
    id: 'muse',
    name: 'Muse',
    category: 'agent',
    description:
      'Meta Muse Code agent. connecture talks to it directly, so the Muse tab is a real client rather than a wrapper around a command line.',
    discovery: 'binary',
    probes: ['.local/bin/muse', '.config/muse/auth.json'],
    capabilities: ['sessions', 'turns', 'approvals', 'models', 'streaming view', 'subagents', 'goals'],
    auth: {
      kind: 'none',
      fields: [],
      note: 'Authenticated already via the Meta OAuth device flow in ~/.config/muse/auth.json.',
    },
  },
  {
    id: 'freebuff',
    name: 'Freebuff',
    category: 'agent',
    description: 'Freebuff coding agent CLI. Owner of Connecture.',
    discovery: 'binary',
    probes: ['.local/bin/freebuff', '.config/manicode/freebuff', '.config/freebuff'],
    capabilities: ['prompt', 'edits'],
    auth: {
      kind: 'local',
      fields: [
        {
          key: 'FREEBUFF_TOKEN',
          label: 'Account token (optional)',
          kind: 'password',
          required: false,
          help: 'Leave blank to use the CLI’s existing session.',
        },
      ],
    },
  },
  {
    id: 'grok',
    name: 'Grok',
    category: 'agent',
    description: 'xAI Grok CLI, with its plugin marketplace and hook system.',
    discovery: 'configDir',
    probes: ['.grok/config.toml', '.grok/bin/grok'],
    capabilities: ['prompt', 'plugins', 'hooks', 'memory'],
    auth: {
      kind: 'none',
      fields: [],
      note: 'Uses the stored session in ~/.grok/auth.json.',
    },
  },
  {
    id: 'grokbot',
    name: 'Grokbot',
    category: 'agent',
    description:
      'Hermes-side Grokbot continuity worker (desktop + shared transcripts).',
    discovery: 'path',
    probes: ['.hermes/shared/grokbot-continuity', '.hermes/desktop/grokbot-continuity'],
    capabilities: ['continuity', 'transcripts'],
    auth: { kind: 'none', fields: [] },
  },
  {
    id: 'hermes',
    name: 'Hermes',
    category: 'agent',
    description:
      'Hermes agent — the Python function-calling stack in ~/hermes plus its agent home in ~/.hermes.',
    discovery: 'configDir',
    probes: ['hermes/cli.py', '.hermes/.env'],
    capabilities: ['functions', 'prompting', 'json mode', 'mcp'],
    auth: {
      kind: 'apiKey',
      fields: [
        { key: 'OPENAI_API_KEY', label: 'OpenAI API key', kind: 'password', required: false },
        { key: 'ANTHROPIC_API_KEY', label: 'Anthropic API key', kind: 'password', required: false },
        { key: 'OPENAI_BASE_URL', label: 'OpenAI-compatible base URL', kind: 'url', required: false },
      ],
      note: '~/.hermes/.env already holds 12 provider keys; these override per-connector.',
    },
  },
  {
    id: 'cline',
    name: 'Cline',
    category: 'agent',
    description:
      'Cline coding agent — a VS Code extension (id saoudrizwan.claude-dev, formerly Claude Dev). MCP-native, so connecture mounts into its own MCP settings.',
    discovery: 'configDir',
    // It is a VS Code extension, not a CLI: the old ~/.config/cline probe was
    // simply the wrong place, which is why this reported not-installed.
    probes: [
      '/mnt/c/Users/jpana/.vscode/extensions',
      '.vscode/extensions',
      '.vscode-server/extensions',
    ],
    capabilities: ['coding agent', 'mcp', 'vscode extension'],
    auth: {
      kind: 'none',
      fields: [],
      note: 'Detected as an installed VS Code extension. Its model keys live in VS Code globalStorage, so there is nothing to paste here — connecture reaches it over MCP.',
    },
  },
  {
    id: 'autoclaw',
    name: 'Autoclaw',
    category: 'agent',
    description: 'Autoclaw agent. Not present on this machine — needs its install path and API shape.',
    discovery: 'remote',
    capabilities: ['unknown'],
    auth: {
      kind: 'apiKey',
      fields: [
        { key: 'AUTOCLAW_API_KEY', label: 'Autoclaw API key', kind: 'password', required: true },
        { key: 'AUTOCLAW_BASE_URL', label: 'Base URL', kind: 'url', required: false },
      ],
      note: 'Nothing named autoclaw exists on disk. Tell me what it is and I will wire it.',
    },
  },
  {
    id: 'connecture_bus',
    name: 'Connecture Bus',
    category: 'agent',
    description:
      'Independent local agent message bus — register agents, post messages, and read the bus history.',
    discovery: 'remote',
    capabilities: ['agent bus', 'register', 'messages', 'health'],
    auth: {
      kind: 'apiKey',
      pasteImportPath: '/mnt/d/Freebuff/copypaste/connecture-bus.txt',
      fields: [
        {
          key: 'CONNECTURE_BUS_KEY',
          label: 'Bus key',
          kind: 'password',
          required: true,
          placeholder: 'aibus_…',
          help: 'Send as either Authorization: Bearer or X-API-Key — the bus accepts both.',
        },
        {
          key: 'CONNECTURE_BUS_URL',
          label: 'Bus URL',
          kind: 'url',
          required: false,
          placeholder: 'http://127.0.0.1:8787',
        },
      ],
      note: 'This is a message bus, not an OpenAI-compatible model endpoint. /health is open; /v1/info and /v1/messages require the key and answer 401 without it.',
    },
  },

  // ------------------------------------------------------------- knowledge
  {
    id: 'obsidian',
    name: 'Obsidian',
    category: 'knowledge',
    description: 'Obsidian vault — search and write notes.',
    discovery: 'path',
    // The vault root, not the .obsidian config dir inside it.
    probes: ['house-handoff/vault-mirror'],
    capabilities: ['read', 'search', 'write'],
    auth: {
      kind: 'localPath',
      fields: [
        {
          key: 'OBSIDIAN_VAULT',
          label: 'Vault path',
          kind: 'text',
          required: true,
          placeholder: '~/house-handoff/vault-mirror',
        },
      ],
    },
  },

  {
    id: 'devin',
    name: 'Devin',
    category: 'agent',
    description:
      'Cognition Devin — cloud software-engineering sessions over the v1 REST API (sessions, playbooks, knowledge, secrets).',
    discovery: 'remote',
    capabilities: ['sessions', 'playbooks', 'knowledge', 'pr review'],
    auth: {
      kind: 'apiKey',
      docsUrl: 'https://docs.devin.ai/api-reference/authentication',
      fields: [
        {
          key: 'DEVIN_API_KEY',
          label: 'API key',
          kind: 'password',
          required: true,
          placeholder: 'apk_user_…',
          help: 'A personal or service API key from the Devin dashboard.',
        },
        {
          key: 'DEVIN_BASE_URL',
          label: 'Base URL',
          kind: 'url',
          required: false,
          placeholder: 'https://api.devin.ai/v1',
        },
      ],
      note: 'Verified endpoint: an unauthenticated GET on /v1/sessions answers 403 {"detail":"Unauthorized"} rather than 404.',
    },
  },
  {
    id: 'opencode',
    name: 'OpenCode',
    category: 'agent',
    description:
      'OpenCode terminal coding agent — reads ~/.config/opencode/opencode.json with provider credentials in ~/.local/share/opencode/auth.json.',
    discovery: 'configDir',
    probes: [
      '.config/opencode',
      '.local/share/opencode',
      '/mnt/c/Users/jpana/.config/opencode',
      '/mnt/c/Users/jpana/.local/share/opencode',
    ],
    capabilities: ['coding agent', 'providers', 'skills', 'mcp', 'plugins'],
    auth: {
      kind: 'none',
      fields: [],
      note: 'Providers are managed by opencode itself (`opencode auth login`) and stored in auth.json, so this connector reports what is configured rather than storing keys of its own.',
    },
  },
  {
    id: 'vscode',
    name: 'VS Code',
    category: 'platform',
    description:
      'VS Code — every install on this machine (Linux desktop, WSL server, Windows client and Cursor), with its extension inventory.',
    discovery: 'configDir',
    probes: [
      '.vscode/extensions',
      '.vscode-server/extensions',
      '/mnt/c/Users/jpana/.vscode/extensions',
    ],
    capabilities: ['editor', 'extensions', 'mcp', 'tasks'],
    auth: {
      kind: 'none',
      fields: [],
      note: 'Detected from disk. VS Code reads MCP servers from .vscode/mcp.json, which is the supported way to mount connecture into it.',
    },
  },
  // ------------------------------------------------------------- inference
  // Generated from the provider table so all six share one probe and one shape.
  ...INFERENCE_PROVIDERS.map(
    (p): ConnectorDef => ({
      id: p.id,
      name: p.name,
      category: 'inference',
      description: `${p.name} model API — ${p.capabilities.slice(0, 4).join(', ')}.`,
      discovery: 'remote',
      capabilities: p.capabilities,
      auth: {
        kind: 'apiKey',
        docsUrl: p.docsUrl,
        ...(p.pasteImportPath ? { pasteImportPath: p.pasteImportPath } : {}),
        fields: [
          {
            key: p.keyEnv,
            label: 'API key',
            kind: 'password',
            required: true,
            ...(p.keyPlaceholder ? { placeholder: p.keyPlaceholder } : {}),
            ...(p.keyHelp ? { help: p.keyHelp } : {}),
          },
          {
            key: p.baseEnv,
            label: 'Base URL',
            kind: 'url',
            required: false,
            placeholder: p.baseUrl,
          },
          {
            key: p.modelEnv,
            label: 'Model',
            kind: 'text',
            required: false,
            ...(p.defaultModel ? { placeholder: p.defaultModel } : {}),
            help: p.modelScoped
              ? 'Test sends a 1-token completion to this model to confirm the key may use it.'
              : 'Optional. Test lists the provider’s real model IDs — copy one from there.',
          },
        ],
        ...(p.note ? { note: p.note } : {}),
      },
    }),
  ),

  // -------------------------------------------------------------- platform
  {
    id: 'thunderbird',
    name: 'Thunderbird',
    category: 'platform',
    description:
      'Thunderbird address books — read every contact, pool them, split into 499-recipient batches, and (opt-in) write real mailing lists and send via Gmail SMTP.',
    discovery: 'configDir',
    // The WSL path is machine-specific; THUNDERBIRD_ROOT overrides discovery.
    probes: ['.thunderbird', '/mnt/c/Users/jpana/AppData/Roaming/Thunderbird/profiles.ini'],
    capabilities: ['address books', 'contacts', 'mailing lists', 'batch send', 'gmail smtp'],
    auth: {
      kind: 'apiKey',
      docsUrl: 'https://myaccount.google.com/apppasswords',
      fields: [
        {
          key: 'GMAIL_USER',
          label: 'Sending address',
          kind: 'text',
          required: true,
          placeholder: 'jpanasuk@gmail.com',
        },
        {
          key: 'GMAIL_APP_PASSWORD',
          label: 'Gmail app password',
          kind: 'password',
          required: true,
          help: 'A 16-character app password, not your account password. Requires 2FA on the Google account.',
        },
        {
          key: 'MAIL_BATCH_SIZE',
          label: 'Recipients per message',
          kind: 'text',
          required: false,
          placeholder: '499',
          help: 'Clamped to the provider per-message cap; 499 keeps it under Gmail’s 500.',
        },
        {
          key: 'MAIL_DAILY_CAP',
          label: 'Daily recipient cap',
          kind: 'text',
          required: false,
          placeholder: '500',
          help: 'Gmail free allows ~500 recipients/day; Workspace ~2000. Sends beyond this are refused, not queued.',
        },
        {
          key: 'MAIL_FOOTER',
          label: 'Message footer (optional)',
          kind: 'textarea',
          required: false,
          help: 'Left empty by your choice. Bulk commercial mail is legally required to carry an opt-out and a postal address in many jurisdictions.',
        },
      ],
      note: 'Reading contacts never writes to your profile. Writing lists is refused while Thunderbird is open, and skipped on CardDAV-synced books.',
    },
  },
  {
    id: 'abacus',
    name: 'Abacus.AI',
    category: 'platform',
    description: 'Abacus.AI platform API.',
    discovery: 'remote',
    capabilities: ['models', 'agents', 'chatllm'],
    auth: {
      kind: 'apiKey',
      fields: [
        { key: 'ABACUS_API_KEY', label: 'Abacus API key', kind: 'password', required: true },
      ],
      docsUrl: 'https://abacus.ai/',
      note: 'Not present locally. Confirm this is the Abacus you mean before I wire it.',
    },
  },
  {
    id: 'cloudflare',
    name: 'Cloudflare',
    category: 'platform',
    description:
      'Cloudflare account credentials — AI Gateway, R2 object storage, and zones. This is the one place to store Cloudflare access for the whole app.',
    discovery: 'remote',
    capabilities: ['ai gateway', 'r2 storage', 'zones', 'tunnels'],
    auth: {
      kind: 'apiKey',
      docsUrl: 'https://dash.cloudflare.com/profile/api-tokens',
      pasteImportPath: '/mnt/d/Freebuff/copypaste/cloudflarekey.txt',
      fields: [
        {
          key: 'CLOUDFLARE_API_TOKEN',
          label: 'API token',
          kind: 'password',
          required: true,
          help: 'Scoped token with AI Gateway:Edit. Prefer this over a global API key.',
        },
        {
          key: 'CLOUDFLARE_ACCOUNT_ID',
          label: 'Account ID',
          kind: 'text',
          required: true,
          placeholder: '32 hex characters',
        },
        { key: 'CLOUDFLARE_ZONE_ID', label: 'Zone ID (optional)', kind: 'text', required: false },
        {
          key: 'CLOUDFLARE_AI_GATEWAY',
          label: 'AI Gateway name (optional)',
          kind: 'text',
          required: false,
          placeholder: 'muse',
        },
        {
          key: 'R2_ACCESS_KEY_ID',
          label: 'R2 access key ID (optional)',
          kind: 'text',
          required: false,
        },
        {
          key: 'R2_SECRET_ACCESS_KEY',
          label: 'R2 secret access key (optional)',
          kind: 'password',
          required: false,
        },
        {
          key: 'R2_ENDPOINT',
          label: 'R2 S3 endpoint (optional)',
          kind: 'url',
          required: false,
          placeholder: 'https://<account>.r2.cloudflarestorage.com',
        },
        { key: 'R2_BUCKET', label: 'R2 bucket (optional)', kind: 'text', required: false },
      ],
      note: 'Values are written to ~/.connecture/state.json at mode 0600 and never returned by the API.',
    },
  },
];

/** Fast lookup by id. */
export const CONNECTOR_BY_ID: ReadonlyMap<string, ConnectorDef> = new Map(
  CONNECTORS.map((c) => [c.id, c]),
);

/** Which connectors this build actually implements beyond auth capture. */
export const IMPLEMENTED: ReadonlySet<string> = new Set([
  'cline',
  'vscode',
  'opencode',
  'devin',
  'alibaba',
  'qwen',
  'deepseek',
  'anthropic',
  'openai',
  'muse',
  'obsidian',
  'freebuff',
  'grok',
  'grokbot',
  'hermes',
  'cloudflare',
  'darkbloom',
  'thunderbird',
  'connecture_bus',
]);
