/**
 * Inference providers, described as data.
 *
 * Every connector here is the same shape — a key, a base URL, an optional
 * model, and a `/models` catalogue — so they share one descriptor type and one
 * probe rather than six copies of the same code.
 *
 * Auth is not uniform: OpenAI-compatible services take
 * `Authorization: Bearer`, Anthropic takes `x-api-key` plus a mandatory
 * `anthropic-version` header.
 */
import { store } from '../store.js';

export type InferenceAuth = 'bearer' | 'x-api-key';

export interface InferenceProvider {
  id: string;
  name: string;
  docsUrl: string;
  /** Base URL, no trailing slash. */
  baseUrl: string;
  auth: InferenceAuth;
  /** Headers every request must carry, e.g. Anthropic's API version. */
  staticHeaders?: Record<string, string>;
  /** Credential keys, all stored per connector in ~/.connecture/state.json. */
  keyEnv: string;
  baseEnv: string;
  modelEnv: string;
  /** Shown in the key field's help text. */
  keyHelp?: string;
  keyPlaceholder?: string;
  capabilities: string[];
  note?: string;
  /** Path to the model catalogue, relative to the base URL. */
  modelsPath?: string;
  /** Optional credits/balance endpoint, relative to the base URL. */
  balancePath?: string;
  /**
   * The catalogue is platform-wide rather than key-scoped, so the only way to
   * prove a key works for a given model is to make a request with it.
   */
  modelScoped?: boolean;
  /** Verified default, only where one has actually been confirmed. */
  defaultModel?: string;
  /** A credentials bundle in the drop folder that can populate this connector. */
  pasteImportPath?: string;
}

/**
 * Model IDs are deliberately NOT hardcoded. They churn — DeepSeek retired
 * `deepseek-chat` and `deepseek-reasoner` in July 2026 — so the probe reads the
 * live catalogue and reports real IDs to copy instead of guessing.
 */
export const INFERENCE_PROVIDERS: InferenceProvider[] = [
  {
    id: 'openai',
    name: 'OpenAI',
    docsUrl: 'https://platform.openai.com/docs/api-reference',
    baseUrl: 'https://api.openai.com/v1',
    auth: 'bearer',
    keyEnv: 'OPENAI_API_KEY',
    baseEnv: 'OPENAI_BASE_URL',
    modelEnv: 'OPENAI_MODEL',
    keyHelp: 'A project API key. Point the base URL at a gateway instead if you proxy OpenAI.',
    keyPlaceholder: 'sk-…',
    capabilities: ['chat completions', 'responses api', 'embeddings', 'model catalogue'],
  },
  {
    id: 'anthropic',
    name: 'Anthropic',
    docsUrl: 'https://platform.claude.com/docs/en/api/models/list',
    baseUrl: 'https://api.anthropic.com/v1',
    // Not OpenAI-compatible: a different header and a required version.
    auth: 'x-api-key',
    staticHeaders: { 'anthropic-version': '2023-06-01' },
    keyEnv: 'ANTHROPIC_API_KEY',
    baseEnv: 'ANTHROPIC_BASE_URL',
    modelEnv: 'ANTHROPIC_MODEL',
    keyHelp: 'Requires the anthropic-version header, which this connector sends automatically.',
    keyPlaceholder: 'sk-ant-…',
    capabilities: ['messages api', 'tool use', 'vision', 'model catalogue'],
    note: 'Anthropic uses x-api-key and a mandatory anthropic-version header rather than a bearer token, so it is wired separately from the OpenAI-compatible providers.',
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    docsUrl: 'https://api-docs.deepseek.com/api/list-models/',
    baseUrl: 'https://api.deepseek.com',
    auth: 'bearer',
    keyEnv: 'DEEPSEEK_API_KEY',
    baseEnv: 'DEEPSEEK_BASE_URL',
    modelEnv: 'DEEPSEEK_MODEL',
    keyHelp: 'OpenAI-compatible; the /v1 suffix is optional on this provider.',
    keyPlaceholder: 'sk-…',
    capabilities: ['chat completions', 'reasoning', 'model catalogue'],
  },
  {
    id: 'qwen',
    name: 'Qwen',
    docsUrl: 'https://www.alibabacloud.com/help/en/model-studio/compatibility-of-openai-with-dashscope',
    baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
    auth: 'bearer',
    // Distinct from alibaba's: the two connectors point at different regions
    // and their keys are not interchangeable, so they must not share a name.
    keyEnv: 'DASHSCOPE_INTL_API_KEY',
    baseEnv: 'DASHSCOPE_INTL_BASE_URL',
    modelEnv: 'DASHSCOPE_INTL_MODEL',
    keyHelp: 'A DashScope key issued for the Singapore (international) region.',
    keyPlaceholder: 'sk-…',
    capabilities: ['chat completions', 'qwen models', 'model catalogue'],
    note: 'Qwen models are served by Alibaba Cloud Model Studio (DashScope). This entry points at the international region; the Alibaba connector points at the China mainland region. Keys are region-specific, so installing both only makes sense if you hold keys for both.',
  },
  {
    id: 'alibaba',
    name: 'Alibaba Cloud',
    docsUrl: 'https://help.aliyun.com/en/model-studio/base-url',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    auth: 'bearer',
    keyEnv: 'DASHSCOPE_CN_API_KEY',
    baseEnv: 'DASHSCOPE_CN_BASE_URL',
    modelEnv: 'DASHSCOPE_CN_MODEL',
    keyHelp: 'A DashScope key issued for the China mainland region — not interchangeable with the international one.',
    keyPlaceholder: 'sk-…',
    capabilities: ['chat completions', 'model studio', 'model catalogue'],
    note: 'China mainland endpoint. Same platform as the Qwen connector, different region and a different key.',
  },
  {
    id: 'darkbloom',
    name: 'Darkbloom',
    docsUrl: 'https://darkbloom.dev/',
    baseUrl: 'https://api.darkbloom.dev/v1',
    auth: 'bearer',
    keyEnv: 'DARKBLOOM_API_KEY',
    baseEnv: 'DARKBLOOM_BASE_URL',
    modelEnv: 'DARKBLOOM_MODEL',
    keyHelp: 'From your Darkbloom dashboard. Keys are scoped per model.',
    keyPlaceholder: 'sk-db-…',
    capabilities: ['chat completions', 'responses api', 'model catalogue', 'pricing', 'balance'],
    modelsPath: '/models',
    balancePath: '/payments/balance',
    // The catalogue is platform-wide, so only a real request proves the grant.
    modelScoped: true,
    defaultModel: 'ternary-bonsai-2-27b',
    pasteImportPath: '/mnt/d/Freebuff/copypaste/darkbloom.txt',
    note: 'Keys are model-scoped: /v1/models lists the platform catalogue, not what your key may call. Test reports the mismatch explicitly.',
  },
];

export const INFERENCE_BY_ID: ReadonlyMap<string, InferenceProvider> = new Map(
  INFERENCE_PROVIDERS.map((p) => [p.id, p]),
);

/** Auth headers for one provider. */
export function authHeaders(provider: InferenceProvider, key: string): Record<string, string> {
  const headers: Record<string, string> = { ...(provider.staticHeaders ?? {}) };
  if (provider.auth === 'x-api-key') headers['x-api-key'] = key;
  else headers.Authorization = `Bearer ${key}`;
  return headers;
}

/** Resolve the effective base URL and model for a provider. */
export function resolveConfig(provider: InferenceProvider): {
  key: string;
  base: string;
  model: string;
} {
  const creds = store.get(provider.id).credentials;
  return {
    key: creds[provider.keyEnv] ?? '',
    base: (creds[provider.baseEnv] || provider.baseUrl).replace(/\/+$/, ''),
    model: creds[provider.modelEnv] || provider.defaultModel || '',
  };
}

/** `{data:[{id}]}`, `{models:[{id}]}`, or a bare array of ids. */
export function extractModelIds(body: unknown): string[] {
  const seen = new Set<string>();
  const push = (value: unknown) => {
    if (typeof value === 'string' && value) seen.add(value);
    else if (value && typeof value === 'object') {
      const id = (value as { id?: unknown; name?: unknown }).id ?? (value as { name?: unknown }).name;
      if (typeof id === 'string' && id) seen.add(id);
    }
  };

  if (Array.isArray(body)) body.forEach(push);
  else if (body && typeof body === 'object') {
    const obj = body as { data?: unknown; models?: unknown };
    if (Array.isArray(obj.data)) obj.data.forEach(push);
    else if (Array.isArray(obj.models)) obj.models.forEach(push);
  }
  return [...seen];
}
