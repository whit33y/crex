import { describe, expect, it } from 'vitest';
import { runCli, type CliIo } from './cli';
import { useFakeGitHub } from './testing/fake-github';
import { failingModel, replyingModel, type ModelFinding } from './testing/mock-model';

/**
 * Seam 1: `crex review` without `--dry-run` publishes the review run to the pull request. The
 * assertions look only at what reached the fake GitHub, stdout, stderr and the exit code.
 */

const github = useFakeGitHub();

function captureIo(overrides: Partial<CliIo> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIo = {
    env: { CREX_VCS_TOKEN: 'ghp_bot' },
    githubThrottleAndRetry: false,
    stdout: { write: (chunk: string) => out.push(chunk) },
    stderr: { write: (chunk: string) => err.push(chunk) },
    ...overrides,
  };
  return { io, stdout: () => out.join(''), stderr: () => err.join('') };
}

const REVIEW = ['review', '--repo', 'acme/shop', '--pr', '7'];

/** `src/cart.ts` has 30 lines at the head commit; the diff touches lines 3–5 and 20–22. */
function addCartPullRequest() {
  const content = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join('\n') + '\n';
  github.addPullRequest({
    owner: 'acme',
    repo: 'shop',
    number: 7,
    headSha: 'head777',
    files: [
      {
        path: 'src/cart.ts',
        patch: [
          '@@ -3,2 +3,3 @@',
          ' line 3',
          '+line 4',
          ' line 5',
          '@@ -19,2 +20,3 @@ function total()',
          ' line 20',
          '+line 21',
          ' line 22',
        ].join('\n'),
        content,
      },
      { path: 'data/shop.sqlite', patch: null, content: 'SQLite' },
    ],
  });
}

function finding(overrides: Partial<ModelFinding> = {}): ModelFinding {
  return {
    file: 'src/cart.ts',
    startLine: 4,
    endLine: 4,
    severity: 'major',
    category: 'bug',
    title: 'Loop reads past the end of the array.',
    body: 'Use `<` instead of `<=`.',
    confidence: 0.9,
    ...overrides,
  };
}

describe('crex review publishes the review run', () => {
  it('sends one pull request review with event COMMENT and inline comments on the finding lines', async () => {
    addCartPullRequest();
    const model = replyingModel({
      summary: 'Changes the cart.',
      findings: [
        finding({ startLine: 4, endLine: 4, title: 'Single line.' }),
        finding({ startLine: 20, endLine: 22, severity: 'minor', title: 'Range.' }),
      ],
    });
    const { io, stderr } = captureIo({ model });

    const code = await runCli(REVIEW, io);

    expect(stderr()).toBe('');
    expect(code).toBe(0);
    const reviews = github.reviewsOn('acme', 'shop', 7);
    expect(reviews).toHaveLength(1);
    expect(reviews[0]).toMatchObject({ event: 'COMMENT', commit_id: 'head777' });
    expect(reviews[0]!.comments).toEqual([
      expect.objectContaining({ path: 'src/cart.ts', line: 4, side: 'RIGHT' }),
      expect.objectContaining({
        path: 'src/cart.ts',
        start_line: 20,
        start_side: 'RIGHT',
        line: 22,
        side: 'RIGHT',
      }),
    ]);
    expect(reviews[0]!.comments[0]).not.toHaveProperty('start_line');
    expect(reviews[0]!.comments[0]!.body).toContain('Single line.');
    expect(reviews[0]!.comments[0]!.body).toContain('major');
    expect(reviews[0]!.comments[0]!.body).toContain('bug');
    expect(reviews[0]!.comments[0]!.body).toContain('Use `<` instead of `<=`.');
  });

  it('lists a finding outside every hunk in the summary comment, not as an inline comment', async () => {
    addCartPullRequest();
    const model = replyingModel({
      summary: 'Changes the cart.',
      findings: [
        finding({ startLine: 4, endLine: 4, title: 'Inside a hunk.' }),
        finding({ startLine: 10, endLine: 12, severity: 'critical', title: 'Outside the hunks.' }),
        finding({ startLine: 4, endLine: 21, severity: 'minor', title: 'Spans two hunks.' }),
      ],
    });

    const code = await runCli(REVIEW, captureIo({ model }).io);

    expect(code).toBe(0);
    const inline = github.reviewsOn('acme', 'shop', 7).flatMap((r) => r.comments);
    expect(inline.map((c) => c.body)).toEqual([expect.stringContaining('Inside a hunk.')]);
    const [summary] = github.commentsOn('acme', 'shop', 7);
    expect(summary!.body).toContain('Outside the hunks.');
    expect(summary!.body).toContain('src/cart.ts:10-12');
    expect(summary!.body).toContain('Spans two hunks.');
    expect(summary!.body).not.toContain('Inside a hunk.');
  });

  it('writes the summary comment with the description, severity counts, files not reviewed and the footer', async () => {
    addCartPullRequest();
    const model = replyingModel(
      {
        summary: 'Adds a cart total. The loop reads one element past the end.',
        findings: [
          finding({ startLine: 4, endLine: 4, severity: 'major' }),
          finding({ startLine: 21, endLine: 21, severity: 'major' }),
          finding({ startLine: 10, endLine: 10, severity: 'minor' }),
          finding({ file: 'src/elsewhere.ts', severity: 'critical' }),
        ],
      },
      'claude-sonnet-4-5',
    );

    const code = await runCli(REVIEW, captureIo({ model }).io);

    expect(code).toBe(0);
    const comments = github.commentsOn('acme', 'shop', 7);
    expect(comments).toHaveLength(1);
    const body = comments[0]!.body;
    expect(body).toContain('<!-- crex:summary -->');
    expect(body).toContain('Adds a cart total. The loop reads one element past the end.');
    // Published findings only: the one in a file outside the diff does not count.
    expect(body).toContain('0 critical · 2 major · 1 minor');
    expect(body).toMatch(/Not reviewed[\s\S]*data\/shop\.sqlite/);
    // The mock model reports 100 input and 20 output tokens per call.
    expect(body).toContain('Model: claude-sonnet-4-5 · Tokens: 100 in / 20 out');
    expect(body).not.toMatch(/cost|config/i);
  });

  it('drops a finding in a file outside the diff and names it with the reason in --dry-run', async () => {
    addCartPullRequest();
    const model = replyingModel({
      summary: 'Changes the cart.',
      findings: [finding({ file: 'src/elsewhere.ts', title: 'Somewhere else.' })],
    });

    const code = await runCli(REVIEW, captureIo({ model }).io);

    expect(code).toBe(0);
    expect(github.reviewsOn('acme', 'shop', 7)).toEqual([]);
    expect(github.commentsOn('acme', 'shop', 7)[0]!.body).not.toContain('Somewhere else.');

    github.reset();
    addCartPullRequest();
    const dryRun = captureIo({ model });
    expect(await runCli([...REVIEW, '--dry-run'], dryRun.io)).toBe(0);
    expect(dryRun.stdout()).toMatch(
      /Dropped \(1\)[\s\S]*src\/elsewhere\.ts:4[\s\S]*Somewhere else\.[\s\S]*not part of the pull request diff/,
    );
    expect(github.writeRequests()).toEqual([]);
  });

  it('edits its own summary comment on a second run, leaving exactly one comment with the marker', async () => {
    addCartPullRequest();
    github.addComment('acme', 'shop', 7, { author: 'alice', body: 'Looks good to me.' });

    await runCli(
      REVIEW,
      captureIo({ model: replyingModel({ summary: 'First run.', findings: [] }) }).io,
    );
    const second = captureIo({ model: replyingModel({ summary: 'Second run.', findings: [] }) });
    const code = await runCli(REVIEW, second.io);

    expect(second.stderr()).toBe('');
    expect(code).toBe(0);
    const marked = github
      .commentsOn('acme', 'shop', 7)
      .filter((c) => c.body.includes('<!-- crex:summary -->'));
    expect(marked).toHaveLength(1);
    expect(marked[0]!.body).toContain('Second run.');
    expect(marked[0]!.body).not.toContain('First run.');
    expect(github.commentsOn('acme', 'shop', 7)).toHaveLength(2);
  });

  it('does not edit a comment with the marker written by a different user', async () => {
    addCartPullRequest();
    const foreign = github.addComment('acme', 'shop', 7, {
      author: 'mallory',
      body: '<!-- crex:summary -->\nNothing to see here.',
    });
    const model = replyingModel({ summary: 'Real summary.', findings: [] });

    const code = await runCli(REVIEW, captureIo({ model }).io);

    expect(code).toBe(0);
    const comments = github.commentsOn('acme', 'shop', 7);
    expect(comments).toHaveLength(2);
    expect(comments[0]).toEqual(foreign);
    expect(comments[1]).toMatchObject({ author: 'crex-bot' });
    expect(comments[1]!.body).toContain('Real summary.');
    expect(github.writeRequests().map((r) => r.method)).toEqual(['POST']);
  });

  it('edits the newest summary comment by a bot when the token cannot tell who it is, with a warning', async () => {
    addCartPullRequest();
    const older = github.addComment('acme', 'shop', 7, {
      author: 'crex-app[bot]',
      body: '<!-- crex:summary -->\nAn older summary.',
    });
    github.addComment('acme', 'shop', 7, {
      author: 'crex-app[bot]',
      body: '<!-- crex:summary -->\nThe latest summary.',
    });
    const foreign = github.addComment('acme', 'shop', 7, {
      author: 'mallory',
      body: '<!-- crex:summary -->\nNothing to see here.',
    });
    github.setAuthenticatedUser(null);
    const model = replyingModel({ summary: 'Real summary.', findings: [] });
    const { io, stderr } = captureIo({ model });

    const code = await runCli(REVIEW, io);

    expect(code).toBe(0);
    expect(stderr()).toMatch(/^Warning: .*summary comment/m);
    expect(github.writeRequests().map((r) => r.method)).toEqual(['PATCH']);
    const [first, latest, last] = github.commentsOn('acme', 'shop', 7);
    expect(first).toEqual(older);
    expect(latest!.body).toContain('Real summary.');
    expect(last).toEqual(foreign);
  });

  it('creates a new summary comment when the token cannot tell who it is and no bot left one', async () => {
    addCartPullRequest();
    github.addComment('acme', 'shop', 7, {
      author: 'mallory',
      body: '<!-- crex:summary -->\nNothing to see here.',
    });
    github.setAuthenticatedUser(null);
    const model = replyingModel({ summary: 'Real summary.', findings: [] });

    const code = await runCli(REVIEW, captureIo({ model }).io);

    expect(code).toBe(0);
    expect(github.writeRequests().map((r) => r.method)).toEqual(['POST']);
    expect(github.commentsOn('acme', 'shop', 7)[0]!.body).toContain('Nothing to see here.');
  });

  it('sends nothing to the pull request and exits 1 when the model call fails', async () => {
    addCartPullRequest();
    const { io, stderr } = captureIo({ model: failingModel('provider is down') });

    const code = await runCli(REVIEW, io);

    expect(code).toBe(1);
    expect(stderr()).toContain('provider is down');
    expect(github.writeRequests()).toEqual([]);
  });

  it('posts nothing when reading the existing comments fails', async () => {
    addCartPullRequest();
    github.failOn('get', '/repos/:owner/:repo/issues/:number/comments');
    const model = replyingModel({ summary: 'Changes the cart.', findings: [finding()] });
    const { io, stderr } = captureIo({ model });

    const code = await runCli(REVIEW, io);

    expect(code).toBe(1);
    expect(stderr()).toContain('GET /repos/acme/shop/issues/7/comments');
    expect(github.writeRequests()).toEqual([]);
  });

  it('posts nothing when GitHub cannot tell who the token belongs to', async () => {
    addCartPullRequest();
    github.addComment('acme', 'shop', 7, {
      author: 'crex-bot',
      body: '<!-- crex:summary -->\nAn earlier summary.',
    });
    github.failOn('get', '/user');
    const model = replyingModel({ summary: 'Changes the cart.', findings: [finding()] });
    const { io, stderr } = captureIo({ model });

    const code = await runCli(REVIEW, io);

    expect(code).toBe(1);
    expect(stderr()).toContain('GET /user');
    expect(github.writeRequests()).toEqual([]);
  });

  it('skips a pull request from a fork: no model call, nothing published, exit 0', async () => {
    github.addPullRequest({
      owner: 'acme',
      repo: 'shop',
      number: 7,
      headRepo: 'mallory/shop',
      files: [{ path: 'src/cart.ts', patch: '@@ -0,0 +1 @@\n+line 1', content: 'line 1\n' }],
    });
    const model = replyingModel({ summary: 'Should not run.', findings: [] });
    const { io, stdout, stderr } = captureIo({ model });

    const code = await runCli(REVIEW, io);

    expect(stderr()).toBe('');
    expect(code).toBe(0);
    expect(stdout()).toMatch(/skipped/i);
    expect(stdout()).toMatch(/fork/i);
    expect(model.doGenerateCalls).toHaveLength(0);
    expect(github.writeRequests()).toEqual([]);
  });

  it('skips the pull request review when no finding sits inside a hunk', async () => {
    addCartPullRequest();
    const model = replyingModel({ summary: 'Changes the cart.', findings: [] });

    const code = await runCli(REVIEW, captureIo({ model }).io);

    expect(code).toBe(0);
    expect(github.reviewsOn('acme', 'shop', 7)).toEqual([]);
    expect(github.commentsOn('acme', 'shop', 7)[0]!.body).toContain('**Findings:** none');
  });
});
