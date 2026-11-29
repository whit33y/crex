import { CATEGORIES, SEVERITIES, type ReviewModel } from '@crex/core';
import { composeReviewPrompt, composeSummaryMergePrompt } from '@crex/prompts';
import { generateText } from 'ai';
import { z } from 'zod';
import type { AiLanguageModel } from './env';
import { catalogContextWindow } from './model-catalog';
import {
  abortable,
  generateStructured,
  toTokenUsage,
  type StructuredOutputMode,
} from './structured-output';

/** What the model must return for one file group. */
export const fileGroupResultSchema = z.object({
  summary: z.string().describe('2 to 5 sentences describing what the changes do.'),
  findings: z.array(
    z.object({
      file: z.string().describe('Path of the file exactly as given.'),
      startLine: z.number().int().min(1).describe('First line in the new version of the file.'),
      endLine: z.number().int().min(1).describe('Last line in the new version of the file.'),
      severity: z.enum(SEVERITIES),
      category: z.enum(CATEGORIES),
      title: z.string().describe('One sentence.'),
      body: z.string().describe('Markdown reasoning.'),
      confidence: z.number().min(0).max(1),
    }),
  ),
});

export interface ReviewModelOptions {
  /** How the model is asked for JSON. Default: `json-schema`. */
  structuredOutput?: StructuredOutputMode;
  /** Tokens the model takes in one call. Default: the built-in model catalog, else 32k. */
  contextWindow?: number;
}

/**
 * Implements core's model port with the AI SDK: file group calls with validated and repaired
 * structured output, and the plain-text summary merge. One model serves every role in M1.
 */
export function createReviewModel(
  model: AiLanguageModel,
  options: ReviewModelOptions = {},
): ReviewModel {
  const mode = options.structuredOutput ?? 'json-schema';
  return {
    name: model.modelId,
    contextWindow: options.contextWindow ?? catalogContextWindow(model.modelId),
    async reviewFileGroup(request) {
      const { system, prompt } = composeReviewPrompt(request);
      const { output, usage } = await generateStructured({
        model,
        mode,
        schema: fileGroupResultSchema,
        name: 'file_group_result',
        system,
        prompt,
        abortSignal: request.signal,
      });
      return { summary: output.summary, findings: output.findings, usage };
    },
    async mergeSummaries(request) {
      const { system, prompt } = composeSummaryMergePrompt(request);
      const result = await generateText({
        model,
        system,
        prompt,
        ...abortable(request.signal),
      });
      return { summary: result.text.trim(), usage: toTokenUsage(result.totalUsage) };
    },
  };
}
