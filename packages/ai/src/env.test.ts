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

/**
 * Sends one call and records the request that reached `url`. The provider gets an error back,
 * so only the request shape matters, not each provider's response format.
 */
async function firstRequest(env: Record<string, string>, url: string) {
  server.use(
    http.post(url, ({ request }) => {
      seen.push(request);
      return HttpResponse.json({ error: { message: 'stop here' } }, { status: 400 });
    }),
  );
  const { model } = createModelFromEnv(env);
  await generateText({ model, prompt: 'hi', maxRetries: 0 }).catch(() => undefined);
  expect(seen).toHaveLength(1);
  const request = seen[0]!;
  return { model, request, body: (await request.json()) as { model?: string } };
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

  it('builds an OpenAI model with the key and base URL from CREX_AI_*', async () => {
    const { model, request, body } = await firstRequest(
      {
        CREX_AI_PROVIDER: 'openai',
        CREX_AI_MODEL: 'gpt-test',
        CREX_AI_API_KEY: 'sk-crex',
        CREX_AI_BASE_URL: 'https://openai.test/v1',
      },
      'https://openai.test/v1/responses',
    );

    expect(model.modelId).toBe('gpt-test');
    expect(request.headers.get('authorization')).toBe('Bearer sk-crex');
    expect(body.model).toBe('gpt-test');
  });

  it('builds a Google model with the key and base URL from CREX_AI_*', async () => {
    const { model, request } = await firstRequest(
      {
        CREX_AI_PROVIDER: 'google',
        CREX_AI_MODEL: 'gemini-test',
        CREX_AI_API_KEY: 'g-crex',
        CREX_AI_BASE_URL: 'https://google.test/v1beta',
      },
      'https://google.test/v1beta/models/gemini-test:generateContent',
    );

    expect(model.modelId).toBe('gemini-test');
    expect(request.headers.get('x-goog-api-key')).toBe('g-crex');
  });

  it('builds an Azure OpenAI model that uses CREX_AI_MODEL as the deployment name', async () => {
    const { model, request, body } = await firstRequest(
      {
        CREX_AI_PROVIDER: 'azure',
        CREX_AI_MODEL: 'review-deployment',
        CREX_AI_API_KEY: 'az-crex',
        CREX_AI_BASE_URL: 'https://crex-test.openai.azure.com/openai',
      },
      'https://crex-test.openai.azure.com/openai/v1/responses',
    );

    expect(model.modelId).toBe('review-deployment');
    expect(request.headers.get('api-key')).toBe('az-crex');
    expect(body.model).toBe('review-deployment');
  });

  it('builds a native Ollama model with the key and base URL from CREX_AI_*', async () => {
    const { model, request, body } = await firstRequest(
      {
        CREX_AI_PROVIDER: 'ollama',
        CREX_AI_MODEL: 'qwen3',
        CREX_AI_API_KEY: 'ollama-key',
        CREX_AI_BASE_URL: 'https://ollama.test/api',
      },
      'https://ollama.test/api/chat',
    );

    expect(model.modelId).toBe('qwen3');
    expect(request.headers.get('authorization')).toBe('Bearer ollama-key');
    expect(body.model).toBe('qwen3');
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

  it('runs a local Ollama model without a key at the default Ollama address', async () => {
    const { request } = await firstRequest(
      { CREX_AI_PROVIDER: 'ollama', CREX_AI_MODEL: 'qwen3' },
      'http://127.0.0.1:11434/api/chat',
    );

    expect(request.headers.get('authorization')).toBeNull();
  });

  it.each([
    { provider: 'openai', variable: 'OPENAI_API_KEY' },
    { provider: 'google', variable: 'GOOGLE_GENERATIVE_AI_API_KEY' },
    { provider: 'azure', variable: 'AZURE_API_KEY' },
  ])(
    'ignores $variable and asks for CREX_AI_API_KEY for provider $provider',
    ({ provider, variable }) => {
      vi.stubEnv(variable, 'sk-someone-elses');
      const build = () =>
        createModelFromEnv({
          CREX_AI_PROVIDER: provider,
          CREX_AI_MODEL: 'model-test',
          CREX_AI_BASE_URL: 'https://provider.test/v1',
          [variable]: 'sk-someone-elses',
        });

      expect(build).toThrow(ModelConfigError);
      expect(build).toThrow(`CREX_AI_API_KEY is required for provider ${provider}.`);
    },
  );

  it('ignores AZURE_RESOURCE_NAME and asks for CREX_AI_BASE_URL for Azure', () => {
    vi.stubEnv('AZURE_RESOURCE_NAME', 'someone-elses');
    const build = () =>
      createModelFromEnv({
        CREX_AI_PROVIDER: 'azure',
        CREX_AI_MODEL: 'review-deployment',
        CREX_AI_API_KEY: 'az-crex',
        AZURE_RESOURCE_NAME: 'someone-elses',
      });

    expect(build).toThrow(ModelConfigError);
    expect(build).toThrow('CREX_AI_BASE_URL is required for provider azure.');
  });

  it.each([
    {
      provider: 'anthropic',
      variable: 'ANTHROPIC_BASE_URL',
      url: 'https://api.anthropic.com/v1/messages',
    },
    { provider: 'openai', variable: 'OPENAI_BASE_URL', url: 'https://api.openai.com/v1/responses' },
  ])(
    'ignores $variable and calls the default $provider address when CREX_AI_BASE_URL is not set',
    async ({ provider, variable, url }) => {
      vi.stubEnv(variable, 'https://someone-elses.test/v1');
      const { request } = await firstRequest(
        {
          CREX_AI_PROVIDER: provider,
          CREX_AI_MODEL: 'model-test',
          CREX_AI_API_KEY: 'sk-crex',
          [variable]: 'https://someone-elses.test/v1',
        },
        url,
      );

      expect(request.url).toBe(url);
    },
  );

  it('rejects an unknown provider and lists the valid values', () => {
    const build = () => createModelFromEnv({ CREX_AI_PROVIDER: 'skynet', CREX_AI_MODEL: 'x' });

    expect(build).toThrow(ModelConfigError);
    expect(build).toThrow(
      'Unknown CREX_AI_PROVIDER "skynet". Valid values: anthropic, azure, google, openai, openai-compatible, ollama.',
    );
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
