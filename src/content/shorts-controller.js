import '../shared/libs/browser-polyfill.js';
import {
  HIDE_SHORTS_KEY,
  SHORTS_QUALITY_KEY,
  SHORTS_QUALITY_OPTIONS,
  devLog,
} from '../shared/constants.js';

const VALID_QUALITY_IDS = new Set(SHORTS_QUALITY_OPTIONS.map((opt) => opt.id));
const QUALITY_BRIDGE_TIMEOUT_MS = 1500;
const QUALITY_RETRY_DELAY_MS = 450;

let initialized = false;
let hideShorts = false;
let preferredQuality = 'auto';
let lastQualityResult = null;
let requestCounter = 0;
let storageListener = null;
let navListener = null;
let retryTimer = null;

export function isShortsPath(pathname) {
  const path =
    typeof pathname === 'string'
      ? pathname
      : typeof window !== 'undefined'
        ? window.location.pathname
        : '';
  return String(path || '').startsWith('/shorts/');
}

export function getShortsVideoId(pathname) {
  const path =
    typeof pathname === 'string'
      ? pathname
      : typeof window !== 'undefined'
        ? window.location.pathname
        : '';
  if (!isShortsPath(path)) return null;
  const parts = String(path).split('/');
  return parts[2] ? parts[2].split(/[?#]/)[0] || null : null;
}

export function normalizeShortsQuality(quality) {
  const q = String(quality || 'auto').trim();
  return VALID_QUALITY_IDS.has(q) ? q : 'auto';
}

export function getWatchFallbackUrl(videoId, currentTimeSec = 0, origin) {
  const id = String(videoId || '').trim();
  if (!id) return '';
  const baseOrigin =
    origin ||
    (typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'https://www.youtube.com');
  const sec = Math.max(0, Math.floor(Number(currentTimeSec) || 0));
  const suffix = sec > 0 ? `&t=${sec}s` : '';
  return `${baseOrigin}/watch?v=${encodeURIComponent(id)}${suffix}`;
}

function getStorageApi() {
  if (typeof browser !== 'undefined' && browser.storage?.local) return browser.storage;
  if (typeof chrome !== 'undefined' && chrome.storage?.local) return chrome.storage;
  return null;
}

function syncDomClasses() {
  if (typeof document === 'undefined' || !document.documentElement) return;
  document.documentElement.classList.toggle('yousub-hide-shorts', Boolean(hideShorts));
  document.documentElement.dataset.yousubShortsDirect = isShortsPath() ? 'true' : 'false';
}

function requestMainWorldQuality(quality, timeoutMs = QUALITY_BRIDGE_TIMEOUT_MS) {
  return new Promise((resolve) => {
    const fallback = {
      requestedQuality: quality,
      appliedQuality: quality,
      currentQuality: '',
      availableLevels: [],
      supported: false,
    };

    if (typeof window === 'undefined') {
      resolve(fallback);
      return;
    }

    const requestId = `yousub_shorts_q_${++requestCounter}`;
    let settled = false;
    let timer = null;

    const cleanup = () => {
      window.removeEventListener('message', onMsg);
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    };

    const finish = (res) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(res || fallback);
    };

    function onMsg(event) {
      if (event.source !== window || !event.data) return;
      if (event.data.type !== 'YOUSUB_SHORTS_QUALITY_RESULT') return;
      if (event.data.requestId !== requestId) return;
      finish({
        requestedQuality: event.data.requestedQuality || quality,
        appliedQuality: event.data.appliedQuality || quality,
        currentQuality: event.data.currentQuality || '',
        availableLevels: Array.isArray(event.data.availableLevels)
          ? event.data.availableLevels
          : [],
        supported: Boolean(event.data.supported),
      });
    }

    window.addEventListener('message', onMsg);
    timer = setTimeout(() => finish(fallback), timeoutMs);

    try {
      window.postMessage(
        {
          type: 'YOUSUB_SHORTS_APPLY_QUALITY',
          quality,
          requestId,
        },
        '*'
      );
    } catch {
      finish(fallback);
    }
  });
}

function clearPendingRetry() {
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
}

export const ShortsController = {
  async init() {
    syncDomClasses();
    if (initialized) return;
    initialized = true;

    const storage = getStorageApi();
    if (storage?.local?.get) {
      try {
        const res = await storage.local.get([HIDE_SHORTS_KEY, SHORTS_QUALITY_KEY]);
        hideShorts = Boolean(res?.[HIDE_SHORTS_KEY]);
        preferredQuality = normalizeShortsQuality(res?.[SHORTS_QUALITY_KEY]);
        syncDomClasses();
      } catch {
        /* keep safe defaults */
      }
    }

    navListener = () => {
      syncDomClasses();
      if (isShortsPath() && preferredQuality !== 'auto') {
        this.applyQuality(preferredQuality, { persist: false }).catch(() => {});
      }
    };

    if (typeof document !== 'undefined') {
      document.addEventListener('yt-navigate-finish', navListener);
      document.addEventListener('yt-page-data-updated', navListener);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('popstate', navListener);
      window.addEventListener('state-navigateend', navListener);
    }

    storageListener = (changes, area) => {
      if (area !== 'local' || !changes) return;
      if (HIDE_SHORTS_KEY in changes) {
        hideShorts = Boolean(changes[HIDE_SHORTS_KEY].newValue);
        syncDomClasses();
        devLog('[YouSub] ShortsController: Hide Shorts updated ->', hideShorts);
      }
      if (SHORTS_QUALITY_KEY in changes) {
        preferredQuality = normalizeShortsQuality(changes[SHORTS_QUALITY_KEY].newValue);
        if (isShortsPath()) {
          this.applyQuality(preferredQuality, { persist: false }).catch(() => {});
        }
      }
    };

    if (storage?.onChanged?.addListener) {
      storage.onChanged.addListener(storageListener);
    }

    if (isShortsPath() && preferredQuality !== 'auto') {
      this.applyQuality(preferredQuality, { persist: false }).catch(() => {});
    }
  },

  async onEnter(videoId) {
    syncDomClasses();
    clearPendingRetry();
    if (!videoId || !isShortsPath()) return null;

    if (preferredQuality !== 'auto') {
      const res = await this.applyQuality(preferredQuality, { persist: false });
      if (!res.supported) {
        retryTimer = setTimeout(() => {
          retryTimer = null;
          if (isShortsPath() && preferredQuality !== 'auto') {
            this.applyQuality(preferredQuality, { persist: false }).catch(() => {});
          }
        }, QUALITY_RETRY_DELAY_MS);
      }
      return res;
    }
    return null;
  },

  async setHideShorts(enabled) {
    hideShorts = Boolean(enabled);
    syncDomClasses();
    const storage = getStorageApi();
    if (storage?.local?.set) {
      try {
        await storage.local.set({ [HIDE_SHORTS_KEY]: hideShorts });
      } catch {
        /* ignore */
      }
    }
    return hideShorts;
  },

  async applyQuality(quality, { persist = false, timeoutMs = QUALITY_BRIDGE_TIMEOUT_MS } = {}) {
    const safeQuality = normalizeShortsQuality(quality);
    preferredQuality = safeQuality;

    if (persist) {
      const storage = getStorageApi();
      if (storage?.local?.set) {
        try {
          await storage.local.set({ [SHORTS_QUALITY_KEY]: safeQuality });
        } catch {
          /* ignore */
        }
      }
    }

    if (!isShortsPath()) {
      return {
        requestedQuality: safeQuality,
        appliedQuality: safeQuality,
        currentQuality: '',
        availableLevels: [],
        supported: false,
      };
    }

    const res = await requestMainWorldQuality(safeQuality, timeoutMs);
    lastQualityResult = res;
    return res;
  },

  getWatchFallbackUrl,

  getState() {
    const onShorts = isShortsPath();
    const videoId = onShorts ? getShortsVideoId() : null;
    let currentTimeSec = 0;
    if (onShorts && typeof document !== 'undefined') {
      const vid =
        document.querySelector('#shorts-player video') ||
        document.querySelector('ytd-reel-video-renderer[is-active] video') ||
        document.querySelector('video');
      if (vid && Number.isFinite(Number(vid.currentTime))) {
        currentTimeSec = Math.floor(Number(vid.currentTime));
      }
    }
    return {
      isShorts: onShorts,
      videoId,
      hideShorts,
      preferredQuality,
      lastQualityResult,
      watchFallbackUrl: videoId ? getWatchFallbackUrl(videoId, currentTimeSec) : '',
    };
  },

  destroy() {
    clearPendingRetry();
    const storage = getStorageApi();
    if (storageListener && storage?.onChanged?.removeListener) {
      try {
        storage.onChanged.removeListener(storageListener);
      } catch {
        /* ignore */
      }
    }
    storageListener = null;

    if (navListener) {
      if (typeof document !== 'undefined') {
        document.removeEventListener('yt-navigate-finish', navListener);
        document.removeEventListener('yt-page-data-updated', navListener);
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('popstate', navListener);
        window.removeEventListener('state-navigateend', navListener);
      }
      navListener = null;
    }

    initialized = false;
    hideShorts = false;
    preferredQuality = 'auto';
    lastQualityResult = null;

    if (typeof document !== 'undefined' && document.documentElement) {
      document.documentElement.classList.remove('yousub-hide-shorts');
      delete document.documentElement.dataset.yousubShortsDirect;
    }
  },
};

if (typeof window !== 'undefined') {
  window.YouSub = window.YouSub || {};
  window.YouSub.ShortsController = ShortsController;
}
