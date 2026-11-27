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

const { RESUME_VIDEO_KEY_PREFIX } = await import('../../src/shared/constants.js');
const { PlaybackResumeStore } = await import('../../src/shared/playback-resume-store.js');
const { initBookmarksTab, filterBookmarkedVideos, buildWatchUrl } =
  await import('../../src/options/tab-bookmarks.js');

function mountOptionsDom() {
  const parsed = new DOMParser().parseFromString(OPTIONS_HTML, 'text/html');
  document.body.innerHTML = parsed.body.innerHTML;
}

async function flush() {
  for (let i = 0; i < 4; i++) await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
}

describe('tab-bookmarks.js (Options Bookmarked tab)', () => {
  let controller = null;

  beforeEach(() => {
    chrome.storage.local.store = {};
    chrome.storage.sync.store = {};
    chrome.storage.onChanged._listeners = [];
    PlaybackResumeStore._resetInternalForTests();
    jest.clearAllMocks();
    mountOptionsDom();
  });

  afterEach(() => {
    controller?.destroy();
    controller = null;
  });

  test('buildWatchUrl and filterBookmarkedVideos helpers', () => {
    expect(buildWatchUrl('abc', 0)).toBe('https://www.youtube.com/watch?v=abc');
    expect(buildWatchUrl('abc', 61.7)).toBe('https://www.youtube.com/watch?v=abc&t=61s');

    const recs = [
      { videoId: 'a', title: 'Cooking', channelName: 'Chef', bookmarks: [{ label: 'Salt' }] },
      { videoId: 'b', title: 'Music', channelName: 'Band', bookmarks: [{ label: 'Chorus' }] },
    ];
    expect(filterBookmarkedVideos(recs, '')).toHaveLength(2);
    expect(filterBookmarkedVideos(recs, 'chorus').map((r) => r.videoId)).toEqual(['b']);
    expect(filterBookmarkedVideos(recs, 'CHEF').map((r) => r.videoId)).toEqual(['a']);
  });

  test('shows empty state and disables Clear All when no bookmarks exist', async () => {
    controller = await initBookmarksTab();
    expect(document.querySelector('#bookmarks-list .bm-empty').textContent).toContain(
      'No bookmarks yet'
    );
    expect(document.getElementById('bookmarks-clear-all-btn').disabled).toBe(true);
  });

  test('Clear All Bookmarks button in Bookmarked tab confirms and clears only bookmarks', async () => {
    await PlaybackResumeStore.updateProgress('v1', {
      title: 'Alpha',
      currentTimeSec: 300,
      durationSec: 1800,
    });
    await PlaybackResumeStore.addBookmark('v1', { timeSec: 300, label: 'Part 1' });
    const saveIndicator = jest.fn();
    controller = await initBookmarksTab(undefined, saveIndicator);

    const clearBtn = document.getElementById('bookmarks-clear-all-btn');
    const modal = document.getElementById('confirm-modal');
    expect(clearBtn.disabled).toBe(false);

    clearBtn.click();
    expect(modal.classList.contains('hidden')).toBe(false);
    document.getElementById('modal-cancel-btn').click();
    expect(document.querySelectorAll('.bm-video-card')).toHaveLength(1);

    clearBtn.click();
    document.getElementById('modal-confirm-btn').click();
    await flush();

    expect(document.querySelectorAll('.bm-video-card')).toHaveLength(0);
    expect(clearBtn.disabled).toBe(true);
    expect(saveIndicator).toHaveBeenCalledTimes(1);
    const rec = (await PlaybackResumeStore.getVideoRecord('v1')).mergedRecord;
    expect(rec.lastTimeSec).toBe(300);
    expect(rec.bookmarks).toEqual([]);
  });

  test('lists ALL bookmarked videos (more than 10) and skips videos without bookmarks', async () => {
    for (let i = 0; i < 12; i++) {
      await PlaybackResumeStore.addBookmark(`vid_${i}`, { timeSec: 60 + i, title: `Video ${i}` });
    }
    await PlaybackResumeStore.updateProgress('no_bm', {
      title: 'No bookmark',
      currentTimeSec: 300,
      durationSec: 3600,
    });

    controller = await initBookmarksTab();
    const cards = document.querySelectorAll('.bm-video-card');
    expect(cards).toHaveLength(12);
    expect(document.querySelector('[data-video-id="no_bm"]')).toBeNull();
    expect(document.getElementById('bookmarks-count').textContent).toContain('12');
  });

  test('search filters, delete removes bookmark, edit updates label', async () => {
    await PlaybackResumeStore.addBookmark('v1', { timeSec: 30, label: 'Intro', title: 'Alpha' });
    await PlaybackResumeStore.addBookmark('v2', { timeSec: 90, label: 'Climax', title: 'Beta' });
    controller = await initBookmarksTab();

    const search = document.getElementById('bookmarks-search');
    search.value = 'beta';
    search.dispatchEvent(new Event('input'));
    expect(document.querySelectorAll('.bm-video-card')).toHaveLength(1);
    search.value = '';
    search.dispatchEvent(new Event('input'));

    // Edit label on v1
    const v1Card = document.querySelector('[data-video-id="v1"]');
    v1Card.querySelector('.bm-icon-btn').click();
    const inp = v1Card.querySelector('.bm-edit-input');
    inp.value = 'Opening';
    inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await flush();
    const v1 = (await PlaybackResumeStore.getVideoRecord('v1')).mergedRecord;
    expect(v1.bookmarks[0].label).toBe('Opening');

    // Delete v2 bookmark → card disappears
    document.querySelector('[data-video-id="v2"] .bm-del').click();
    await flush();
    expect(document.querySelector('[data-video-id="v2"]')).toBeNull();
    expect(chrome.storage.local.store[`${RESUME_VIDEO_KEY_PREFIX}v2`].bookmarks).toEqual([]);
  });

  test('clicking a bookmark opens the video at its timestamp', async () => {
    await PlaybackResumeStore.addBookmark('v9', { timeSec: 125, title: 'Gamma' });
    controller = await initBookmarksTab();
    const createSpy = jest.fn(() => Promise.resolve({}));
    const origCreate = browser.tabs.create;
    browser.tabs.create = createSpy;
    try {
      document.querySelector('.bm-jump').click();
      await flush();
      expect(createSpy).toHaveBeenCalledWith({
        url: 'https://www.youtube.com/watch?v=v9&t=125s',
      });
    } finally {
      browser.tabs.create = origCreate;
    }
  });
});
