import { createAnthropic } from '@ai-sdk/anthropic';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type { LanguageModel } from 'ai';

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
 * `CREX_AI_PROVIDER` values and how each builds its model (spec 5.2). The key and the base URL
 * always come from CREX_AI_*; a provider's own default variables such as `OPENAI_API_KEY` are
 * never read (D39), so the key is passed explicitly or required up front.
 */
const PROVIDERS = {
  anthropic: ({ modelId, apiKey, baseUrl }: ProviderSettings) =>
    createAnthropic({
      apiKey: required(apiKey, 'CREX_AI_API_KEY', 'anthropic'),
      ...(baseUrl ? { baseURL: baseUrl } : {}),
    })(modelId),
  'openai-compatible': ({ modelId, apiKey, baseUrl }: ProviderSettings) =>
    createOpenAICompatible({
      name: 'openai-compatible',
      baseURL: required(baseUrl, 'CREX_AI_BASE_URL', 'openai-compatible'),
      ...(apiKey ? { apiKey } : {}),
      supportsStructuredOutputs: true,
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
