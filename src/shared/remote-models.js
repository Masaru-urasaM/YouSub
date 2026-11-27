import './libs/browser-polyfill.js';
import {
  REMOTE_MODELS_CACHE_KEY,
  REMOTE_MODELS_ENDPOINT,
  REMOTE_MODELS_TTL_MS,
} from './constants.js';
import { YOUSUB_PROVIDERS } from './providers-registry.js';
import { Logger } from './logger.js';

let inFlightSync = null;

function getStorageLocal() {
  if (typeof browser !== 'undefined' && browser.storage?.local) return browser.storage.local;
  if (typeof chrome !== 'undefined' && chrome.storage?.local) return chrome.storage.local;
  return null;
}

/**
 * Load cached 24h remote model catalog from storage.local.
 * @returns {Promise<{ version: number, updatedAt: string, fetchedAt: number, modelsByProvider: Record<string, string[]> } | null>}
 */
export async function loadCachedRemoteModels() {
  const storage = getStorageLocal();
  if (!storage) return null;
  try {
    const res = await storage.get([REMOTE_MODELS_CACHE_KEY]);
    const entry = res?.[REMOTE_MODELS_CACHE_KEY];
    if (entry && typeof entry === 'object' && entry.modelsByProvider) {
      return entry;
    }
  } catch {
    /* ignore storage read errors */
  }
  return null;
}

/**
 * Check whether the cached remote catalog is missing or older than the 24h TTL.
 */
export function isRemoteModelsStale(entry, now = Date.now(), ttlMs = REMOTE_MODELS_TTL_MS) {
  if (!entry || typeof entry !== 'object' || !entry.modelsByProvider) return true;
  const fetchedAt = Number(entry.fetchedAt) || 0;
  if (fetchedAt <= 0) return true;
  return now - fetchedAt >= ttlMs;
}

/**
 * Fetch the latest 24h-updated model catalog from the public Cloudflare Worker endpoint
 * (`https://crosstrans.trial-api.workers.dev/v1/config`, `credentials: 'omit'`) when stale,
 * normalize it, and persist it into `chrome.storage.local`.
 */
export async function syncRemoteModelsCatalog({
  force = false,
  now = Date.now(),
  ttlMs = REMOTE_MODELS_TTL_MS,
  timeoutMs = 8000,
  endpoint = REMOTE_MODELS_ENDPOINT,
  fetchImpl = globalThis.fetch,
} = {}) {
  const cached = await loadCachedRemoteModels();
  if (!force && !isRemoteModelsStale(cached, now, ttlMs)) {
    return cached;
  }

  if (typeof fetchImpl !== 'function') {
    return cached;
  }

  if (inFlightSync) {
    return inFlightSync;
  }

  inFlightSync = (async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(endpoint, {
        method: 'GET',
        credentials: 'omit',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      clearTimeout(timer);

      if (!response || !response.ok) {
        Logger.debug(
          'RemoteModels',
          `Skipped remote model sync (HTTP ${response ? response.status : 'no-response'})`
        );
        return cached;
      }

      const raw = await response.json();
      const normalized = YOUSUB_PROVIDERS.normalizeRemoteModelsConfig(raw);
      if (!normalized) {
        Logger.warn('RemoteModels', 'Remote model payload failed schema validation');
        return cached;
      }

      const nextEntry = {
        version: normalized.version,
        updatedAt: normalized.updatedAt,
        fetchedAt: Date.now(),
        modelsByProvider: normalized.modelsByProvider,
      };

      const storage = getStorageLocal();
      if (storage) {
        await storage.set({ [REMOTE_MODELS_CACHE_KEY]: nextEntry });
      }
      Logger.info('RemoteModels', 'Synced 24h remote model catalog', {
        updatedAt: nextEntry.updatedAt,
        providerCount: Object.keys(nextEntry.modelsByProvider).length,
      });
      return nextEntry;
    } catch (err) {
      clearTimeout(timer);
      Logger.debug('RemoteModels', `Remote model sync unavailable: ${err?.message || 'error'}`);
      return cached;
    } finally {
      inFlightSync = null;
    }
  })();

  return inFlightSync;
}

export function _resetRemoteModelsSyncForTests() {
  inFlightSync = null;
}
