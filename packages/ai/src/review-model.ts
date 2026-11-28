import { CATEGORIES, SEVERITIES, type ReviewModel } from '@crex/core';
import { composeReviewPrompt } from '@crex/prompts';
import { z } from 'zod';
import type { AiLanguageModel } from './env';
import { generateStructured, type StructuredOutputMode } from './structured-output';

/** What the model must return for one file group. */
export const fileGroupReviewSchema = z.object({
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
}

/** Implements core's model port with the AI SDK, validating and repairing structured output. */
export function createReviewModel(
  model: AiLanguageModel,
  options: ReviewModelOptions = {},
): ReviewModel {
  const mode = options.structuredOutput ?? 'json-schema';
  return {
    name: model.modelId,
    async reviewFileGroup(request) {
      const { system, prompt } = composeReviewPrompt(request);
      const { output, usage } = await generateStructured({
        model,
        mode,
        schema: fileGroupReviewSchema,
        name: 'file_group_review',
        system,
        prompt,
      });
      return { summary: output.summary, findings: output.findings, usage };
    },
  };
}
