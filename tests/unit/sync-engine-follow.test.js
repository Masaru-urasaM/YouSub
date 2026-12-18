import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';

/**
 * Hotfix v0.3.2 (H4, Decision 34): m.youtube.com replaces its placeholder <video> with a new
 * element on the first play. A SyncEngine started before that play must follow the player's
 * new video instead of rendering against the removed one, and must never follow into an
 * unrelated video (inline previews, another page's video).
 */
const mockOverlay = {
  renderSubtitles: jest.fn(),
  show: jest.fn(),
  hide: jest.fn(),
};

jest.unstable_mockModule('../../src/content/overlay.js', () => ({
  Overlay: mockOverlay,
}));

const { SyncEngine } = await import('../../src/content/sync-engine.js');
const { Logger } = await import('../../src/shared/logger.js');

const flushMicrotasks = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

const SUBS = [
  { startMs: 1000, endMs: 2000, text: 'Hello' },
  { startMs: 3000, endMs: 4000, text: 'World' },
];

/**
 * A real <video> element with layout values jsdom does not compute: displayed while it is
 * connected to the document (or never, when displayed is false).
 */
function makeVideo({ parent = null, displayed = true } = {}) {
  const video = document.createElement('video');
  const size = (value) => () => (displayed && video.isConnected ? value : 0);
  Object.defineProperty(video, 'offsetWidth', { configurable: true, get: size(414) });
  Object.defineProperty(video, 'offsetHeight', { configurable: true, get: size(233) });
  Object.defineProperty(video, 'currentTime', { configurable: true, writable: true, value: 0 });
  (parent || document.body).appendChild(video);
  return video;
}

function makePlayer(id = 'movie_player') {
  const player = document.createElement('div');
  player.id = id;
  player.className = 'html5-video-player';
  document.body.appendChild(player);
  return player;
}

describe('SyncEngine follows a replaced <video> (hotfix v0.3.2 H4)', () => {
  let infoSpy;

  beforeEach(() => {
    SyncEngine.stop();
    jest.clearAllMocks();
    chrome.storage.local.store = {};
    document.body.innerHTML = '';
    window.history.pushState({}, '', '/watch?v=vid-h4');
    infoSpy = jest.spyOn(Logger, 'info').mockImplementation(() => {});
  });

  afterEach(() => {
    SyncEngine.stop();
    infoSpy.mockRestore();
    window.history.pushState({}, '', '/');
  });

  test('renders on the new player video after the placeholder is removed by the first play', async () => {
    const player = makePlayer();
    const placeholder = makeVideo({ parent: player });
    SyncEngine.start(SUBS, placeholder);
    await flushMicrotasks();
    const removeSpy = jest.spyOn(placeholder, 'removeEventListener');

    // m.youtube.com: the first tap on play removes the placeholder and inserts a new element.
    placeholder.remove();
    const next = makeVideo({ parent: player });
    next.currentTime = 1.5;
    next.dispatchEvent(new Event('playing'));

    expect(SyncEngine.getVideo()).toBe(next);
    expect(removeSpy).toHaveBeenCalledWith('timeupdate', expect.any(Function));
    expect(mockOverlay.renderSubtitles).toHaveBeenLastCalledWith('Hello', undefined, false, false);

    // Playback on the new element keeps driving the subtitles.
    next.currentTime = 3.5;
    next.dispatchEvent(new Event('timeupdate'));
    expect(mockOverlay.renderSubtitles).toHaveBeenLastCalledWith('World', undefined, false, false);

    expect(infoSpy).toHaveBeenCalledWith(
      'SyncEngine',
      'Bound video element was replaced; following the new one',
      { videoKey: 'vid-h4', previousConnected: false }
    );
  });

  test('a timeupdate from the new video is enough when the playing event was missed', async () => {
    const player = makePlayer();
    const placeholder = makeVideo({ parent: player });
    SyncEngine.start(SUBS, placeholder);
    await flushMicrotasks();

    placeholder.remove();
    const next = makeVideo({ parent: player });
    next.currentTime = 3.2;
    next.dispatchEvent(new Event('timeupdate'));

    expect(SyncEngine.getVideo()).toBe(next);
    expect(mockOverlay.renderSubtitles).toHaveBeenLastCalledWith('World', undefined, false, false);
  });

  test('ignores other videos while the bound video is still displayed (inline previews)', async () => {
    const player = makePlayer();
    const main = makeVideo({ parent: player });
    SyncEngine.start(SUBS, main);
    await flushMicrotasks();

    const preview = makeVideo({ parent: player });
    preview.dispatchEvent(new Event('playing'));
    preview.dispatchEvent(new Event('timeupdate'));

    expect(SyncEngine.getVideo()).toBe(main);
    expect(infoSpy).not.toHaveBeenCalled();
  });

  test('never adopts a video outside a YouTube player or one that is not displayed', async () => {
    const player = makePlayer();
    const placeholder = makeVideo({ parent: player });
    SyncEngine.start(SUBS, placeholder);
    await flushMicrotasks();
    placeholder.remove();

    const stray = makeVideo(); // feed or ad video outside the player
    stray.dispatchEvent(new Event('playing'));
    const hiddenInPlayer = makeVideo({ parent: player, displayed: false });
    hiddenInPlayer.dispatchEvent(new Event('playing'));

    expect(SyncEngine.getVideo()).toBe(placeholder);
    expect(mockOverlay.renderSubtitles).not.toHaveBeenCalled();
  });

  test('never follows into another video page (SPA navigation or Shorts swipe)', async () => {
    const player = makePlayer();
    const placeholder = makeVideo({ parent: player });
    SyncEngine.start(SUBS, placeholder);
    await flushMicrotasks();
    placeholder.remove();

    window.history.pushState({}, '', '/watch?v=another-video');
    const next = makeVideo({ parent: player });
    next.dispatchEvent(new Event('playing'));

    expect(SyncEngine.getVideo()).toBe(placeholder);
  });

  test('follows inside the Shorts player when the Shorts id is unchanged', async () => {
    window.history.pushState({}, '', '/shorts/short-h4');
    const shortsPlayer = makePlayer('shorts-player');
    const first = makeVideo({ parent: shortsPlayer });
    SyncEngine.start(SUBS, first);
    await flushMicrotasks();

    first.remove();
    const next = makeVideo({ parent: shortsPlayer });
    next.dispatchEvent(new Event('playing'));

    expect(SyncEngine.getVideo()).toBe(next);
    expect(infoSpy).toHaveBeenCalledWith('SyncEngine', expect.any(String), {
      videoKey: 'short-h4',
      previousConnected: false,
    });
  });

  test('notifies onVideoChange subscribers, survives a throwing one, and supports unsubscribe', async () => {
    const player = makePlayer();
    const placeholder = makeVideo({ parent: player });
    const throwing = jest.fn(() => {
      throw new Error('subscriber failure');
    });
    const listener = jest.fn();
    const offThrowing = SyncEngine.onVideoChange(throwing);
    const off = SyncEngine.onVideoChange(listener);
    expect(SyncEngine.onVideoChange('not a function')).toEqual(expect.any(Function));

    SyncEngine.start(SUBS, placeholder);
    await flushMicrotasks();
    placeholder.remove();
    const second = makeVideo({ parent: player });
    second.dispatchEvent(new Event('playing'));

    expect(throwing).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(second, placeholder);
    expect(SyncEngine.getVideo()).toBe(second);

    off();
    offThrowing();
    second.remove();
    const third = makeVideo({ parent: player });
    third.dispatchEvent(new Event('playing'));
    expect(SyncEngine.getVideo()).toBe(third);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  test('stop() removes the document listener, so nothing is adopted afterwards', async () => {
    const player = makePlayer();
    const placeholder = makeVideo({ parent: player });
    SyncEngine.start(SUBS, placeholder);
    await flushMicrotasks();
    SyncEngine.stop();

    placeholder.remove();
    const next = makeVideo({ parent: player });
    next.dispatchEvent(new Event('playing'));

    expect(SyncEngine.getVideo()).toBeNull();
    expect(infoSpy).not.toHaveBeenCalled();
  });
});
