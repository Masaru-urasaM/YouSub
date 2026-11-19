import './libs/browser-polyfill.js';
import { MODEL_ROTATION_STATE_KEY, QUOTA_ROTATION_LOCK_MS } from './constants.js';
import { YOUSUB_PROVIDERS } from './providers-registry.js';
import { sanitizeKey } from './utils.js';

let writeQueue = Promise.resolve();

function enqueueRotationWrite(fn) {
  const next = writeQueue.then(fn, fn);
  writeQueue = next.catch(() => {});
  return next;
}

function getStorageLocal() {
  if (typeof browser !== 'undefined' && browser.storage?.local) return browser.storage.local;
  if (typeof chrome !== 'undefined' && chrome.storage?.local) return chrome.storage.local;
  return null;
}

function fnv1a32(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

/**
 * Resolve effective provider & canonical primary model ID consistently across
 * APIManager, TranslatorFailover, and Options UI.
 */
export function resolveProviderAndPrimaryModel(providerId, apiKey, modelId) {
  const cleanKey = sanitizeKey(apiKey);
  let effectiveProvider = String(providerId || 'auto')
    .trim()
    .toLowerCase();
  if (effectiveProvider === 'auto' && cleanKey) {
    effectiveProvider = YOUSUB_PROVIDERS.detectProviderFromKey(cleanKey) || 'auto';
  }
  const primaryModel = YOUSUB_PROVIDERS.resolveModel(effectiveProvider, modelId || 'auto');
  return {
    effectiveProvider,
    primaryModel: primaryModel || 'auto',
    cleanKey,
  };
}

/**
 * Derive a deterministic storage key fingerprint for an API key row without
 * exposing raw secrets in storage map keys.
 * @param {string} providerId
 * @param {string} apiKey
 * @returns {string}
 */
export function getRotationKeyFingerprint(providerId, apiKey) {
  const { effectiveProvider, cleanKey } = resolveProviderAndPrimaryModel(
    providerId,
    apiKey,
    'auto'
  );
  if (!cleanKey) {
    return effectiveProvider === 'ollama' ? 'ollama_local' : '';
  }
  const suffix = cleanKey.slice(-4);
  return `${effectiveProvider}_${suffix}_${fnv1a32(`${effectiveProvider}:${cleanKey}`)}`;
}

const DAILY_QUOTA_ERROR_PATTERN =
  /per\s*day|daily|\bRPD\b|requests?\s+per\s+day|tokens?\s+per\s+day|RESOURCE_EXHAUSTED|insufficient_quota|exceeded your current quota|quota.*exceeded|credit balance|billing.*limit|monthly.*limit|try again in \d+\s*(?:h|hr|hour|d|day)/i;

const PERMISSION_QUOTA_PATTERN = /quota|credit|billing|exceeded|exhausted|limit/i;

/**
 * Distinguish long-term daily/quota exhaustion (24h primary lock) from transient
 * short-term RPM/TPM rate-limits (short 10s-60s cooldown).
 *
 * @param {{ statusCode?: number, message?: string, retryAfterMs?: number, consecutive429?: number }} [info]
 * @returns {boolean}
 */
export function isDailyQuotaExhausted({
  statusCode = 0,
  message = '',
  retryAfterMs = 0,
  consecutive429 = 0,
} = {}) {
  const msg = String(message || '');
  if (statusCode === 402) return true;
  if (statusCode === 403 && PERMISSION_QUOTA_PATTERN.test(msg)) return true;
  if (statusCode === 429) {
    if (Number(retryAfterMs) >= 15 * 60 * 1000) return true;
    if (DAILY_QUOTA_ERROR_PATTERN.test(msg)) return true;
    if (Number(consecutive429) >= 3) return true;
  }
  return false;
}

/**
 * Format remaining cooldown duration cleanly (e.g. "23h 45m", "18m", "<1m").
 * @param {number} remainingMs
 * @returns {string}
 */
export function formatRemainingDuration(remainingMs) {
  const ms = Math.max(0, Number(remainingMs) || 0);
  if (ms <= 0) return '0m';
  const totalMins = Math.ceil(ms / 60000);
  if (totalMins < 1) return '<1m';
  const hours = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  if (hours > 0) {
    return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
  }
  return `${mins}m`;
}

/**
 * Evaluate a single key's persisted rotation entry against configuredPrimaryModel & current clock.
 * Automatically resets back to configuredPrimaryModel once 24h lock expires or primaryModel changed.
 *
 * @param {object | null | undefined} entry
 * @param {string} configuredPrimaryModel
 * @param {number} [now]
 */
export function resolveKeyRotationSnapshot(entry, configuredPrimaryModel, now = Date.now()) {
  const primary = String(configuredPrimaryModel || 'auto').trim() || 'auto';
  if (!entry || typeof entry !== 'object') {
    return {
      primaryModel: primary,
      activeModel: primary,
      isRotated: false,
      resetAt: 0,
      remainingMs: 0,
      exhaustedModels: {},
      changed: false,
    };
  }

  // Primary model changed in settings -> clear stale lock immediately
  if (entry.primaryModel && entry.primaryModel !== primary) {
    return {
      primaryModel: primary,
      activeModel: primary,
      isRotated: false,
      resetAt: 0,
      remainingMs: 0,
      exhaustedModels: {},
      changed: true,
    };
  }

  const rawEx =
    entry.exhaustedModels && typeof entry.exhaustedModels === 'object' ? entry.exhaustedModels : {};
  const activeEx = {};
  let changed = false;

  for (const [modelId, meta] of Object.entries(rawEx)) {
    const expiresAt = Number(meta?.expiresAt) || 0;
    if (expiresAt > now) {
      activeEx[modelId] = meta;
    } else {
      changed = true;
    }
  }

  const primaryLock = activeEx[primary];
  if (!primaryLock) {
    const wasRotated = Boolean(entry.activeModel && entry.activeModel !== primary);
    return {
      primaryModel: primary,
      activeModel: primary,
      isRotated: false,
      resetAt: 0,
      remainingMs: 0,
      exhaustedModels: activeEx,
      changed: changed || wasRotated || Object.keys(activeEx).length !== Object.keys(rawEx).length,
    };
  }

  const resetAt = Number(primaryLock.expiresAt) || 0;
  const remainingMs = Math.max(0, resetAt - now);
  const candidateActive =
    entry.activeModel && !activeEx[entry.activeModel] ? entry.activeModel : null;

  return {
    primaryModel: primary,
    activeModel: candidateActive || primary,
    isRotated: Boolean(candidateActive && candidateActive !== primary),
    hasFallbackActive: Boolean(candidateActive && candidateActive !== primary),
    primaryLocked: true,
    resetAt,
    remainingMs,
    exhaustedModels: activeEx,
    changed,
  };
}

/**
 * Load raw rotation state map from chrome.storage.local.
 * @returns {Promise<Record<string, object>>}
 */
export async function loadRotationStateMap() {
  const storage = getStorageLocal();
  if (!storage) return {};
  try {
    const res = await storage.get([MODEL_ROTATION_STATE_KEY]);
    const raw = res?.[MODEL_ROTATION_STATE_KEY];
    return raw && typeof raw === 'object' ? { ...raw } : {};
  } catch {
    return {};
  }
}

/**
 * Mark a specific model for a key as quota-exhausted for 24h.
 */
export async function recordQuotaExhaustion(
  providerId,
  apiKey,
  configuredPrimaryModel,
  exhaustedModel,
  { reason = '', now = Date.now(), lockMs = QUOTA_ROTATION_LOCK_MS } = {}
) {
  const fp = getRotationKeyFingerprint(providerId, apiKey);
  if (!fp || !exhaustedModel) return null;
  const storage = getStorageLocal();
  if (!storage) return null;

  return enqueueRotationWrite(async () => {
    const map = await loadRotationStateMap();
    const resolved = resolveKeyRotationSnapshot(map[fp], configuredPrimaryModel, now);
    const exhaustedModels = {
      ...resolved.exhaustedModels,
      [exhaustedModel]: {
        lockedAt: now,
        expiresAt: now + lockMs,
        reason: String(reason || '').slice(0, 160),
      },
    };
    const nextEntry = {
      primaryModel: resolved.primaryModel,
      activeModel: exhaustedModels[resolved.activeModel] ? '' : resolved.activeModel,
      exhaustedModels,
      updatedAt: now,
    };
    map[fp] = nextEntry;
    await storage.set({ [MODEL_ROTATION_STATE_KEY]: map });
    return nextEntry;
  });
}

/**
 * Record which model actually succeeded on a key (persists sticky fallback model when primary
 * is locked, or clears lock if primary itself succeeded again).
 */
export async function recordRotationActiveModel(
  providerId,
  apiKey,
  configuredPrimaryModel,
  succeededModel,
  { now = Date.now() } = {}
) {
  const fp = getRotationKeyFingerprint(providerId, apiKey);
  if (!fp || !succeededModel) return null;
  const storage = getStorageLocal();
  if (!storage) return null;

  return enqueueRotationWrite(async () => {
    const map = await loadRotationStateMap();
    const existing = map[fp];
    if (!existing && succeededModel === configuredPrimaryModel) {
      return null;
    }

    const resolved = resolveKeyRotationSnapshot(existing, configuredPrimaryModel, now);
    const nextEx = { ...resolved.exhaustedModels };
    delete nextEx[succeededModel];

    if (succeededModel === resolved.primaryModel && Object.keys(nextEx).length === 0) {
      if (fp in map) {
        delete map[fp];
        await storage.set({ [MODEL_ROTATION_STATE_KEY]: map });
      }
      return null;
    }

    const nextEntry = {
      primaryModel: resolved.primaryModel,
      activeModel: succeededModel,
      exhaustedModels: nextEx,
      updatedAt: now,
    };
    map[fp] = nextEntry;
    await storage.set({ [MODEL_ROTATION_STATE_KEY]: map });
    return nextEntry;
  });
}

/**
 * Clear persisted rotation state for one API key row (used by manual "Reset Stats" button).
 */
export async function clearKeyRotationState(providerId, apiKey) {
  const fp = getRotationKeyFingerprint(providerId, apiKey);
  if (!fp) return;
  const storage = getStorageLocal();
  if (!storage) return;

  return enqueueRotationWrite(async () => {
    const map = await loadRotationStateMap();
    if (fp in map) {
      delete map[fp];
      await storage.set({ [MODEL_ROTATION_STATE_KEY]: map });
    }
  });
}

/**
 * Prune expired 24h entries across all configured keys (called opportunistically in APIManager).
 */
export async function syncRotationStatesForKeys(keys, now = Date.now()) {
  const storage = getStorageLocal();
  if (!storage) return {};

  return enqueueRotationWrite(async () => {
    const map = await loadRotationStateMap();
    let dirty = false;

    for (const k of keys || []) {
      const fp = getRotationKeyFingerprint(k.provider, k.apiKey);
      if (!fp || !map[fp]) continue;
      const snap = resolveKeyRotationSnapshot(map[fp], k.resolvedPrimaryModel || k.model, now);
      if (snap.changed) {
        dirty = true;
        if (Object.keys(snap.exhaustedModels).length === 0) {
          delete map[fp];
        } else {
          map[fp] = {
            primaryModel: snap.primaryModel,
            activeModel: snap.activeModel,
            exhaustedModels: snap.exhaustedModels,
            updatedAt: now,
          };
        }
      }
    }

    if (dirty) {
      await storage.set({ [MODEL_ROTATION_STATE_KEY]: map });
    }
    return map;
  });
}

export function _resetRotationQueueForTests() {
  writeQueue = Promise.resolve();
}
