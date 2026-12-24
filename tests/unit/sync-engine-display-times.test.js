import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';

/**
 * Decision 46: Gemini ends many lines before they can be read (or before the voice stops).
 * The engine shows them longer, without changing the times that later segments merge with.
 */
const mockOverlay = { renderSubtitles: jest.fn(), show: jest.fn(), hide: jest.fn() };
jest.unstable_mockModule('../../src/content/overlay.js', () => ({ Overlay: mockOverlay }));

const { SyncEngine } = await import('../../src/content/sync-engine.js');

const line = (startSec, endSec, text) => ({
  startMs: startSec * 1000,
  endMs: endSec * 1000,
  original: `${text} (original)`,
  text,
  isAiGenerated: true,
});

describe('SyncEngine display times (Decision 46)', () => {
  let video;
  let visible;

  /** Text on screen at a position of the video. */
  const shownAt = (timeSec) => {
    video.currentTime = timeSec;
    video.dispatchEvent(new Event('timeupdate'));
    return visible;
  };

  const start = async (cues) => {
    SyncEngine.start(cues, video, { allowEmpty: true });
    await Promise.resolve();
    await Promise.resolve();
  };

  beforeEach(() => {
    SyncEngine.stop();
    chrome.storage.local.store = {};
    document.body.innerHTML = '';
    video = document.createElement('video');
    Object.defineProperty(video, 'offsetWidth', { value: 640 });
    Object.defineProperty(video, 'offsetHeight', { value: 360 });
    Object.defineProperty(video, 'currentTime', { writable: true, value: 0 });
    document.body.appendChild(video);
    visible = null;
    mockOverlay.renderSubtitles.mockImplementation((text) => (visible = text));
    mockOverlay.hide.mockImplementation(() => (visible = null));
  });

  afterEach(() => SyncEngine.stop());

  test('keeps a short line on screen after its end, then hides it', async () => {
    await start([line(10, 10.7, 'No reason, Severus.'), line(27, 29, 'How did you know?')]);
    expect(shownAt(9.9)).toBeNull();
    expect(shownAt(10.5)).toBe('No reason, Severus.');
    expect(shownAt(11.5)).toBe('No reason, Severus.');
    expect(shownAt(12)).toBeNull();
    expect(shownAt(27)).toBe('How did you know?');
  });

  test('the next line waits for a line that needs more time, also after a seek', async () => {
    const dense = 'This one has far more text than a second allows';
    await start([line(10, 11, dense), line(11, 12, 'Short answer')]);
    expect(shownAt(10.2)).toBe(dense);
    expect(shownAt(11.5)).toBe(dense);
    expect(shownAt(11.8)).toBe('Short answer');
    expect(shownAt(11.5)).toBe(dense);
  });

  test('merging more segments does not add to the times again', async () => {
    await start([line(10, 11, 'First')]);
    for (let i = 0; i < 5; i++) SyncEngine.mergeBatchEntries([line(100 + i, 101 + i, `L${i}`)]);
    expect(shownAt(11.9)).toBe('First');
    expect(shownAt(12.1)).toBeNull();
  });

  test('a segment that arrives later takes over from a line that is being held', async () => {
    await start([line(238, 239.5, 'End of segment one')]);
    expect(shownAt(240.2)).toBe('End of segment one');
    SyncEngine.mergeBatchEntries([line(240, 242, 'Start of segment two')]);
    expect(shownAt(240.3)).toBe('Start of segment two');
  });

  test('a line held over the border hides when a late segment ends its time', async () => {
    await start([line(239, 240, 'a'.repeat(68))]);
    expect(shownAt(242.2)).not.toBeNull();
    SyncEngine.mergeBatchEntries([line(240, 241, 'Yes.'), line(250, 252, 'Next')]);
    expect(visible).toBeNull();
    expect(shownAt(250.1)).toBe('Next');
  });

  test('no line stays over the end screen', async () => {
    await start([line(97, 99.5, 'Goodbye everyone')]);
    expect(shownAt(100.06)).toBe('Goodbye everyone');
    Object.defineProperty(video, 'ended', { writable: true, value: true });
    expect(shownAt(100.06)).toBeNull();
    video.ended = false;
    expect(shownAt(98)).toBe('Goodbye everyone');
  });

  test('captions with their own times disappear at their end', async () => {
    await start([{ startMs: 1000, endMs: 1500, original: 'a', text: 'A long translated line' }]);
    expect(shownAt(1.4)).toBe('A long translated line');
    expect(shownAt(1.6)).toBeNull();
  });
});
