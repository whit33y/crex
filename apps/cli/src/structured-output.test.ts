import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { runCli, type CliIo } from './cli';
import { createFakeGitHub } from './testing/fake-github';
import { promptsSeenBy, scriptedModel, type ModelReply } from './testing/mock-model';

/**
 * Seam 1: structured output of the model (JSON Schema or prompt mode) and the one repair
 * attempt for invalid output, seen from the outside: model calls, stdout, stderr, exit code
 * and requests to GitHub.
 */

const github = createFakeGitHub();
beforeAll(() => github.listen());
afterEach(() => {
  expect(github.unhandledRequests.map((r) => `${r.method} ${r.url.href}`)).toEqual([]);
  github.reset();
});
afterAll(() => github.close());

const ARGV = ['review', '--repo', 'acme/shop', '--pr', '7', '--dry-run'];

function captureIo(overrides: Partial<CliIo> & { extraEnv?: Record<string, string> } = {}) {
  const { extraEnv, ...rest } = overrides;
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIo = {
    env: { CREX_VCS_TOKEN: 'ghs_test', ...extraEnv },
    githubThrottleAndRetry: false,
    stdout: { write: (chunk: string) => out.push(chunk) },
    stderr: { write: (chunk: string) => err.push(chunk) },
    ...rest,
  };
  return { io, stdout: () => out.join(''), stderr: () => err.join('') };
}

function addPullRequest() {
  github.addPullRequest({
    owner: 'acme',
    repo: 'shop',
    number: 7,
    title: 'Add cart total',
    files: [
      {
        path: 'src/cart.ts',
        status: 'added',
        patch:
          '@@ -0,0 +1,2 @@\n+export const total = (xs: number[]) =>\n+  xs.reduce((a, b) => a + b);',
        content: 'export const total = (xs: number[]) =>\n  xs.reduce((a, b) => a + b);\n',
      },
    ],
  });
}

const VALID: ModelReply = {
  summary: 'Adds a cart total.',
  findings: [
    {
      file: 'src/cart.ts',
      startLine: 2,
      endLine: 2,
      severity: 'major',
      category: 'bug',
      title: 'reduce without an initial value throws on an empty cart.',
      body: 'Pass `0` as the initial value.',
      confidence: 0.9,
    },
  ],
};

/** Parses as JSON but breaks the schema. */
const UNKNOWN_SEVERITY = JSON.stringify({
  ...VALID,
  findings: [{ ...VALID.findings[0], severity: 'blocker' }],
});

describe('repair of invalid model output', () => {
  it('repairs invalid JSON once and counts the tokens of both calls', async () => {
    addPullRequest();
    const model = scriptedModel(
      { text: 'Sure! Here is my review: {summary:', inputTokens: 100, outputTokens: 20 },
      { text: JSON.stringify(VALID), inputTokens: 50, outputTokens: 7 },
    );
    const { io, stdout, stderr } = captureIo({ model });

    const code = await runCli(ARGV, io);

    expect(stderr()).toBe('');
    expect(code).toBe(0);
    expect(model.doGenerateCalls).toHaveLength(2);
    expect(promptsSeenBy(model)[1]).toContain('Sure! Here is my review: {summary:');
    expect(stdout()).toContain('reduce without an initial value throws on an empty cart.');
    expect(stdout()).toContain('Tokens: 150 in / 27 out');
    expect(github.writeRequests()).toEqual([]);
  });

  it('exits 1 with the validation error when the repair is invalid too', async () => {
    addPullRequest();
    const model = scriptedModel({ text: 'I cannot review this.' });
    const { io, stdout, stderr } = captureIo({ model });

    const code = await runCli(ARGV, io);

    expect(code).toBe(1);
    expect(model.doGenerateCalls).toHaveLength(2);
    expect(stderr()).toContain('invalid output');
    expect(stderr()).toContain('not valid JSON');
    expect(stdout()).toBe('');
    expect(github.writeRequests()).toEqual([]);
  });

  it('repairs JSON that parses but breaks the schema', async () => {
    addPullRequest();
    const model = scriptedModel({ text: UNKNOWN_SEVERITY }, { text: JSON.stringify(VALID) });
    const { io, stdout } = captureIo({ model });

    const code = await runCli(ARGV, io);

    expect(code).toBe(0);
    expect(model.doGenerateCalls).toHaveLength(2);
    expect(promptsSeenBy(model)[1]).toContain('blocker');
    expect(stdout()).toContain('[major] bug');
  });

  it('names the broken field when schema-breaking output is not repaired', async () => {
    addPullRequest();
    const model = scriptedModel({ text: UNKNOWN_SEVERITY });
    const { io, stderr } = captureIo({ model });

    const code = await runCli(ARGV, io);

    expect(code).toBe(1);
    expect(stderr()).toContain('invalid output');
    expect(stderr()).toMatch(/severity/);
    expect(github.writeRequests()).toEqual([]);
  });
});

describe('CREX_AI_STRUCTURED_OUTPUT', () => {
  it('prompt: sends no response schema and describes the expected JSON in the prompt', async () => {
    addPullRequest();
    const model = scriptedModel({ text: JSON.stringify(VALID) });
    const { io, stdout } = captureIo({ model, extraEnv: { CREX_AI_STRUCTURED_OUTPUT: 'prompt' } });

    const code = await runCli(ARGV, io);

    expect(code).toBe(0);
    expect(model.doGenerateCalls).toHaveLength(1);
    expect(model.doGenerateCalls[0]!.responseFormat).toBeUndefined();
    const [prompt] = promptsSeenBy(model);
    expect(prompt).toContain('JSON');
    for (const key of ['summary', 'findings', 'startLine', 'severity', 'confidence']) {
      expect(prompt).toContain(`"${key}"`);
    }
    expect(prompt).toMatch(/critical.*major.*minor/s);
    expect(stdout()).toContain('reduce without an initial value throws on an empty cart.');
  });

  it('prompt: repairs output that breaks the schema, still without a response schema', async () => {
    addPullRequest();
    const model = scriptedModel(
      { text: UNKNOWN_SEVERITY, inputTokens: 100, outputTokens: 20 },
      { text: JSON.stringify(VALID), inputTokens: 50, outputTokens: 7 },
    );
    const { io, stdout } = captureIo({ model, extraEnv: { CREX_AI_STRUCTURED_OUTPUT: 'prompt' } });

    const code = await runCli(ARGV, io);

    expect(code).toBe(0);
    expect(model.doGenerateCalls.map((call) => call.responseFormat)).toEqual([
      undefined,
      undefined,
    ]);
    expect(stdout()).toContain('Tokens: 150 in / 27 out');
  });

  it('exits 1 on an unknown value and lists the valid values', async () => {
    addPullRequest();
    const model = scriptedModel({ text: JSON.stringify(VALID) });
    const { io, stderr } = captureIo({ model, extraEnv: { CREX_AI_STRUCTURED_OUTPUT: 'xml' } });

    const code = await runCli(ARGV, io);

    expect(code).toBe(1);
    expect(stderr()).toMatch(/CREX_AI_STRUCTURED_OUTPUT.*xml.*json-schema.*prompt/s);
    expect(model.doGenerateCalls).toHaveLength(0);
    expect(github.requests).toEqual([]);
  });
});
