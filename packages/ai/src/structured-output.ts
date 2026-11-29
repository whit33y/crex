import type { TokenUsage } from '@crex/core';
import {
  generateText,
  NoObjectGeneratedError,
  Output,
  type LanguageModelUsage,
  type ModelMessage,
} from 'ai';
import { z } from 'zod';
import { ModelConfigError, type AiEnv, type AiLanguageModel } from './env';

/**
 * How the model is asked for JSON (D39): `json-schema` sends the schema to the provider as the
 * response format; `prompt` describes the JSON in the prompt, for servers without schema support.
 */
export const STRUCTURED_OUTPUT_MODES = ['json-schema', 'prompt'] as const;
export type StructuredOutputMode = (typeof STRUCTURED_OUTPUT_MODES)[number];

/** Reads `CREX_AI_STRUCTURED_OUTPUT`; JSON Schema mode when it is not set. No auto-detection. */
export function structuredOutputModeFromEnv(env: AiEnv): StructuredOutputMode {
  const value = env.CREX_AI_STRUCTURED_OUTPUT?.trim();
  if (!value) return 'json-schema';
  if (!(STRUCTURED_OUTPUT_MODES as readonly string[]).includes(value)) {
    throw new ModelConfigError(
      `Unknown CREX_AI_STRUCTURED_OUTPUT "${value}". Valid values: ${STRUCTURED_OUTPUT_MODES.join(', ')}.`,
    );
  }
  return value as StructuredOutputMode;
}

/** The model returned output that failed validation, and the one repair attempt failed too. */
export class InvalidModelOutputError extends Error {
  override readonly name = 'InvalidModelOutputError';
}

export interface StructuredRequest<T> {
  model: AiLanguageModel;
  mode: StructuredOutputMode;
  schema: z.ZodType<T>;
  /** Name of the JSON object, passed to providers that support JSON Schema output. */
  name: string;
  system: string;
  prompt: string;
  /** Cancels the call once aborted. */
  abortSignal?: AbortSignal | undefined;
}

export interface StructuredResult<T> {
  output: T;
  /** Tokens of every call, the repair attempt included. */
  usage: TokenUsage;
}

type Validation<T> = { ok: true; output: T } | { ok: false; error: string };

/** One model reply: validated output, or the raw text with the reason it failed. */
type Attempt<T> = { usage: TokenUsage } & (
  { ok: true; output: T } | { ok: false; text: string; error: string }
);

/**
 * Asks the model for an object matching `schema`, validates the reply with zod and, if it is
 * invalid, makes one repair attempt that shows the model its output and the validation error.
 */
export async function generateStructured<T>(
  request: StructuredRequest<T>,
): Promise<StructuredResult<T>> {
  const call = request.mode === 'prompt' ? promptModeCall : jsonSchemaModeCall;
  const messages: ModelMessage[] = [{ role: 'user', content: request.prompt }];

  const first = await call(request, messages);
  if (first.ok) return first;

  const second = await call(request, [
    ...messages,
    { role: 'assistant', content: first.text },
    { role: 'user', content: repairPrompt(first.error) },
  ]);
  if (!second.ok) {
    throw new InvalidModelOutputError(
      `The model returned invalid output, also after one repair attempt: ${second.error}`,
    );
  }
  return { output: second.output, usage: addUsage(first.usage, second.usage) };
}

/** The provider gets the schema as the response format; the AI SDK validates the reply. */
async function jsonSchemaModeCall<T>(
  request: StructuredRequest<T>,
  messages: ModelMessage[],
): Promise<Attempt<T>> {
  try {
    const result = await generateText({
      model: request.model,
      system: request.system,
      messages,
      ...abortable(request.abortSignal),
      output: Output.object({ schema: request.schema, name: request.name }),
    });
    return { ok: true, output: result.output, usage: toTokenUsage(result.totalUsage) };
  } catch (error) {
    if (!NoObjectGeneratedError.isInstance(error)) throw error;
    const text = error.text ?? '';
    const validation = validate(request.schema, text);
    return {
      ok: false,
      text,
      error: validation.ok ? 'the reply could not be read' : validation.error,
      usage: toTokenUsage(error.usage),
    };
  }
}

/** No response format at all; the system prompt describes the JSON and CRex validates it. */
async function promptModeCall<T>(
  request: StructuredRequest<T>,
  messages: ModelMessage[],
): Promise<Attempt<T>> {
  const result = await generateText({
    model: request.model,
    system: `${request.system}\n\n${describeJson(request.schema)}`,
    messages,
    ...abortable(request.abortSignal),
  });
  const usage = toTokenUsage(result.totalUsage);
  const validation = validate(request.schema, result.text);
  return validation.ok ? { ...validation, usage } : { ...validation, text: result.text, usage };
}

/** The AI SDK option that cancels a call, when there is a signal. */
export function abortable(signal: AbortSignal | undefined): { abortSignal?: AbortSignal } {
  return signal ? { abortSignal: signal } : {};
}

function describeJson(schema: z.ZodType): string {
  return [
    'Reply with only one JSON object, with no other text and no Markdown code fence.',
    'The object must match this JSON Schema:',
    JSON.stringify(z.toJSONSchema(schema), null, 2),
  ].join('\n');
}

function validate<T>(schema: z.ZodType<T>, text: string): Validation<T> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { ok: false, error: `the reply is not valid JSON (${reason})` };
  }
  const parsed = schema.safeParse(value);
  return parsed.success
    ? { ok: true, output: parsed.data }
    : { ok: false, error: z.prettifyError(parsed.error) };
}

function repairPrompt(error: string): string {
  return [
    'Your reply above is not valid. Validation error:',
    error,
    '',
    'Reply again with only the corrected JSON object, with no other text.',
  ].join('\n');
}

export function toTokenUsage(usage: LanguageModelUsage | undefined): TokenUsage {
  return { inputTokens: usage?.inputTokens ?? 0, outputTokens: usage?.outputTokens ?? 0 };
}

function addUsage(a: TokenUsage, b: TokenUsage): TokenUsage {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
  };
}
