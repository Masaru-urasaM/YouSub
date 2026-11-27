import './libs/browser-polyfill.js';
import { FEATURE_TOGGLES_KEY } from './constants.js';

/**
 * Default UI visibility flags for Popup, Mobile Drawer, and Player controls.
 * All features default to `true` for 100% backward compatibility and can be
 * toggled individually inside Options -> Features.
 */
export const DEFAULT_FEATURE_TOGGLES = Object.freeze({
  popupSourceSelector: true,
  popupStyleSelector: true,
  popupClearCacheBtn: true,
  popupDebugBtn: true,
  popupPipelineVisualizer: true,
  popupExecutionStats: true,
  shortsControls: true,
  resumeQuickJumps: true,
  resumeBookmarks: true,
  resumeCheckpoints: true,
  resumeAbLoop: true,
  resumeSleepTimer: true,
  resumeRecentHistory: true,
});

export const ESSENTIAL_FEATURE_PRESET = Object.freeze({
  popupSourceSelector: true,
  popupStyleSelector: false,
  popupClearCacheBtn: true,
  popupDebugBtn: false,
  popupPipelineVisualizer: false,
  popupExecutionStats: false,
  shortsControls: true,
  resumeQuickJumps: true,
  resumeBookmarks: true,
  resumeCheckpoints: false,
  resumeAbLoop: false,
  resumeSleepTimer: true,
  resumeRecentHistory: true,
});

/**
 * Normalize raw feature toggles object against DEFAULT_FEATURE_TOGGLES.
 * @param {object} [raw]
 * @returns {object}
 */
export function normalizeFeatureToggles(raw) {
  const out = { ...DEFAULT_FEATURE_TOGGLES };
  if (!raw || typeof raw !== 'object') return out;
  for (const key of Object.keys(DEFAULT_FEATURE_TOGGLES)) {
    if (typeof raw[key] === 'boolean') {
      out[key] = raw[key];
    }
  }
  return out;
}

function getStorageArea() {
  if (typeof browser !== 'undefined' && browser.storage?.local) return browser.storage.local;
  if (typeof chrome !== 'undefined' && chrome.storage?.local) return chrome.storage.local;
  return null;
}

/**
 * Read persisted feature toggles merged with defaults.
 * @returns {Promise<object>}
 */
export async function loadFeatureToggles() {
  const storage = getStorageArea();
  if (!storage) return { ...DEFAULT_FEATURE_TOGGLES };
  try {
    const res = await storage.get([FEATURE_TOGGLES_KEY]);
    return normalizeFeatureToggles(res?.[FEATURE_TOGGLES_KEY]);
  } catch {
    return { ...DEFAULT_FEATURE_TOGGLES };
  }
}

/**
 * Persist updated feature toggles cleanly into storage.local.
 * @param {object} patch
 * @returns {Promise<object>}
 */
export async function saveFeatureToggles(patch = {}) {
  const current = await loadFeatureToggles();
  const next = normalizeFeatureToggles({ ...current, ...patch });
  const storage = getStorageArea();
  if (storage) {
    await storage.set({ [FEATURE_TOGGLES_KEY]: next });
  }
  return next;
}
