import '../shared/libs/browser-polyfill.js';

export const Constants = {
  APP_NAME: 'YouSub',
  VERSION: '0.3.0',
  IS_PRODUCTION: false, // Auto-switched to true during packaging
  BUILD_DATE: null, // Injected during packaging
  BUILD_HASH: null, // Injected during packaging (git short hash)
  DEFAULT_TARGET_LANG: 'vi',
  DEFAULT_SOURCE_LANG: 'auto',
};

export const RESUME_STORAGE_KEY = 'yousub_playback_resume_v1';
export const RESUME_VIDEO_KEY_PREFIX = 'yousub_resume_v_';
export const RESUME_INDEX_KEY = 'yousub_resume_index';
export const RESUME_SYNC_KEY = 'yousub_resume_sync_v1';
export const RESUME_SETTINGS_KEY = 'yousub_resume_settings';
export const RESUME_CHANNEL_SPEEDS_KEY = 'yousub_channel_speeds_v1';
export const TRANSLATION_ACTIVATION_KEY = 'yousub_activation_mode';
export const SKIP_MUSIC_VIDEOS_KEY = 'yousub_skip_music_videos';
export const TRANSLATION_STYLE_KEY = 'yousub_translation_style';
export const CUSTOM_PROMPT_KEY = 'yousub_custom_prompt';
export const CUSTOM_GLOSSARY_KEY = 'yousub_custom_glossary';
export const SOURCE_ANCHOR_LOCK_KEY = 'yousub_source_anchor_lock';
export const TRANSLATION_SOURCE_MODE_KEY = 'yousub_source_mode';
export const HIDE_SHORTS_KEY = 'yousub_hide_shorts';
export const SHORTS_QUALITY_KEY = 'yousub_shorts_quality';
export const SHORTS_QUALITY_OPTIONS = Object.freeze([
  { id: 'auto', label: 'Auto' },
  { id: 'hd2160', label: '2160p (4K)' },
  { id: 'hd1440', label: '1440p' },
  { id: 'hd1080', label: '1080p' },
  { id: 'hd720', label: '720p' },
  { id: 'large', label: '480p' },
  { id: 'medium', label: '360p' },
  { id: 'small', label: '240p' },
]);
export const USAGE_STATS_KEY = 'yousub_usage_stats_v1';
export const ONBOARDING_DISMISSED_KEY = 'yousub_onboarding_dismissed';
export const FEATURE_TOGGLES_KEY = 'yousub_feature_toggles';
export const PANEL_ORDER_POPUP_KEY = 'yousub_panel_order_popup';
export const PANEL_ORDER_DRAWER_KEY = 'yousub_panel_order_drawer';
export const PANEL_COLLAPSED_KEY = 'yousub_panel_collapsed';
export const MODEL_ROTATION_STATE_KEY = 'yousub_model_rotation_state';
export const REMOTE_MODELS_CACHE_KEY = 'yousub_remote_models_cache';
export const REMOTE_MODELS_TTL_MS = 24 * 60 * 60 * 1000;
export const REMOTE_MODELS_ENDPOINT = 'https://crosstrans.trial-api.workers.dev/v1/config';
export const MAX_BACKUP_KEYS = 10;
export const MAX_API_KEYS = 1 + MAX_BACKUP_KEYS;
export const QUOTA_ROTATION_LOCK_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_RESUME_SETTINGS = Object.freeze({
  enabled: true,
  rewindSec: 3,
  minDurationSec: 60,
  syncEnabled: true,
  preventCompletionReset: true,
  rememberPlaybackSpeed: true,
  // Separate local quotas: plain watch history vs. videos that have bookmarks.
  historyLimit: 500,
  bookmarkedLimit: 1000,
});
export const RESUME_HISTORY_LIMIT_OPTIONS = Object.freeze([100, 250, 500, 1000]);
export const RESUME_BOOKMARKED_LIMIT_OPTIONS = Object.freeze([250, 500, 1000, 2000]);

// Message types for chrome.runtime.sendMessage between content ↔ background
export const MSG = {
  TRANSLATE_REQUEST: 'YOUSUB_TRANSLATE_REQUEST',
  TRANSLATE_RESPONSE: 'YOUSUB_TRANSLATE_RESPONSE',
  TEST_API_KEY: 'YOUSUB_TEST_API_KEY',
  TEST_RESULT: 'YOUSUB_TEST_RESULT',
  API_KEYS_UPDATED: 'YOUSUB_API_KEYS_UPDATED',
};

export function devLog(...args) {
  if (!Constants.IS_PRODUCTION) console.log(...args);
}

export function devWarn(...args) {
  if (!Constants.IS_PRODUCTION) console.warn(...args);
}

// Compatibility for legacy global access
if (typeof window !== 'undefined') {
  window.YouSub = window.YouSub || {};
  window.YouSub.Constants = Constants;
  window.YouSub.MSG = MSG;
  window.YouSub.devLog = devLog;
  window.YouSub.devWarn = devWarn;
}
