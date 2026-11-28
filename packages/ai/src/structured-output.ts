import type { TokenUsage } from '@crex/core';
import {
  generateText,
  NoObjectGeneratedError,
  Output,
  type LanguageModelUsage,
  type ModelMessage,
} from 'ai';
import { z } from 'zod';
import type { AiLanguageModel } from './env';

/** The model returned output that failed validation, and the one repair attempt failed too. */
export class InvalidModelOutputError extends Error {
  override readonly name = 'InvalidModelOutputError';
}

export interface StructuredRequest<T> {
  model: AiLanguageModel;
  schema: z.ZodType<T>;
  /** Name of the JSON object, passed to providers that support JSON Schema output. */
  name: string;
  system: string;
  prompt: string;
}

export interface StructuredResult<T> {
  output: T;
  /** Tokens of every call, the repair attempt included. */
  usage: TokenUsage;
}

/** One model reply: either validated output or the raw text with the reason it failed. */
type Attempt<T> =
  | { ok: true; output: T; usage: TokenUsage }
  | { ok: false; text: string; error: string; usage: TokenUsage };

/**
 * Asks the model for an object matching `schema`, validates the reply with zod and, if it is
 * invalid, makes one repair attempt that shows the model its output and the validation error.
 */
export async function generateStructured<T>(
  request: StructuredRequest<T>,
): Promise<StructuredResult<T>> {
  const messages: ModelMessage[] = [{ role: 'user', content: request.prompt }];
  const first = await attempt(request, messages);
  if (first.ok) return first;

  const second = await attempt(request, [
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

async function attempt<T>(
  request: StructuredRequest<T>,
  messages: ModelMessage[],
): Promise<Attempt<T>> {
  try {
    const result = await generateText({
      model: request.model,
      system: request.system,
      messages,
      output: Output.object({ schema: request.schema, name: request.name }),
    });
    return { ok: true, output: result.output, usage: toTokenUsage(result.totalUsage) };
  } catch (error) {
    if (!NoObjectGeneratedError.isInstance(error)) throw error;
    const text = error.text ?? '';
    return {
      ok: false,
      text,
      error: validationError(request.schema, text),
      usage: toTokenUsage(error.usage),
    };
  }
}

/** A readable reason why `text` does not match `schema`. */
function validationError(schema: z.ZodType, text: string): string {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    return `the reply is not valid JSON (${error instanceof Error ? error.message : String(error)})`;
  }
  const parsed = schema.safeParse(value);
  return parsed.success ? 'the reply could not be read' : z.prettifyError(parsed.error);
}

function repairPrompt(error: string): string {
  return [
    'Your reply above is not valid. Validation error:',
    error,
    '',
    'Reply again with only the corrected JSON object, with no other text.',
  ].join('\n');
}

function toTokenUsage(usage: LanguageModelUsage | undefined): TokenUsage {
  return { inputTokens: usage?.inputTokens ?? 0, outputTokens: usage?.outputTokens ?? 0 };
}

function addUsage(a: TokenUsage, b: TokenUsage): TokenUsage {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
  };
}
