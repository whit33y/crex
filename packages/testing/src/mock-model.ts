import { MockLanguageModelV4 } from 'ai/test';

/** A finding as the model returns it in JSON. */
export interface ModelFinding {
  file: string;
  startLine: number;
  endLine: number;
  severity: string;
  category: string;
  title: string;
  body: string;
  confidence: number;
}

export interface ModelReply {
  summary: string;
  findings: ModelFinding[];
}

/** One `doGenerate` result carrying `text`, with the token usage the provider reported. */
export function textResult(text: string, inputTokens = 100, outputTokens = 20) {
  return {
    content: [{ type: 'text' as const, text }],
    finishReason: { unified: 'stop' as const, raw: undefined },
    usage: {
      inputTokens: {
        total: inputTokens,
        noCache: inputTokens,
        cacheRead: undefined,
        cacheWrite: undefined,
      },
      outputTokens: { total: outputTokens, text: outputTokens, reasoning: undefined },
    },
    warnings: [],
  };
}

/** A mock language model that answers every call with the same review reply. */
export function replyingModel(reply: ModelReply, modelId = 'mock-model') {
  return new MockLanguageModelV4({
    modelId,
    doGenerate: async () => textResult(JSON.stringify(reply)),
  });
}

export interface ScriptedReply {
  /** Raw text the model returns, valid JSON or not. */
  text: string;
  inputTokens?: number;
  outputTokens?: number;
}

/** A mock language model that answers the i-th call with the i-th reply, then repeats the last. */
export function scriptedModel(...replies: ScriptedReply[]) {
  let calls = 0;
  return new MockLanguageModelV4({
    modelId: 'mock-model',
    doGenerate: async () => {
      const reply = replies[Math.min(calls++, replies.length - 1)]!;
      return textResult(reply.text, reply.inputTokens, reply.outputTokens);
    },
  });
}

/** A mock language model whose every call fails like a provider outage. */
export function failingModel(message = 'model is down') {
  return new MockLanguageModelV4({
    doGenerate: async () => {
      throw new Error(message);
    },
  });
}

/** The user-visible text of every prompt the model received, one string per call. */
export function promptsSeenBy(model: MockLanguageModelV4): string[] {
  return model.doGenerateCalls.map(promptText);
}

type GenerateCall = MockLanguageModelV4['doGenerateCalls'][number];

function promptText(call: Pick<GenerateCall, 'prompt'>): string {
  return call.prompt
    .flatMap((message) =>
      typeof message.content === 'string'
        ? [message.content]
        : message.content.flatMap((part) => (part.type === 'text' ? [part.text] : [])),
    )
    .join('\n');
}

/** A file group review asks for JSON; the summary merge asks for plain text. */
function isFileGroupCall(call: Pick<GenerateCall, 'responseFormat'>): boolean {
  return call.responseFormat?.type === 'json';
}

interface Usage {
  inputTokens: number;
  outputTokens: number;
}

export interface GroupAwareModelOptions {
  /** Reply to the i-th file group call (0-based), given the prompt it received. */
  review?: (prompt: string, index: number) => ModelReply;
  /** Tokens reported by each file group call. */
  reviewUsage?: Usage;
  /** Text of every summary merge call. */
  mergedSummary?: string;
  /** Tokens reported by each summary merge call. */
  mergeUsage?: Usage;
  modelId?: string;
}

/**
 * A mock language model that answers file group calls (JSON Schema mode) with a review reply
 * and summary merge calls (plain text) with `mergedSummary`.
 */
export function groupAwareModel(options: GroupAwareModelOptions = {}) {
  const review =
    options.review ??
    ((_prompt: string, index: number): ModelReply => ({
      summary: `Group ${index + 1}.`,
      findings: [],
    }));
  const reviewUsage = options.reviewUsage ?? { inputTokens: 100, outputTokens: 20 };
  const mergeUsage = options.mergeUsage ?? { inputTokens: 50, outputTokens: 10 };
  let groups = 0;
  return new MockLanguageModelV4({
    modelId: options.modelId ?? 'mock-model',
    doGenerate: async (call) => {
      if (isFileGroupCall(call)) {
        const reply = review(promptText(call), groups++);
        return textResult(JSON.stringify(reply), reviewUsage.inputTokens, reviewUsage.outputTokens);
      }
      return textResult(
        options.mergedSummary ?? 'Merged summary.',
        mergeUsage.inputTokens,
        mergeUsage.outputTokens,
      );
    },
  });
}

/** Prompts of the file group calls the model received, in order. */
export function fileGroupPrompts(model: MockLanguageModelV4): string[] {
  return model.doGenerateCalls.filter(isFileGroupCall).map(promptText);
}

/** Prompts of the summary merge calls the model received, in order. */
export function summaryMergePrompts(model: MockLanguageModelV4): string[] {
  return model.doGenerateCalls.filter((call) => !isFileGroupCall(call)).map(promptText);
}
