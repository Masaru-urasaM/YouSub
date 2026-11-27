import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { TextEncoder } from 'util';
import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';

if (!globalThis.TextEncoder) {
  globalThis.TextEncoder = TextEncoder;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OPTIONS_HTML = fs.readFileSync(
  path.resolve(__dirname, '../../src/options/options.html'),
  'utf8'
);

const mockLogger = {
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
  trace: jest.fn(),
};

jest.unstable_mockModule('../../src/shared/logger.js', () => ({
  Logger: mockLogger,
}));

const {
  RESUME_VIDEO_KEY_PREFIX,
  RESUME_INDEX_KEY,
  RESUME_SYNC_KEY,
  RESUME_SETTINGS_KEY,
  DEFAULT_RESUME_SETTINGS,
} = await import('../../src/shared/constants.js');
const { PlaybackResumeStore } = await import('../../src/shared/playback-resume-store.js');
const { initResumeTab } = await import('../../src/options/tab-resume.js');

function mountOptionsDom() {
  const parsed = new DOMParser().parseFromString(OPTIONS_HTML, 'text/html');
  document.body.innerHTML = parsed.body.innerHTML;
}

async function flushMicrotasks() {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
}

describe('tab-resume.js & Options Playback Tab (Phase 85)', () => {
  let controller = null;
  let saveIndicator;

  beforeEach(() => {
    chrome.storage.local.store = {};
    chrome.storage.sync.store = {};
    chrome.storage.onChanged._listeners = [];
    PlaybackResumeStore._resetInternalForTests();
    jest.clearAllMocks();
    saveIndicator = jest.fn();
    mountOptionsDom();
  });

  afterEach(() => {
    if (controller && typeof controller.destroy === 'function') {
      controller.destroy();
      controller = null;
    }
    PlaybackResumeStore._resetInternalForTests();
  });

  test('renders 7 options tabs with Keys after Translation and Playback/Bookmarked before About', () => {
    const tabButtons = Array.from(document.querySelectorAll('.tab-btn'));
    expect(tabButtons.map((btn) => btn.getAttribute('data-target'))).toEqual([
      'tab-translation',
      'tab-keys',
      'tab-features',
      'tab-appearance',
      'tab-resume',
      'tab-bookmarks',
      'tab-about',
    ]);
    const resumeTab = document.getElementById('tab-resume-tab');
    const resumePanel = document.getElementById('tab-resume');
    expect(resumeTab.getAttribute('aria-controls')).toBe('tab-resume');
    expect(resumePanel.getAttribute('aria-labelledby')).toBe('tab-resume-tab');
  });

  test('persists YouTube Shorts Hide & Quality controls in Playback & Shorts tab (Phase 98)', async () => {
    controller = await initResumeTab(saveIndicator);
    const hideEl = document.getElementById('options-hide-shorts');
    const qualEl = document.getElementById('options-shorts-quality');
    expect(hideEl.checked).toBe(false);
    expect(qualEl.value).toBe('auto');

    hideEl.checked = true;
    hideEl.dispatchEvent(new Event('change'));
    qualEl.value = 'hd1080';
    qualEl.dispatchEvent(new Event('change'));
    await flushMicrotasks();

    expect(chrome.storage.local.store.yousub_hide_shorts).toBe(true);
    expect(chrome.storage.local.store.yousub_shorts_quality).toBe('hd1080');
  });

  test('loads defaults and custom saved resume settings into UI', async () => {
    controller = await initResumeTab(saveIndicator);
    expect(document.getElementById('resume-enabled').checked).toBe(DEFAULT_RESUME_SETTINGS.enabled);
    expect(document.getElementById('resume-sync-enabled').checked).toBe(
      DEFAULT_RESUME_SETTINGS.syncEnabled
    );
    expect(document.getElementById('resume-prevent-reset').checked).toBe(
      DEFAULT_RESUME_SETTINGS.preventCompletionReset
    );
    expect(document.getElementById('resume-rewind-sec').value).toBe(
      String(DEFAULT_RESUME_SETTINGS.rewindSec)
    );
    expect(document.getElementById('resume-min-duration').value).toBe(
      String(DEFAULT_RESUME_SETTINGS.minDurationSec)
    );
    controller.destroy();

    await PlaybackResumeStore.saveSettings({
      enabled: false,
      syncEnabled: false,
      preventCompletionReset: false,
      rewindSec: 5,
      minDurationSec: 300,
    });

    controller = await initResumeTab(saveIndicator);
    expect(document.getElementById('resume-enabled').checked).toBe(false);
    expect(document.getElementById('resume-sync-enabled').checked).toBe(false);
    expect(document.getElementById('resume-prevent-reset').checked).toBe(false);
    expect(document.getElementById('resume-rewind-sec').value).toBe('5');
    expect(document.getElementById('resume-min-duration').value).toBe('300');
  });

  test('persists every toggle and select change and invokes saveIndicator', async () => {
    controller = await initResumeTab(saveIndicator);

    const enabledEl = document.getElementById('resume-enabled');
    enabledEl.checked = false;
    enabledEl.dispatchEvent(new Event('change'));
    await flushMicrotasks();

    const syncEl = document.getElementById('resume-sync-enabled');
    syncEl.checked = false;
    syncEl.dispatchEvent(new Event('change'));
    await flushMicrotasks();

    const preventEl = document.getElementById('resume-prevent-reset');
    preventEl.checked = false;
    preventEl.dispatchEvent(new Event('change'));
    await flushMicrotasks();

    const speedEl = document.getElementById('resume-remember-speed');
    speedEl.checked = false;
    speedEl.dispatchEvent(new Event('change'));
    await flushMicrotasks();

    const rewindEl = document.getElementById('resume-rewind-sec');
    rewindEl.value = '10';
    rewindEl.dispatchEvent(new Event('change'));
    await flushMicrotasks();

    const minDurEl = document.getElementById('resume-min-duration');
    minDurEl.value = '600';
    minDurEl.dispatchEvent(new Event('change'));
    await flushMicrotasks();

    const histEl = document.getElementById('resume-history-limit');
    histEl.value = '250';
    histEl.dispatchEvent(new Event('change'));
    await flushMicrotasks();

    const bmLimitEl = document.getElementById('resume-bookmarked-limit');
    bmLimitEl.value = '2000';
    bmLimitEl.dispatchEvent(new Event('change'));
    await flushMicrotasks();

    expect(saveIndicator).toHaveBeenCalledTimes(8);
    const saved = await PlaybackResumeStore.getSettings();
    expect(saved).toEqual({
      enabled: false,
      syncEnabled: false,
      preventCompletionReset: false,
      rememberPlaybackSpeed: false,
      rewindSec: 10,
      minDurationSec: 600,
      historyLimit: 250,
      bookmarkedLimit: 2000,
    });
  });

  test('separate clear buttons delete only watch history, only bookmarks, or all data after modal confirmation', async () => {
    await PlaybackResumeStore.updateProgress('v_hist', {
      title: 'History Only',
      currentTimeSec: 400,
      durationSec: 3600,
      forceSyncFlush: true,
    });
    await PlaybackResumeStore.updateProgress('v_bm', {
      title: 'Has Bookmark',
      currentTimeSec: 1200,
      durationSec: 3600,
      forceSyncFlush: true,
    });
    await PlaybackResumeStore.addBookmark('v_bm', { timeSec: 1200, label: 'Chapter 2' });

    controller = await initResumeTab(saveIndicator);

    const clearHistoryBtn = document.getElementById('clear-resume-history-btn');
    const clearBookmarksBtn = document.getElementById('clear-resume-bookmarks-btn');
    const clearAllBtn = document.getElementById('clear-resume-all-btn');
    const modal = document.getElementById('confirm-modal');
    const modalTitle = document.getElementById('modal-title');
    const modalMsg = document.getElementById('modal-message');

    // 1. Clear Watch History: cancel preserves, confirm removes v_hist but keeps v_bm + bookmark
    clearHistoryBtn.click();
    expect(modal.classList.contains('hidden')).toBe(false);
    expect(modalTitle.textContent).toBe('Clear Watch History');
    expect(modalMsg.textContent).toContain('bookmarks will be kept');
    document.getElementById('modal-cancel-btn').click();
    expect(modal.classList.contains('hidden')).toBe(true);
    expect(chrome.storage.local.store[`${RESUME_VIDEO_KEY_PREFIX}v_hist`]).toBeDefined();

    clearHistoryBtn.click();
    document.getElementById('modal-confirm-btn').click();
    await flushMicrotasks();
    expect(chrome.storage.local.store[`${RESUME_VIDEO_KEY_PREFIX}v_hist`]).toBeUndefined();
    expect(chrome.storage.local.store[`${RESUME_VIDEO_KEY_PREFIX}v_bm`].bookmarks).toHaveLength(1);
    expect(saveIndicator).toHaveBeenCalledTimes(1);

    // 2. Clear All Bookmarks: cancel preserves, confirm wipes bookmarks but keeps watch position
    clearBookmarksBtn.click();
    expect(modalTitle.textContent).toBe('Clear All Bookmarks');
    expect(modalMsg.textContent).toContain('watch history positions will be kept');
    document.getElementById('modal-cancel-btn').click();
    expect(chrome.storage.local.store[`${RESUME_VIDEO_KEY_PREFIX}v_bm`].bookmarks).toHaveLength(1);

    clearBookmarksBtn.click();
    document.getElementById('modal-confirm-btn').click();
    await flushMicrotasks();
    expect(chrome.storage.local.store[`${RESUME_VIDEO_KEY_PREFIX}v_bm`].bookmarks).toEqual([]);
    expect(chrome.storage.local.store[`${RESUME_VIDEO_KEY_PREFIX}v_bm`].lastTimeSec).toBe(1200);
    expect(saveIndicator).toHaveBeenCalledTimes(2);

    // 3. Clear All Data: wipes local and synced storage completely
    clearAllBtn.click();
    expect(modalTitle.textContent).toBe('Clear All Playback & Bookmarks');
    expect(modalMsg.textContent).toContain('timestamps, checkpoints, and bookmarks');
    document.getElementById('modal-confirm-btn').click();
    await flushMicrotasks();
    expect(modal.classList.contains('hidden')).toBe(true);
    expect(chrome.storage.local.store[RESUME_INDEX_KEY]).toBeUndefined();
    expect(chrome.storage.local.store[`${RESUME_VIDEO_KEY_PREFIX}v_bm`]).toBeUndefined();
    expect(chrome.storage.sync.store[RESUME_SYNC_KEY]).toBeUndefined();
    expect(saveIndicator).toHaveBeenCalledTimes(3);
  });

  test('reloads form when storage.onChanged fires for RESUME_SETTINGS_KEY', async () => {
    controller = await initResumeTab(saveIndicator);
    await PlaybackResumeStore.saveSettings({ rewindSec: 10, enabled: false });

    for (const listener of chrome.storage.onChanged._listeners) {
      listener({ [RESUME_SETTINGS_KEY]: { newValue: { rewindSec: 10, enabled: false } } }, 'local');
    }
    await flushMicrotasks();

    expect(document.getElementById('resume-enabled').checked).toBe(false);
    expect(document.getElementById('resume-rewind-sec').value).toBe('10');
  });
});
