import catalog from './model-catalog.json' with { type: 'json' };
import { ModelConfigError, type AiEnv } from './env';

/** Context window of a model the catalog does not know, unless CREX_AI_CONTEXT_WINDOW says otherwise (D38). */
export const UNKNOWN_MODEL_CONTEXT_WINDOW = 32_768;

const MODELS: Record<string, { contextWindow: number }> = catalog.models;

/** A dated snapshot such as `-20250929`, `-2025-04-14` or `@20251101`. */
const SNAPSHOT_SUFFIX = /(?:[-@]\d{8}|-\d{4}-\d{2}-\d{2})$/;

/**
 * The context window in tokens for `modelId`: `CREX_AI_CONTEXT_WINDOW` when set, else the
 * built-in model catalog.
 */
export function contextWindowFromEnv(env: AiEnv, modelId: string): number {
  const override = env.CREX_AI_CONTEXT_WINDOW?.trim();
  if (!override) return catalogContextWindow(modelId);
  const tokens = Number(override);
  if (!Number.isInteger(tokens) || tokens <= 0) {
    throw new ModelConfigError(
      `CREX_AI_CONTEXT_WINDOW must be a positive whole number of tokens, got "${override}".`,
    );
  }
  return tokens;
}

/**
 * The context window of `modelId` in the built-in model catalog (a dated snapshot counts as its
 * model), else 32k, small enough that a local server does not silently truncate the prompt.
 */
export function catalogContextWindow(modelId: string): number {
  const id = modelId.trim();
  const entry = catalogEntry(id) ?? catalogEntry(id.replace(SNAPSHOT_SUFFIX, ''));
  return entry?.contextWindow ?? UNKNOWN_MODEL_CONTEXT_WINDOW;
}

function catalogEntry(id: string) {
  return Object.hasOwn(MODELS, id) ? MODELS[id] : undefined;
}
