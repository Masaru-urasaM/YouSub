import '../shared/libs/browser-polyfill.js';
import {
  DEFAULT_RESUME_SETTINGS,
  RESUME_SETTINGS_KEY,
  HIDE_SHORTS_KEY,
  SHORTS_QUALITY_KEY,
  SHORTS_QUALITY_OPTIONS,
} from '../shared/constants.js';
import { PlaybackResumeStore } from '../shared/playback-resume-store.js';
import { Logger } from '../shared/logger.js';
import { getConfirmModalEls, resolveOptionsMsg, showConfirmModal } from './options-modal.js';

function applySelectValue(selectEl, numValue, defaultVal) {
  if (!selectEl) return;
  const target = String(Number.isFinite(Number(numValue)) ? Number(numValue) : defaultVal);
  const hasOption = Array.from(selectEl.options || []).some((opt) => opt.value === target);
  selectEl.value = hasOption ? target : String(defaultVal);
}

/**
 * Initialize the Playback Resume, Sync & YouTube Shorts tab inside options.html.
 * @param {() => void} saveIndicatorCallback
 * @param {(key: string, fallback?: string) => string} [i18nFn]
 */
export async function initResumeTab(saveIndicatorCallback, i18nFn) {
  const enabledInput = document.getElementById('resume-enabled');
  const syncInput = document.getElementById('resume-sync-enabled');
  const preventResetInput = document.getElementById('resume-prevent-reset');
  const rememberSpeedInput = document.getElementById('resume-remember-speed');
  const rewindSelect = document.getElementById('resume-rewind-sec');
  const minDurationSelect = document.getElementById('resume-min-duration');
  const historyLimitSelect = document.getElementById('resume-history-limit');
  const bookmarkedLimitSelect = document.getElementById('resume-bookmarked-limit');
  const hideShortsInput = document.getElementById('options-hide-shorts');
  const shortsQualitySelect = document.getElementById('options-shorts-quality');

  if (!enabledInput && !syncInput && !preventResetInput && !rewindSelect && !minDurationSelect) {
    return null;
  }

  if (shortsQualitySelect && shortsQualitySelect.options.length === 0) {
    SHORTS_QUALITY_OPTIONS.forEach((optCfg) => {
      const opt = document.createElement('option');
      opt.value = optCfg.id;
      opt.textContent = optCfg.label;
      shortsQualitySelect.appendChild(opt);
    });
  }

  const modalEls = getConfirmModalEls();

  async function loadShortsIntoForm() {
    if (!hideShortsInput && !shortsQualitySelect) return;
    try {
      const res = await browser.storage.local.get([HIDE_SHORTS_KEY, SHORTS_QUALITY_KEY]);
      if (hideShortsInput) hideShortsInput.checked = Boolean(res?.[HIDE_SHORTS_KEY]);
      if (shortsQualitySelect) {
        const val = res?.[SHORTS_QUALITY_KEY] || 'auto';
        const valid = SHORTS_QUALITY_OPTIONS.some((o) => o.id === val);
        shortsQualitySelect.value = valid ? val : 'auto';
      }
    } catch {
      /* ignore */
    }
  }

  async function loadSettingsIntoForm() {
    const settings = await PlaybackResumeStore.getSettings();
    if (enabledInput) enabledInput.checked = settings.enabled !== false;
    if (syncInput) syncInput.checked = settings.syncEnabled !== false;
    if (preventResetInput) preventResetInput.checked = settings.preventCompletionReset !== false;
    if (rememberSpeedInput) rememberSpeedInput.checked = settings.rememberPlaybackSpeed !== false;
    applySelectValue(rewindSelect, settings.rewindSec, DEFAULT_RESUME_SETTINGS.rewindSec);
    applySelectValue(
      minDurationSelect,
      settings.minDurationSec,
      DEFAULT_RESUME_SETTINGS.minDurationSec
    );
    applySelectValue(
      historyLimitSelect,
      settings.historyLimit,
      DEFAULT_RESUME_SETTINGS.historyLimit
    );
    applySelectValue(
      bookmarkedLimitSelect,
      settings.bookmarkedLimit,
      DEFAULT_RESUME_SETTINGS.bookmarkedLimit
    );
    await loadShortsIntoForm();
    return settings;
  }

  async function savePatch(patch) {
    try {
      await PlaybackResumeStore.saveSettings(patch);
      if (typeof saveIndicatorCallback === 'function') {
        saveIndicatorCallback();
      }
    } catch (err) {
      Logger.warn('OptionsResume', 'Failed to save resume settings', { error: err?.message });
    }
  }

  await loadSettingsIntoForm();

  if (enabledInput) {
    enabledInput.addEventListener('change', () => {
      savePatch({ enabled: Boolean(enabledInput.checked) });
    });
  }

  if (syncInput) {
    syncInput.addEventListener('change', () => {
      savePatch({ syncEnabled: Boolean(syncInput.checked) });
    });
  }

  if (preventResetInput) {
    preventResetInput.addEventListener('change', () => {
      savePatch({ preventCompletionReset: Boolean(preventResetInput.checked) });
    });
  }

  if (rememberSpeedInput) {
    rememberSpeedInput.addEventListener('change', () => {
      savePatch({ rememberPlaybackSpeed: Boolean(rememberSpeedInput.checked) });
    });
  }

  if (rewindSelect) {
    rewindSelect.addEventListener('change', () => {
      const val = Number(rewindSelect.value);
      savePatch({
        rewindSec: Number.isFinite(val) && val >= 0 ? val : DEFAULT_RESUME_SETTINGS.rewindSec,
      });
    });
  }

  if (minDurationSelect) {
    minDurationSelect.addEventListener('change', () => {
      const val = Number(minDurationSelect.value);
      savePatch({
        minDurationSec:
          Number.isFinite(val) && val >= 0 ? val : DEFAULT_RESUME_SETTINGS.minDurationSec,
      });
    });
  }

  if (historyLimitSelect) {
    historyLimitSelect.addEventListener('change', () => {
      savePatch({ historyLimit: Number(historyLimitSelect.value) });
    });
  }

  if (bookmarkedLimitSelect) {
    bookmarkedLimitSelect.addEventListener('change', () => {
      savePatch({ bookmarkedLimit: Number(bookmarkedLimitSelect.value) });
    });
  }

  if (hideShortsInput) {
    hideShortsInput.addEventListener('change', async () => {
      await browser.storage.local.set({ [HIDE_SHORTS_KEY]: Boolean(hideShortsInput.checked) });
      if (typeof saveIndicatorCallback === 'function') saveIndicatorCallback();
    });
  }

  if (shortsQualitySelect) {
    shortsQualitySelect.addEventListener('change', async () => {
      await browser.storage.local.set({
        [SHORTS_QUALITY_KEY]: shortsQualitySelect.value || 'auto',
      });
      if (typeof saveIndicatorCallback === 'function') saveIndicatorCallback();
    });
  }

  const clearActions = [
    {
      btn: document.getElementById('clear-resume-history-btn'),
      titleKey: 'optionsResumeClearHistoryConfirmTitle',
      titleFb: 'Clear Watch History',
      msgKey: 'optionsResumeClearHistoryConfirmMsg',
      msgFb:
        'Delete saved playback positions and checkpoints for non-bookmarked videos? Your bookmarks will be kept.',
      run: () => PlaybackResumeStore.clearHistoryRecords(),
      logMsg: 'Cleared watch history (bookmarks kept)',
    },
    {
      btn: document.getElementById('clear-resume-bookmarks-btn'),
      titleKey: 'optionsResumeClearBookmarksConfirmTitle',
      titleFb: 'Clear All Bookmarks',
      msgKey: 'optionsResumeClearBookmarksConfirmMsg',
      msgFb: 'Delete all saved video bookmarks? Your watch history positions will be kept.',
      run: () => PlaybackResumeStore.clearAllBookmarks(),
      logMsg: 'Cleared all bookmarks',
    },
    {
      btn: document.getElementById('clear-resume-all-btn'),
      titleKey: 'optionsResumeClearConfirmTitle',
      titleFb: 'Clear All Playback & Bookmarks',
      msgKey: 'optionsResumeClearConfirmMsg',
      msgFb:
        'Delete all saved playback timestamps, checkpoints, and bookmarks across local and synced storage?',
      run: () => PlaybackResumeStore.clearAllRecords(),
      logMsg: 'Cleared all playback resume history and bookmarks',
    },
  ];

  for (const action of clearActions) {
    if (!action.btn) continue;
    action.btn.addEventListener('click', () => {
      const title = resolveOptionsMsg(i18nFn, action.titleKey, action.titleFb);
      const message = resolveOptionsMsg(i18nFn, action.msgKey, action.msgFb);
      showConfirmModal(modalEls, title, message, async () => {
        await action.run();
        Logger.info('OptionsResume', action.logMsg);
        if (typeof saveIndicatorCallback === 'function') {
          saveIndicatorCallback();
        }
      });
    });
  }

  const onStorageChanged = (changes, area) => {
    if (area !== 'local' || !changes) return;
    if (RESUME_SETTINGS_KEY in changes) {
      loadSettingsIntoForm().catch(() => {});
    } else if (HIDE_SHORTS_KEY in changes || SHORTS_QUALITY_KEY in changes) {
      loadShortsIntoForm().catch(() => {});
    }
  };

  if (browser.storage?.onChanged?.addListener) {
    browser.storage.onChanged.addListener(onStorageChanged);
  }

  return {
    reload: loadSettingsIntoForm,
    destroy() {
      if (browser.storage?.onChanged?.removeListener) {
        try {
          browser.storage.onChanged.removeListener(onStorageChanged);
        } catch {
          // Ignore
        }
      }
    },
  };
}
