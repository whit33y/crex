import { generateText } from 'ai';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createModelFromEnv, ModelConfigError } from './env';

/**
 * Seam 2: building the model from CREX_AI_* variables. Provider HTTP traffic goes to msw, so
 * each test sees exactly what a provider would receive.
 */

const seen: Request[] = [];
const server = setupServer(
  http.post('https://anthropic.test/v1/messages', ({ request }) => {
    seen.push(request);
    return HttpResponse.json({
      id: 'msg_1',
      type: 'message',
      role: 'assistant',
      model: 'claude-test',
      content: [{ type: 'text', text: 'hello' }],
      stop_reason: 'end_turn',
      usage: { input_tokens: 3, output_tokens: 1 },
    });
  }),
  http.post('http://localhost:11434/v1/chat/completions', ({ request }) => {
    seen.push(request);
    return HttpResponse.json({
      id: 'chatcmpl-1',
      object: 'chat.completion',
      created: 0,
      model: 'qwen3',
      choices: [
        { index: 0, message: { role: 'assistant', content: 'hello' }, finish_reason: 'stop' },
      ],
      usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 },
    });
  }),
);
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  vi.unstubAllEnvs();
  server.resetHandlers();
  seen.length = 0;
});
afterAll(() => server.close());

async function callOnce(env: Record<string, string>) {
  const { model } = createModelFromEnv(env);
  await generateText({ model, prompt: 'hi', maxRetries: 0 });
  expect(seen).toHaveLength(1);
  return { model, request: seen[0]! };
}

describe('createModelFromEnv', () => {
  it('builds an Anthropic model with the key and base URL from CREX_AI_*', async () => {
    const { model, request } = await callOnce({
      CREX_AI_PROVIDER: 'anthropic',
      CREX_AI_MODEL: 'claude-test',
      CREX_AI_API_KEY: 'sk-crex',
      CREX_AI_BASE_URL: 'https://anthropic.test/v1',
    });

    expect(model.modelId).toBe('claude-test');
    expect(request.headers.get('x-api-key')).toBe('sk-crex');
    expect(((await request.json()) as { model: string }).model).toBe('claude-test');
  });

  it('builds an OpenAI-compatible model for a local server', async () => {
    const { model, request } = await callOnce({
      CREX_AI_PROVIDER: 'openai-compatible',
      CREX_AI_MODEL: 'qwen3',
      CREX_AI_API_KEY: 'local-key',
      CREX_AI_BASE_URL: 'http://localhost:11434/v1',
    });

    expect(model.modelId).toBe('qwen3');
    expect(request.headers.get('authorization')).toBe('Bearer local-key');
    expect(((await request.json()) as { model: string }).model).toBe('qwen3');
  });

  it('ignores OPENAI_API_KEY when CREX_AI_API_KEY is not set', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'sk-someone-elses');
    const { request } = await callOnce({
      CREX_AI_PROVIDER: 'openai-compatible',
      CREX_AI_MODEL: 'qwen3',
      CREX_AI_BASE_URL: 'http://localhost:11434/v1',
      OPENAI_API_KEY: 'sk-someone-elses',
    });

    expect(request.headers.get('authorization')).toBeNull();
  });

  it('ignores ANTHROPIC_API_KEY when CREX_AI_API_KEY is not set', () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-someone-elses');
    const build = () =>
      createModelFromEnv({
        CREX_AI_PROVIDER: 'anthropic',
        CREX_AI_MODEL: 'claude-test',
        ANTHROPIC_API_KEY: 'sk-someone-elses',
      });

    expect(build).toThrow(ModelConfigError);
    expect(build).toThrow(/CREX_AI_API_KEY/);
  });

  it('rejects an unknown provider and lists the valid values', () => {
    const build = () => createModelFromEnv({ CREX_AI_PROVIDER: 'skynet', CREX_AI_MODEL: 'x' });

    expect(build).toThrow(ModelConfigError);
    expect(build).toThrow(/skynet.*anthropic.*openai-compatible/s);
  });

  it('requires a provider and a model', () => {
    expect(() => createModelFromEnv({ CREX_AI_MODEL: 'x' })).toThrow(/CREX_AI_PROVIDER/);
    expect(() => createModelFromEnv({ CREX_AI_PROVIDER: 'anthropic' })).toThrow(/CREX_AI_MODEL/);
  });

  it('requires a base URL for an OpenAI-compatible server', () => {
    expect(() =>
      createModelFromEnv({ CREX_AI_PROVIDER: 'openai-compatible', CREX_AI_MODEL: 'qwen3' }),
    ).toThrow(/CREX_AI_BASE_URL/);
  });
});
