/**
 * src/shared/providers-registry.js
 * Definitions for supported LLM providers, active model catalogs, and remote 24h feed normalization.
 * Exported as a pure zero-import ES Module (safe for content-script WAR graph).
 */

const NON_CHAT_MODEL_PATTERN =
  /(?::batch$|(?:^|[-/])(?:whisper|tts|embedding|embeddings|moderation|dall-e|imagen|veo|sora|realtime|transcribe)(?:$|[-/:])|-image(?:-|$)|-audio(?:-|$)|llama-guard)/i;

const RETIRED_ANTHROPIC_PATTERN = /^claude-3(?:-|\.)/i;

const REMOTE_PROVIDER_KEY_MAP = Object.freeze({
  Google: 'google',
  google: 'google',
  gemini: 'google',
  OpenAI: 'openai',
  openai: 'openai',
  Anthropic: 'anthropic',
  anthropic: 'anthropic',
  DeepSeek: 'deepseek',
  deepseek: 'deepseek',
  Groq: 'groq',
  groq: 'groq',
  xAI: 'xai',
  xai: 'xai',
  Mistral: 'mistral',
  mistral: 'mistral',
  OpenRouter: 'openrouter',
  openrouter: 'openrouter',
});

function normalizeAnthropicId(rawId) {
  return rawId
    .replace(/:batch$/i, '')
    .replace(/^claude-(fable|opus|sonnet|haiku)-(\d+)\.(\d+)/i, 'claude-$1-$2-$3')
    .replace(/^claude-(\d+)\.(\d+)-/i, 'claude-$1-$2-');
}

export function formatModelDisplayName(modelId) {
  if (!modelId || typeof modelId !== 'string') return '';
  const trimmed = modelId.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('~')) {
    return `${trimmed.slice(1)} (Router Alias)`;
  }
  if (trimmed.endsWith(':free')) {
    return `${trimmed.slice(0, -5)} (Free)`;
  }
  return trimmed;
}

export const YOUSUB_PROVIDERS = {
  providers: [
    {
      id: 'google',
      name: 'Google Gemini',
      apiStyle: 'gemini',
      endpoint: 'https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent',
      keyPatterns: ['AIza', 'AQ.'],
      supportsJsonMode: true,
      models: [
        { id: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash' },
        { id: 'gemini-3.5-flash-lite', name: 'Gemini 3.5 Flash Lite' },
        { id: 'gemini-3.5-flash', name: 'Gemini 3.5 Flash' },
        { id: 'gemini-2.5-flash-lite', name: 'Gemini 2.5 Flash Lite' },
        { id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro' },
        { id: 'gemini-2.0-flash', name: 'Gemini 2.0 Flash' },
        { id: 'gemini-2.0-flash-lite', name: 'Gemini 2.0 Flash Lite' },
      ],
      catalogModels: [
        'gemini-4-neon',
        'gemini-4-carbon',
        'gemini-4-hydrogen',
        'gemini-4-argon',
        'gemini-3.8-flash',
        'gemini-3.7-flash',
        'gemini-3.6-flash',
        'gemini-3.1-pro-preview',
        'gemini-3.1-flash-lite',
        'gemini-3.1-flash-lite-preview',
        'gemini-3-flash-preview',
        'gemini-flash-latest',
        'gemini-flash-lite-latest',
        'gemini-pro-latest',
        'gemma-4-31b-it',
        'gemma-4-26b-a4b-it',
      ],
      defaultModel: 'gemini-2.5-flash',
    },
    {
      id: 'openai',
      name: 'OpenAI',
      apiStyle: 'openai',
      endpoint: 'https://api.openai.com/v1/chat/completions',
      keyPatterns: ['sk-'],
      supportsJsonMode: true,
      models: [
        { id: 'gpt-4o-mini', name: 'GPT-4o Mini' },
        { id: 'gpt-4o', name: 'GPT-4o' },
        { id: 'gpt-4.1-mini', name: 'GPT-4.1 Mini' },
        { id: 'gpt-5-mini', name: 'GPT-5 Mini' },
        { id: 'gpt-5.4-mini', name: 'GPT-5.4 Mini' },
      ],
      catalogModels: [
        'gpt-6.2-astra',
        'gpt-6.2-astra-pro',
        'gpt-6.2-sol',
        'gpt-6.2-sol-pro',
        'gpt-6.1-terra',
        'gpt-6.1-terra-pro',
        'gpt-6.1-sol',
        'gpt-6.1-sol-pro',
        'gpt-6-luna',
        'gpt-6-luna-pro',
        'gpt-6-astra',
        'gpt-6-astra-pro',
        'gpt-6-sol',
        'gpt-6-sol-pro',
        'gpt-5.6-luna',
        'gpt-5.6-sol',
        'gpt-5.6-terra',
        'gpt-5.5',
        'gpt-5.5-pro',
        'gpt-5.4',
        'gpt-5.4-pro',
        'gpt-5.4-nano',
        'gpt-5.2',
        'gpt-5.2-chat',
        'gpt-5.2-pro',
        'gpt-5.1',
        'gpt-5',
        'gpt-5-pro',
        'gpt-5-nano',
        'gpt-4.1',
        'gpt-4.1-nano',
        'gpt-chat-latest',
        'o3-mini',
        'o3',
        'o3-pro',
        'o1-mini',
        'o1',
      ],
      defaultModel: 'gpt-4o-mini',
    },
    {
      id: 'anthropic',
      name: 'Anthropic Claude',
      apiStyle: 'anthropic',
      endpoint: 'https://api.anthropic.com/v1/messages',
      keyPatterns: ['sk-ant-'],
      supportsJsonMode: true,
      models: [
        { id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5' },
        { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5' },
        { id: 'claude-opus-5-5', name: 'Claude Opus 5.5' },
        { id: 'claude-fable-5-2', name: 'Claude Fable 5.2' },
        { id: 'claude-sonnet-4-6', name: 'Claude Sonnet 4.6' },
        { id: 'claude-opus-4-6', name: 'Claude Opus 4.6' },
        { id: 'claude-haiku-4-5', name: 'Claude Haiku 4.5' },
      ],
      catalogModels: [
        'claude-fable-5-1',
        'claude-fable-5',
        'claude-opus-5',
        'claude-sonnet-5',
        'claude-opus-4-8',
        'claude-opus-4-7',
        'claude-opus-4-5',
        'claude-opus-4-5-20251101',
        'claude-sonnet-4-5',
        'claude-sonnet-4-5-20251101',
        'claude-haiku-4-5-20251101',
        'claude-opus-4-1',
        'claude-4-sonnet',
        'claude-4-opus',
        'claude-4-haiku',
      ],
      defaultModel: 'claude-haiku-5-5',
      deprecatedModels: {
        'claude-3-5-haiku-20241022': 'claude-haiku-5-5',
        'claude-3-5-haiku-latest': 'claude-haiku-5-5',
        'claude-3-haiku-20240307': 'claude-haiku-5-5',
        'claude-3-5-sonnet-20241022': 'claude-sonnet-5-5',
        'claude-3-5-sonnet-latest': 'claude-sonnet-5-5',
        'claude-3-sonnet-20240229': 'claude-sonnet-5-5',
        'claude-3-opus-20240229': 'claude-opus-5-5',
      },
    },
    {
      id: 'deepseek',
      name: 'DeepSeek',
      apiStyle: 'openai',
      endpoint: 'https://api.deepseek.com/v1/chat/completions',
      quotaEndpoint: 'https://api.deepseek.com/user/balance',
      keyPatterns: ['sk-'],
      supportsJsonMode: true,
      models: [
        { id: 'deepseek-chat', name: 'DeepSeek Chat (V3)' },
        { id: 'deepseek-reasoner', name: 'DeepSeek Reasoner (R1)' },
        { id: 'deepseek-flash', name: 'DeepSeek Flash' },
        { id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash' },
        { id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro' },
      ],
      catalogModels: [
        'deepseek-v4.1-flash-1017',
        'deepseek-v4-flash',
        'deepseek-v4-flash-0731',
        'deepseek-v4-pro-0813',
        'deepseek-v3.2',
        'deepseek-v3.2-exp',
        'deepseek-v3.1-terminus',
        'deepseek-chat-v3.1',
        'deepseek-chat-v3-0324',
        'deepseek-v3',
        'deepseek-r1',
        'deepseek-r1-0528',
        'deepseek-r1-lite',
        'deepseek-coder',
      ],
      defaultModel: 'deepseek-chat',
    },
    {
      id: 'groq',
      name: 'Groq',
      apiStyle: 'openai',
      endpoint: 'https://api.groq.com/openai/v1/chat/completions',
      keyPatterns: ['gsk_'],
      supportsJsonMode: true,
      models: [
        { id: 'openai/gpt-oss-120b', name: 'GPT-OSS 120B' },
        { id: 'openai/gpt-oss-20b', name: 'GPT-OSS 20B' },
        { id: 'qwen/qwen3.8-27b', name: 'Qwen3.8 27B' },
      ],
      catalogModels: ['allam-2-7b'],
      defaultModel: 'openai/gpt-oss-120b',
      deprecatedModels: {
        'llama-3.3-70b-versatile': 'openai/gpt-oss-120b',
        'qwen/qwen3-32b': 'qwen/qwen3.8-27b',
        'meta-llama/llama-4-scout-17b-16e-instruct': 'openai/gpt-oss-20b',
        'llama-3.1-8b-instant': 'openai/gpt-oss-20b',
      },
    },
    {
      id: 'xai',
      name: 'xAI',
      apiStyle: 'openai',
      endpoint: 'https://api.x.ai/v1/chat/completions',
      keyPatterns: ['xai-'],
      supportsJsonMode: true,
      models: [
        { id: 'grok-2-latest', name: 'Grok 2 Latest' },
        { id: 'grok-4.20-0309-non-reasoning', name: 'Grok 4.20 Non-Reasoning' },
        { id: 'grok-4.3', name: 'Grok 4.3' },
        { id: 'grok-4.7', name: 'Grok 4.7' },
      ],
      catalogModels: [
        'grok-4.6',
        'grok-4.5',
        'grok-4.20',
        'grok-4.20-0309-reasoning',
        'grok-4.20-multi-agent',
        'grok-3-fast',
        'grok-3',
        'grok-2-1212',
        'grok-2',
      ],
      defaultModel: 'grok-2-latest',
    },
    {
      id: 'mistral',
      name: 'Mistral',
      apiStyle: 'openai',
      endpoint: 'https://api.mistral.ai/v1/chat/completions',
      keyPatterns: [],
      supportsJsonMode: true,
      models: [
        { id: 'mistral-small-latest', name: 'Mistral Small' },
        { id: 'mistral-large-latest', name: 'Mistral Large' },
        { id: 'mistral-medium-3-5', name: 'Mistral Medium 3.5' },
        { id: 'mistral-small-2603', name: 'Mistral Small 4 (2603)' },
      ],
      catalogModels: [
        'mistral-large-4-0',
        'mistral-large-2512',
        'mistral-medium-latest',
        'mistral-small-3.2-24b-instruct',
        'mistral-small-3.1-24b-instruct',
        'ministral-14b-2512',
        'ministral-8b-2512',
        'ministral-8b-latest',
        'ministral-3b-2512',
        'ministral-3b-latest',
        'codestral-latest',
        'pixtral-large-latest',
        'mistral-nemo',
        'mistral-saba',
      ],
      defaultModel: 'mistral-small-latest',
    },
    {
      id: 'openrouter',
      name: 'OpenRouter',
      apiStyle: 'openai',
      endpoint: 'https://openrouter.ai/api/v1/chat/completions',
      quotaEndpoint: 'https://openrouter.ai/api/v1/auth/key',
      keyPatterns: ['sk-or-v1-'],
      supportsJsonMode: false,
      models: [
        { id: 'meta-llama/llama-3.3-70b-instruct', name: 'Llama 3.3 70B (Free)' },
        { id: 'google/gemma-4-31b-it:free', name: 'Gemma 4 31B (Free)' },
        { id: 'nvidia/nemotron-3.5-lightning:free', name: 'Nemotron 3.5 Lightning (Free)' },
      ],
      catalogModels: [
        'google/gemma-4-26b-a4b-it:free',
        'baidu/ernie-5.5-flash-preview:free',
        'inclusionai/ling-3.2-flash:free',
        'nvidia/nemotron-3-ultra-550b-a55b:free',
        'nvidia/nemotron-3.5-super-vl:free',
        'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free',
        'liquid/lfm-3-1.7b:free',
        'particle-ai/particle-1:free',
        'recursive/flint-v1.0:free',
        '~anthropic/claude-haiku-latest',
        '~anthropic/claude-sonnet-latest',
        '~anthropic/claude-opus-latest',
        '~google/gemini-flash-latest',
        '~google/gemini-pro-latest',
        '~deepseek/deepseek-flash-latest',
        '~deepseek/deepseek-v4-flash-latest',
        '~openai/gpt-mini-latest',
        '~x-ai/grok-latest',
      ],
      defaultModel: 'meta-llama/llama-3.3-70b-instruct',
    },
    {
      id: 'ollama',
      name: 'Ollama (Local)',
      apiStyle: 'openai',
      endpoint: 'http://localhost:11434/v1/chat/completions',
      keyPatterns: [],
      supportsJsonMode: false,
      models: [
        { id: 'llama3.1', name: 'Llama 3.1' },
        { id: 'mistral', name: 'Mistral' },
        { id: 'phi3', name: 'Phi-3' },
      ],
      catalogModels: ['llama3.2', 'qwen2.5', 'gemma2', 'deepseek-r1'],
      defaultModel: 'llama3.1',
    },
  ],

  // Utility to get a provider by ID
  getProvider(id) {
    return this.providers.find((p) => p.id === id) || null;
  },

  // Utility to get core failover/rotation models for a given provider ID
  getModelsForProvider(id) {
    const provider = this.getProvider(id);
    return provider ? provider.models : [];
  },

  // Normalize provider-specific model ID quirks (e.g., OpenRouter dotted Claude IDs or :batch suffixes)
  normalizeModelId(providerId, modelId) {
    if (!modelId || typeof modelId !== 'string') return modelId;
    const trimmed = modelId.trim();
    if (!trimmed || trimmed === 'auto') return trimmed;
    if (providerId === 'anthropic') {
      return normalizeAnthropicId(trimmed);
    }
    return trimmed.replace(/:batch$/i, '');
  },

  // Full dropdown model catalog for UI selection (merges built-in core + static snapshot + 24h synced feed)
  getCatalogModelsForProvider(id, remoteModelsByProvider = null) {
    const provider = this.getProvider(id);
    if (!provider) return [];

    const map = new Map();
    const addEntry = (rawId, explicitName = '') => {
      if (!rawId || typeof rawId !== 'string') return;
      const normId = this.normalizeModelId(id, rawId);
      if (!normId || normId === 'auto') return;
      if (NON_CHAT_MODEL_PATTERN.test(rawId) || NON_CHAT_MODEL_PATTERN.test(normId)) return;
      if (id === 'anthropic' && RETIRED_ANTHROPIC_PATTERN.test(normId)) return;
      if (provider.deprecatedModels && provider.deprecatedModels[normId]) return;
      if (!map.has(normId)) {
        map.set(normId, {
          id: normId,
          name: explicitName || formatModelDisplayName(normId),
        });
      }
    };

    for (const m of provider.models || []) {
      addEntry(m.id, m.name);
    }

    const remoteList =
      remoteModelsByProvider && Array.isArray(remoteModelsByProvider[id])
        ? remoteModelsByProvider[id]
        : [];
    for (const item of remoteList) {
      if (typeof item === 'string') {
        addEntry(item);
      } else if (item && typeof item === 'object' && item.id) {
        addEntry(item.id, item.name || '');
      }
    }

    for (const cm of provider.catalogModels || []) {
      if (typeof cm === 'string') {
        addEntry(cm);
      } else if (cm && typeof cm === 'object' && cm.id) {
        addEntry(cm.id, cm.name || '');
      }
    }

    return [...map.values()];
  },

  // Normalize Schema v2 payload from https://crosstrans.trial-api.workers.dev/v1/config
  normalizeRemoteModelsConfig(rawConfig) {
    if (!rawConfig || typeof rawConfig !== 'object') return null;
    const rawMap = rawConfig.model_provider_map || rawConfig.providers;
    if (!rawMap || typeof rawMap !== 'object') return null;

    const modelsByProvider = {};
    let totalAccepted = 0;

    for (const [rawProvKey, rawEntry] of Object.entries(rawMap)) {
      const provId = REMOTE_PROVIDER_KEY_MAP[rawProvKey];
      if (!provId) continue;
      const provider = this.getProvider(provId);
      if (!provider) continue;

      const list = Array.isArray(rawEntry)
        ? rawEntry
        : Array.isArray(rawEntry?.models)
          ? rawEntry.models
          : [];

      const seen = new Set();
      const cleaned = [];
      for (const item of list) {
        const rawId = typeof item === 'string' ? item : item?.id;
        if (!rawId || typeof rawId !== 'string') continue;
        if (NON_CHAT_MODEL_PATTERN.test(rawId)) continue;
        const normId = this.normalizeModelId(provId, rawId);
        if (!normId || NON_CHAT_MODEL_PATTERN.test(normId)) continue;
        if (provId === 'anthropic' && RETIRED_ANTHROPIC_PATTERN.test(normId)) continue;
        if (provider.deprecatedModels && provider.deprecatedModels[normId]) continue;
        if (!seen.has(normId)) {
          seen.add(normId);
          cleaned.push(normId);
          totalAccepted++;
        }
      }

      if (cleaned.length > 0) {
        modelsByProvider[provId] = cleaned;
      }
    }

    if (totalAccepted === 0) return null;

    return {
      version: Number(rawConfig.version) || 2,
      updatedAt: typeof rawConfig.updated_at === 'string' ? rawConfig.updated_at : '',
      modelsByProvider,
    };
  },

  // Resolve 'auto', normalize model IDs, and migrate deprecated built-in model IDs to live equivalents
  resolveModel(providerId, modelId) {
    const provider = this.getProvider(providerId);
    if (!provider) return modelId;
    if (!modelId || modelId === 'auto') return provider.defaultModel;
    const normalized = this.normalizeModelId(providerId, modelId);
    return (provider.deprecatedModels && provider.deprecatedModels[normalized]) || normalized;
  },

  // Utility to guess the provider from the API key prefix
  detectProviderFromKey(apiKey) {
    if (!apiKey) return null;

    // Check specific/unique patterns first
    if (apiKey.startsWith('gsk_')) return 'groq';
    if (apiKey.startsWith('sk-ant-')) return 'anthropic';
    if (apiKey.startsWith('sk-or-v1-')) return 'openrouter';
    if (apiKey.startsWith('xai-')) return 'xai';
    if (apiKey.startsWith('AIza') || apiKey.startsWith('AQ.')) return 'google';

    // Ambiguous pattern
    if (apiKey.startsWith('sk-')) {
      return 'openai'; // Could also be DeepSeek or others. OpenAI is default guess.
    }

    return null;
  },

  // Language list for translation dropdowns
  languages: [
    { code: 'auto', name: 'Auto-detect' },
    { code: 'vi', name: 'Vietnamese' },
    { code: 'en', name: 'English' },
    { code: 'ja', name: 'Japanese' },
    { code: 'ko', name: 'Korean' },
    { code: 'zh', name: 'Chinese (Simplified)' },
    { code: 'zh-TW', name: 'Chinese (Traditional)' },
    { code: 'es', name: 'Spanish' },
    { code: 'fr', name: 'French' },
    { code: 'de', name: 'German' },
    { code: 'pt', name: 'Portuguese' },
    { code: 'ru', name: 'Russian' },
    { code: 'ar', name: 'Arabic' },
    { code: 'hi', name: 'Hindi' },
    { code: 'th', name: 'Thai' },
    { code: 'id', name: 'Indonesian' },
  ],
};
