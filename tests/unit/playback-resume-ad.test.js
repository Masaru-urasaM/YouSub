import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';

/**
 * D10 (Decision 41): a video ad plays in the player's own <video>. Its time and duration
 * must never reach the saved position, and the resume must not seek the ad.
 * Measured on 2026-12-23: a 64.7 s ad left furthestTimeSec 62.7 on a video played for 25 s.
 */
const mockLogger = Object.fromEntries(
  ['log', 'info', 'warn', 'error', 'debug', 'trace'].map((k) => [k, jest.fn()])
);
const mockOverlay = { showStatus: jest.fn(), clearStatus: jest.fn() };
const mockStore = {
  getSettings: jest.fn(),
  getVideoRecord: jest.fn(),
  updateProgress: jest.fn(() => Promise.resolve({})),
  addBookmark: jest.fn(() => Promise.resolve({ bookmarks: [] })),
  savePlaybackSpeed: jest.fn(() => Promise.resolve({})),
  resolvePreferredSpeed: jest.fn(() => Promise.resolve(null)),
};
const mockResolveResumeTarget = jest.fn();

jest.unstable_mockModule('../../src/shared/logger.js', () => ({ Logger: mockLogger }));
jest.unstable_mockModule('../../src/content/overlay.js', () => ({ Overlay: mockOverlay }));
jest.unstable_mockModule('../../src/shared/playback-resume-store.js', () => ({
  PlaybackResumeStore: mockStore,
  resolveResumeTarget: mockResolveResumeTarget,
  formatTimestamp: (sec) => `${sec}s`,
  formatCountdown: (sec) => `${sec}s`,
}));

const { PlaybackResume } = await import('../../src/content/playback-resume.js');

const MAIN_DURATION = 7200;
const AD_DURATION = 65;
const noResume = {
  shouldResume: false,
  targetSec: 0,
  rawTargetSec: 0,
  source: 'none',
  alternatives: { furthestSec: null, lastInteractionSec: null, accountSec: null },
};
const resumeAt = (sec) => ({
  ...noResume,
  shouldResume: true,
  targetSec: sec - 3,
  rawTargetSec: sec,
  source: 'local',
});

describe('PlaybackResume during an ad (D10)', () => {
  let player;
  let video;
  let clip; // what the shared <video> element currently plays
  let seeks;
  let posted;
  let postSpy;

  const emit = (type) => video.dispatchEvent(new Event(type));
  const advance = (ms) => jest.advanceTimersByTimeAsync(ms);
  const startAd = (time = 0) => {
    player.classList.add('ad-created', 'ad-showing', 'ad-interrupting');
    clip = { time, duration: AD_DURATION };
  };
  const endAd = (time = 0) => {
    player.classList.remove('ad-showing', 'ad-interrupting');
    clip = { time, duration: MAIN_DURATION };
    emit('durationchange');
  };
  const playTo = async (time) => {
    clip.time = time;
    await advance(3100); // past the 3 s save throttle
    emit('timeupdate');
  };
  const savedTimes = () => mockStore.updateProgress.mock.calls.map((c) => c[1].currentTimeSec);
  const pushes = () => posted.filter((m) => m.type === 'YOUSUB_RESUME_PUSH_WATCHTIME');
  const guards = () => posted.filter((m) => m.type === 'YOUSUB_RESUME_SET_GUARD');
  const enter = async () => {
    const entering = PlaybackResume.onEnter('vid1');
    await advance(0);
    return entering;
  };

  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    PlaybackResume.destroy();
    document.body.innerHTML = '';
    window.history.pushState({}, '', '/watch?v=vid1');

    player = document.createElement('div');
    player.id = 'movie_player';
    player.className = 'html5-video-player';
    video = document.createElement('video');
    clip = { time: 0, duration: MAIN_DURATION };
    seeks = [];
    Object.defineProperty(video, 'offsetWidth', { value: 640 });
    Object.defineProperty(video, 'duration', { get: () => clip.duration });
    Object.defineProperty(video, 'paused', { value: false });
    Object.defineProperty(video, 'currentTime', {
      get: () => clip.time,
      set: (v) => {
        seeks.push({ to: v, onAd: player.classList.contains('ad-showing') });
        clip.time = v;
      },
    });
    video.pause = jest.fn();
    player.appendChild(video);
    document.body.appendChild(player);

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
    mockStore.resolvePreferredSpeed.mockResolvedValue(null);
    mockResolveResumeTarget.mockReturnValue(noResume);
    posted = [];
    postSpy = jest.spyOn(window, 'postMessage').mockImplementation((msg) => {
      posted.push(msg);
      if (msg.type !== 'YOUSUB_RESUME_PROBE_PLAYER') return;
      window.dispatchEvent(
        new MessageEvent('message', {
          source: window,
          data: {
            type: 'YOUSUB_RESUME_PLAYER_DATA',
            requestId: msg.requestId,
            durationSec: MAIN_DURATION,
            title: 'Audiobook',
          },
        })
      );
    });
  });

  afterEach(() => {
    PlaybackResume.destroy();
    postSpy.mockRestore();
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  test('a long pre-roll ad is never saved or pushed, and tracking starts with the video', async () => {
    startAd(1);
    enter();
    await advance(0);
    await playTo(30);
    emit('pause');
    emit('seeked');
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('pagehide'));
    await playTo(62);
    expect(savedTimes()).toEqual([]);
    expect(pushes()).toEqual([]);

    endAd(0);
    await advance(1000);
    await playTo(12);
    expect(savedTimes()).toEqual([12]);
    expect(mockStore.updateProgress.mock.calls[0][1].durationSec).toBe(MAIN_DURATION);
  });

  test('a mid-roll ad keeps the position; leaving the page during it saves the video, not the ad', async () => {
    await enter();
    await playTo(600);
    expect(savedTimes()).toEqual([600]);

    startAd(0);
    emit('durationchange');
    await playTo(45);
    expect(savedTimes()).toEqual([600]);

    window.dispatchEvent(new Event('pagehide'));
    expect(savedTimes()).toEqual([600, 600]);
    expect(pushes().at(-1)).toMatchObject({ currentTimeSec: 600, durationSec: MAIN_DURATION });
  });

  test('the resume waits for the ad, then seeks the video', async () => {
    mockStore.getVideoRecord.mockResolvedValue({
      localRecord: {},
      syncRecord: null,
      mergedRecord: { lastTimeSec: 1000, furthestTimeSec: 1000, durationSec: MAIN_DURATION },
    });
    mockResolveResumeTarget.mockReturnValue(resumeAt(1000));
    startAd(1);
    const entering = enter();
    await advance(30000);
    expect(seeks).toEqual([]);
    expect(mockOverlay.showStatus).not.toHaveBeenCalled();
    // The 0:00 guard must outlive the ad: it is needed when the video itself starts.
    expect(guards().at(-1).guardDurationMs).toBeGreaterThan(60000);

    endAd(0);
    await advance(1000);
    await entering;
    expect(seeks).toEqual([{ to: 997, onAd: false }]);
    expect(guards().at(-1).guardDurationMs).toBe(15000);
    expect(mockOverlay.showStatus).toHaveBeenCalledTimes(1);
  });

  test('two ads in a row count as one: a moment without the ad class does not start the resume', async () => {
    mockResolveResumeTarget.mockReturnValue(resumeAt(1000));
    startAd(1);
    enter();
    await advance(400);
    player.classList.remove('ad-showing', 'ad-interrupting');
    await advance(200);
    startAd(0);
    await advance(2000);
    expect(seeks).toEqual([]);
    endAd(0);
    await advance(1000);
    expect(seeks).toEqual([{ to: 997, onAd: false }]);
  });

  test('leaving the video during the ad cancels the waiting resume', async () => {
    mockResolveResumeTarget.mockReturnValue(resumeAt(1000));
    startAd(1);
    enter();
    await advance(400);
    PlaybackResume.onLeave();
    endAd(0);
    await advance(2000);
    expect(seeks).toEqual([]);
  });

  test('a position picked during the ad is saved now, applied after it, and beats the resume', async () => {
    mockResolveResumeTarget.mockReturnValue(resumeAt(1000));
    startAd(1);
    enter();
    await advance(100);
    await PlaybackResume.seekTo(300);
    await PlaybackResume.seekTo(500); // the latest choice wins
    expect(seeks).toEqual([]);
    expect(savedTimes()).toEqual([300, 500]);

    endAd(0);
    await advance(1000);
    expect(seeks).toEqual([{ to: 500, onAd: false }]);
  });

  test('a position picked right after the ad beats the waiting resume and an older pick', async () => {
    mockResolveResumeTarget.mockReturnValue(resumeAt(1000));
    startAd(1);
    enter();
    await advance(100);
    await PlaybackResume.seekTo(300);
    await advance(100);
    endAd(0);
    await PlaybackResume.seekTo(900); // before the 200 ms polls have seen the end of the ad
    await advance(2000);
    expect(seeks).toEqual([{ to: 900, onAd: false }]);
  });

  test('an ad that starts right after the resume seek is not sought; the video is, afterwards', async () => {
    mockResolveResumeTarget.mockReturnValue(resumeAt(1000));
    await enter();
    expect(seeks).toEqual([{ to: 997, onAd: false }]);
    startAd(0);
    emit('loadedmetadata');
    await advance(20000);
    expect(seeks).toHaveLength(1);
    endAd(0);
    await advance(1000);
    expect(seeks).toEqual([
      { to: 997, onAd: false },
      { to: 997, onAd: false },
    ]);
    expect(mockOverlay.showStatus).toHaveBeenCalledTimes(1);
  });

  test('the last frame of an ad is not saved when its class goes before its clip', async () => {
    startAd(64);
    enter();
    await playTo(64.7);
    player.classList.remove('ad-showing', 'ad-interrupting');
    emit('timeupdate');
    emit('pause');
    expect(savedTimes()).toEqual([]);
  });

  test('turning Auto-Resume off during the ad stops the waiting resume', async () => {
    const onChanged = jest.spyOn(chrome.storage.onChanged, 'addListener');
    mockResolveResumeTarget.mockReturnValue(resumeAt(1000));
    startAd(1);
    enter();
    await advance(400);
    for (const [listener] of onChanged.mock.calls) {
      listener({ yousub_resume_settings: { newValue: { enabled: false } } }, 'local');
    }
    expect(onChanged).toHaveBeenCalled();
    onChanged.mockRestore();
    endAd(0);
    await advance(1000);
    expect(seeks).toEqual([]);
  });

  test('bookmarks, A-B points and the state use the video position, not the ad position', async () => {
    startAd(20);
    enter();
    await advance(100);
    expect(await PlaybackResume.addCurrentBookmark('too early')).toBeNull();
    expect(mockStore.addBookmark).not.toHaveBeenCalled();
    PlaybackResume.onLeave();

    endAd(0);
    await enter();
    await playTo(600);
    mockStore.updateProgress.mockClear();
    startAd(20);
    await PlaybackResume.addCurrentBookmark('note');
    expect(mockStore.addBookmark).toHaveBeenCalledWith(
      'vid1',
      expect.objectContaining({ timeSec: 600, durationSec: MAIN_DURATION })
    );
    expect(PlaybackResume.setLoopPointA()).toMatchObject({ pointA: 600 });
    const state = await PlaybackResume.getCurrentState();
    expect(state).toMatchObject({ currentTimeSec: 600, durationSec: MAIN_DURATION });
    expect(mockStore.updateProgress).not.toHaveBeenCalled();
  });

  test('an A-B loop never seeks an ad', async () => {
    await enter();
    PlaybackResume.setLoopPointA(10);
    PlaybackResume.setLoopPointB(20);
    startAd(0);
    await playTo(30);
    expect(seeks).toEqual([]);
  });

  test('the sleep timer bookmarks the video position when it ends during an ad', async () => {
    await enter();
    await playTo(600);
    startAd(5);
    PlaybackResume.setSleepTimer(0.05);
    await advance(10000);
    expect(video.pause).toHaveBeenCalled();
    expect(mockStore.addBookmark).toHaveBeenCalledWith(
      'vid1',
      expect.objectContaining({ timeSec: 600, label: 'Sleep stop' })
    );
  });

  test("the saved speed is applied to the video, not the ad, and the ad's speed is not saved", async () => {
    mockStore.resolvePreferredSpeed.mockResolvedValue(1.5);
    startAd(1);
    enter();
    await advance(400);
    expect(video.playbackRate).toBe(1);
    emit('ratechange');
    expect(mockStore.savePlaybackSpeed).not.toHaveBeenCalled();

    endAd(0);
    await advance(1000);
    emit('timeupdate');
    expect(video.playbackRate).toBe(1.5);
  });
});
