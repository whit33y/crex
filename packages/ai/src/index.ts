/**
 * @crex/ai – Thin layer over the Vercel AI SDK: model registry, structured output, cost.
 * The only package that imports the AI SDK. See docs/03-specyfikacja-mvp.md (5.2) and D39.
 */
export {
  AI_PROVIDERS,
  createModelFromEnv,
  ModelConfigError,
  type AiEnv,
  type AiLanguageModel,
  type AiProvider,
  type ModelFromEnv,
} from './env';
export {
  catalogContextWindow,
  contextWindowFromEnv,
  UNKNOWN_MODEL_CONTEXT_WINDOW,
} from './model-catalog';
export { createReviewModel, type ReviewModelOptions } from './review-model';
export {
  InvalidModelOutputError,
  STRUCTURED_OUTPUT_MODES,
  structuredOutputModeFromEnv,
  type StructuredOutputMode,
} from './structured-output';
