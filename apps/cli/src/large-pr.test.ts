import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { runCli, type CliIo } from './cli';
import { createFakeGitHub, type FakeFile } from './testing/fake-github';
import { fileGroupPrompts, groupAwareModel, summaryMergePrompts } from './testing/mock-model';

/**
 * Seam 1: a pull request too large for one model call. Grouping is forced with a small
 * CREX_AI_CONTEXT_WINDOW; assertions look at the model calls, what reached GitHub, stdout and
 * the exit code.
 */

const github = createFakeGitHub();
beforeAll(() => github.listen());
afterEach(() => {
  expect(github.unhandledRequests.map((r) => `${r.method} ${r.url.href}`)).toEqual([]);
  github.reset();
});
afterAll(() => github.close());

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

const DRY_RUN = ['review', '--repo', 'acme/shop', '--pr', '7', '--dry-run'];
const PUBLISH = ['review', '--repo', 'acme/shop', '--pr', '7'];

/** A new file of `lines` lines, each about 30 characters long. */
function addedFile(path: string, lines: number): FakeFile {
  const body = Array.from(
    { length: lines },
    (_, i) => `export const v${i + 1} = ${i + 1}; // ${path}`,
  );
  return {
    path,
    status: 'added',
    patch: [`@@ -0,0 +1,${lines} @@`, ...body.map((line) => `+${line}`)].join('\n'),
    content: `${body.join('\n')}\n`,
  };
}

const FIVE_FILES = ['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts', 'src/e.ts'];

function addFiveFilePullRequest() {
  github.addPullRequest({
    owner: 'acme',
    repo: 'shop',
    number: 7,
    files: FIVE_FILES.map((path) => addedFile(path, 40)),
  });
}

describe('crex review on a large pull request', () => {
  it('splits the files into several group calls, each file in exactly one of them', async () => {
    addFiveFilePullRequest();
    const model = groupAwareModel();
    const { io, stderr } = captureIo({ model, extraEnv: { CREX_AI_CONTEXT_WINDOW: '4000' } });

    const code = await runCli(DRY_RUN, io);

    expect(stderr()).toBe('');
    expect(code).toBe(0);
    const prompts = fileGroupPrompts(model);
    expect(prompts.length).toBeGreaterThan(1);
    expect(prompts.length).toBeLessThan(FIVE_FILES.length);
    for (const path of FIVE_FILES) {
      expect(prompts.filter((prompt) => prompt.includes(`path="${path}"`))).toHaveLength(1);
    }
  });

  it('merges the group summaries in one summary call whose text describes the pull request', async () => {
    addFiveFilePullRequest();
    const model = groupAwareModel({
      review: (_prompt, index) => ({ summary: `Group summary number ${index + 1}.`, findings: [] }),
      mergedSummary: 'Adds five modules of constants. Each module exports forty values.',
    });
    const { io, stderr } = captureIo({ model, extraEnv: { CREX_AI_CONTEXT_WINDOW: '4000' } });

    const code = await runCli(PUBLISH, io);

    expect(stderr()).toBe('');
    expect(code).toBe(0);
    const groupCount = fileGroupPrompts(model).length;
    expect(groupCount).toBeGreaterThan(1);
    const merges = summaryMergePrompts(model);
    expect(merges).toHaveLength(1);
    for (let i = 1; i <= groupCount; i++) expect(merges[0]).toContain(`Group summary number ${i}.`);

    const [comment] = github.commentsOn('acme', 'shop', 7);
    expect(comment!.body).toContain(
      'Adds five modules of constants. Each module exports forty values.',
    );
    expect(comment!.body).not.toContain('Group summary number');
  });

  it('uses the summary of a single group as is, without a summary call', async () => {
    addFiveFilePullRequest();
    const model = groupAwareModel({
      review: () => ({ summary: 'Adds five modules of constants.', findings: [] }),
    });
    const { io } = captureIo({ model, extraEnv: { CREX_AI_CONTEXT_WINDOW: '200000' } });

    const code = await runCli(PUBLISH, io);

    expect(code).toBe(0);
    expect(fileGroupPrompts(model)).toHaveLength(1);
    expect(summaryMergePrompts(model)).toEqual([]);
    expect(github.commentsOn('acme', 'shop', 7)[0]!.body).toContain(
      'Adds five modules of constants.',
    );
  });

  it('counts the tokens of every group call and the summary call in the footer', async () => {
    addFiveFilePullRequest();
    const model = groupAwareModel({
      reviewUsage: { inputTokens: 1000, outputTokens: 100 },
      mergeUsage: { inputTokens: 7, outputTokens: 3 },
    });
    const { io } = captureIo({ model, extraEnv: { CREX_AI_CONTEXT_WINDOW: '4000' } });

    const code = await runCli(PUBLISH, io);

    expect(code).toBe(0);
    const groups = fileGroupPrompts(model).length;
    expect(groups).toBeGreaterThan(1);
    expect(github.commentsOn('acme', 'shop', 7)[0]!.body).toContain(
      `Tokens: ${groups * 1000 + 7} in / ${groups * 100 + 3} out`,
    );
  });

  describe('a file too large for a group on its own', () => {
    /** 2000 lines at the head commit; the pull request changes line 1003 only. */
    const BIG = Array.from({ length: 2000 }, (_, i) => `const line${i + 1} = ${i + 1};`);
    BIG[1002] = 'const bug = items[items.length];';

    function addBigFilePullRequest() {
      github.addPullRequest({
        owner: 'acme',
        repo: 'shop',
        number: 7,
        headSha: 'head777',
        files: [
          {
            path: 'src/big.ts',
            patch: [
              '@@ -1000,7 +1000,7 @@ function total()',
              ' const line1000 = 1000;',
              ' const line1001 = 1001;',
              ' const line1002 = 1002;',
              '-const line1003 = 1003;',
              '+const bug = items[items.length];',
              ' const line1004 = 1004;',
              ' const line1005 = 1005;',
              ' const line1006 = 1006;',
            ].join('\n'),
            content: `${BIG.join('\n')}\n`,
          },
          addedFile('src/small.ts', 5),
        ],
      });
    }

    /** Like a model would: reports the line whose number the prompt shows next to the bug. */
    function lineOfBug(prompt: string): number {
      const match = /^\s*(\d+)\D*?\|\s?const bug = /m.exec(prompt);
      if (!match) throw new Error('the prompt shows no line number next to the bug');
      return Number(match[1]);
    }

    it('reaches the model as hunks with surrounding context, not as the full file', async () => {
      addBigFilePullRequest();
      const model = groupAwareModel();
      const { io } = captureIo({ model, extraEnv: { CREX_AI_CONTEXT_WINDOW: '4000' } });

      const code = await runCli(DRY_RUN, io);

      expect(code).toBe(0);
      const prompts = fileGroupPrompts(model);
      const withBig = prompts.filter((prompt) => prompt.includes('path="src/big.ts"'));
      expect(withBig).toHaveLength(1);
      const [prompt] = withBig;
      expect(prompt).toContain('const bug = items[items.length];');
      expect(prompt).toContain('const line1003 = 1003;');
      expect(prompt).toContain('const line993 = 993;');
      expect(prompt).toContain('const line1013 = 1013;');
      expect(prompt).not.toContain('const line1 = 1;');
      expect(prompt).not.toContain('const line1500 = 1500;');
      expect(prompts.filter((p) => p.includes('path="src/small.ts"'))).toHaveLength(1);
    });

    it('still places findings on those hunks on the right lines', async () => {
      addBigFilePullRequest();
      const model = groupAwareModel({
        review: (prompt) => ({
          summary: 'Changes the big file.',
          findings: prompt.includes('path="src/big.ts"')
            ? [
                {
                  file: 'src/big.ts',
                  startLine: lineOfBug(prompt),
                  endLine: lineOfBug(prompt),
                  severity: 'major',
                  category: 'bug',
                  title: 'Reads one element past the end.',
                  body: 'Use `items.length - 1`.',
                  confidence: 0.9,
                },
              ]
            : [],
        }),
      });
      const { io, stderr } = captureIo({ model, extraEnv: { CREX_AI_CONTEXT_WINDOW: '4000' } });

      const code = await runCli(PUBLISH, io);

      expect(stderr()).toBe('');
      expect(code).toBe(0);
      const [review] = github.reviewsOn('acme', 'shop', 7);
      expect(review!.comments).toEqual([
        expect.objectContaining({ path: 'src/big.ts', line: 1003, side: 'RIGHT' }),
      ]);
    });

    it('is listed as not reviewed when even its hunks do not fit', async () => {
      github.addPullRequest({
        owner: 'acme',
        repo: 'shop',
        number: 7,
        files: [addedFile('src/generated.ts', 2000), addedFile('src/small.ts', 5)],
      });
      const model = groupAwareModel();
      const { io, stdout } = captureIo({ model, extraEnv: { CREX_AI_CONTEXT_WINDOW: '4000' } });

      const code = await runCli(DRY_RUN, io);

      expect(code).toBe(0);
      expect(stdout()).toMatch(/Not reviewed[\s\S]*src\/generated\.ts: .*context window/);
      expect(model.doGenerateCalls.length).toBeGreaterThan(0);
      for (const prompt of fileGroupPrompts(model)) expect(prompt).not.toContain('generated.ts');
    });
  });

  describe('context window', () => {
    /** Five files of 300 lines: too much for one call to a 32k model, little for a 200k one. */
    function addLargePullRequest() {
      github.addPullRequest({
        owner: 'acme',
        repo: 'shop',
        number: 7,
        files: FIVE_FILES.map((path) => addedFile(path, 300)),
      });
    }

    async function groupsFor(modelId: string, extraEnv: Record<string, string> = {}) {
      addLargePullRequest();
      const model = groupAwareModel({ modelId });
      const code = await runCli(DRY_RUN, captureIo({ model, extraEnv }).io);
      expect(code).toBe(0);
      github.reset();
      return fileGroupPrompts(model);
    }

    it('groups an unknown model without CREX_AI_CONTEXT_WINDOW as a 32k model', async () => {
      const as32k = await groupsFor('my-local-model', { CREX_AI_CONTEXT_WINDOW: '32768' });
      const unknown = await groupsFor('my-local-model');

      expect(as32k.length).toBeGreaterThan(1);
      expect(unknown).toEqual(as32k);
    });

    it('takes the context window of a known model from the built-in catalog', async () => {
      expect(await groupsFor('claude-sonnet-4-5')).toHaveLength(1);
      expect(await groupsFor('claude-sonnet-4-5-20250929')).toHaveLength(1);
    });

    it('lets CREX_AI_CONTEXT_WINDOW override the catalog', async () => {
      const groups = await groupsFor('claude-sonnet-4-5', { CREX_AI_CONTEXT_WINDOW: '32768' });

      expect(groups.length).toBeGreaterThan(1);
    });

    it('exits 1 on a CREX_AI_CONTEXT_WINDOW that is not a positive number', async () => {
      addLargePullRequest();
      const model = groupAwareModel();
      const { io, stderr } = captureIo({ model, extraEnv: { CREX_AI_CONTEXT_WINDOW: '32k' } });

      const code = await runCli(DRY_RUN, io);

      expect(code).toBe(1);
      expect(stderr()).toContain('CREX_AI_CONTEXT_WINDOW');
      expect(model.doGenerateCalls).toEqual([]);
      expect(github.requests).toEqual([]);
    });
  });
});
