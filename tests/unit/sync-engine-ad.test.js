import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';

/**
 * D10 (Decision 41): a video ad plays in the player's own <video>, so its currentTime used
 * to select lines of the main video and draw them over the ad.
 */
const mockOverlay = { renderSubtitles: jest.fn(), show: jest.fn(), hide: jest.fn() };
jest.unstable_mockModule('../../src/content/overlay.js', () => ({ Overlay: mockOverlay }));

const { SyncEngine } = await import('../../src/content/sync-engine.js');
const { Logger } = await import('../../src/shared/logger.js');

const SUBS = [
  { startMs: 1000, endMs: 2000, text: 'Hello', original: 'Hello' },
  { startMs: 3000, endMs: 4000, text: 'World', original: 'World' },
];

describe('SyncEngine during an ad (D10)', () => {
  let player;
  let video;
  let infoSpy;

  const tick = (timeSec) => {
    video.currentTime = timeSec;
    video.dispatchEvent(new Event('timeupdate'));
  };

  beforeEach(async () => {
    SyncEngine.stop();
    chrome.storage.local.store = {};
    document.body.innerHTML = '';
    player = document.createElement('div');
    player.id = 'movie_player';
    player.className = 'html5-video-player';
    video = document.createElement('video');
    Object.defineProperty(video, 'offsetWidth', { value: 640 });
    Object.defineProperty(video, 'offsetHeight', { value: 360 });
    Object.defineProperty(video, 'currentTime', { writable: true, value: 0 });
    player.appendChild(video);
    document.body.appendChild(player);
    infoSpy = jest.spyOn(Logger, 'info').mockImplementation(() => {});
    SyncEngine.start(SUBS, video);
    await Promise.resolve();
    await Promise.resolve();
    jest.clearAllMocks();
  });

  afterEach(() => {
    SyncEngine.stop();
    infoSpy.mockRestore();
  });

  test('draws no line over a pre-roll ad and starts with the video', () => {
    player.classList.add('ad-created', 'ad-showing', 'ad-interrupting');
    tick(1.5);
    tick(3.5);
    expect(mockOverlay.renderSubtitles).not.toHaveBeenCalled();

    player.classList.remove('ad-showing', 'ad-interrupting');
    tick(1.5);
    expect(mockOverlay.renderSubtitles).toHaveBeenCalledTimes(1);
    expect(mockOverlay.renderSubtitles).toHaveBeenCalledWith('Hello', 'Hello', false, false);
  });

  test('hides the current line when a mid-roll ad starts and shows it again afterwards', () => {
    tick(1.5);
    expect(mockOverlay.renderSubtitles).toHaveBeenCalledTimes(1);

    player.classList.add('ad-showing');
    tick(0.2);
    expect(mockOverlay.hide).toHaveBeenCalled();

    player.classList.remove('ad-showing');
    tick(1.6); // the same line as before the ad
    expect(mockOverlay.renderSubtitles).toHaveBeenCalledTimes(2);
    // One log entry per change, not one per timeupdate.
    expect(infoSpy.mock.calls.map((c) => c[1])).toEqual([
      'Ad playing; subtitles hidden',
      'Ad ended; subtitles resume',
    ]);
  });

  test('a batch or the full result arriving during an ad is stored but not drawn', () => {
    player.classList.add('ad-showing');
    tick(1.5);
    SyncEngine.updatePartial([{ text: 'Bonjour' }], 0);
    expect(mockOverlay.renderSubtitles).not.toHaveBeenCalled();
    expect(SyncEngine.getTranslatedCount()).toBe(1);

    player.classList.remove('ad-showing');
    tick(1.5);
    expect(mockOverlay.renderSubtitles).toHaveBeenLastCalledWith('Bonjour', 'Hello', false, true);
  });
});
