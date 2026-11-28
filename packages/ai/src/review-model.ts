import { CATEGORIES, SEVERITIES, type ReviewModel } from '@crex/core';
import { composeReviewPrompt } from '@crex/prompts';
import { z } from 'zod';
import type { AiLanguageModel } from './env';
import { generateStructured } from './structured-output';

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

/** Implements core's model port with the AI SDK, using JSON Schema structured output. */
export function createReviewModel(model: AiLanguageModel): ReviewModel {
  return {
    name: model.modelId,
    async reviewFileGroup(request) {
      const { system, prompt } = composeReviewPrompt(request);
      const { output, usage } = await generateStructured({
        model,
        schema: fileGroupReviewSchema,
        name: 'file_group_review',
        system,
        prompt,
      });
      return { summary: output.summary, findings: output.findings, usage };
    },
  };
}
