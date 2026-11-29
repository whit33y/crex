import { describe, expect, it } from 'vitest';
import { runCli, type CliIo } from './cli';
import { useFakeGitHub } from './testing/fake-github';
import { failingModel, promptsSeenBy, replyingModel } from './testing/mock-model';

/**
 * Seam 1: `crex review` called as a function, against an in-memory fake GitHub (msw) and a
 * mock language model. Assertions cover what the outside world sees: requests to GitHub,
 * stdout, stderr and the exit code.
 */

const github = useFakeGitHub();

const ENV = { CREX_VCS_TOKEN: 'ghs_test' };

function captureIo(overrides: Partial<CliIo> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIo = {
    env: ENV,
    githubThrottleAndRetry: false,
    stdout: { write: (chunk: string) => out.push(chunk) },
    stderr: { write: (chunk: string) => err.push(chunk) },
    ...overrides,
  };
  return { io, stdout: () => out.join(''), stderr: () => err.join('') };
}

const CART = [
  'export function total(items: number[]): number {',
  '  let sum = 0;',
  '  for (let i = 0; i <= items.length; i++) sum += items[i];',
  '  return sum;',
  '}',
  '',
].join('\n');

function addCartPullRequest() {
  github.addPullRequest({
    owner: 'acme',
    repo: 'shop',
    number: 7,
    title: 'Add cart total',
    body: 'Sums the items in the cart.',
    files: [
      {
        path: 'src/cart.ts',
        status: 'added',
        patch: '@@ -0,0 +1,5 @@\n+' + CART.trimEnd().split('\n').join('\n+'),
        content: CART,
      },
    ],
  });
}

describe('crex review --dry-run', () => {
  it('prints the summary and every finding without publishing anything', async () => {
    addCartPullRequest();
    const model = replyingModel({
      summary: 'Adds a function that sums cart items. The loop reads one element past the end.',
      findings: [
        {
          file: 'src/cart.ts',
          startLine: 3,
          endLine: 3,
          severity: 'major',
          category: 'bug',
          title: 'Loop reads past the end of the array.',
          body: 'Use `<` instead of `<=`; the last iteration adds `undefined`.',
          confidence: 0.9,
        },
      ],
    });
    const { io, stdout, stderr } = captureIo({ model });

    const code = await runCli(['review', '--repo', 'acme/shop', '--pr', '7', '--dry-run'], io);

    expect(stderr()).toBe('');
    expect(code).toBe(0);
    expect(stdout()).toContain(
      'Adds a function that sums cart items. The loop reads one element past the end.',
    );
    expect(stdout()).toContain('src/cart.ts:3');
    expect(stdout()).toContain('major');
    expect(stdout()).toContain('bug');
    expect(stdout()).toContain('Loop reads past the end of the array.');
    expect(stdout()).toContain('Use `<` instead of `<=`; the last iteration adds `undefined`.');
    expect(github.writeRequests()).toEqual([]);
  });

  it('sends the model every changed file with its full content, in JSON Schema mode', async () => {
    addCartPullRequest();
    const model = replyingModel({ summary: 'Adds a cart total.', findings: [] });
    const { io } = captureIo({ model });

    const code = await runCli(['review', '--repo', 'acme/shop', '--pr', '7', '--dry-run'], io);

    expect(code).toBe(0);
    expect(model.doGenerateCalls).toHaveLength(1);
    const [prompt] = promptsSeenBy(model);
    expect(prompt).toContain('src/cart.ts');
    expect(prompt).toContain('Add cart total');
    for (const line of CART.trimEnd().split('\n')) expect(prompt).toContain(line);
    expect(model.doGenerateCalls[0]!.responseFormat).toMatchObject({
      type: 'json',
      schema: expect.any(Object),
    });
  });

  it('reads the files at the head commit of the pull request', async () => {
    github.addPullRequest({
      owner: 'acme',
      repo: 'shop',
      number: 8,
      headSha: 'feedbeef',
      files: [{ path: 'src/a.ts', patch: '@@ -1 +1 @@\n-old\n+new', content: 'new\n' }],
    });
    github.addFile('acme', 'shop', 'base000', 'src/a.ts', 'old\n');
    const model = replyingModel({ summary: 'Changes a.', findings: [] });

    await runCli(
      ['review', '--repo', 'acme/shop', '--pr', '8', '--dry-run'],
      captureIo({ model }).io,
    );

    const contentRequests = github.requests.filter((r) =>
      decodeURIComponent(r.url.pathname).endsWith('/contents/src/a.ts'),
    );
    expect(contentRequests.map((r) => r.url.searchParams.get('ref'))).toEqual(['feedbeef']);
    expect(promptsSeenBy(model)[0]).toContain('new');
  });

  it('reads a changed file larger than 1 MB in full', async () => {
    const lines = Array.from({ length: 50_000 }, (_, i) => `const line${i + 1} = ${i + 1};`);
    github.addPullRequest({
      owner: 'acme',
      repo: 'shop',
      number: 10,
      files: [
        {
          path: 'src/huge.ts',
          patch: '@@ -25000 +25000 @@\n-const old = 0;\n+const line25000 = 25000;',
          content: `${lines.join('\n')}\n`,
        },
      ],
    });
    const model = replyingModel({ summary: 'Changes huge.', findings: [] });

    const code = await runCli(
      ['review', '--repo', 'acme/shop', '--pr', '10', '--dry-run'],
      captureIo({ model }).io,
    );

    expect(code).toBe(0);
    // Too large to send whole: the model gets the hunk with the lines of the file around it.
    expect(promptsSeenBy(model)[0]).toContain('const line24995 = 24995;');
    expect(promptsSeenBy(model)[0]).toContain('const line25005 = 25005;');
  });

  it('lists files without a patch as not reviewed and keeps them from the model', async () => {
    github.addPullRequest({
      owner: 'acme',
      repo: 'shop',
      number: 9,
      files: [
        { path: 'src/a.ts', patch: '@@ -1 +1 @@\n-old\n+new', content: 'new\n' },
        { path: 'data/shop.sqlite', patch: null, content: 'SQLite' },
      ],
    });
    const model = replyingModel({ summary: 'Changes a.', findings: [] });
    const { io, stdout } = captureIo({ model });

    await runCli(['review', '--repo', 'acme/shop', '--pr', '9', '--dry-run'], io);

    expect(stdout()).toMatch(/Not reviewed[\s\S]*data\/shop\.sqlite/);
    expect(promptsSeenBy(model)[0]).not.toContain('shop.sqlite');
  });

  it('exits 1 with the reason when GitHub fails, and asks the model nothing', async () => {
    const model = replyingModel({ summary: 'x', findings: [] });
    const { io, stdout, stderr } = captureIo({ model });

    const code = await runCli(['review', '--repo', 'acme/shop', '--pr', '404', '--dry-run'], io);

    expect(code).toBe(1);
    expect(stderr()).toContain('GET /repos/acme/shop/pulls/404');
    expect(stderr()).toContain('404');
    expect(stdout()).toBe('');
    expect(model.doGenerateCalls).toHaveLength(0);
    expect(github.writeRequests()).toEqual([]);
  });

  it('exits 1 with the reason when the model call fails', async () => {
    addCartPullRequest();
    const { io, stdout, stderr } = captureIo({ model: failingModel('provider is down') });

    const code = await runCli(['review', '--repo', 'acme/shop', '--pr', '7', '--dry-run'], io);

    expect(code).toBe(1);
    expect(stderr()).toContain('provider is down');
    expect(stdout()).toBe('');
    expect(github.writeRequests()).toEqual([]);
  });

  it('exits 1 when the GitHub token is missing', async () => {
    const model = replyingModel({ summary: 'x', findings: [] });
    const { io, stderr } = captureIo({ model, env: {} });

    const code = await runCli(['review', '--repo', 'acme/shop', '--pr', '7', '--dry-run'], io);

    expect(code).toBe(1);
    expect(stderr()).toContain('CREX_VCS_TOKEN');
    expect(github.requests).toEqual([]);
  });

  it('exits 1 when no model is configured', async () => {
    const { io, stderr } = captureIo();

    const code = await runCli(['review', '--repo', 'acme/shop', '--pr', '7', '--dry-run'], io);

    expect(code).toBe(1);
    expect(stderr()).toContain('CREX_AI_PROVIDER');
    expect(github.requests).toEqual([]);
  });

  it.each([
    [['review', '--pr', '7', '--dry-run'], '--repo'],
    [['review', '--repo', 'acme/shop', '--dry-run'], '--pr'],
    [['review', '--repo', 'acme', '--pr', '7', '--dry-run'], 'owner/name'],
    [['review', '--repo', 'acme/shop', '--pr', 'seven', '--dry-run'], '--pr'],
    [['review', '--repo', 'acme/shop', '--pr', '7', '--dry-run', '--force'], '--force'],
  ])('exits 2 on wrong usage: %j', async (argv, mention) => {
    const { io, stderr } = captureIo({ model: replyingModel({ summary: 'x', findings: [] }) });

    const code = await runCli(argv, io);

    expect(code).toBe(2);
    expect(stderr()).toContain(mention);
    expect(github.requests).toEqual([]);
  });
});
