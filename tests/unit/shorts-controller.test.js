import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';

const { HIDE_SHORTS_KEY, SHORTS_QUALITY_KEY } = await import('../../src/shared/constants.js');
const {
  ShortsController,
  isShortsPath,
  getShortsVideoId,
  normalizeShortsQuality,
  getWatchFallbackUrl,
} = await import('../../src/content/shorts-controller.js');

const flushMicrotasks = async (turns = 10) => {
  for (let i = 0; i < turns; i++) await Promise.resolve();
};

describe('ShortsController (Phase 94)', () => {
  let postSpy;

  beforeEach(() => {
    jest.useRealTimers();
    ShortsController.destroy();
    chrome.storage.local.store = {};
    chrome.storage.onChanged._listeners = [];
    document.body.innerHTML = '';
    window.history.replaceState({}, '', '/');
    jest.clearAllMocks();
    postSpy = jest.spyOn(window, 'postMessage').mockImplementation((msg) => {
      if (msg && msg.type === 'YOUSUB_SHORTS_APPLY_QUALITY') {
        const reply = window.__testShortsQualityReply || {
          requestedQuality: msg.quality,
          appliedQuality: msg.quality === 'hd2160' ? 'hd1080' : msg.quality,
          currentQuality: msg.quality === 'hd2160' ? 'hd1080' : msg.quality,
          availableLevels: ['hd1080', 'hd720', 'large', 'medium'],
          supported: true,
        };
        Promise.resolve().then(() => {
          window.dispatchEvent(
            new MessageEvent('message', {
              source: window,
              data: {
                type: 'YOUSUB_SHORTS_QUALITY_RESULT',
                requestId: msg.requestId,
                ...reply,
              },
            })
          );
        });
      }
    });
  });

  afterEach(() => {
    ShortsController.destroy();
    delete window.__testShortsQualityReply;
    if (postSpy) postSpy.mockRestore();
    jest.useRealTimers();
  });

  test('pure helpers detect /shorts/ paths, extract videoId, normalize qualities, and build /watch fallback URL', () => {
    expect(isShortsPath('/shorts/abc123XYZ')).toBe(true);
    expect(isShortsPath('/watch?v=abc123XYZ')).toBe(false);
    expect(getShortsVideoId('/shorts/abc123XYZ?feature=share')).toBe('abc123XYZ');
    expect(getShortsVideoId('/watch')).toBeNull();

    expect(normalizeShortsQuality('hd1080')).toBe('hd1080');
    expect(normalizeShortsQuality('invalid_q')).toBe('auto');

    expect(getWatchFallbackUrl('abc123', 42, 'https://m.youtube.com')).toBe(
      'https://m.youtube.com/watch?v=abc123&t=42s'
    );
    expect(getWatchFallbackUrl('abc123', 0, 'https://www.youtube.com')).toBe(
      'https://www.youtube.com/watch?v=abc123'
    );
    expect(getWatchFallbackUrl('')).toBe('');
  });

  test('init toggles html.yousub-hide-shorts live via storage.onChanged while preserving direct /shorts/ flag', async () => {
    chrome.storage.local.store = {
      [HIDE_SHORTS_KEY]: true,
      [SHORTS_QUALITY_KEY]: 'hd1080',
    };

    await ShortsController.init();
    expect(document.documentElement.classList.contains('yousub-hide-shorts')).toBe(true);
    expect(document.documentElement.dataset.yousubShortsDirect).toBe('false');

    // Navigate directly to a /shorts/<id> URL -> marks direct flag true and applies preferred quality
    window.history.replaceState({}, '', '/shorts/direct99');
    document.dispatchEvent(new Event('yt-navigate-finish'));
    await flushMicrotasks();

    expect(document.documentElement.classList.contains('yousub-hide-shorts')).toBe(true);
    expect(document.documentElement.dataset.yousubShortsDirect).toBe('true');
    expect(
      postSpy.mock.calls.some(
        ([m]) => m?.type === 'YOUSUB_SHORTS_APPLY_QUALITY' && m?.quality === 'hd1080'
      )
    ).toBe(true);

    // Live storage.onChanged toggles Hide Shorts off without reload
    chrome.storage.onChanged._listeners.forEach((fn) =>
      fn({ [HIDE_SHORTS_KEY]: { newValue: false } }, 'local')
    );
    expect(document.documentElement.classList.contains('yousub-hide-shorts')).toBe(false);
  });

  test('applyQuality persists preference, communicates with MAIN world, and getState includes watchFallbackUrl', async () => {
    window.history.replaceState({}, '', '/shorts/reel777');
    const video = document.createElement('video');
    Object.defineProperty(video, 'currentTime', { configurable: true, value: 18.7 });
    const player = document.createElement('div');
    player.id = 'shorts-player';
    player.appendChild(video);
    document.body.appendChild(player);

    await ShortsController.init();
    const res = await ShortsController.applyQuality('hd2160', { persist: true });

    expect(chrome.storage.local.store[SHORTS_QUALITY_KEY]).toBe('hd2160');
    expect(res.supported).toBe(true);
    expect(res.appliedQuality).toBe('hd1080');

    const state = ShortsController.getState();
    expect(state.isShorts).toBe(true);
    expect(state.videoId).toBe('reel777');
    expect(state.preferredQuality).toBe('hd2160');
    expect(state.watchFallbackUrl).toContain('/watch?v=reel777&t=18s');
  });

  test('onEnter retries quality switch once when Shorts reel player mounts after initial navigation', async () => {
    jest.useFakeTimers();
    window.history.replaceState({}, '', '/shorts/lateMount1');
    chrome.storage.local.store = { [SHORTS_QUALITY_KEY]: 'hd720' };
    window.__testShortsQualityReply = {
      requestedQuality: 'hd720',
      appliedQuality: 'hd720',
      currentQuality: '',
      availableLevels: [],
      supported: false,
    };

    await ShortsController.init();
    postSpy.mockClear();

    const enterPromise = ShortsController.onEnter('lateMount1');
    await flushMicrotasks();
    await enterPromise;
    expect(postSpy).toHaveBeenCalledTimes(1);

    // Player mounts -> retry fires after 450ms
    window.__testShortsQualityReply = {
      requestedQuality: 'hd720',
      appliedQuality: 'hd720',
      currentQuality: 'hd720',
      availableLevels: ['hd720', 'large'],
      supported: true,
    };
    jest.advanceTimersByTime(500);
    await flushMicrotasks();
    expect(postSpy).toHaveBeenCalledTimes(2);
  });
});
