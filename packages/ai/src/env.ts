import { createAnthropic } from '@ai-sdk/anthropic';
import { createAzure } from '@ai-sdk/azure';
import { createGoogle } from '@ai-sdk/google';
import { createOpenAI } from '@ai-sdk/openai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type { LanguageModel } from 'ai';
import { createOllama } from 'ollama-ai-provider-v2';

/** A concrete AI SDK model. A plain string would route through the Vercel AI Gateway. */
export type AiLanguageModel = Exclude<LanguageModel, string>;

export type AiEnv = Record<string, string | undefined>;

export class ModelConfigError extends Error {
  override readonly name = 'ModelConfigError';
}

interface ProviderSettings {
  modelId: string;
  apiKey: string | undefined;
  baseUrl: string | undefined;
}

/**
 * Each provider's own default address. It is always passed explicitly, because a provider given
 * no base URL falls back to variables such as `ANTHROPIC_BASE_URL` or `OPENAI_BASE_URL`.
 */
const DEFAULT_BASE_URLS = {
  anthropic: 'https://api.anthropic.com/v1',
  google: 'https://generativelanguage.googleapis.com/v1beta',
  ollama: 'http://127.0.0.1:11434/api',
  openai: 'https://api.openai.com/v1',
};

/**
 * `CREX_AI_PROVIDER` values and how each builds its model (spec 5.2). The key and the base URL
 * always come from CREX_AI_*; a provider's own default variables such as `OPENAI_API_KEY`,
 * `OPENAI_BASE_URL` or `AZURE_RESOURCE_NAME` are never read (D39), so the key is passed
 * explicitly or required up front and the address falls back to `DEFAULT_BASE_URLS`. Azure has
 * no fixed address and takes CREX_AI_MODEL as the deployment name.
 */
const PROVIDERS = {
  anthropic: ({ modelId, apiKey, baseUrl }: ProviderSettings) =>
    createAnthropic({
      apiKey: required(apiKey, 'CREX_AI_API_KEY', 'anthropic'),
      baseURL: baseUrl ?? DEFAULT_BASE_URLS.anthropic,
    })(modelId),
  azure: ({ modelId, apiKey, baseUrl }: ProviderSettings) =>
    createAzure({
      apiKey: required(apiKey, 'CREX_AI_API_KEY', 'azure'),
      baseURL: required(baseUrl, 'CREX_AI_BASE_URL', 'azure'),
    })(modelId),
  google: ({ modelId, apiKey, baseUrl }: ProviderSettings) =>
    createGoogle({
      apiKey: required(apiKey, 'CREX_AI_API_KEY', 'google'),
      baseURL: baseUrl ?? DEFAULT_BASE_URLS.google,
    })(modelId),
  openai: ({ modelId, apiKey, baseUrl }: ProviderSettings) =>
    createOpenAI({
      apiKey: required(apiKey, 'CREX_AI_API_KEY', 'openai'),
      baseURL: baseUrl ?? DEFAULT_BASE_URLS.openai,
    })(modelId),
  'openai-compatible': ({ modelId, apiKey, baseUrl }: ProviderSettings) =>
    createOpenAICompatible({
      name: 'openai-compatible',
      baseURL: required(baseUrl, 'CREX_AI_BASE_URL', 'openai-compatible'),
      ...(apiKey ? { apiKey } : {}),
      supportsStructuredOutputs: true,
    })(modelId),
  ollama: ({ modelId, apiKey, baseUrl }: ProviderSettings) =>
    createOllama({
      baseURL: baseUrl ?? DEFAULT_BASE_URLS.ollama,
      ...(apiKey ? { headers: { Authorization: `Bearer ${apiKey}` } } : {}),
    })(modelId),
} satisfies Record<string, (settings: ProviderSettings) => AiLanguageModel>;

export type AiProvider = keyof typeof PROVIDERS;
export const AI_PROVIDERS = Object.keys(PROVIDERS) as AiProvider[];

export interface ModelFromEnv {
  provider: AiProvider;
  model: AiLanguageModel;
}

/** Builds the model configured by CREX_AI_PROVIDER, CREX_AI_MODEL, CREX_AI_API_KEY, CREX_AI_BASE_URL. */
export function createModelFromEnv(env: AiEnv): ModelFromEnv {
  const provider = env.CREX_AI_PROVIDER?.trim();
  if (!provider) {
    throw new ModelConfigError(
      `CREX_AI_PROVIDER is required. Valid values: ${AI_PROVIDERS.join(', ')}.`,
    );
  }
  if (!isProvider(provider)) {
    throw new ModelConfigError(
      `Unknown CREX_AI_PROVIDER "${provider}". Valid values: ${AI_PROVIDERS.join(', ')}.`,
    );
  }
  const modelId = env.CREX_AI_MODEL?.trim();
  if (!modelId) throw new ModelConfigError('CREX_AI_MODEL is required.');

  const model = PROVIDERS[provider]({
    modelId,
    apiKey: env.CREX_AI_API_KEY?.trim() || undefined,
    baseUrl: env.CREX_AI_BASE_URL?.trim() || undefined,
  });
  return { provider, model };
}

function isProvider(value: string): value is AiProvider {
  return Object.hasOwn(PROVIDERS, value);
}

function required(value: string | undefined, variable: string, provider: string): string {
  if (!value) throw new ModelConfigError(`${variable} is required for provider ${provider}.`);
  return value;
}
