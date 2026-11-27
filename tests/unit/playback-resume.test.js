import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';

const mockLogger = {
  log: jest.fn(),
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
  trace: jest.fn(),
};

const mockOverlay = {
  init: jest.fn(),
  show: jest.fn(),
  hide: jest.fn(),
  showStatus: jest.fn(),
  clearStatus: jest.fn(),
  destroy: jest.fn(),
};

const mockStore = {
  getSettings: jest.fn(),
  getVideoRecord: jest.fn(),
  updateProgress: jest.fn(() => Promise.resolve({})),
  addBookmark: jest.fn(() => Promise.resolve({ bookmarks: [{ id: 'b1', timeSec: 120 }] })),
  savePlaybackSpeed: jest.fn(() => Promise.resolve({})),
  resolvePreferredSpeed: jest.fn(() => Promise.resolve(null)),
};

const mockResolveResumeTarget = jest.fn();

jest.unstable_mockModule('../../src/shared/logger.js', () => ({
  Logger: mockLogger,
}));
jest.unstable_mockModule('../../src/content/overlay.js', () => ({
  Overlay: mockOverlay,
}));
jest.unstable_mockModule('../../src/shared/playback-resume-store.js', () => ({
  PlaybackResumeStore: mockStore,
  resolveResumeTarget: mockResolveResumeTarget,
  formatTimestamp: (sec) => {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    return h > 0
      ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`
      : `${m}:${String(r).padStart(2, '0')}`;
  },
  formatCountdown: (sec) => {
    const s = Math.max(0, Math.ceil(Number(sec) || 0));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  },
}));

const { PlaybackResume } = await import('../../src/content/playback-resume.js');

const flushAsync = async (turns = 12) => {
  for (let i = 0; i < turns; i++) await Promise.resolve();
};

function makeVisibleVideo({ currentTime = 0, duration = 7200, paused = false } = {}) {
  const video = document.createElement('video');
  video.className = 'html5-main-video';
  Object.defineProperty(video, 'offsetWidth', { configurable: true, value: 640 });
  Object.defineProperty(video, 'offsetHeight', { configurable: true, value: 360 });
  let cur = currentTime;
  Object.defineProperty(video, 'currentTime', {
    configurable: true,
    get: () => cur,
    set: (v) => {
      cur = v;
    },
  });
  Object.defineProperty(video, 'duration', { configurable: true, value: duration });
  Object.defineProperty(video, 'paused', { configurable: true, value: paused });
  document.body.appendChild(video);
  return video;
}

describe('PlaybackResume content controller (Phase 84)', () => {
  let postMessageCalls = [];
  let postSpy;

  beforeEach(() => {
    jest.clearAllMocks();
    PlaybackResume.destroy();
    document.body.innerHTML = '';
    window.history.pushState({}, '', '/watch?v=audio1');
    postMessageCalls = [];

    mockStore.getSettings.mockResolvedValue({
      enabled: true,
      rewindSec: 3,
      minDurationSec: 60,
      syncEnabled: true,
      preventCompletionReset: true,
    });
    mockStore.getVideoRecord.mockResolvedValue({
      localRecord: null,
      syncRecord: null,
      mergedRecord: null,
    });
    mockResolveResumeTarget.mockReturnValue({
      shouldResume: false,
      targetSec: 0,
      rawTargetSec: 0,
      source: 'none',
      mergedRecord: null,
      alternatives: { furthestSec: null, lastInteractionSec: null, accountSec: null },
    });

    postSpy = jest.spyOn(window, 'postMessage').mockImplementation((msg) => {
      postMessageCalls.push(msg);
      if (msg && msg.type === 'YOUSUB_RESUME_PROBE_PLAYER') {
        const replyData = window.__testProbeOverride || {
          accountStartSec: 0,
          watchtimeBaseUrl: 'https://s.youtube.com/api/stats/watchtime?docid=' + msg.videoId,
          durationSec: 7200,
          isLive: false,
          title: 'Test Audiobook - YouTube',
        };
        Promise.resolve().then(() => {
          window.dispatchEvent(
            new MessageEvent('message', {
              source: window,
              data: {
                type: 'YOUSUB_RESUME_PLAYER_DATA',
                requestId: msg.requestId,
                videoId: msg.videoId,
                ...replyData,
              },
            })
          );
        });
      }
    });
  });

  afterEach(() => {
    PlaybackResume.destroy();
    delete window.__testProbeOverride;
    jest.useRealTimers();
    if (postSpy) postSpy.mockRestore();
  });

  test('skips Shorts URLs, disabled setting, live streams, and short videos < minDurationSec', async () => {
    // 1. Shorts
    window.history.pushState({}, '', '/shorts/sh123');
    makeVisibleVideo({ duration: 300 });
    await PlaybackResume.onEnter('sh123');
    expect(mockStore.getSettings).not.toHaveBeenCalled();

    // 2. Disabled
    window.history.pushState({}, '', '/watch?v=dis1');
    mockStore.getSettings.mockResolvedValueOnce({ enabled: false, minDurationSec: 60 });
    await PlaybackResume.onEnter('dis1');
    expect(mockStore.getVideoRecord).not.toHaveBeenCalled();

    // 3. Live stream
    window.__testProbeOverride = { isLive: true, durationSec: 0, accountStartSec: 0 };
    await PlaybackResume.onEnter('live1');
    expect(mockResolveResumeTarget).not.toHaveBeenCalled();

    // 4. Short video < minDurationSec
    document.body.innerHTML = '';
    makeVisibleVideo({ duration: 40 });
    window.__testProbeOverride = { isLive: false, durationSec: 40, accountStartSec: 20 };
    await PlaybackResume.onEnter('short1');
    expect(mockResolveResumeTarget).not.toHaveBeenCalled();
  });

  test('auto-seeks to targetSec, re-asserts on early 0:00 canplay reset, arms watchtime guard, and displays toast actions', async () => {
    const video = makeVisibleVideo({ currentTime: 0, duration: 36000 });
    mockStore.getVideoRecord.mockResolvedValueOnce({
      localRecord: {
        videoId: 'longBook1',
        lastTimeSec: 14250,
        furthestTimeSec: 18000,
        updatedAt: 1000,
      },
      syncRecord: null,
      mergedRecord: {
        videoId: 'longBook1',
        lastTimeSec: 14250,
        furthestTimeSec: 18000,
        durationSec: 36000,
      },
    });
    mockResolveResumeTarget.mockReturnValueOnce({
      shouldResume: true,
      targetSec: 17997,
      rawTargetSec: 18000,
      source: 'local',
      mergedRecord: { videoId: 'longBook1', lastTimeSec: 14250, furthestTimeSec: 18000 },
      alternatives: {
        lastSec: 14250,
        furthestSec: 18000,
        lastInteractionSec: 10000,
        accountSec: null,
      },
    });

    await PlaybackResume.onEnter('longBook1');
    await flushAsync();

    // Early guard armed + updated guard armed with Furthest
    const guardMsgs = postMessageCalls.filter((m) => m?.type === 'YOUSUB_RESUME_SET_GUARD');
    expect(guardMsgs.length).toBeGreaterThanOrEqual(2);
    expect(guardMsgs[0].protectedMinTimeSec).toBe(18000);

    // Seeked video to 17997 (Furthest - rewind)
    expect(video.currentTime).toBe(17997);

    // Simulate YouTube resetting video.currentTime back to 0 during canplay -> re-asserts!
    video.currentTime = 0;
    video.dispatchEvent(new Event('canplay'));
    expect(video.currentTime).toBe(17997);

    // Toast shown with 0:00, Last, Last Active, and Furthest quick-jump actions
    expect(mockOverlay.showStatus).toHaveBeenCalledWith(
      expect.stringContaining('4:59:57'),
      'info',
      6500,
      expect.objectContaining({
        id: 'playback-resume',
        dismissible: true,
        actions: expect.arrayContaining([
          expect.objectContaining({ label: '0:00' }),
          expect.objectContaining({ label: 'Last 3:57:30' }),
          expect.objectContaining({ label: 'Last Active 2:46:40' }),
          expect.objectContaining({ label: 'Furthest 5:00:00' }),
        ]),
      })
    );

    // Clicking "0:00" action resets with allowResetToZero=true
    const actions = mockOverlay.showStatus.mock.calls[0][3].actions;
    const closeSpy = jest.fn();
    actions[0].onClick(closeSpy);
    await flushAsync();
    expect(closeSpy).toHaveBeenCalled();
    expect(video.currentTime).toBe(0);
    expect(mockStore.updateProgress).toHaveBeenCalledWith(
      'longBook1',
      expect.objectContaining({ currentTimeSec: 0, allowResetToZero: true, forceSyncFlush: true })
    );

    // Clicking "Last" seeks to 14250; clicking "Last Active" seeks to 10000; clicking "Furthest" seeks to 18000
    actions[1].onClick(jest.fn());
    await flushAsync();
    expect(video.currentTime).toBe(14250);

    actions[2].onClick(jest.fn());
    await flushAsync();
    expect(video.currentTime).toBe(10000);

    actions[3].onClick(jest.fn());
    await flushAsync();
    expect(video.currentTime).toBe(18000);
  });

  test('throttles timeupdate saves to 3s, detects real user interaction vs sleep, and flushes + pushes on pause/visibilitychange/pagehide', async () => {
    let nowMs = 50000;
    const dateSpy = jest.spyOn(Date, 'now').mockImplementation(() => nowMs);
    const video = makeVisibleVideo({ currentTime: 100, duration: 7200, paused: false });

    await PlaybackResume.onEnter('trackVid');
    await flushAsync();

    // First timeupdate (lastLocalSaveAt=0 -> passes throttle) WITHOUT user interaction -> isUserInteraction: false
    video.currentTime = 110;
    video.dispatchEvent(new Event('timeupdate'));
    expect(mockStore.updateProgress).toHaveBeenLastCalledWith(
      'trackVid',
      expect.objectContaining({
        currentTimeSec: 110,
        isUserInteraction: false,
        forceSyncFlush: false,
      })
    );

    // Immediate timeupdate 1s later -> throttled
    nowMs += 1000;
    mockStore.updateProgress.mockClear();
    video.currentTime = 111;
    video.dispatchEvent(new Event('timeupdate'));
    expect(mockStore.updateProgress).not.toHaveBeenCalled();

    // User taps screen (pointerdown) then timeupdate 3s later -> isUserInteraction: true
    nowMs += 3000;
    document.dispatchEvent(new Event('pointerdown'));
    video.currentTime = 114;
    video.dispatchEvent(new Event('timeupdate'));
    expect(mockStore.updateProgress).toHaveBeenLastCalledWith(
      'trackVid',
      expect.objectContaining({ currentTimeSec: 114, isUserInteraction: true })
    );

    // Pause -> immediate forceSyncFlush + YOUSUB_RESUME_PUSH_WATCHTIME
    postMessageCalls = [];
    video.currentTime = 120;
    video.dispatchEvent(new Event('pause'));
    expect(mockStore.updateProgress).toHaveBeenLastCalledWith(
      'trackVid',
      expect.objectContaining({ currentTimeSec: 120, forceSyncFlush: true })
    );
    expect(postMessageCalls.some((m) => m?.type === 'YOUSUB_RESUME_PUSH_WATCHTIME')).toBe(true);

    // pagehide -> flushes & pushes
    postMessageCalls = [];
    mockStore.updateProgress.mockClear();
    video.currentTime = 125;
    window.dispatchEvent(new Event('pagehide'));
    expect(mockStore.updateProgress).toHaveBeenCalledWith(
      'trackVid',
      expect.objectContaining({ currentTimeSec: 125, forceSyncFlush: true })
    );
    expect(postMessageCalls.some((m) => m?.type === 'YOUSUB_RESUME_PUSH_WATCHTIME')).toBe(true);

    // visibilitychange hidden -> flushes & pushes
    postMessageCalls = [];
    mockStore.updateProgress.mockClear();
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(mockStore.updateProgress).toHaveBeenCalled();
    expect(postMessageCalls.some((m) => m?.type === 'YOUSUB_RESUME_PUSH_WATCHTIME')).toBe(true);
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });

    dateSpy.mockRestore();
  });

  test('relays YOUSUB_RESUME_LOG messages from MAIN world into Logger, supports addCurrentBookmark/getCurrentState, and cancels cleanly on onLeave()', async () => {
    const video = makeVisibleVideo({ currentTime: 300, duration: 3600 });
    mockStore.getVideoRecord.mockResolvedValue({
      localRecord: {
        videoId: 'bmState1',
        lastTimeSec: 300,
        bookmarks: [{ id: 'b1', timeSec: 120 }],
      },
      syncRecord: null,
      mergedRecord: {
        videoId: 'bmState1',
        lastTimeSec: 300,
        bookmarks: [{ id: 'b1', timeSec: 120 }],
      },
    });

    await PlaybackResume.onEnter('bmState1');
    await flushAsync();

    // Forward MAIN world log event into Logger
    window.dispatchEvent(
      new MessageEvent('message', {
        source: window,
        data: {
          type: 'YOUSUB_RESUME_LOG',
          level: 'INFO',
          tag: 'MainWorldResume',
          msg: '[GUARD_REWRITE]',
          data: { videoId: 'bmState1' },
        },
      })
    );
    expect(mockLogger.log).toHaveBeenCalledWith('INFO', 'MainWorldResume', '[GUARD_REWRITE]', {
      videoId: 'bmState1',
    });

    // Bookmark & getCurrentState
    await PlaybackResume.addCurrentBookmark('Scene 1');
    expect(mockStore.addBookmark).toHaveBeenCalledWith(
      'bmState1',
      expect.objectContaining({ timeSec: 300, label: 'Scene 1', durationSec: 7200 })
    );

    const state = await PlaybackResume.getCurrentState();
    expect(state.videoId).toBe('bmState1');
    expect(state.currentTimeSec).toBe(300);

    // onLeave detaches listeners & resets state
    PlaybackResume.onLeave();
    mockStore.updateProgress.mockClear();
    video.dispatchEvent(new Event('pause'));
    expect(mockStore.updateProgress).not.toHaveBeenCalled();
    expect(await PlaybackResume.seekTo(100)).toBe(false);
  });

  test('Sleep Timer counts down, fades volume over 5s, pauses, restores volume, and drops "Sleep stop" bookmark (Phase 87)', async () => {
    jest.useFakeTimers();
    const video = makeVisibleVideo({ currentTime: 1850, duration: 7200, paused: false });
    let vol = 0.8;
    Object.defineProperty(video, 'volume', {
      configurable: true,
      get: () => vol,
      set: (v) => {
        vol = v;
      },
    });
    video.pause = jest.fn();

    await PlaybackResume.onEnter('sleepVid1');
    // Flush initial async setup under fake timers cleanly
    for (let i = 0; i < 15; i++) await Promise.resolve();

    const changes = [];
    const unsub = PlaybackResume.onSleepTimerChange((st) => changes.push(st));

    const armed = PlaybackResume.setSleepTimer(1); // 60 seconds
    expect(armed.active).toBe(true);
    expect(armed.remainingSec).toBe(60);
    expect(armed.badgeText).toBe('01:00');

    // Advance 59s -> still active, not fading
    jest.advanceTimersByTime(59000);
    expect(PlaybackResume.getSleepTimerState().isFading).toBe(false);
    expect(vol).toBe(0.8);

    // Advance 1s -> hits 60s -> begins 5s fade
    jest.advanceTimersByTime(1000);
    expect(PlaybackResume.getSleepTimerState().isFading).toBe(true);

    // Mid-fade after 2.5s (5 steps of 500ms) -> volume halved smoothly
    jest.advanceTimersByTime(2500);
    expect(vol).toBeCloseTo(0.4, 2);
    expect(video.pause).not.toHaveBeenCalled();

    // Finish fade (remaining 2.5s) -> paused, volume restored, flushed & Sleep stop bookmark added
    jest.advanceTimersByTime(2500);
    for (let i = 0; i < 10; i++) await Promise.resolve();

    expect(video.pause).toHaveBeenCalledTimes(1);
    expect(vol).toBeCloseTo(0.8, 2);
    expect(mockStore.addBookmark).toHaveBeenCalledWith(
      'sleepVid1',
      expect.objectContaining({ timeSec: 1850, label: 'Sleep stop' })
    );
    expect(mockOverlay.showStatus).toHaveBeenCalledWith(
      expect.stringContaining('Sleep stop'),
      'info',
      7000,
      expect.objectContaining({ id: 'sleep-timer-stop' })
    );
    expect(PlaybackResume.getSleepTimerState().active).toBe(false);
    unsub();
    jest.useRealTimers();
  });

  test('Sleep Timer aborts fade and restores volume when user interacts or cancels (Phase 87)', async () => {
    jest.useFakeTimers();
    const video = makeVisibleVideo({ currentTime: 900, duration: 7200, paused: false });
    let vol = 0.7;
    Object.defineProperty(video, 'volume', {
      configurable: true,
      get: () => vol,
      set: (v) => {
        vol = v;
      },
    });
    video.pause = jest.fn();

    await PlaybackResume.onEnter('sleepAbort1');
    for (let i = 0; i < 15; i++) await Promise.resolve();

    PlaybackResume.setSleepTimer(1);
    jest.advanceTimersByTime(60000); // enter fade
    jest.advanceTimersByTime(1500); // 3 fade steps -> volume drops below 0.7
    expect(vol).toBeLessThan(0.7);

    // User taps screen during fade -> cancels fade immediately & restores original volume
    document.dispatchEvent(new Event('pointerdown'));
    expect(PlaybackResume.getSleepTimerState().active).toBe(false);
    expect(vol).toBeCloseTo(0.7, 2);
    jest.advanceTimersByTime(5000);
    expect(video.pause).not.toHaveBeenCalled();

    jest.useRealTimers();
  });

  test('restores saved playback speed, persists manual ratechange, and enforces A-B Repeat Loop (Phase 88)', async () => {
    window.__testProbeOverride = {
      accountStartSec: 0,
      watchtimeBaseUrl: 'https://www.youtube.com/api/stats/watchtime?docid=abVid1',
      durationSec: 3600,
      isLive: false,
      title: 'Shadowing Practice',
      channelName: 'Podcast Channel',
    };
    mockStore.resolvePreferredSpeed.mockResolvedValueOnce(1.25);

    const video = makeVisibleVideo({ currentTime: 50, duration: 3600, paused: false });
    let rate = 1.0;
    Object.defineProperty(video, 'playbackRate', {
      configurable: true,
      get: () => rate,
      set: (v) => {
        rate = v;
      },
    });

    await PlaybackResume.onEnter('abVid1');
    await flushAsync();

    // Restored channel speed without triggering savePlaybackSpeed
    expect(rate).toBe(1.25);
    expect(mockStore.savePlaybackSpeed).not.toHaveBeenCalled();

    // User manually changes speed -> saved
    rate = 1.5;
    video.dispatchEvent(new Event('ratechange'));
    expect(mockStore.savePlaybackSpeed).toHaveBeenCalledWith('abVid1', 1.5, {
      channelName: 'Podcast Channel',
      title: 'Shadowing Practice',
      durationSec: 3600,
    });

    // A-B Repeat Loop: set A=20s, B=30s -> timeupdate at 31s jumps back to 20s
    PlaybackResume.setLoopPointA(20);
    PlaybackResume.setLoopPointB(30);
    expect(PlaybackResume.getLoopState()).toEqual({ active: true, pointA: 20, pointB: 30 });

    video.currentTime = 31;
    video.dispatchEvent(new Event('timeupdate'));
    expect(video.currentTime).toBe(20);

    PlaybackResume.clearLoop();
    expect(PlaybackResume.getLoopState()).toEqual({ active: false, pointA: null, pointB: null });
    delete window.__testProbeOverride;
  });

  test('omits quick-jump toast actions when resumeQuickJumps feature toggle is false', async () => {
    chrome.storage.local.store = { yousub_feature_toggles: { resumeQuickJumps: false } };
    const video = makeVisibleVideo({ currentTime: 0, duration: 7200 });
    mockResolveResumeTarget.mockReturnValue({
      shouldResume: true,
      targetSec: 1800,
      rawTargetSec: 1803,
      source: 'local',
      mergedRecord: { videoId: 'noQj1', lastTimeSec: 1803 },
      alternatives: { furthestSec: 2400, lastInteractionSec: 1200, accountSec: null },
    });

    await PlaybackResume.onEnter('noQj1');
    await flushAsync();

    expect(video.currentTime).toBe(1800);
    expect(mockOverlay.showStatus).toHaveBeenCalledWith(
      expect.stringContaining('30:00'),
      'info',
      6500,
      expect.objectContaining({
        id: 'playback-resume',
        actions: [],
      })
    );
    chrome.storage.local.store = {};
  });

  test('ignores reload shortcuts (F5/Ctrl+R), preserves Last Active on pagehide/visibilitychange, and skips synthetic auto-seek seeked writes', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(100000));
    const video = makeVisibleVideo({ currentTime: 0, duration: 7200, paused: false });
    mockResolveResumeTarget.mockReturnValueOnce({
      shouldResume: true,
      targetSec: 1800,
      rawTargetSec: 1803,
      source: 'local',
      mergedRecord: { videoId: 'guardVid1', lastTimeSec: 600, furthestTimeSec: 1803 },
      alternatives: {
        lastSec: 600,
        furthestSec: 1803,
        lastInteractionSec: 400,
        accountSec: null,
      },
    });

    await PlaybackResume.onEnter('guardVid1');
    await flushAsync();

    // Synthetic seeked while isAutoSeeking=true must NOT overwrite Last with 1800
    mockStore.updateProgress.mockClear();
    video.dispatchEvent(new Event('seeked'));
    expect(mockStore.updateProgress).not.toHaveBeenCalled();

    // Finish auto-seek + 3s post-resume settle window
    jest.advanceTimersByTime(3100);

    // Pressing F5 / Ctrl+R followed by visibilitychange / pagehide must NOT mark interaction
    const f5Evt = new KeyboardEvent('keydown', { key: 'F5' });
    const ctrlREvt = new KeyboardEvent('keydown', { key: 'r', ctrlKey: true });
    document.dispatchEvent(f5Evt);
    document.dispatchEvent(ctrlREvt);

    video.currentTime = 1804;
    window.dispatchEvent(new Event('pagehide'));
    expect(mockStore.updateProgress).toHaveBeenCalledWith(
      'guardVid1',
      expect.objectContaining({
        currentTimeSec: 1804,
        isUserInteraction: false,
        forceSyncFlush: true,
      })
    );

    // Genuine manual seeked after auto-seek settles DOES mark interaction
    mockStore.updateProgress.mockClear();
    video.currentTime = 950;
    video.dispatchEvent(new Event('seeked'));
    expect(mockStore.updateProgress).toHaveBeenCalledWith(
      'guardVid1',
      expect.objectContaining({
        currentTimeSec: 950,
        isUserInteraction: true,
        forceSyncFlush: true,
      })
    );
  });

  test('detaches listeners silently without WARN/ERROR spam when extension context is invalidated (Phase 92)', async () => {
    const video = makeVisibleVideo({ currentTime: 100, duration: 7200, paused: false });
    await PlaybackResume.onEnter('zombieVid1');
    await flushAsync();

    // Case 1: updateProgress rejects with Extension context invalidated -> onLeave detaches video listeners
    mockStore.updateProgress.mockRejectedValueOnce(new Error('Extension context invalidated.'));
    video.currentTime = 120;
    video.dispatchEvent(new Event('pause'));
    await flushAsync();

    mockStore.updateProgress.mockClear();
    video.currentTime = 140;
    video.dispatchEvent(new Event('pause'));
    expect(mockStore.updateProgress).not.toHaveBeenCalled();
    expect(mockLogger.warn).not.toHaveBeenCalled();
    expect(mockLogger.error).not.toHaveBeenCalled();

    // Case 2: chrome.runtime.id becomes undefined -> next event detaches immediately before calling store
    await PlaybackResume.onEnter('zombieVid2');
    await flushAsync();
    const origId = chrome.runtime.id;
    chrome.runtime.id = undefined;
    try {
      mockStore.updateProgress.mockClear();
      video.currentTime = 200;
      video.dispatchEvent(new Event('pause'));
      expect(mockStore.updateProgress).not.toHaveBeenCalled();
      expect(await PlaybackResume.seekTo(50)).toBe(false);
    } finally {
      chrome.runtime.id = origId;
    }
  });

  test('keeps tracking progress even when showStatus throws on Firefox Trusted Types during resume toast', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(200000));

    const video = makeVisibleVideo({ currentTime: 0, duration: 10722, paused: false });
    mockOverlay.showStatus.mockImplementationOnce(() => {
      throw new TypeError('TrustedHTML assignment is required');
    });
    mockStore.getVideoRecord.mockResolvedValueOnce({
      localRecord: { videoId: 'ffMobile1', lastTimeSec: 3874, furthestTimeSec: 3874 },
      syncRecord: null,
      mergedRecord: {
        videoId: 'ffMobile1',
        lastTimeSec: 3874,
        furthestTimeSec: 3874,
        durationSec: 10722,
      },
    });
    mockResolveResumeTarget.mockReturnValueOnce({
      shouldResume: true,
      targetSec: 3871,
      rawTargetSec: 3874,
      source: 'local',
      mergedRecord: { videoId: 'ffMobile1', lastTimeSec: 3874, furthestTimeSec: 3874 },
      alternatives: {
        lastSec: 3874,
        furthestSec: 3874,
        lastInteractionSec: null,
        accountSec: null,
      },
    });

    await PlaybackResume.onEnter('ffMobile1');
    await flushAsync();

    // Auto-seek succeeded and toast error was caught as WARN, NOT fatal onEnter ERROR
    expect(video.currentTime).toBe(3871);
    expect(mockLogger.error).not.toHaveBeenCalled();

    // Advance past auto-seek guard + 3s throttle -> timeupdate MUST persist 2:03:04 (7384s)!
    jest.advanceTimersByTime(3500);
    video.currentTime = 7384;
    video.dispatchEvent(new Event('timeupdate'));
    expect(mockStore.updateProgress).toHaveBeenCalledWith(
      'ffMobile1',
      expect.objectContaining({
        currentTimeSec: 7384,
        durationSec: 10722,
      })
    );
    jest.useRealTimers();
  });

  test('re-binds automatically when m.youtube.com replaces the <video> element and flushes live progress on getCurrentState()', async () => {
    mockStore.resolvePreferredSpeed.mockResolvedValueOnce(1.25);

    const playerWrap = document.createElement('div');
    playerWrap.id = 'player-container-id';
    document.body.appendChild(playerWrap);

    const oldVideo = makeVisibleVideo({ currentTime: 90, duration: 93, paused: false });
    playerWrap.appendChild(oldVideo);
    window.__testProbeOverride = {
      accountStartSec: 0,
      watchtimeBaseUrl: '',
      durationSec: 0, // simulate MWEB playlist transition probe timeout with stale 93s video
      isLive: false,
      title: 'Playlist Ep 2',
      channelName: 'TV Audiocv',
    };
    mockStore.getSettings.mockResolvedValue({
      enabled: true,
      rewindSec: 3,
      minDurationSec: 180,
      syncEnabled: true,
      preventCompletionReset: true,
      rememberPlaybackSpeed: true,
    });

    await PlaybackResume.onEnter('mwebSwapVid');
    await flushAsync();

    // MWEB tears down oldVideo and mounts replacement <video> for the 2:58:42 episode
    playerWrap.removeChild(oldVideo);
    const newVideo = makeVisibleVideo({ currentTime: 7384, duration: 10722, paused: false });
    let newRate = 1.0;
    Object.defineProperty(newVideo, 'playbackRate', {
      configurable: true,
      get: () => newRate,
      set: (v) => {
        newRate = v;
      },
    });
    playerWrap.replaceChildren(newVideo);
    newVideo.dispatchEvent(new Event('loadedmetadata'));

    // Saved 1.25x speed carried over to replacement video & pause flushes new 7384s timestamp
    expect(newRate).toBe(1.25);
    newVideo.dispatchEvent(new Event('pause'));
    expect(mockStore.updateProgress).toHaveBeenCalledWith(
      'mwebSwapVid',
      expect.objectContaining({
        currentTimeSec: 7384,
        durationSec: 10722,
        forceSyncFlush: true,
      })
    );

    // Opening Mobile Drawer (getCurrentState) flushes live progress when ahead of stored record by >= 3s
    mockStore.updateProgress.mockResolvedValueOnce({
      videoId: 'mwebSwapVid',
      lastTimeSec: 7450,
      furthestTimeSec: 7450,
      durationSec: 10722,
    });
    mockStore.getVideoRecord.mockResolvedValueOnce({
      localRecord: { videoId: 'mwebSwapVid', lastTimeSec: 7384, furthestTimeSec: 7384 },
      syncRecord: null,
      mergedRecord: { videoId: 'mwebSwapVid', lastTimeSec: 7384, furthestTimeSec: 7384 },
    });
    newVideo.currentTime = 7450;
    const liveState = await PlaybackResume.getCurrentState();
    expect(liveState.currentTimeSec).toBe(7450);
    expect(liveState.playbackRate).toBe(1.25);
    expect(liveState.record.lastTimeSec).toBe(7450);
  });

  test('binds primary player <video> in hidden background tabs for YouTube Premium background playback', async () => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    try {
      const playerWrap = document.createElement('div');
      playerWrap.id = 'player-container-id';
      const hiddenVideo = document.createElement('video');
      hiddenVideo.className = 'html5-main-video';
      Object.defineProperty(hiddenVideo, 'offsetWidth', { configurable: true, value: 0 });
      Object.defineProperty(hiddenVideo, 'offsetHeight', { configurable: true, value: 0 });
      Object.defineProperty(hiddenVideo, 'currentTime', {
        configurable: true,
        writable: true,
        value: 420,
      });
      Object.defineProperty(hiddenVideo, 'duration', { configurable: true, value: 10722 });
      Object.defineProperty(hiddenVideo, 'paused', { configurable: true, value: false });
      playerWrap.appendChild(hiddenVideo);
      document.body.appendChild(playerWrap);

      await PlaybackResume.onEnter('bgPremVid');
      await flushAsync();

      hiddenVideo.currentTime = 450;
      hiddenVideo.dispatchEvent(new Event('timeupdate'));
      expect(mockStore.updateProgress).toHaveBeenCalledWith(
        'bgPremVid',
        expect.objectContaining({
          currentTimeSec: 450,
          durationSec: 10722,
        })
      );
    } finally {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    }
  });

  test('activates auto-resume & tracking even when <video> mounts 45s later on Firefox Mobile autoplay-blocked poster', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(300000));

    window.__testProbeOverride = {
      accountStartSec: 0,
      watchtimeBaseUrl: '',
      durationSec: 10722,
      isLive: false,
      title: 'Delayed Poster Video',
      channelName: 'Audiobook VN',
    };
    mockStore.getVideoRecord.mockResolvedValue({
      localRecord: { videoId: 'latePoster1', lastTimeSec: 3874, furthestTimeSec: 3874 },
      syncRecord: null,
      mergedRecord: {
        videoId: 'latePoster1',
        lastTimeSec: 3874,
        furthestTimeSec: 3874,
        durationSec: 10722,
      },
    });
    mockResolveResumeTarget.mockReturnValue({
      shouldResume: true,
      targetSec: 3871,
      rawTargetSec: 3874,
      source: 'local',
      mergedRecord: { videoId: 'latePoster1', lastTimeSec: 3874, furthestTimeSec: 3874 },
      alternatives: {
        lastSec: 3874,
        furthestSec: 3874,
        lastInteractionSec: null,
        accountSec: null,
      },
    });

    // Enter page with NO <video> mounted yet (MWEB tap-to-play thumbnail poster)
    const enterPromise = PlaybackResume.onEnter('latePoster1');
    await jest.advanceTimersByTimeAsync(3000);
    await enterPromise;

    // Even before <video> mounts, getCurrentState already knows durationSec from probe
    const prePlayState = await PlaybackResume.getCurrentState();
    expect(prePlayState.durationSec).toBe(10722);

    // 45 seconds later (well past old 10s timeout!), user taps Play and MWEB mounts <video>
    await jest.advanceTimersByTimeAsync(45000);
    const lateVideo = makeVisibleVideo({ currentTime: 0, duration: 10722, paused: false });
    lateVideo.dispatchEvent(new Event('loadedmetadata'));
    await flushAsync(20);

    // Deferred activation auto-seeked to 3871 and attached live listeners!
    expect(lateVideo.currentTime).toBe(3871);

    await jest.advanceTimersByTimeAsync(3500);
    lateVideo.currentTime = 4200;
    lateVideo.dispatchEvent(new Event('timeupdate'));
    expect(mockStore.updateProgress).toHaveBeenCalledWith(
      'latePoster1',
      expect.objectContaining({
        currentTimeSec: 4200,
        durationSec: 10722,
      })
    );
    jest.useRealTimers();
  });

  test('activates tracking dynamically without page reload when Auto: OFF is toggled back to Auto: ON', async () => {
    const video = makeVisibleVideo({ currentTime: 250, duration: 3600, paused: false });

    // Enter while Auto: OFF
    mockStore.getSettings.mockResolvedValue({
      enabled: false,
      rewindSec: 3,
      minDurationSec: 60,
      syncEnabled: true,
      preventCompletionReset: true,
    });
    await PlaybackResume.onEnter('toggleLiveVid');
    await flushAsync();

    // Live video metrics are still exposed to Drawer/Popup while Auto: OFF, without saving
    const offState = await PlaybackResume.getCurrentState();
    expect(offState.currentTimeSec).toBe(250);
    expect(offState.durationSec).toBe(3600);
    expect(mockStore.updateProgress).not.toHaveBeenCalled();

    // User flips Auto: ON in Mobile Drawer -> storage.onChanged activates session immediately
    mockStore.getSettings.mockResolvedValue({
      enabled: true,
      rewindSec: 3,
      minDurationSec: 60,
      syncEnabled: true,
      preventCompletionReset: true,
    });
    chrome.storage.onChanged._listeners.forEach((fn) =>
      fn({ yousub_resume_settings: { newValue: { enabled: true, minDurationSec: 60 } } }, 'local')
    );
    await flushAsync(20);

    video.currentTime = 280;
    video.dispatchEvent(new Event('pause'));
    expect(mockStore.updateProgress).toHaveBeenCalledWith(
      'toggleLiveVid',
      expect.objectContaining({
        currentTimeSec: 280,
        forceSyncFlush: true,
      })
    );
  });
});
