import { describe, test, expect } from '@jest/globals';
import { YOUSUB_PROVIDERS } from '../../src/shared/providers-registry.js';

describe('Providers Registry Module', () => {
  test('should return correct provider by ID', () => {
    const google = YOUSUB_PROVIDERS.getProvider('google');
    expect(google).not.toBeNull();
    expect(google.name).toBe('Google Gemini');
    expect(google.apiStyle).toBe('gemini');

    const unknown = YOUSUB_PROVIDERS.getProvider('nonexistent');
    expect(unknown).toBeNull();
  });

  test('should return models for a given provider', () => {
    const models = YOUSUB_PROVIDERS.getModelsForProvider('openai');
    expect(models.length).toBeGreaterThan(0);
    expect(models[0].id).toContain('gpt');
  });

  test('should detect provider from API key correctly', () => {
    expect(YOUSUB_PROVIDERS.detectProviderFromKey('AIzaTestKey')).toBe('google');
    expect(YOUSUB_PROVIDERS.detectProviderFromKey('AQ.TestKey')).toBe('google');
    expect(YOUSUB_PROVIDERS.detectProviderFromKey('sk-ant-test')).toBe('anthropic');
    expect(YOUSUB_PROVIDERS.detectProviderFromKey('gsk_test')).toBe('groq');
    expect(YOUSUB_PROVIDERS.detectProviderFromKey('sk-or-v1-test')).toBe('openrouter');
    expect(YOUSUB_PROVIDERS.detectProviderFromKey('xai-test')).toBe('xai');
    expect(YOUSUB_PROVIDERS.detectProviderFromKey('sk-generic')).toBe('openai');
    expect(YOUSUB_PROVIDERS.detectProviderFromKey('invalid')).toBeNull();
    expect(YOUSUB_PROVIDERS.detectProviderFromKey('')).toBeNull();
  });

  test('should have a valid language list', () => {
    expect(YOUSUB_PROVIDERS.languages.length).toBeGreaterThan(10);
    const vi = YOUSUB_PROVIDERS.languages.find((l) => l.code === 'vi');
    expect(vi.name).toBe('Vietnamese');
  });

  test('should expose live Groq models and migrate deprecated Groq model IDs', () => {
    const groq = YOUSUB_PROVIDERS.getProvider('groq');
    expect(groq.defaultModel).toBe('openai/gpt-oss-120b');
    expect(groq.models.map((m) => m.id)).toEqual([
      'openai/gpt-oss-120b',
      'openai/gpt-oss-20b',
      'qwen/qwen3.8-27b',
    ]);

    expect(YOUSUB_PROVIDERS.resolveModel('groq', 'auto')).toBe('openai/gpt-oss-120b');
    expect(YOUSUB_PROVIDERS.resolveModel('groq', 'llama-3.3-70b-versatile')).toBe(
      'openai/gpt-oss-120b'
    );
    expect(YOUSUB_PROVIDERS.resolveModel('groq', 'qwen/qwen3-32b')).toBe('qwen/qwen3.8-27b');
    expect(YOUSUB_PROVIDERS.resolveModel('groq', 'custom-user-model')).toBe('custom-user-model');
    expect(YOUSUB_PROVIDERS.resolveModel('unknown-provider', 'x')).toBe('x');
  });

  test('should expose live Claude 5.5 models, enable JSON mode, and normalize/migrate Anthropic model IDs', () => {
    const anthropic = YOUSUB_PROVIDERS.getProvider('anthropic');
    expect(anthropic.supportsJsonMode).toBe(true);
    expect(anthropic.defaultModel).toBe('claude-haiku-5-5');
    expect(anthropic.models.map((m) => m.id)).toEqual(
      expect.arrayContaining(['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5'])
    );

    expect(YOUSUB_PROVIDERS.resolveModel('anthropic', 'auto')).toBe('claude-haiku-5-5');
    expect(YOUSUB_PROVIDERS.resolveModel('anthropic', 'claude-3-5-haiku-20241022')).toBe(
      'claude-haiku-5-5'
    );
    expect(YOUSUB_PROVIDERS.resolveModel('anthropic', 'claude-3-5-sonnet-20241022')).toBe(
      'claude-sonnet-5-5'
    );
    expect(YOUSUB_PROVIDERS.resolveModel('anthropic', 'claude-opus-5.5:batch')).toBe(
      'claude-opus-5-5'
    );
    expect(YOUSUB_PROVIDERS.resolveModel('anthropic', 'claude-sonnet-4.6')).toBe(
      'claude-sonnet-4-6'
    );
  });

  test('should normalize 24h Cloudflare remote config and merge clean catalog models per provider', () => {
    const normalized = YOUSUB_PROVIDERS.normalizeRemoteModelsConfig({
      version: 2,
      updated_at: '2026-11-27T00:00:26.099Z',
      model_provider_map: {
        Google: ['gemini-2.5-flash', 'gemini-4-neon', 'imagen-3'],
        OpenAI: ['gpt-4o-mini', 'gpt-6.2-astra', 'gpt-6.2-astra:batch', 'gpt-5-image'],
        Anthropic: [
          'claude-opus-5.5',
          'claude-opus-5-5',
          'claude-opus-5.5:batch',
          'claude-3-5-haiku-20241022',
          'claude-sonnet-5-5',
        ],
        Groq: ['openai/gpt-oss-120b', 'meta-llama/llama-guard-4-12b', 'new-groq-model-70b'],
      },
    });

    expect(normalized).not.toBeNull();
    expect(normalized.updatedAt).toBe('2026-11-27T00:00:26.099Z');
    expect(normalized.modelsByProvider.google).toEqual(['gemini-2.5-flash', 'gemini-4-neon']);
    expect(normalized.modelsByProvider.openai).toEqual(['gpt-4o-mini', 'gpt-6.2-astra']);
    expect(normalized.modelsByProvider.anthropic).toEqual(['claude-opus-5-5', 'claude-sonnet-5-5']);
    expect(normalized.modelsByProvider.groq).toEqual(['openai/gpt-oss-120b', 'new-groq-model-70b']);

    const mergedGroq = YOUSUB_PROVIDERS.getCatalogModelsForProvider(
      'groq',
      normalized.modelsByProvider
    );
    expect(mergedGroq.map((m) => m.id)).toContain('new-groq-model-70b');
    expect(mergedGroq.map((m) => m.id)).toContain('allam-2-7b');
    expect(YOUSUB_PROVIDERS.getCatalogModelsForProvider('nonexistent')).toEqual([]);
    expect(YOUSUB_PROVIDERS.normalizeRemoteModelsConfig(null)).toBeNull();
    expect(YOUSUB_PROVIDERS.normalizeRemoteModelsConfig({})).toBeNull();
    expect(
      YOUSUB_PROVIDERS.normalizeRemoteModelsConfig({
        providers: { openai: { models: [{ id: 'gpt-5-mini', name: 'GPT-5 Mini' }] } },
      }).modelsByProvider.openai
    ).toEqual(['gpt-5-mini']);
  });
});
