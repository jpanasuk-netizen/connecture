import { existsSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { CONNECTORS, CONNECTOR_BY_ID, IMPLEMENTED } from '../registry.js';
import type { Finish } from '../messages/journal.js';
import {
  INFERENCE_BY_ID,
  authHeaders,
  extractModelIds,
  resolveConfig,
  type InferenceProvider,
} from './inference-providers.js';
import { store } from '../store.js';
import { authFieldsFor, credentialFields, customStore } from '../custom.js';
import type { ConnectorDef, ConnectorStatus, ConnectorView, CustomConnectorDef } from '../types.js';

/** Auth kinds that cannot be 'ready' until the user supplies something. */
const NEEDS_INPUT = new Set(['apiKey', 'oauth', 'localPath']);

/** Probe paths are relative to $HOME unless absolute or ~-prefixed. */
function expand(p: string): string {
  if (p.startsWith('~')) return join(homedir(), p.slice(1));
  if (isAbsolute(p)) return p;
  return join(homedir(), p);
}

/** First probe path that exists on disk. */
function detectLocal(def: ConnectorDef): string | undefined {
  if (!def.probes?.length) return undefined;
  for (const probe of def.probes) {
    const full = expand(probe);
    try {
      if (existsSync(full)) return full;
    } catch {
      /* unreadable probe is simply not a hit */
    }
  }
  return undefined;
}

function effectivePath(def: ConnectorDef): string | undefined {
  if (def.auth.kind === 'localPath') {
    const configured = store.get(def.id).credentials['OBSIDIAN_VAULT'];
    if (configured) return resolve(expand(configured));
  }
  return undefined;
}

/** Compute the status fresh — never cached, since the filesystem can change. */
export function computeStatus(def: ConnectorDef): { status: ConnectorStatus; detected?: string } {
  const local = detectLocal(def);
  const state = store.get(def.id);

  if (def.discovery !== 'remote' && !local) {
    return { status: 'not-installed' };
  }

  if (def.auth.kind === 'localPath') {
    const vault = effectivePath(def) ?? local;
    if (!vault || !existsSync(vault)) return { status: 'needs-auth' };
    return { status: 'ready', detected: vault };
  }

  if (NEEDS_INPUT.has(def.auth.kind)) {
    const required = def.auth.fields.filter((f) => f.required);
    const satisfied = required.every((f) => (state.credentials[f.key] ?? '') !== '');
    return satisfied
      ? { status: 'ready', detected: local }
      : { status: 'needs-auth', detected: local };
  }

  return { status: 'ready', detected: local ?? state.lastMessage };
}

export function toView(def: ConnectorDef): ConnectorView {
  const { status, detected } = computeStatus(def);
  const state = store.get(def.id);
  return {
    ...def,
    state: {
      ...state,
      // Never ship credential values to the client; only which keys are set.
      credentials: Object.fromEntries(
        Object.entries(state.credentials).map(([k, v]) => [k, v ? '••••••••' : '']),
      ),
    },
    status,
    detected,
    implemented: IMPLEMENTED.has(def.id),
    kind: 'builtin',
  };
}

// ------------------------------------------------- connectors added at runtime

/**
 * What a connector contributes, once it has been probed.
 *
 * Held here rather than fetched inside `toView`, which must stay synchronous
 * and network-free: it runs for every connector on every list request.
 */
const inventoryCache = new Map<
  string,
  { tools?: string[]; operations?: string[]; specTitle?: string; specVersion?: string }
>();

export function setInventory(
  id: string,
  inventory: { tools?: string[]; operations?: string[]; specTitle?: string; specVersion?: string },
): void {
  inventoryCache.set(id, inventory);
}

export function clearInventory(id?: string): void {
  if (id) inventoryCache.delete(id);
  else inventoryCache.clear();
}

/**
 * Status for an added connector.
 *
 * `not-installed` never applies: the user pointed at something that already
 * exists, so the only question is whether the credentials it needs are stored.
 */
function customStatus(def: CustomConnectorDef): { status: ConnectorStatus; detected?: string } {
  const credentials = store.get(def.id).credentials;
  const missing = credentialFields(def).filter((f) => !credentials[f.key]);
  const detected =
    def.kind === 'mcp'
      ? (def.mcp?.url ?? def.mcp?.command)
      : def.api?.baseUrl;
  return missing.length > 0 ? { status: 'needs-auth', detected } : { status: 'ready', detected };
}

/** Project an added connector into the same view shape as a builtin. */
export function customToView(def: CustomConnectorDef): ConnectorView {
  const { status, detected } = customStatus(def);
  const state = store.get(def.id);
  const fields = authFieldsFor(def);

  return {
    id: def.id,
    name: def.name,
    category: def.category,
    description: def.description,
    // Added connectors are reached over the network (or spawned on demand),
    // so there is no filesystem probe that could make this 'not-installed'.
    discovery: 'remote',
    capabilities: def.kind === 'mcp' ? ['mcp', 'tools'] : ['rest', 'openapi'],
    auth: {
      kind: fields.length > 0 ? 'apiKey' : 'none',
      fields,
      note:
        def.kind === 'mcp'
          ? 'MCP server you supplied. It is mounted into Muse sessions when enabled.'
          : 'OpenAPI service you supplied. Each operation becomes a tool.',
    },
    state: {
      ...state,
      // Same rule as builtins: only which keys are set, never the values.
      credentials: Object.fromEntries(
        Object.entries(state.credentials).map(([k, v]) => [k, v ? '••••••••' : '']),
      ),
    },
    status,
    detected,
    implemented: true,
    kind: def.kind,
    custom: def,
    ...(inventoryCache.has(def.id) ? { inventory: inventoryCache.get(def.id) } : {}),
  };
}

/** Every connector: the builtin registry, then anything added at runtime. */
export function listConnectors(): ConnectorView[] {
  return [...CONNECTORS.map(toView), ...customStore.list().map(customToView)];
}

export function getConnector(id: string): ConnectorView | undefined {
  const def = CONNECTOR_BY_ID.get(id);
  if (def) return toView(def);
  const custom = customStore.get(id);
  return custom ? customToView(custom) : undefined;
}

/** Whether an id refers to any connector at all, builtin or added. */
export function connectorExists(id: string): boolean {
  return CONNECTOR_BY_ID.has(id) || customStore.has(id);
}

export interface ProbeResult {
  ok: boolean;
  message: string;
}

/**
 * Probe an added connector for real: complete an MCP handshake, or fetch and
 * parse the OpenAPI document. Either one proves the endpoint and the stored
 * credentials, which is the only thing worth reporting.
 */
async function probeCustom(def: CustomConnectorDef): Promise<ProbeResult> {
  if (def.kind === 'mcp') {
    const { handshake } = await import('./mcp-connector.js');
    try {
      // refresh: a probe is exactly when the user wants the truth, not a cache.
      const hs = await handshake(def, { refresh: true });
      const names = hs.tools.map((t) => t.name);
      setInventory(def.id, { tools: names });
      const bits = [`${hs.serverInfo.name} ${hs.serverInfo.version}`];
      bits.push(
        hs.toolsUnavailable
          ? 'server exposes no tools'
          : `${names.length} tool(s)${names.length > 0 ? `: ${names.slice(0, 6).join(', ')}` : ''}`,
      );
      bits.push(`protocol ${hs.protocolVersion}`);
      return { ok: true, message: bits.join(' · ') };
    } catch (err) {
      clearInventory(def.id);
      return { ok: false, message: err instanceof Error ? err.message : String(err) };
    }
  }

  const { specInventory } = await import('./api-connector.js');
  try {
    const inventory = await specInventory(def, { refresh: true });
    setInventory(def.id, {
      operations: inventory.operations,
      specTitle: inventory.specTitle,
      specVersion: inventory.specVersion,
    });
    const ops = inventory.operations;
    return {
      ok: true,
      message: [
        inventory.specTitle,
        `${ops.length} operation(s)${ops.length > 0 ? `: ${ops.slice(0, 5).join(', ')}` : ''}`,
        inventory.fetchedFrom ? `spec at ${inventory.fetchedFrom}` : 'pasted spec',
      ]
        .filter(Boolean)
        .join(' · '),
    };
  } catch (err) {
    clearInventory(def.id);
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}

function countMarkdown(dir: string, budget = 2000): { files: number; dirs: number } {
  let files = 0;
  let dirs = 0;
  const stack = [dir];
  while (stack.length && files < budget) {
    const current = stack.pop() as string;
    let entries: string[];
    try {
      entries = readdirSync(current);
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.startsWith('.')) continue;
      const full = join(current, entry);
      let isDir = false;
      try {
        isDir = statSync(full).isDirectory();
      } catch {
        continue;
      }
      if (isDir) {
        dirs += 1;
        stack.push(full);
      } else if (entry.toLowerCase().endsWith('.md')) {
        files += 1;
      }
    }
  }
  return { files, dirs };
}

/**
 * Probe any inference provider: validate the key against its model catalogue,
 * surface real model IDs, and — where the catalogue is not key-scoped — prove
 * the grant with an actual request.
 */
async function probeInference(provider: InferenceProvider): Promise<ProbeResult> {
  const { key, base, model } = resolveConfig(provider);
  if (!key) return { ok: false, message: `missing ${provider.keyEnv}` };

  const headers = authHeaders(provider, key);
  let finish: Finish | undefined;

  try {
    // 1. The catalogue both validates the key and reveals real model IDs.
    const res = await fetch(`${base}${provider.modelsPath ?? '/models'}`, {
      headers,
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      const detail = res.status === 401 || res.status === 403 ? 'key rejected' : `HTTP ${res.status}`;
      return { ok: false, message: `${provider.name}: ${detail}` };
    }
    const ids = extractModelIds(await res.json());

    const bits = [`${ids.length} models`];
    if (ids.length > 0) bits.push(`e.g. ${ids.slice(0, 3).join(', ')}`);

    if (model) {
      // Catalogue membership is a cheap sanity check where it is meaningful.
      const listed = ids.some((id) => id === model);
      if (!provider.modelScoped) {
        bits.push(listed ? `model \`${model}\` listed` : `model \`${model}\` not in catalogue`);
      }
    }

    // 2. Optional balance/credits, if the provider exposes one.
    if (provider.balancePath) {
      try {
        const balRes = await fetch(`${base}${provider.balancePath}`, {
          headers,
          signal: AbortSignal.timeout(10_000),
        });
        if (balRes.ok) {
          const b = (await balRes.json()) as { balance_usd?: string };
          if (b.balance_usd !== undefined) bits.push(`balance $${b.balance_usd}`);
        }
      } catch {
        /* balance is a nicety */
      }
    }

    // 3. When the catalogue is NOT key-scoped, listing it proves nothing about
    //    this key's grant — only a real request against the model does.
    if (provider.modelScoped) {
      if (!model) {
        bits.push('set a model to verify the grant');
      } else {
        // This probe sends a real prompt. Keep it distinct from user chats.
        const { messages } = await import('../messages/runtime.js');
        finish = messages().store.journal.model('connector-probe', provider.id, 'ping', undefined, model);
        const checkRes = await fetch(`${base}/chat/completions`, {
          method: 'POST',
          headers: { ...headers, 'content-type': 'application/json' },
          body: JSON.stringify({
            model,
            messages: [{ role: 'user', content: 'ping' }],
            max_tokens: 1,
            stream: false,
          }),
          signal: AbortSignal.timeout(45_000),
        });
        const body = (await checkRes.json()) as {
          error?: { code?: string; message?: string };
          choices?: { message?: { content?: string } }[];
        };
        const answer = body.choices?.[0]?.message?.content;
        if (!checkRes.ok) finish(`http-${checkRes.status}`);
        else if (body.error) finish('failed');
        else if (typeof answer === 'string' && answer.length) finish('received', answer);
        else finish('empty');
        if (body.error) {
          const code = body.error.code ?? 'error';
          const hint =
            code === 'model_not_allowed'
              ? ` — this key is scoped per model; grant it \`${model}\` or set ${provider.modelEnv} to one it already has`
              : '';
          return {
            ok: false,
            message: `${code}: ${body.error.message ?? 'request rejected'}${hint}`,
          };
        }
        bits.push(`model \`${model}\` permitted`);
      }
    }

    return { ok: true, message: bits.join(' · ') };
  } catch (err) {
    finish?.('failed');
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * A real probe for a connector. The implemented ones make live calls; the rest
 * only report whether their credentials are present.
 */
export async function testConnector(id: string): Promise<ProbeResult> {
  const added = customStore.get(id);
  if (added) return probeCustom(added);

  const def = CONNECTOR_BY_ID.get(id);
  if (!def) return { ok: false, message: `unknown connector: ${id}` };

  // Every inference provider shares one probe implementation.
  const provider = INFERENCE_BY_ID.get(id);
  if (provider) return probeInference(provider);

  const { status, detected } = computeStatus(def);

  switch (id) {
    case 'muse': {
      // Deferred import keeps the MSP host out of the module graph until needed.
      const { MspHost } = await import('./msp-client.js');
      const host = new MspHost();
      try {
        const info = await host.start();
        return {
          ok: true,
          message: `${info.serverInfo.name} ${info.serverInfo.version} · schema v${info.schema.version} · durability ${info.sessionDurability ?? 'unknown'}`,
        };
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : String(err) };
      } finally {
        await host.stop();
      }
    }

    case 'obsidian': {
      const vault = effectivePath(def) ?? detected;
      if (!vault) return { ok: false, message: 'no vault path configured' };
      if (!existsSync(vault)) return { ok: false, message: `vault not found: ${vault}` };
      const { files, dirs } = countMarkdown(vault);
      return { ok: true, message: `${files} markdown files across ${dirs} folders at ${vault}` };
    }

    case 'cloudflare': {
      const creds = store.get('cloudflare').credentials;
      const token = creds['CLOUDFLARE_API_TOKEN'] ?? '';
      const account = creds['CLOUDFLARE_ACCOUNT_ID'] ?? '';
      if (!token || !account) {
        return {
          ok: false,
          message: 'missing CLOUDFLARE_API_TOKEN and/or CLOUDFLARE_ACCOUNT_ID',
        };
      }
      try {
        // /user/tokens/verify rejects account-scoped tokens, so probe a real
        // account-scoped endpoint instead — it validates both token and account.
        const res = await fetch(
          `https://api.cloudflare.com/client/v4/accounts/${account}/ai-gateway/gateways`,
          { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15_000) },
        );
        const body = (await res.json()) as {
          success?: boolean;
          result?: unknown[];
          errors?: { message?: string }[];
        };
        if (!res.ok || !body.success) {
          return {
            ok: false,
            message: `Cloudflare rejected the request: ${body.errors?.[0]?.message ?? res.status}`,
          };
        }
        const extras: string[] = [`${body.result?.length ?? 0} gateway(s)`];
        if (creds['R2_ACCESS_KEY_ID']) extras.push('R2 keys stored');
        if (creds['R2_ENDPOINT']) {
          try {
            extras.push(`R2 ${new URL(creds['R2_ENDPOINT']).host}`);
          } catch {
            extras.push('R2 endpoint malformed');
          }
        }
        if (creds['CLOUDFLARE_ZONE_ID']) extras.push('zone set');
        return { ok: true, message: `account ${account.slice(0, 8)}… · ${extras.join(' · ')}` };
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : String(err) };
      }
    }

    case 'cline': {
      const { findCline } = await import('./ide.js');
      const installs = findCline();
      if (installs.length === 0) {
        return {
          ok: false,
          message: 'no Cline extension found in any VS Code extension directory',
        };
      }
      const detail = installs
        .map((i) => `${i.id} ${i.version}${i.globalStorage ? ' (state present)' : ' (no state yet)'}`)
        .join(' · ');
      return { ok: true, message: `${installs.length} install(s) · ${detail}` };
    }

    case 'vscode': {
      const { findVscodeInstalls } = await import('./ide.js');
      const installs = findVscodeInstalls();
      if (installs.length === 0) return { ok: false, message: 'no VS Code install found' };
      const total = installs.reduce((n, i) => n + i.extensionCount, 0);
      const agents = [...new Set(installs.flatMap((i) => i.agentExtensions))];
      const bits = [
        `${installs.length} install(s)`,
        `${total} extensions total`,
        installs.map((i) => `${i.label}: ${i.extensionCount}`).join(', '),
      ];
      if (agents.length > 0) bits.push(`agent-capable: ${agents.join(', ')}`);
      return { ok: true, message: bits.join(' · ') };
    }

    case 'opencode': {
      const { findOpencode } = await import('./ide.js');
      const installs = findOpencode();
      if (installs.length === 0) {
        return { ok: false, message: 'no opencode config or data directory found' };
      }
      const first = installs[0];
      const bits = [
        `config ${first.configDir}`,
        first.configFile ? 'opencode.json present' : 'no opencode.json',
      ];
      if (first.skills.length > 0) bits.push(`${first.skills.length} skill(s)`);
      bits.push(
        first.providers.length > 0
          ? `${first.providers.length} provider(s): ${first.providers.join(', ')}`
          : 'no providers configured yet (run `opencode auth login`)',
      );
      return { ok: true, message: bits.join(' · ') };
    }

    case 'devin': {
      const creds = store.get('devin').credentials;
      const key = creds['DEVIN_API_KEY'] ?? '';
      if (!key) return { ok: false, message: 'missing DEVIN_API_KEY' };
      const base = (creds['DEVIN_BASE_URL'] || 'https://api.devin.ai/v1').replace(/\/+$/, '');
      try {
        const res = await fetch(`${base}/sessions`, {
          headers: { Authorization: `Bearer ${key}` },
          signal: AbortSignal.timeout(20_000),
        });
        if (!res.ok) {
          const detail =
            res.status === 401 || res.status === 403 ? 'key rejected' : `HTTP ${res.status}`;
          return { ok: false, message: `Devin: ${detail}` };
        }
        const body = (await res.json()) as { sessions?: unknown[] } | unknown[];
        const count = Array.isArray(body) ? body.length : (body.sessions?.length ?? 0);
        return { ok: true, message: `${count} session(s) visible at ${base}` };
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : String(err) };
      }
    }

    case 'connecture_bus': {
      const creds = store.get('connecture_bus').credentials;
      const key = creds['CONNECTURE_BUS_KEY'] ?? '';
      if (!key) return { ok: false, message: 'missing CONNECTURE_BUS_KEY' };
      const base = (creds['CONNECTURE_BUS_URL'] || 'http://127.0.0.1:8787').replace(/\/+$/, '');

      // /health is unauthenticated, so it separates "bus is down" from
      // "bus is up but the key is wrong" — otherwise both look like one failure.
      let busName = 'unknown bus';
      try {
        const health = await fetch(`${base}/health`, { signal: AbortSignal.timeout(8_000) });
        if (!health.ok) return { ok: false, message: `${base} answered HTTP ${health.status}` };
        const h = (await health.json()) as { bus?: string };
        if (h.bus) busName = h.bus;
      } catch (err) {
        return {
          ok: false,
          message: `no bus listening at ${base} — is hermes-aibus running? (${
            err instanceof Error ? err.message : String(err)
          })`,
        };
      }

      try {
        const info = await fetch(`${base}/v1/info`, {
          headers: { Authorization: `Bearer ${key}` },
          signal: AbortSignal.timeout(10_000),
        });
        if (info.status === 401 || info.status === 403) {
          return { ok: false, message: `${busName} is up at ${base}, but the key was rejected` };
        }
        if (!info.ok) return { ok: false, message: `${busName}: /v1/info answered HTTP ${info.status}` };

        const body = (await info.json()) as {
          bus?: string;
          // The bus calls this field `agent`; it is a log of *registration
          // events*, so one agent can legitimately appear more than once.
          agents?: { agent?: string; name?: string; role?: string; model?: string }[];
          endpoint?: string;
        };
        const events = body.agents ?? [];
        const roster = new Map<string, string>();
        for (const entry of events) {
          const who = entry.agent ?? entry.name;
          if (!who) continue;
          const how = [entry.role, entry.model].filter(Boolean).join('/');
          if (!roster.has(who) || (how && roster.get(who) === '')) roster.set(who, how);
        }

        const bits = [body.bus ?? busName];
        if (roster.size === 0) {
          bits.push('no agents registered yet');
        } else {
          const shown = [...roster.entries()]
            .map(([who, how]) => (how ? `${who} (${how})` : who))
            .join(', ');
          bits.push(`${roster.size} agent(s): ${shown}`);
          if (events.length > roster.size) {
            bits.push(`${events.length} registration event(s)`);
          }
        }
        // Not the bus address — where the bus forwards traffic onward.
        if (body.endpoint) bits.push(`hermes downstream ${body.endpoint}`);
        return { ok: true, message: bits.join(' · ') };
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : String(err) };
      }
    }

    case 'thunderbird': {
      const { discoverThunderbird, collectContacts, planBatches } = await import(
        './thunderbird.js'
      );
      const creds = store.get('thunderbird').credentials;
      try {
        const discovery = await discoverThunderbird();
        if (discovery.profiles.length === 0) {
          return {
            ok: false,
            message: discovery.notes.join('; ') || 'no Thunderbird profile with an address book found',
          };
        }

        const { contacts } = await collectContacts(discovery);
        const plan = planBatches(contacts, {
          batchSize: Number(creds['MAIL_BATCH_SIZE']) || undefined,
        });
        const booked = discovery.profiles.reduce(
          (n, p) => n + p.addressBooks.reduce((m, b) => m + b.withEmail, 0),
          0,
        );
        const running = discovery.profiles.some((p) => p.running);

        const bits = [
          `${discovery.profiles.length} profile(s)`, 
          `${booked} addresses across ${discovery.profiles.reduce((n, p) => n + p.addressBooks.length, 0)} book(s)`,
          `${plan.totalRecipients} unique valid`,
          `${plan.batches.length} batch(es) of ≤${plan.batchSize}`,
        ];
        if (plan.overDailyCap > 0) bits.push(`needs ${plan.daysNeeded} days`);
        bits.push(running ? 'Thunderbird is OPEN (list writes blocked)' : 'Thunderbird closed');
        if (!creds['GMAIL_APP_PASSWORD']) bits.push('no app password yet — sending disabled');
        return { ok: true, message: bits.join(' · ') };
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : String(err) };
      }
    }

    case 'hermes':
    case 'grok':
    case 'grokbot':
    case 'freebuff': {
      if (status === 'not-installed') {
        return { ok: false, message: `not found on this machine (looked for ${def.probes?.join(', ')})` };
      }
      return { ok: true, message: `detected at ${detected}` };
    }

    default: {
      if (status === 'not-installed') {
        return {
          ok: false,
          message: `not found on this machine (looked for ${def.probes?.join(', ') ?? 'no declared path'})`,
        };
      }
      if (status === 'needs-auth') {
        const missing = def.auth.fields
          .filter((f) => f.required && !(store.get(id).credentials[f.key] ?? ''))
          .map((f) => f.key);
        return { ok: false, message: `missing credentials: ${missing.join(', ') || 'app registration'}` };
      }
      return { ok: true, message: 'credentials present (no live call implemented for this connector yet)' };
    }
  }
}
