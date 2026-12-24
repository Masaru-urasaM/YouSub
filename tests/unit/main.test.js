import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';

/**
 * Unit tests for src/content/main.js (addresses DEFERRED D9 + content entry coverage).
 *
 * Top-level side effects in main.js (PageDetector.init, VideoBinder.bind,
 * SubtitleExtractor.extract, SubtitleParser.fetch, Overlay, SyncEngine,
 * RoughTranslateBridge) are mocked via jest.unstable_mockModule BEFORE importing
 * main.js so there are zero leaked DOM observers or timers across suites.
 */

let onEnterCb = null;
let onLeaveCb = null;
let currentVideoId = 'vid-default';

const mockPageDetector = {
  init: jest.fn((enter, leave) => {
    onEnterCb = enter;
    onLeaveCb = leave;
  }),
  getCurrentVideoId: jest.fn(() => currentVideoId),
};

const mockVideoBinder = {
  bind: jest.fn((cb) => cb({ currentTime: 0 })),
};

const mockSubtitleExtractor = {
  extract: jest.fn(),
  destroy: jest.fn(),
};

const mockSubtitleParser = {
  fetch: jest.fn(),
  parseSubtitleFile: jest.fn(),
};

const mockRoughTranslateBridge = {
  translateBatch: jest.fn(),
};

const mockOverlay = {
  destroy: jest.fn(),
  setLoading: jest.fn(),
  show: jest.fn(),
  hide: jest.fn(),
  showStatus: jest.fn(),
  clearStatus: jest.fn(),
  clearTranslationProgress: jest.fn(),
};

const mockSyncEngine = {
  start: jest.fn(),
  stop: jest.fn(),
  updatePartial: jest.fn(),
  updateSubtitles: jest.fn(),
  mergeBatchEntries: jest.fn(),
  getTranslatedCount: jest.fn(() => 0),
  setDualMode: jest.fn(),
  isActive: jest.fn(() => false),
  isDualModeActive: jest.fn(() => false),
  onVideoChange: jest.fn(() => jest.fn()),
};

const mockPlaybackResume = {
  init: jest.fn(),
  onEnter: jest.fn(),
  onLeave: jest.fn(),
  destroy: jest.fn(),
  getCurrentState: jest.fn(() => Promise.resolve({ videoId: 'vid-default', currentTimeSec: 120 })),
  seekTo: jest.fn(() => Promise.resolve(true)),
  addCurrentBookmark: jest.fn(() => Promise.resolve({ videoId: 'vid-default', bookmarks: [] })),
  setSleepTimer: jest.fn(() => ({ active: true, remainingSec: 900, badgeText: '15:00' })),
  cancelSleepTimer: jest.fn(() => ({ active: false, remainingSec: 0, badgeText: '' })),
  getSleepTimerState: jest.fn(() => ({ active: false, remainingSec: 0, badgeText: '' })),
  onSleepTimerChange: jest.fn(() => jest.fn()),
  setLoopPointA: jest.fn(() => ({ active: false, pointA: 45, pointB: null })),
  setLoopPointB: jest.fn(() => ({ active: true, pointA: 45, pointB: 90 })),
  clearLoop: jest.fn(() => ({ active: false, pointA: null, pointB: null })),
  getLoopState: jest.fn(() => ({ active: false, pointA: null, pointB: null })),
};

const mockMobileDrawer = {
  init: jest.fn(),
  onEnter: jest.fn(),
  onLeave: jest.fn(),
  destroy: jest.fn(),
  setTranslationActive: jest.fn(),
  setDualMode: jest.fn(),
  setSourceMode: jest.fn(),
  setBadgeText: jest.fn(),
  refresh: jest.fn(),
  registerAddon: jest.fn(),
};

const mockShortsController = {
  init: jest.fn(),
  onEnter: jest.fn(),
  applyQuality: jest.fn((q) =>
    Promise.resolve({ supported: true, appliedQuality: q, availableLevels: ['hd1080', 'hd720'] })
  ),
  getState: jest.fn(() => ({
    isShorts: false,
    videoId: null,
    hideShorts: false,
    preferredQuality: 'auto',
    watchFallbackUrl: '',
  })),
  destroy: jest.fn(),
};

jest.unstable_mockModule('../../src/content/page-detector.js', () => ({
  PageDetector: mockPageDetector,
}));
jest.unstable_mockModule('../../src/content/video-binder.js', () => ({
  VideoBinder: mockVideoBinder,
}));
jest.unstable_mockModule('../../src/content/subtitle-extractor.js', () => ({
  SubtitleExtractor: mockSubtitleExtractor,
}));
jest.unstable_mockModule('../../src/content/subtitle-parser.js', () => ({
  SubtitleParser: mockSubtitleParser,
}));
jest.unstable_mockModule('../../src/content/rough-translate-bridge.js', () => ({
  RoughTranslateBridge: mockRoughTranslateBridge,
}));
jest.unstable_mockModule('../../src/content/overlay.js', () => ({
  Overlay: mockOverlay,
}));
jest.unstable_mockModule('../../src/content/sync-engine.js', () => ({
  SyncEngine: mockSyncEngine,
}));
jest.unstable_mockModule('../../src/content/playback-resume.js', () => ({
  PlaybackResume: mockPlaybackResume,
}));
jest.unstable_mockModule('../../src/content/mobile-drawer.js', () => ({
  MobileDrawer: mockMobileDrawer,
}));
jest.unstable_mockModule('../../src/content/shorts-controller.js', () => ({
  ShortsController: mockShortsController,
}));

const MainModule = await import('../../src/content/main.js');
const { Logger } = await import('../../src/shared/logger.js');

const messageListener = chrome.runtime.onMessage._listeners[0];

const flushMicrotasks = async (turns = 40) => {
  for (let i = 0; i < turns; i++) {
    await Promise.resolve();
  }
};

function makeMockPort() {
  const msgListeners = [];
  const discListeners = [];
  const port = {
    name: 'yousub-stream',
    postMessage: jest.fn(),
    disconnect: jest.fn(),
    onMessage: {
      addListener: jest.fn((fn) => msgListeners.push(fn)),
    },
    onDisconnect: {
      addListener: jest.fn((fn) => discListeners.push(fn)),
    },
    emitMessage: (msg) => msgListeners.forEach((fn) => fn(msg)),
    emitDisconnect: () => discListeners.forEach((fn) => fn()),
  };
  return port;
}

describe('main.js content entry', () => {
  let activePort;

  beforeEach(() => {
    jest.clearAllMocks();
    currentVideoId = 'vid-default';
    chrome.runtime.id = 'mock-extension-id';
    chrome.runtime.lastError = null;
    chrome.storage.local.store = {};
    mockSyncEngine.getTranslatedCount.mockReturnValue(0);
    mockSyncEngine.isActive.mockReturnValue(false);
    mockSyncEngine.isDualModeActive.mockReturnValue(false);
    mockVideoBinder.bind.mockImplementation((cb) => cb({ currentTime: 0 }));

    activePort = makeMockPort();
    chrome.runtime.connect.mockReturnValue(activePort);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  test('registered PageDetector callbacks and a single runtime onMessage listener', () => {
    expect(typeof onEnterCb).toBe('function');
    expect(typeof onLeaveCb).toBe('function');
    expect(typeof messageListener).toBe('function');
  });

  describe('YOUSUB_ROUGH_TRANSLATE message handler (DEFERRED D9)', () => {
    test('returns true, forwards args to RoughTranslateBridge, and preserves length', async () => {
      mockRoughTranslateBridge.translateBatch.mockResolvedValue(['hello', 'world']);
      const sendResponse = jest.fn();

      const keepOpen = messageListener(
        { type: 'YOUSUB_ROUGH_TRANSLATE', texts: ['xin chao', 'the gioi'], src: 'vi', tgt: 'en' },
        {},
        sendResponse
      );

      expect(keepOpen).toBe(true);
      expect(mockRoughTranslateBridge.translateBatch).toHaveBeenCalledWith(
        ['xin chao', 'the gioi'],
        'vi',
        'en'
      );

      await flushMicrotasks();
      expect(sendResponse).toHaveBeenCalledWith({ translations: ['hello', 'world'] });
    });

    test('responds with all-null array of same length when bridge rejects', async () => {
      mockRoughTranslateBridge.translateBatch.mockRejectedValue(new Error('bridge crash'));
      const sendResponse = jest.fn();

      const keepOpen = messageListener(
        { type: 'YOUSUB_ROUGH_TRANSLATE', texts: ['a', 'b', 'c'], src: 'en', tgt: 'vi' },
        {},
        sendResponse
      );

      expect(keepOpen).toBe(true);
      await flushMicrotasks();
      expect(sendResponse).toHaveBeenCalledWith({ translations: [null, null, null] });
    });

    test('handles undefined texts safely on bridge rejection', async () => {
      mockRoughTranslateBridge.translateBatch.mockRejectedValue(new Error('fail'));
      const sendResponse = jest.fn();

      const keepOpen = messageListener(
        { type: 'YOUSUB_ROUGH_TRANSLATE', src: 'en', tgt: 'vi' },
        {},
        sendResponse
      );

      expect(keepOpen).toBe(true);
      await flushMicrotasks();
      expect(sendResponse).toHaveBeenCalledWith({ translations: [] });
    });
  });

  describe('sourceLang threading (DEFERRED D9)', () => {
    const entries = [
      { startMs: 0, endMs: 1000, text: 'Line 1.' },
      { startMs: 1000, endMs: 2000, text: 'Line 2.' },
    ];

    test('DOM-scrape path forwards concrete sourceLang to YOUSUB_TRANSLATE_STREAM', async () => {
      mockSubtitleExtractor.extract.mockImplementation((cb) => {
        cb([{ languageCode: 'en' }], entries, null, 'en');
      });

      messageListener(
        { type: 'YOUSUB_START_TRANSLATION', videoId: 'v1', targetLang: 'vi' },
        {},
        jest.fn()
      );
      await flushMicrotasks();

      expect(activePort.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'YOUSUB_TRANSLATE_STREAM',
          videoId: 'v1',
          sourceLang: 'en',
          targetLang: 'vi',
        })
      );

      activePort.emitMessage({ type: 'COMPLETE', translated: ['D1', 'D2'], fromCache: false });
      await flushMicrotasks();
      expect(mockSyncEngine.updateSubtitles).toHaveBeenCalled();
    });

    test('DOM-scrape path coerces empty sourceLang to "auto"', async () => {
      mockSubtitleExtractor.extract.mockImplementation((cb) => {
        cb([], entries, null, '');
      });

      messageListener(
        { type: 'YOUSUB_START_TRANSLATION', videoId: 'v2', targetLang: 'ja' },
        {},
        jest.fn()
      );
      await flushMicrotasks();

      expect(activePort.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'YOUSUB_TRANSLATE_STREAM',
          sourceLang: 'auto',
          targetLang: 'ja',
        })
      );

      activePort.emitMessage({ type: 'COMPLETE', translated: ['J1', 'J2'], fromCache: true });
      await flushMicrotasks();
      // The progress line on the player says it (Decision 43): no toast over the subtitles.
      expect(mockOverlay.showStatus).not.toHaveBeenCalledWith(
        'Loaded from cache',
        expect.anything(),
        expect.anything()
      );
    });

    test('with the progress line turned off, a toast still tells that the translation is ready', async () => {
      mockOverlay.isTranslationProgressEnabled = jest.fn(() => false);
      try {
        mockSubtitleExtractor.extract.mockImplementation((cb) =>
          cb([{ languageCode: 'en' }], [{ startMs: 0, endMs: 1000, text: 'Line.' }], null, 'en')
        );
        messageListener({ type: 'YOUSUB_START_TRANSLATION', videoId: 'v-off' }, {}, jest.fn());
        await flushMicrotasks();
        activePort.emitMessage({ type: 'COMPLETE', translated: ['J1'] });
        await flushMicrotasks();
        expect(mockOverlay.showStatus).toHaveBeenCalledWith(
          'Translation complete!',
          'success',
          2000
        );
      } finally {
        delete mockOverlay.isTranslationProgressEnabled;
      }
    });

    test('fallback-fetch path prefers manual English track and threads its languageCode', async () => {
      const tracks = [
        { languageCode: 'fr', baseUrl: 'https://example.com/fr', isAutoGenerated: false },
        { languageCode: 'en', baseUrl: 'https://example.com/en-asr', isAutoGenerated: true },
        { languageCode: 'en', baseUrl: 'https://example.com/en-man', isAutoGenerated: false },
      ];
      mockSubtitleExtractor.extract.mockImplementation((cb) => {
        cb(tracks, null, 'no panel', 'auto');
      });
      mockSubtitleParser.fetch.mockResolvedValue(entries);

      messageListener(
        { type: 'YOUSUB_START_TRANSLATION', videoId: 'v3', targetLang: 'vi' },
        {},
        jest.fn()
      );
      await flushMicrotasks();

      expect(mockSubtitleParser.fetch).toHaveBeenCalledWith('https://example.com/en-man');
      expect(activePort.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'YOUSUB_TRANSLATE_STREAM',
          sourceLang: 'en',
        })
      );

      activePort.emitMessage({ type: 'COMPLETE', translated: ['A', 'B'] });
      await flushMicrotasks();
    });

    test('fallback-fetch path selects non-English track and coerces empty languageCode to "auto"', async () => {
      const tracks = [
        { languageCode: '', baseUrl: 'https://example.com/unk', isAutoGenerated: false },
      ];
      mockSubtitleExtractor.extract.mockImplementation((cb) => {
        cb(tracks, null, 'no panel', 'auto');
      });
      mockSubtitleParser.fetch.mockResolvedValue(entries);

      messageListener(
        { type: 'YOUSUB_START_TRANSLATION', videoId: 'v4', targetLang: 'vi' },
        {},
        jest.fn()
      );
      await flushMicrotasks();

      expect(mockSubtitleParser.fetch).toHaveBeenCalledWith('https://example.com/unk');
      expect(activePort.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ sourceLang: 'auto' })
      );

      activePort.emitMessage({ type: 'COMPLETE', translated: ['A', 'B'] });
      await flushMicrotasks();
    });

    test('shows interactive no-subtitles prompt with SRT/VTT import when neither DOM entries nor track fallback produce subtitles', async () => {
      mockSubtitleExtractor.extract.mockImplementation((cb) => {
        cb([], null, 'none', 'auto');
      });
      chrome.runtime.sendMessage.mockImplementation((msg, cb) => {
        if (msg.type === 'YOUSUB_GET_GENERATED_CACHE') cb({ cached: null });
        else if (msg.type === 'YOUSUB_CHECK_GEMINI_AVAILABLE')
          cb({ available: false, hasKey: false });
        else if (cb) cb({ success: true });
      });

      messageListener(
        { type: 'YOUSUB_START_TRANSLATION', videoId: 'v5', targetLang: 'vi' },
        {},
        jest.fn()
      );
      await flushMicrotasks();

      expect(mockOverlay.showStatus).toHaveBeenCalledWith(
        expect.stringContaining('Could not find subtitles'),
        'warning',
        0,
        expect.objectContaining({
          id: 'no-subtitles',
          dismissible: true,
          importLabel: 'Import .srt / .vtt',
          onImportSubtitleFile: expect.any(Function),
        })
      );
      expect(mockOverlay.setLoading).toHaveBeenCalledWith(false);

      // Dropping/importing a valid .srt file parses, translates, and saves generated cache
      const promptOpts = mockOverlay.showStatus.mock.calls.at(-1)[3];
      const importedEntries = [{ startMs: 0, endMs: 1500, text: 'Hello SRT' }];
      mockSubtitleParser.parseSubtitleFile.mockReturnValue(importedEntries);

      promptOpts.onImportSubtitleFile('1\n00:00:00,000 --> 00:00:01,500\nHello SRT\n', 'sub.srt');
      await flushMicrotasks();

      expect(activePort.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'YOUSUB_TRANSLATE_STREAM',
          videoId: 'v5',
          segments: [{ text: 'Hello SRT', startMs: 0 }],
        })
      );

      activePort.emitMessage({ type: 'COMPLETE', translated: ['Xin chao SRT'] });
      await flushMicrotasks();
      expect(chrome.runtime.sendMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'YOUSUB_SAVE_GENERATED_CACHE',
          videoId: 'v5',
          targetLang: 'vi',
        }),
        expect.any(Function)
      );
    });

    test('no-transcript path restores full generated cache, skips Gemini on LIVE, and launches Gemini fallback when available', async () => {
      const listeners = new Map();
      const fakeVideo = {
        currentTime: 0,
        duration: 600,
        addEventListener: jest.fn((evt, fn) => {
          if (!listeners.has(evt)) listeners.set(evt, new Set());
          listeners.get(evt).add(fn);
        }),
        removeEventListener: jest.fn((evt, fn) => listeners.get(evt)?.delete(fn)),
      };
      mockVideoBinder.bind.mockImplementation((cb) => cb(fakeVideo));

      // 1. Full generated cache hit (imported SRT or finished video) restores without Gemini
      mockSubtitleExtractor.extract.mockImplementation((cb) => cb([], null, 'none', 'auto'));
      chrome.runtime.sendMessage.mockImplementation((msg, cb) => {
        if (msg.type === 'YOUSUB_GET_GENERATED_CACHE') {
          cb({
            cached: {
              entries: [{ startMs: 0, endMs: 1000, original: 'Hi', text: 'Chao' }],
              completedBatches: ['all'],
            },
          });
        } else if (cb) cb({});
      });

      messageListener(
        { type: 'YOUSUB_START_TRANSLATION', videoId: 'v-cached', targetLang: 'vi' },
        {},
        jest.fn()
      );
      await flushMicrotasks();
      expect(mockSyncEngine.start).toHaveBeenCalledWith(
        [{ startMs: 0, endMs: 1000, original: 'Hi', text: 'Chao' }],
        fakeVideo
      );

      // 2. LIVE_STREAM_DETECTED skips Gemini fallback and shows SRT prompt
      jest.clearAllMocks();
      mockSubtitleExtractor.extract.mockImplementation((cb) =>
        cb([], null, 'LIVE_STREAM_DETECTED', 'auto')
      );
      chrome.runtime.sendMessage.mockImplementation((msg, cb) => {
        if (msg.type === 'YOUSUB_GET_GENERATED_CACHE') cb({ cached: null });
        else if (cb) cb({});
      });
      messageListener(
        { type: 'YOUSUB_START_TRANSLATION', videoId: 'v-live', targetLang: 'vi' },
        {},
        jest.fn()
      );
      await flushMicrotasks();
      expect(mockOverlay.showStatus).toHaveBeenCalledWith(
        expect.stringContaining('Live streams'),
        'warning',
        0,
        expect.objectContaining({ onImportSubtitleFile: expect.any(Function) })
      );
      expect(mockOverlay.showStatus.mock.calls.at(-1)[3].actions).toBeUndefined();

      // 3. Gemini available launches windowed scheduler, merges batch 0, and handles private video failure
      jest.clearAllMocks();
      const geminiPort = makeMockPort();
      geminiPort.name = 'yousub-gemini-video';
      chrome.runtime.connect.mockReturnValue(geminiPort);

      mockSubtitleExtractor.extract.mockImplementation((cb) => cb([], null, 'none', 'auto'));
      chrome.runtime.sendMessage.mockImplementation((msg, cb) => {
        if (msg.type === 'YOUSUB_GET_GENERATED_CACHE') cb({ cached: null });
        else if (msg.type === 'YOUSUB_CHECK_GEMINI_AVAILABLE')
          cb({ available: true, hasKey: true });
        else if (cb) cb({});
      });

      messageListener(
        { type: 'YOUSUB_START_TRANSLATION', videoId: 'v-gem', targetLang: 'vi' },
        {},
        jest.fn()
      );
      await flushMicrotasks();

      expect(mockSyncEngine.start).toHaveBeenCalledWith([], fakeVideo, { allowEmpty: true });
      const req1 = geminiPort.postMessage.mock.calls[0][0];
      expect(req1.type).toBe('TRANSCRIBE_WINDOW');
      expect(req1.batchIndex).toBe(0);

      geminiPort.emitMessage({
        type: 'BATCH_RESULT',
        requestId: req1.requestId,
        success: true,
        batchIndex: 0,
        entries: [
          { startMs: 1000, endMs: 3000, original: 'Hi', text: 'Chao', isAiGenerated: true },
        ],
      });
      await flushMicrotasks();
      expect(mockSyncEngine.mergeBatchEntries).toHaveBeenCalledWith([
        { startMs: 1000, endMs: 3000, original: 'Hi', text: 'Chao', isAiGenerated: true },
      ]);

      // Batch 1 prefetch starts and fails fatally with private video
      const req2 = geminiPort.postMessage.mock.calls[1][0];
      expect(req2.batchIndex).toBe(1);
      geminiPort.emitMessage({
        type: 'BATCH_RESULT',
        requestId: req2.requestId,
        success: false,
        batchIndex: 1,
        failureReason: 'VIDEO_UNAVAILABLE_OR_PRIVATE',
      });
      await flushMicrotasks();
      expect(mockOverlay.showStatus).toHaveBeenCalledWith(
        expect.stringContaining('private, unlisted, or restricted'),
        'warning',
        0,
        expect.objectContaining({ id: 'no-subtitles', onImportSubtitleFile: expect.any(Function) })
      );

      // 4. Empty/invalid SRT shows warning toast without starting translation
      const lastPromptOpts = mockOverlay.showStatus.mock.calls.at(-1)[3];
      jest.clearAllMocks();
      mockSubtitleParser.parseSubtitleFile.mockReturnValue([]);
      lastPromptOpts.onImportSubtitleFile('bad file', 'bad.srt');
      await flushMicrotasks();
      expect(mockOverlay.showStatus).toHaveBeenCalledWith(
        'No valid subtitle entries found in file',
        'warning',
        4000
      );

      // 5. Partial generated cache restore when Gemini fallback is disabled
      jest.clearAllMocks();
      mockSubtitleExtractor.extract.mockImplementation((cb) => cb([], null, 'none', 'auto'));
      chrome.runtime.sendMessage.mockImplementation((msg, cb) => {
        if (msg.type === 'YOUSUB_GET_GENERATED_CACHE') {
          cb({
            cached: {
              entries: [{ startMs: 0, endMs: 1000, original: 'A', text: 'B' }],
              completedBatches: [0],
            },
          });
        } else if (msg.type === 'YOUSUB_CHECK_GEMINI_AVAILABLE') {
          cb({ available: false, enabled: false, hasKey: true });
        } else if (cb) cb({});
      });
      messageListener(
        { type: 'YOUSUB_START_TRANSLATION', videoId: 'v-partial', targetLang: 'vi' },
        {},
        jest.fn()
      );
      await flushMicrotasks();
      expect(mockSyncEngine.start).toHaveBeenCalledWith(
        [{ startMs: 0, endMs: 1000, original: 'A', text: 'B' }],
        fakeVideo
      );

      // 6. Transient 429 error offers Retry AI button that re-queues batch
      jest.clearAllMocks();
      const retryPort = makeMockPort();
      retryPort.name = 'yousub-gemini-video';
      chrome.runtime.connect.mockReturnValue(retryPort);
      mockSubtitleExtractor.extract.mockImplementation((cb) => cb([], null, 'none', 'auto'));
      chrome.runtime.sendMessage.mockImplementation((msg, cb) => {
        if (msg.type === 'YOUSUB_GET_GENERATED_CACHE') cb({ cached: null });
        else if (msg.type === 'YOUSUB_CHECK_GEMINI_AVAILABLE')
          cb({ available: true, hasKey: true });
        else if (cb) cb({});
      });
      messageListener(
        { type: 'YOUSUB_START_TRANSLATION', videoId: 'v-retry', targetLang: 'vi' },
        {},
        jest.fn()
      );
      await flushMicrotasks();
      const firstReq = retryPort.postMessage.mock.calls[0][0];
      retryPort.emitMessage({
        type: 'BATCH_RESULT',
        requestId: firstReq.requestId,
        success: false,
        batchIndex: 0,
        failureReason: 'GEMINI_RATE_LIMITED',
      });
      await flushMicrotasks();
      const retryCall = mockOverlay.showStatus.mock.calls.find(
        (c) => c[3]?.actions?.[0]?.label === 'Retry AI'
      );
      expect(retryCall).toBeDefined();
      retryCall[3].actions[0].onClick(jest.fn());
      await flushMicrotasks();
      expect(retryPort.postMessage).toHaveBeenCalledTimes(2);
    });
  });

  describe('streaming protocol, partial preservation & errors', () => {
    const entries = [
      { startMs: 0, endMs: 1000, text: 'Hello.' },
      { startMs: 1000, endMs: 2000, text: 'World.' },
    ];

    test('CHUNK updates partial batch and COMPLETE finalizes subtitles', async () => {
      mockSubtitleExtractor.extract.mockImplementation((cb) => {
        cb([{ languageCode: 'en' }], entries, null, 'en');
      });

      messageListener({ type: 'YOUSUB_START_TRANSLATION', videoId: 's1' }, {}, jest.fn());
      await flushMicrotasks();

      activePort.emitMessage({
        type: 'CHUNK',
        startIndex: 0,
        translated: ['Xin chao', null],
      });
      expect(mockSyncEngine.updatePartial).toHaveBeenCalledWith(
        [
          { startMs: 0, endMs: 1000, original: 'Hello.', text: 'Xin chao', isTranslated: true },
          { startMs: 1000, endMs: 2000, original: 'World.', text: 'World.', isTranslated: false },
        ],
        0
      );

      activePort.emitMessage({ type: 'PONG' });
      activePort.emitMessage({ type: 'PROGRESS' });
      activePort.emitMessage({ type: 'COMPLETE', translated: ['Xin chao', 'The gioi'] });
      await flushMicrotasks();

      expect(mockSyncEngine.updateSubtitles).toHaveBeenCalledWith([
        { startMs: 0, endMs: 1000, original: 'Hello.', text: 'Xin chao' },
        { startMs: 1000, endMs: 2000, original: 'World.', text: 'The gioi' },
      ]);
      expect(activePort.disconnect).toHaveBeenCalled();
    });

    test('coalesces fragmented ASR cues before streaming and emits SEEK_PRIORITY on video seek', async () => {
      const listeners = new Map();
      const seekVideo = {
        currentTime: 10,
        addEventListener: jest.fn((evt, fn) => {
          if (!listeners.has(evt)) listeners.set(evt, new Set());
          listeners.get(evt).add(fn);
        }),
        removeEventListener: jest.fn((evt, fn) => listeners.get(evt)?.delete(fn)),
      };
      mockVideoBinder.bind.mockImplementation((cb) => cb(seekVideo));

      const rawFragments = [
        { startMs: 0, endMs: 1200, text: 'We are building' },
        { startMs: 1200, endMs: 2500, text: 'a semantic coalescer.' },
        { startMs: 2500, endMs: 4000, text: 'Next sentence.' },
      ];
      mockSubtitleExtractor.extract.mockImplementation((cb) => {
        cb([{ languageCode: 'en' }], rawFragments, null, 'en');
      });

      messageListener({ type: 'YOUSUB_START_TRANSLATION', videoId: 's-coal' }, {}, jest.fn());
      await flushMicrotasks();

      expect(activePort.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'YOUSUB_TRANSLATE_STREAM',
          playheadMs: 10000,
          coalesceStats: { rawCount: 3, coalescedCount: 2, mergedCues: 1 },
          segments: [
            { text: 'We are building a semantic coalescer.', startMs: 0 },
            { text: 'Next sentence.', startMs: 2500 },
          ],
        })
      );

      // Simulate user seeking ahead to 125s while stream is open
      seekVideo.currentTime = 125;
      listeners.get('seeking')?.forEach((fn) => fn());
      expect(activePort.postMessage).toHaveBeenCalledWith({
        type: 'SEEK_PRIORITY',
        playheadMs: 125000,
      });

      activePort.emitMessage({ type: 'COMPLETE', translated: ['D1', 'D2'] });
      await flushMicrotasks();
      expect(seekVideo.removeEventListener).toHaveBeenCalledWith('seeking', expect.any(Function));
    });

    // D22: the lost background writes no final stage, so the status would stay forever.
    test.each([
      ['PORT_DISCONNECTED', 1],
      ['INCOMPLETE_AFTER_SWEEP', 0], // the background reported it and the status shows it
    ])('partial result after %s clears the progress status %i time(s)', async (reason, times) => {
      mockSubtitleExtractor.extract.mockImplementation((cb) =>
        cb([{ languageCode: 'en' }], entries, null, 'en')
      );
      mockSyncEngine.getTranslatedCount.mockReturnValue(1);
      messageListener({ type: 'YOUSUB_START_TRANSLATION', videoId: 's-lost' }, {}, jest.fn());
      await flushMicrotasks();
      mockOverlay.clearTranslationProgress.mockClear();

      if (reason === 'PORT_DISCONNECTED') activePort.emitDisconnect();
      else activePort.emitMessage({ type: 'ERROR', failureReason: reason });
      await flushMicrotasks();

      expect(mockOverlay.showStatus).toHaveBeenCalledWith(
        expect.stringContaining(`1/2 lines translated. (${reason})`),
        'warning',
        8000,
        expect.anything()
      );
      expect(mockOverlay.clearTranslationProgress).toHaveBeenCalledTimes(times);
    });

    test('a line of a running batch is passed on as a preview (D24)', async () => {
      mockSubtitleExtractor.extract.mockImplementation((cb) =>
        cb([{ languageCode: 'en' }], entries, null, 'en')
      );
      messageListener({ type: 'YOUSUB_START_TRANSLATION', videoId: 's-pre' }, {}, jest.fn());
      await flushMicrotasks();
      activePort.emitMessage({
        type: 'CHUNK',
        startIndex: 1,
        translated: ['Early'],
        partial: true,
      });
      expect(mockSyncEngine.updatePartial).toHaveBeenCalledWith(
        [expect.objectContaining({ text: 'Early', isTranslated: true, isPreview: true })],
        1
      );
    });

    test('ERROR preserves partials when SyncEngine.getTranslatedCount() > 0', async () => {
      mockSubtitleExtractor.extract.mockImplementation((cb) => {
        cb([{ languageCode: 'en' }], entries, null, 'en');
      });
      mockSyncEngine.getTranslatedCount.mockReturnValue(1);

      messageListener({ type: 'YOUSUB_START_TRANSLATION', videoId: 's2' }, {}, jest.fn());
      await flushMicrotasks();

      activePort.emitMessage({ type: 'ERROR', failureReason: 'INCOMPLETE_AFTER_SWEEP' });
      await flushMicrotasks();

      expect(mockOverlay.destroy).toHaveBeenCalledTimes(1); // initial setup only, NOT torn down
      expect(mockOverlay.showStatus).toHaveBeenCalledWith(
        expect.stringContaining('1/2 lines translated. (INCOMPLETE_AFTER_SWEEP)'),
        'warning',
        8000,
        expect.objectContaining({ dismissible: true, onDismiss: expect.any(Function) })
      );
      const partialOpts = mockOverlay.showStatus.mock.calls.find((c) => c[1] === 'warning')[3];
      expect(partialOpts.actions).toBeUndefined();
    });

    test('ERROR tears down overlay and escapes failure metadata when partialCount === 0', async () => {
      mockSubtitleExtractor.extract.mockImplementation((cb) => {
        cb([{ languageCode: 'en' }], entries, null, 'en');
      });

      messageListener({ type: 'YOUSUB_START_TRANSLATION', videoId: 's3' }, {}, jest.fn());
      await flushMicrotasks();

      activePort.emitMessage({
        type: 'ERROR',
        failureReason: '<bad>',
        failures: [
          {
            provider: 'groq',
            model: 'llama<x>',
            status: 429,
            message: 'Limit 6000, Used 5900 try again in 3.5s',
          },
          { provider: 'groq', model: 'llama<x>', status: 429, message: 'duplicate' },
          { provider: 'openai', model: 'm2', status: 500, message: '<script>x</script>' },
          { provider: 'a', model: 'm3', status: 500, message: 'e3' },
          { provider: 'b', model: 'm4', status: 500, message: 'e4' },
          { provider: 'c', model: 'm5', status: 500, message: 'e5' },
          { provider: 'd', model: 'm6', status: 500, message: 'e6' },
        ],
      });
      await flushMicrotasks();

      expect(mockSyncEngine.stop).toHaveBeenCalled();
      expect(mockOverlay.destroy).toHaveBeenCalledTimes(2);
      const errorCall = mockOverlay.showStatus.mock.calls.find((c) => c[1] === 'error');
      expect(errorCall).toBeDefined();
      const [statusHtml, statusType] = errorCall;
      expect(statusType).toBe('error');
      expect(statusHtml).toContain('&lt;bad&gt;');
      expect(statusHtml).toContain('&lt;script&gt;x&lt;/script&gt;');
      expect(statusHtml).toContain('5900/6000 used, retry 3.5s');
      expect(statusHtml).toContain('+ 1 more');
      expect(statusHtml).toContain('Rate limited');
    });

    test('idle watchdog fires TIMEOUT_BACKGROUND when no CHUNK/PROGRESS arrives for 150s', async () => {
      jest.useFakeTimers();
      mockSubtitleExtractor.extract.mockImplementation((cb) => {
        cb([{ languageCode: 'en' }], entries, null, 'en');
      });

      messageListener({ type: 'YOUSUB_START_TRANSLATION', videoId: 's4' }, {}, jest.fn());
      await flushMicrotasks();

      // PONG must NOT reset the idle watchdog
      await jest.advanceTimersByTimeAsync(100000);
      activePort.emitMessage({ type: 'PONG' });
      await jest.advanceTimersByTimeAsync(50000);
      await flushMicrotasks();

      expect(activePort.disconnect).toHaveBeenCalled();
      expect(activePort.postMessage).toHaveBeenCalledWith({ type: 'PING' });
      expect(mockOverlay.showStatus).toHaveBeenCalledWith(
        expect.stringContaining('TIMEOUT_BACKGROUND'),
        'error',
        0,
        expect.objectContaining({
          id: 'translation-failed',
          dismissible: true,
          actions: [expect.objectContaining({ label: 'Retry' })],
        })
      );
    });

    test('handles port disconnect and invalidated extension context cleanly', async () => {
      mockSubtitleExtractor.extract.mockImplementation((cb) => {
        cb([{ languageCode: 'en' }], entries, null, 'en');
      });

      messageListener({ type: 'YOUSUB_START_TRANSLATION', videoId: 's5' }, {}, jest.fn());
      await flushMicrotasks();
      activePort.emitDisconnect();
      await flushMicrotasks();
      expect(mockOverlay.showStatus).toHaveBeenCalledWith(
        expect.stringContaining('PORT_DISCONNECTED'),
        'error',
        0,
        expect.objectContaining({
          id: 'translation-failed',
          dismissible: true,
          actions: [expect.objectContaining({ label: 'Retry' })],
        })
      );

      chrome.runtime.id = undefined;
      mockOverlay.showStatus.mockClear();
      messageListener({ type: 'YOUSUB_START_TRANSLATION', videoId: 's6' }, {}, jest.fn());
      await flushMicrotasks();
      expect(mockOverlay.showStatus).toHaveBeenCalledWith(
        expect.stringContaining('CONTEXT_INVALIDATED'),
        'error',
        0,
        expect.objectContaining({
          id: 'translation-failed',
          dismissible: true,
          actions: [expect.objectContaining({ label: 'Retry' })],
        })
      );
    });
  });

  describe('PageDetector lifecycle & auxiliary messages', () => {
    test('onEnter auto-starts when translation is enabled and cache exists', async () => {
      chrome.storage.local.store = { yousub_translation_enabled: true, targetLang: 'vi' };
      chrome.runtime.sendMessage.mockImplementation((msg, cb) => {
        if (msg.type === 'YOUSUB_CHECK_CACHE') cb({ exists: true });
        else if (cb) cb({});
      });
      mockSubtitleExtractor.extract.mockImplementation((cb) => cb([], null, 'none', 'auto'));

      onEnterCb('vid-auto');
      await flushMicrotasks();

      expect(chrome.runtime.sendMessage).toHaveBeenCalledWith(
        { type: 'YOUSUB_CHECK_CACHE', videoId: 'vid-auto', targetLang: 'vi' },
        expect.any(Function)
      );
      expect(mockSubtitleExtractor.extract).toHaveBeenCalled();
    });

    test('onEnter handles cache miss, disabled state, storage error, and 10s cache check timeout', async () => {
      jest.useFakeTimers();

      // Disabled
      chrome.storage.local.store = { yousub_translation_enabled: false };
      onEnterCb('v-off');
      expect(chrome.runtime.sendMessage).not.toHaveBeenCalled();

      // Cache check timeout
      chrome.storage.local.store = { yousub_translation_enabled: true };
      chrome.runtime.sendMessage.mockImplementation(() => {});
      onEnterCb('v-timeout');
      await jest.advanceTimersByTimeAsync(10000);
      expect(mockSubtitleExtractor.extract).not.toHaveBeenCalled();

      // Storage error
      chrome.runtime.lastError = { message: 'storage fail' };
      onEnterCb('v-err');
      expect(mockSubtitleExtractor.extract).not.toHaveBeenCalled();
      chrome.runtime.lastError = null;
    });

    test('D19: every auto-start step is logged, without the API keys', async () => {
      const logged = [];
      const record = (level) => (tag, msg, data) => logged.push({ level, tag, msg, data });
      const spies = ['info', 'warn', 'error', 'debug'].map((level) =>
        jest.spyOn(Logger, level).mockImplementation(record(level))
      );
      try {
        chrome.storage.local.store = {
          yousub_translation_enabled: true,
          targetLang: 'vi',
          yousub_api_keys: [{ provider: 'groq', apiKey: 'gsk_d19_must_not_be_logged' }],
        };
        chrome.runtime.sendMessage.mockImplementation((msg, cb) => {
          if (msg.type === 'YOUSUB_CHECK_CACHE') cb({ exists: true });
          else if (cb) cb({});
        });
        mockSubtitleExtractor.extract.mockImplementation((cb) => cb([], null, 'none', 'auto'));

        onEnterCb('vid-d19');
        await flushMicrotasks();

        const trail = logged
          .filter((e) => e.tag === 'AutoStart' || e.msg === 'Subtitle pipeline started')
          .map((e) => [e.level, e.tag, e.msg]);
        expect(trail).toEqual([
          ['info', 'AutoStart', 'Watch page entered'],
          ['info', 'AutoStart', 'Video element bound'],
          ['info', 'AutoStart', 'Settings read'],
          ['info', 'AutoStart', 'Cached translation found; starting the pipeline'],
          ['info', 'Pipeline', 'Subtitle pipeline started'],
        ]);
        expect(logged.find((e) => e.msg === 'Settings read').data).toEqual({
          videoId: 'vid-d19',
          enabled: true,
          autostartFlag: false,
        });
        expect(JSON.stringify(logged)).not.toContain('gsk_d19_must_not_be_logged');
      } finally {
        spies.forEach((spy) => spy.mockRestore());
      }
    });

    test('D19: a cache-check timeout and a storage error are logged as auto-start exits', async () => {
      jest.useFakeTimers();
      const warnSpy = jest.spyOn(Logger, 'warn').mockImplementation(() => {});
      const errorSpy = jest.spyOn(Logger, 'error').mockImplementation(() => {});
      try {
        chrome.storage.local.store = { yousub_translation_enabled: true };
        chrome.runtime.sendMessage.mockImplementation(() => {});
        onEnterCb('v-d19-timeout');
        await jest.advanceTimersByTimeAsync(10000);
        expect(warnSpy).toHaveBeenCalledWith(
          'AutoStart',
          'Cache check timed out after 10 s; auto-start skipped',
          { videoId: 'v-d19-timeout' }
        );

        chrome.runtime.lastError = { message: 'storage fail' };
        onEnterCb('v-d19-storage');
        expect(errorSpy).toHaveBeenCalledWith(
          'AutoStart',
          'Settings read failed; auto-start skipped',
          { videoId: 'v-d19-storage', error: 'storage fail' }
        );
      } finally {
        chrome.runtime.lastError = null;
        warnSpy.mockRestore();
        errorSpy.mockRestore();
      }
    });

    test('D19: a cache miss, a failed cache check and a send that throws are logged', async () => {
      const infoSpy = jest.spyOn(Logger, 'info').mockImplementation(() => {});
      const warnSpy = jest.spyOn(Logger, 'warn').mockImplementation(() => {});
      const errorSpy = jest.spyOn(Logger, 'error').mockImplementation(() => {});
      try {
        chrome.storage.local.store = { yousub_translation_enabled: true, targetLang: 'vi' };

        chrome.runtime.sendMessage.mockImplementation((msg, cb) => {
          if (msg.type === 'YOUSUB_CHECK_CACHE') cb({ exists: false });
          else if (cb) cb({});
        });
        onEnterCb('v-d19-miss');
        await flushMicrotasks();
        expect(infoSpy).toHaveBeenCalledWith(
          'AutoStart',
          'No cached translation; checking smart auto-enable',
          { videoId: 'v-d19-miss' }
        );

        chrome.runtime.sendMessage.mockImplementation((msg, cb) => {
          if (msg.type === 'YOUSUB_CHECK_CACHE') {
            chrome.runtime.lastError = { message: 'Receiving end does not exist.' };
            cb(undefined);
            chrome.runtime.lastError = null;
          } else if (cb) cb({});
        });
        onEnterCb('v-d19-lasterror');
        await flushMicrotasks();
        expect(warnSpy).toHaveBeenCalledWith(
          'AutoStart',
          'Cache check failed; auto-start skipped',
          {
            videoId: 'v-d19-lasterror',
            error: 'Receiving end does not exist.',
          }
        );

        chrome.runtime.sendMessage.mockImplementation((msg, cb) => {
          if (msg.type === 'YOUSUB_CHECK_CACHE') throw new Error('Extension context invalidated.');
          if (cb) cb({});
        });
        onEnterCb('v-d19-throw');
        await flushMicrotasks();
        expect(errorSpy).toHaveBeenCalledWith(
          'AutoStart',
          'Cache check could not be sent; auto-start skipped',
          { videoId: 'v-d19-throw', error: 'Extension context invalidated.' }
        );
        expect(mockSubtitleExtractor.extract).not.toHaveBeenCalled();
      } finally {
        chrome.runtime.lastError = null;
        infoSpy.mockRestore();
        warnSpy.mockRestore();
        errorSpy.mockRestore();
      }
    });

    test('onLeave, toggle off, dual mode, cache cleared, and YOUSUB_GET_STATE work as expected', () => {
      onLeaveCb();
      expect(mockSyncEngine.stop).toHaveBeenCalled();
      expect(mockOverlay.destroy).toHaveBeenCalled();

      jest.clearAllMocks();
      messageListener({ type: 'YOUSUB_TOGGLE_TRANSLATION', enabled: false }, {}, jest.fn());
      expect(mockSyncEngine.stop).toHaveBeenCalled();
      expect(mockOverlay.destroy).toHaveBeenCalled();

      messageListener({ type: 'YOUSUB_TOGGLE_DUAL_MODE', enabled: true }, {}, jest.fn());
      expect(mockSyncEngine.setDualMode).toHaveBeenCalledWith(true);

      jest.clearAllMocks();
      messageListener({ type: 'YOUSUB_CACHE_CLEARED' }, {}, jest.fn());
      expect(mockSyncEngine.stop).toHaveBeenCalled();

      mockSyncEngine.isActive.mockReturnValue(true);
      mockSyncEngine.isDualModeActive.mockReturnValue(true);
      const sendResponse = jest.fn();
      const ret = messageListener({ type: 'YOUSUB_GET_STATE' }, {}, sendResponse);
      expect(ret).toBe(false);
      expect(sendResponse).toHaveBeenCalledWith({
        isTranslationActive: true,
        isDualMode: true,
        sourceMode: 'auto',
      });
    });

    test('reports active pipeline during extraction, clears status on fallback, and consumes autostart video flag', async () => {
      let capturedExtractCb = null;
      mockSubtitleExtractor.extract.mockImplementation((cb) => {
        capturedExtractCb = cb;
      });
      chrome.runtime.sendMessage.mockImplementation((msg, cb) => {
        if (msg.type === 'YOUSUB_GET_GENERATED_CACHE') cb({ cached: null });
        else if (msg.type === 'YOUSUB_CHECK_GEMINI_AVAILABLE')
          cb({ available: false, enabled: true, hasKey: false });
        else if (cb) cb({});
      });

      // Start pipeline — extractor still pending
      messageListener(
        { type: 'YOUSUB_START_TRANSLATION', videoId: 'v-pending', targetLang: 'vi' },
        {},
        jest.fn()
      );
      expect(mockOverlay.showStatus).toHaveBeenCalledWith(
        'Checking video subtitles...',
        'info',
        0,
        { id: 'extracting-status' }
      );
      const stateRes = jest.fn();
      messageListener({ type: 'YOUSUB_GET_STATE' }, {}, stateRes);
      expect(stateRes).toHaveBeenCalledWith({
        isTranslationActive: true,
        isDualMode: false,
        sourceMode: 'auto',
      });

      // Extractor finishes with no subtitles -> extracting toast cleared & state resets to false
      capturedExtractCb([], null, 'No transcript button and no caption tracks found.', 'auto');
      await flushMicrotasks();
      expect(mockOverlay.clearStatus).toHaveBeenCalledWith('extracting-status');
      const stateAfter = jest.fn();
      messageListener({ type: 'YOUSUB_GET_STATE' }, {}, stateAfter);
      expect(stateAfter).toHaveBeenCalledWith({
        isTranslationActive: false,
        isDualMode: false,
        sourceMode: 'auto',
      });

      // Autostart flag in storage launches pipeline directly on enter and removes the flag
      jest.clearAllMocks();
      chrome.storage.local.store = {
        yousub_translation_enabled: true,
        targetLang: 'ja',
        yousub_autostart_video: 'v-recover',
      };
      onEnterCb('v-recover');
      expect(chrome.storage.local.store.yousub_autostart_video).toBeUndefined();
      expect(mockSubtitleExtractor.extract).toHaveBeenCalledTimes(1);
    });

    test('disconnects active stream port and ignores late CHUNK/COMPLETE messages after disable/navigation', async () => {
      let capturedExtractCb = null;
      mockSubtitleExtractor.extract.mockImplementation((cb) => {
        capturedExtractCb = cb;
      });

      messageListener(
        { type: 'YOUSUB_START_TRANSLATION', videoId: 'v-stale', targetLang: 'vi' },
        {},
        jest.fn()
      );
      capturedExtractCb(
        [{ languageCode: 'en', baseUrl: 'https://yt/en' }],
        [{ startMs: 0, endMs: 2000, text: 'Line 1.' }],
        null,
        'en'
      );
      await flushMicrotasks();

      expect(chrome.runtime.connect).toHaveBeenCalledWith({ name: 'yousub-stream' });

      jest.clearAllMocks();
      onLeaveCb();
      expect(activePort.disconnect).toHaveBeenCalledTimes(1);

      activePort.emitMessage({ type: 'CHUNK', startIndex: 0, translated: ['Stale chunk'] });
      activePort.emitMessage({
        type: 'COMPLETE',
        translated: ['Stale complete'],
        fromCache: false,
      });
      await flushMicrotasks();

      expect(mockSyncEngine.updatePartial).not.toHaveBeenCalled();
      expect(mockSyncEngine.updateSubtitles).not.toHaveBeenCalled();
    });

    test('wires PlaybackResume onEnter/onLeave and handles YOUSUB_RESUME_* messages (Phase 84)', async () => {
      onEnterCb('vid-resume-1');
      expect(mockPlaybackResume.onEnter).toHaveBeenCalledWith('vid-resume-1');
      expect(mockMobileDrawer.onEnter).toHaveBeenCalledWith('vid-resume-1');

      onLeaveCb();
      expect(mockPlaybackResume.onLeave).toHaveBeenCalled();
      expect(mockMobileDrawer.onLeave).toHaveBeenCalled();

      const resGet = jest.fn();
      expect(messageListener({ type: 'YOUSUB_RESUME_GET_STATE' }, {}, resGet)).toBe(true);
      await flushMicrotasks();
      expect(resGet).toHaveBeenCalledWith({ videoId: 'vid-default', currentTimeSec: 120 });

      const resSeek = jest.fn();
      expect(
        messageListener(
          { type: 'YOUSUB_RESUME_SEEK_TO', timeSec: 500, allowResetToZero: false },
          {},
          resSeek
        )
      ).toBe(true);
      await flushMicrotasks();
      expect(mockPlaybackResume.seekTo).toHaveBeenCalledWith(500, { allowResetToZero: false });
      expect(resSeek).toHaveBeenCalledWith({ ok: true });

      const resBm = jest.fn();
      expect(messageListener({ type: 'YOUSUB_RESUME_ADD_BOOKMARK', label: 'Ch1' }, {}, resBm)).toBe(
        true
      );
      await flushMicrotasks();
      expect(mockPlaybackResume.addCurrentBookmark).toHaveBeenCalledWith('Ch1');
      expect(resBm).toHaveBeenCalledWith({
        ok: true,
        record: { videoId: 'vid-default', bookmarks: [] },
      });

      const resSleep = jest.fn();
      expect(
        messageListener({ type: 'YOUSUB_RESUME_SET_SLEEP_TIMER', minutes: 15 }, {}, resSleep)
      ).toBe(false);
      expect(mockPlaybackResume.setSleepTimer).toHaveBeenCalledWith(15);
      expect(resSleep).toHaveBeenCalledWith({
        ok: true,
        sleepTimer: { active: true, remainingSec: 900, badgeText: '15:00' },
      });

      const resLoopA = jest.fn();
      messageListener({ type: 'YOUSUB_RESUME_SET_AB_LOOP', action: 'setA' }, {}, resLoopA);
      expect(mockPlaybackResume.setLoopPointA).toHaveBeenCalled();
      expect(resLoopA).toHaveBeenCalledWith({
        ok: true,
        abLoop: { active: false, pointA: 45, pointB: null },
      });
    });

    test('Smart Auto-Enable starts pipeline for foreign captions and skips music or manual stops (Phase 89)', async () => {
      jest.clearAllMocks();
      let mockPlayerMeta = {
        title: 'Stanford CS229',
        channelName: 'Stanford Online',
        category: 'Education',
        captionLanguages: ['en'],
        defaultCaptionLang: 'en',
      };
      const postSpy = jest.spyOn(window, 'postMessage').mockImplementation((msg) => {
        if (msg && msg.type === 'YOUSUB_RESUME_PROBE_PLAYER') {
          Promise.resolve().then(() => {
            window.dispatchEvent(
              new MessageEvent('message', {
                source: window,
                data: {
                  type: 'YOUSUB_RESUME_PLAYER_DATA',
                  requestId: msg.requestId,
                  videoId: msg.videoId,
                  ...mockPlayerMeta,
                },
              })
            );
          });
        }
      });

      chrome.storage.local.store = {
        yousub_translation_enabled: false,
        yousub_activation_mode: 'smart_auto',
        yousub_skip_music_videos: true,
        targetLang: 'vi',
        yousub_api_keys: [{ provider: 'google', apiKey: 'AIzaTest1234' }],
      };

      // 1. Foreign video starts automatically
      currentVideoId = 'v-smart-foreign';
      onEnterCb('v-smart-foreign');
      await flushMicrotasks();
      expect(mockSubtitleExtractor.extract).toHaveBeenCalledTimes(1);

      // Reset pipeline active before next navigation test
      onLeaveCb();
      jest.clearAllMocks();

      // 2. Music video skipped automatically
      mockPlayerMeta = {
        title: 'Hit Song (Official Music Video)',
        channelName: 'Music Artist',
        category: 'Music',
        captionLanguages: ['en'],
        defaultCaptionLang: 'en',
      };
      currentVideoId = 'v-smart-music';
      onEnterCb('v-smart-music');
      await flushMicrotasks();
      expect(mockSubtitleExtractor.extract).not.toHaveBeenCalled();

      // 3. Manually stopped video stays skipped if re-entered in same session
      mockPlayerMeta = {
        title: 'Stanford CS229',
        channelName: 'Stanford Online',
        category: 'Education',
        captionLanguages: ['en'],
        defaultCaptionLang: 'en',
      };
      currentVideoId = 'v-smart-stop';
      messageListener({ type: 'YOUSUB_TOGGLE_TRANSLATION', enabled: false }, {}, jest.fn());
      onEnterCb('v-smart-stop');
      await flushMicrotasks();
      expect(mockSubtitleExtractor.extract).not.toHaveBeenCalled();

      onLeaveCb();
      postSpy.mockRestore();
    });

    test('passes DOM videoTitle and channelName inside YOUSUB_TRANSLATE_STREAM payload (Phase 90)', async () => {
      jest.clearAllMocks();
      const origTitle = document.title;
      document.title = 'Compiler Design 101 - YouTube';
      document.body.innerHTML =
        '<div id="owner"><div id="channel-name"><a>MIT OpenCourseWare</a></div></div>';

      const fakeVideo = document.createElement('video');
      mockVideoBinder.bind.mockImplementation((cb) => cb(fakeVideo));
      mockSubtitleExtractor.extract.mockImplementation((cb) =>
        cb([], [{ startMs: 0, endMs: 2000, text: 'Welcome' }], null, 'en')
      );

      const streamPort = makeMockPort();
      chrome.runtime.connect.mockReturnValue(streamPort);

      messageListener(
        { type: 'YOUSUB_START_TRANSLATION', videoId: 'v-meta-90', targetLang: 'vi' },
        {},
        jest.fn()
      );
      await flushMicrotasks();

      const msg = streamPort.postMessage.mock.calls.find(
        (c) => c[0]?.type === 'YOUSUB_TRANSLATE_STREAM'
      )?.[0];
      expect(msg).toMatchObject({
        videoId: 'v-meta-90',
        videoTitle: 'Compiler Design 101',
        channelName: 'MIT OpenCourseWare',
      });

      streamPort.emitMessage({ type: 'COMPLETE', translated: ['Chào mừng'] });
      await flushMicrotasks();
      document.title = origTitle;
      document.body.innerHTML = '';
    });

    test('3-mode Source Selector handles transcript_only, per-video ai_video override with nav auto-reset, and Shorts messages (Phase 94)', async () => {
      jest.clearAllMocks();
      currentVideoId = 'v-src-1';

      // 1. transcript_only skips Gemini fallback completely when captions are missing
      mockSubtitleExtractor.extract.mockImplementation((cb) => cb([], null, 'no captions', 'auto'));
      chrome.runtime.sendMessage.mockImplementation((msg, cb) => {
        if (cb) cb({});
      });

      const setResp1 = jest.fn();
      messageListener(
        { type: 'YOUSUB_SET_SOURCE_MODE', sourceMode: 'transcript_only', videoId: 'v-src-1' },
        {},
        setResp1
      );
      expect(setResp1).toHaveBeenCalledWith({ ok: true, sourceMode: 'transcript_only' });
      expect(chrome.storage.local.store.yousub_source_mode).toBe('transcript_only');

      messageListener(
        { type: 'YOUSUB_START_TRANSLATION', videoId: 'v-src-1', targetLang: 'vi' },
        {},
        jest.fn()
      );
      await flushMicrotasks();
      expect(chrome.runtime.sendMessage).not.toHaveBeenCalledWith(
        expect.objectContaining({ type: 'YOUSUB_CHECK_GEMINI_AVAILABLE' }),
        expect.any(Function)
      );
      expect(mockOverlay.showStatus).toHaveBeenCalledWith(
        expect.stringContaining('Transcript-only mode is active'),
        'warning',
        0,
        expect.objectContaining({ id: 'no-subtitles' })
      );

      // 2. ai_video skips SubtitleExtractor, blocks cleanly if no Gemini key, and NEVER persists to storage
      jest.clearAllMocks();
      chrome.runtime.sendMessage.mockImplementation((msg, cb) => {
        if (msg.type === 'YOUSUB_GET_GENERATED_CACHE') cb({ cached: null });
        else if (msg.type === 'YOUSUB_CHECK_GEMINI_AVAILABLE')
          cb({ available: false, enabled: true, hasKey: false });
        else if (cb) cb({});
      });

      const setResp2 = jest.fn();
      messageListener(
        { type: 'YOUSUB_SET_SOURCE_MODE', sourceMode: 'ai_video', videoId: 'v-src-1' },
        {},
        setResp2
      );
      expect(setResp2).toHaveBeenCalledWith({ ok: true, sourceMode: 'ai_video' });
      // Persisted mode must stay 'transcript_only' (ai_video is ephemeral per-video only!)
      expect(chrome.storage.local.store.yousub_source_mode).toBe('transcript_only');

      messageListener(
        {
          type: 'YOUSUB_START_TRANSLATION',
          videoId: 'v-src-1',
          targetLang: 'vi',
          sourceMode: 'ai_video',
        },
        {},
        jest.fn()
      );
      await flushMicrotasks();
      expect(mockSubtitleExtractor.extract).not.toHaveBeenCalled();
      expect(mockOverlay.showStatus).toHaveBeenCalledWith(
        expect.stringContaining('requires an active Google Gemini API key'),
        'warning',
        0,
        expect.objectContaining({ id: 'no-subtitles' })
      );

      // 3. Navigating away resets ephemeral ai_video override back to persisted mode
      onLeaveCb();
      const stateAfterNav = jest.fn();
      messageListener({ type: 'YOUSUB_GET_STATE' }, {}, stateAfterNav);
      expect(stateAfterNav).toHaveBeenCalledWith(
        expect.objectContaining({ sourceMode: 'transcript_only' })
      );

      // Restore default persisted mode to 'auto'
      messageListener({ type: 'YOUSUB_SET_SOURCE_MODE', sourceMode: 'auto' }, {}, jest.fn());

      // 4. Shorts runtime messages forward to ShortsController
      const shortsStateCb = jest.fn();
      messageListener({ type: 'YOUSUB_SHORTS_GET_STATE' }, {}, shortsStateCb);
      expect(shortsStateCb).toHaveBeenCalledWith(expect.objectContaining({ isShorts: false }));

      const shortsQualCb = jest.fn();
      const asyncRet = messageListener(
        { type: 'YOUSUB_SHORTS_SET_QUALITY', quality: 'hd1080' },
        {},
        shortsQualCb
      );
      expect(asyncRet).toBe(true);
      await flushMicrotasks();
      expect(mockShortsController.applyQuality).toHaveBeenCalledWith('hd1080', { persist: true });
      expect(shortsQualCb).toHaveBeenCalledWith(
        expect.objectContaining({
          ok: true,
          result: expect.objectContaining({ appliedQuality: 'hd1080' }),
        })
      );
    });
  });

  describe('extractor diagnostics logging (hotfix v0.3.2)', () => {
    const MOBILE_DIAG = {
      host: 'm.youtube.com',
      pageClient: 'MWEB',
      transcriptClient: 'WEB',
      strategy: null,
      domFallback: 'skipped-mobile-web',
      calls: [
        { endpoint: 'get_panel', status: 400, ms: 131, client: 'MWEB' },
        { endpoint: 'next', status: 200, ms: 88, client: 'WEB' },
      ],
    };

    function answerNoCacheNoGemini() {
      chrome.runtime.sendMessage.mockImplementation((msg, cb) => {
        if (msg.type === 'YOUSUB_GET_GENERATED_CACHE') cb({ cached: null });
        else if (msg.type === 'YOUSUB_CHECK_GEMINI_AVAILABLE')
          cb({ available: false, hasKey: false });
        else if (cb) cb({ success: true });
      });
    }

    test('summarizeExtractorDiagnostics keeps log-safe fields only and caps the call list', () => {
      const calls = Array.from({ length: 12 }, (_, i) => ({
        endpoint: 'get_panel',
        status: 200,
        ms: i,
        client: 'WEB',
        body: 'must not be copied',
      }));
      const summary = MainModule.summarizeExtractorDiagnostics({
        ...MOBILE_DIAG,
        calls,
        transcriptText: 'must not be copied',
      });

      expect(summary.calls).toHaveLength(8);
      expect(summary.calls[0]).toEqual({
        endpoint: 'get_panel',
        status: 200,
        client: 'WEB',
        ms: 0,
      });
      expect(summary).not.toHaveProperty('transcriptText');
      expect(MainModule.summarizeExtractorDiagnostics(null)).toBeNull();
      expect(MainModule.summarizeExtractorDiagnostics('x')).toBeNull();
      expect(MainModule.summarizeExtractorDiagnostics({ calls: 'bad' })).toEqual({
        host: '',
        pageClient: '',
        transcriptClient: '',
        strategy: null,
        domFallback: null,
        calls: [],
      });
    });

    test('an extraction with a failed Innertube call writes one ERROR JSONL entry and stores the trace in telemetry', async () => {
      const errorSpy = jest.spyOn(Logger, 'error').mockImplementation(() => {});
      const warnSpy = jest.spyOn(Logger, 'warn').mockImplementation(() => {});
      const infoSpy = jest.spyOn(Logger, 'info').mockImplementation(() => {});
      mockSubtitleExtractor.extract.mockImplementation((cb) => {
        cb([{ languageCode: 'en' }], null, 'Transcript request failed', 'en', MOBILE_DIAG);
      });
      mockSubtitleParser.fetch.mockResolvedValue([]);
      answerNoCacheNoGemini();

      messageListener(
        { type: 'YOUSUB_START_TRANSLATION', videoId: 'v-diag-fail', targetLang: 'ja' },
        {},
        jest.fn()
      );
      await flushMicrotasks();

      const extractorErrors = errorSpy.mock.calls.filter((c) => c[0] === 'Extractor');
      expect(extractorErrors).toHaveLength(1);
      expect(extractorErrors[0][1]).toBe('Transcript extraction failed: get_panel HTTP 400');
      expect(extractorErrors[0][2]).toEqual(
        expect.objectContaining({
          videoId: 'v-diag-fail',
          entries: 0,
          tracks: 1,
          sourceLang: 'en',
          error: 'Transcript request failed',
          extractor: expect.objectContaining({
            pageClient: 'MWEB',
            transcriptClient: 'WEB',
            domFallback: 'skipped-mobile-web',
            calls: [
              { endpoint: 'get_panel', status: 400, client: 'MWEB', ms: 131 },
              { endpoint: 'next', status: 200, client: 'WEB', ms: 88 },
            ],
          }),
        })
      );
      expect(infoSpy.mock.calls.filter((c) => c[0] === 'Extractor')).toHaveLength(0);
      expect(warnSpy.mock.calls.filter((c) => c[0] === 'Extractor')).toHaveLength(0);

      await flushMicrotasks();
      const snapshot = chrome.storage.local.store['yousub_pipeline_v-diag-fail'];
      expect(snapshot.stage).toBe('ERROR');
      expect(snapshot.error.extractor.domFallback).toBe('skipped-mobile-web');
      expect(snapshot.error.extractor.calls.map((c) => c.status)).toEqual([400, 200]);

      errorSpy.mockRestore();
      warnSpy.mockRestore();
      infoSpy.mockRestore();
    });

    test('an empty extraction whose calls all succeeded is a WARN, not an ERROR', async () => {
      const errorSpy = jest.spyOn(Logger, 'error').mockImplementation(() => {});
      const warnSpy = jest.spyOn(Logger, 'warn').mockImplementation(() => {});
      mockSubtitleExtractor.extract.mockImplementation((cb) => {
        cb(null, null, 'No caption tracks found.', 'auto', {
          ...MOBILE_DIAG,
          calls: [{ endpoint: 'player', status: 200, ms: 116, client: 'MWEB' }],
        });
      });
      answerNoCacheNoGemini();

      messageListener(
        { type: 'YOUSUB_START_TRANSLATION', videoId: 'v-diag-empty', targetLang: 'ja' },
        {},
        jest.fn()
      );
      await flushMicrotasks();

      expect(errorSpy.mock.calls.filter((c) => c[0] === 'Extractor')).toHaveLength(0);
      const extractorWarns = warnSpy.mock.calls.filter((c) => c[0] === 'Extractor');
      expect(extractorWarns).toHaveLength(1);
      expect(extractorWarns[0][1]).toBe('Transcript extraction returned no entries');
      expect(extractorWarns[0][2].extractor.calls).toEqual([
        { endpoint: 'player', status: 200, client: 'MWEB', ms: 116 },
      ]);
      errorSpy.mockRestore();
      warnSpy.mockRestore();
    });

    test('a successful extraction writes an INFO entry with the strategy', async () => {
      const warnSpy = jest.spyOn(Logger, 'warn').mockImplementation(() => {});
      const infoSpy = jest.spyOn(Logger, 'info').mockImplementation(() => {});
      mockSubtitleExtractor.extract.mockImplementation((cb) => {
        cb([{ languageCode: 'en' }], [{ startMs: 0, endMs: 1000, text: 'Line 1.' }], null, 'en', {
          ...MOBILE_DIAG,
          strategy: 'innertube',
          domFallback: null,
          calls: [{ endpoint: 'get_panel', status: 200, ms: 140, client: 'WEB' }],
        });
      });

      messageListener(
        { type: 'YOUSUB_START_TRANSLATION', videoId: 'v-diag-ok', targetLang: 'ja' },
        {},
        jest.fn()
      );
      await flushMicrotasks();

      const extractorInfos = infoSpy.mock.calls.filter((c) => c[0] === 'Extractor');
      expect(extractorInfos).toHaveLength(1);
      expect(extractorInfos[0][1]).toBe('Transcript extracted');
      expect(extractorInfos[0][2]).toEqual(
        expect.objectContaining({
          videoId: 'v-diag-ok',
          entries: 1,
          extractor: expect.objectContaining({ strategy: 'innertube' }),
        })
      );
      expect(warnSpy.mock.calls.filter((c) => c[0] === 'Extractor')).toHaveLength(0);

      activePort.emitMessage({ type: 'COMPLETE', translated: ['A'] });
      await flushMicrotasks();
      warnSpy.mockRestore();
      infoSpy.mockRestore();
    });
  });

  // Hotfix v0.3.2 H3 (Bug 2): every pipeline error toast can be dismissed and retried
  // on touch devices; a superseded run never surfaces its late errors.
  describe('error toast Retry & dismiss (hotfix v0.3.2 H3)', () => {
    const ENTRIES = [{ startMs: 0, endMs: 1000, text: 'Hello.' }];

    function answerNoCacheNoGemini() {
      chrome.runtime.sendMessage.mockImplementation((msg, cb) => {
        if (msg.type === 'YOUSUB_GET_GENERATED_CACHE') cb({ cached: null });
        else if (msg.type === 'YOUSUB_CHECK_GEMINI_AVAILABLE')
          cb({ available: false, hasKey: false });
        else if (cb) cb({ success: true });
      });
    }

    function toastCalls(id) {
      return mockOverlay.showStatus.mock.calls.filter((c) => c[3]?.id === id);
    }

    function lastToastOptions(id) {
      const call = toastCalls(id).at(-1);
      return call ? call[3] : null;
    }

    function start(videoId, targetLang = 'ja') {
      messageListener({ type: 'YOUSUB_START_TRANSLATION', videoId, targetLang }, {}, jest.fn());
    }

    function stopSession() {
      messageListener({ type: 'YOUSUB_TOGGLE_TRANSLATION', enabled: false }, {}, jest.fn());
    }

    test('no-subtitles toast: Retry closes it, clears the pill and re-runs the same video; ✕ clears the pill', async () => {
      currentVideoId = 'v-h3-retry';
      mockSubtitleExtractor.extract.mockImplementation((cb) => cb([], null, 'none', 'auto'));
      answerNoCacheNoGemini();

      start('v-h3-retry');
      await flushMicrotasks();

      const opts = lastToastOptions('no-subtitles');
      expect(opts).toEqual(
        expect.objectContaining({ dismissible: true, onDismiss: expect.any(Function) })
      );
      expect(opts.actions.map((a) => a.label)).toEqual(['Retry']);
      expect(mockSubtitleExtractor.extract).toHaveBeenCalledTimes(1);

      mockOverlay.clearTranslationProgress.mockClear();
      opts.onDismiss();
      expect(mockOverlay.clearTranslationProgress).toHaveBeenCalledTimes(1);

      const closeToast = jest.fn();
      opts.actions[0].onClick(closeToast);
      await flushMicrotasks();

      expect(closeToast).toHaveBeenCalledTimes(1);
      expect(mockSubtitleExtractor.extract).toHaveBeenCalledTimes(2);
      const cacheLookups = chrome.runtime.sendMessage.mock.calls
        .map((c) => c[0])
        .filter((m) => m.type === 'YOUSUB_GET_GENERATED_CACHE');
      expect(cacheLookups.map((m) => [m.videoId, m.targetLang])).toEqual([
        ['v-h3-retry', 'ja'],
        ['v-h3-retry', 'ja'],
      ]);
      // The retried run failed the same way and showed a fresh toast.
      expect(toastCalls('no-subtitles')).toHaveLength(2);
    });

    test('Retry does nothing once the user has moved to another video', async () => {
      currentVideoId = 'v-h3-old';
      mockSubtitleExtractor.extract.mockImplementation((cb) => cb([], null, 'none', 'auto'));
      answerNoCacheNoGemini();
      start('v-h3-old');
      await flushMicrotasks();

      currentVideoId = 'v-h3-new';
      const closeToast = jest.fn();
      lastToastOptions('no-subtitles').actions[0].onClick(closeToast);
      await flushMicrotasks();

      expect(closeToast).toHaveBeenCalledTimes(1);
      expect(mockSubtitleExtractor.extract).toHaveBeenCalledTimes(1);
    });

    test('Retry does nothing while another run is already active', async () => {
      currentVideoId = 'v-h3-busy';
      mockSubtitleExtractor.extract.mockImplementation((cb) => cb([], null, 'none', 'auto'));
      answerNoCacheNoGemini();
      start('v-h3-busy');
      await flushMicrotasks();
      const staleRetry = lastToastOptions('no-subtitles').actions[0];

      mockSubtitleExtractor.extract.mockImplementation(() => {}); // the new run stays pending
      start('v-h3-busy');
      await flushMicrotasks();
      expect(mockSubtitleExtractor.extract).toHaveBeenCalledTimes(2);

      staleRetry.onClick(jest.fn());
      await flushMicrotasks();
      expect(mockSubtitleExtractor.extract).toHaveBeenCalledTimes(2);
      stopSession();
    });

    test('a new run removes stale error toasts and the stage pill before it starts', async () => {
      mockSubtitleExtractor.extract.mockImplementation(() => {});
      start('v-h3-clear');
      await flushMicrotasks();

      expect(mockOverlay.clearStatus).toHaveBeenCalledWith('no-subtitles');
      expect(mockOverlay.clearStatus).toHaveBeenCalledWith('translation-failed');
      expect(mockOverlay.clearStatus).toHaveBeenCalledWith('pipeline-error');
      expect(mockOverlay.clearTranslationProgress).toHaveBeenCalled();
      stopSession();
    });

    test('translation failure toast is sticky and its Retry restarts the pipeline', async () => {
      currentVideoId = 'v-h3-tf';
      mockSubtitleExtractor.extract.mockImplementation((cb) =>
        cb([{ languageCode: 'en' }], ENTRIES, null, 'en')
      );
      start('v-h3-tf');
      await flushMicrotasks();
      activePort.emitMessage({ type: 'ERROR', failureReason: 'ALL_PROVIDERS_FAILED' });
      await flushMicrotasks();

      const opts = lastToastOptions('translation-failed');
      expect(opts).toEqual(
        expect.objectContaining({ dismissible: true, onDismiss: expect.any(Function) })
      );
      expect(mockOverlay.showStatus).toHaveBeenCalledWith(
        expect.stringContaining('ALL_PROVIDERS_FAILED'),
        'error',
        0,
        opts
      );

      const retryPort = makeMockPort();
      chrome.runtime.connect.mockReturnValue(retryPort);
      opts.actions[0].onClick(jest.fn());
      await flushMicrotasks();

      expect(mockSubtitleExtractor.extract).toHaveBeenCalledTimes(2);
      expect(retryPort.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'YOUSUB_TRANSLATE_STREAM',
          videoId: 'v-h3-tf',
          targetLang: 'ja',
        })
      );
      retryPort.emitMessage({ type: 'COMPLETE', translated: ['A'] });
      await flushMicrotasks();
    });

    test('a superseded run never shows its late no-subtitles prompt', async () => {
      let lateGeminiAnswer = null;
      mockSubtitleExtractor.extract.mockImplementation((cb) => cb([], null, 'none', 'auto'));
      chrome.runtime.sendMessage.mockImplementation((msg, cb) => {
        if (msg.type === 'YOUSUB_GET_GENERATED_CACHE') cb({ cached: null });
        else if (msg.type === 'YOUSUB_CHECK_GEMINI_AVAILABLE') lateGeminiAnswer = cb;
        else if (cb) cb({ success: true });
      });
      start('v-h3-stale-a');
      await flushMicrotasks();
      expect(typeof lateGeminiAnswer).toBe('function');

      mockSubtitleExtractor.extract.mockImplementation(() => {}); // run B stays pending
      start('v-h3-stale-b');
      await flushMicrotasks();

      mockOverlay.showStatus.mockClear();
      mockOverlay.setLoading.mockClear();
      lateGeminiAnswer({ available: false, hasKey: false });
      await flushMicrotasks();

      expect(toastCalls('no-subtitles')).toHaveLength(0);
      expect(mockOverlay.setLoading).not.toHaveBeenCalledWith(false);
      stopSession();
    });

    test('a crash inside processEntries shows a dismissible error toast with Retry and logs it', async () => {
      currentVideoId = 'v-h3-crash';
      const errorSpy = jest.spyOn(Logger, 'error').mockImplementation(() => {});
      const consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      mockVideoBinder.bind.mockImplementation(() => {
        throw new Error('binder exploded');
      });
      mockSubtitleExtractor.extract.mockImplementation((cb) =>
        cb([{ languageCode: 'en' }], ENTRIES, null, 'en')
      );

      start('v-h3-crash');
      await flushMicrotasks();

      const opts = lastToastOptions('pipeline-error');
      expect(opts).toEqual(
        expect.objectContaining({
          dismissible: true,
          onDismiss: expect.any(Function),
          actions: [expect.objectContaining({ label: 'Retry' })],
        })
      );
      expect(mockOverlay.showStatus).toHaveBeenCalledWith(
        expect.stringContaining('binder exploded'),
        'error',
        0,
        opts
      );
      expect(errorSpy.mock.calls.filter((c) => c[0] === 'Pipeline')).toEqual([
        [
          'Pipeline',
          'Subtitle pipeline crashed',
          { videoId: 'v-h3-crash', error: 'binder exploded' },
        ],
      ]);
      errorSpy.mockRestore();
      consoleSpy.mockRestore();
    });

    test('a restart stops the old run before the subtitles are read again', async () => {
      const entries = [{ startMs: 0, endMs: 1000, text: 'Line.' }];
      mockSubtitleExtractor.extract.mockImplementation((cb) =>
        cb([{ languageCode: 'en' }], entries, null, 'en')
      );
      start('v-restart');
      await flushMicrotasks();
      const oldPort = activePort;
      expect(oldPort.disconnect).not.toHaveBeenCalled();

      mockSubtitleExtractor.extract.mockImplementation(() => {}); // still reading
      start('v-restart');
      await flushMicrotasks();
      expect(oldPort.disconnect).toHaveBeenCalledTimes(1);
    });

    test('AI Video mode with a complete generated cache shows the progress status', async () => {
      chrome.runtime.sendMessage.mockImplementation((msg, cb) => {
        if (msg.type === 'YOUSUB_GET_GENERATED_CACHE') {
          const entries = [{ startMs: 0, endMs: 1000, original: 'Hi', text: 'Yo' }];
          cb({ cached: { entries, completedBatches: ['all'] } });
        } else if (cb) cb({});
      });
      chrome.storage.onChanged.addListener.mockClear();
      messageListener(
        { type: 'YOUSUB_START_TRANSLATION', videoId: 'v-ai-cached', sourceMode: 'ai_video' },
        {},
        jest.fn()
      );
      await flushMicrotasks();
      expect(chrome.storage.onChanged.addListener).toHaveBeenCalledTimes(1);
    });

    test('Gemini with a cached segment ends the loading state; a bad answer names the segment', async () => {
      const video = { currentTime: 10, duration: 700, addEventListener: jest.fn() };
      video.removeEventListener = jest.fn();
      mockVideoBinder.bind.mockImplementation((cb) => cb(video));
      mockSubtitleExtractor.extract.mockImplementation((cb) => cb([], null, 'none', 'auto'));
      let completedBatches = [0, 1, 2];
      chrome.runtime.sendMessage.mockImplementation((msg, cb) => {
        if (msg.type === 'YOUSUB_GET_GENERATED_CACHE') {
          const entries = [{ startMs: 0, endMs: 1000, original: 'Hi', text: 'Yo' }];
          cb({ cached: { entries, completedBatches, windowSec: 240 } });
        } else if (cb) cb({ available: true, hasKey: true });
      });
      start('v-gen-cached');
      await flushMicrotasks();
      expect(mockOverlay.setLoading).toHaveBeenLastCalledWith(false);

      const port = makeMockPort();
      chrome.runtime.connect.mockReturnValue(port);
      completedBatches = [1, 2];
      start('v-gen-cached');
      await flushMicrotasks();
      expect(mockOverlay.setLoading).toHaveBeenLastCalledWith(true);

      // D21: seeking to a finished segment cancels the request and clears its message.
      const onSeeked = video.addEventListener.mock.calls.findLast((c) => c[0] === 'seeked')[1];
      video.currentTime = 300;
      onSeeked({ type: 'seeked' });
      expect(mockOverlay.setLoading).toHaveBeenLastCalledWith(false);
      expect(mockOverlay.clearStatus).toHaveBeenLastCalledWith('gemini-fallback');
      video.currentTime = 10;
      onSeeked({ type: 'seeked' });

      const { requestId } = port.postMessage.mock.calls.at(-1)[0];
      const failureReason = 'GEMINI_BAD_RESPONSE';
      port.emitMessage({ type: 'BATCH_RESULT', requestId, batchIndex: 0, failureReason });
      await flushMicrotasks();
      expect(mockOverlay.showStatus.mock.calls.at(-1)[0]).toContain(
        'Gemini returned unusable subtitles for segment 1.'
      );
    });

    test('a partial generated cache without Gemini leaves no progress status behind', async () => {
      mockVideoBinder.bind.mockImplementation((cb) => cb({ currentTime: 0 }));
      mockSubtitleExtractor.extract.mockImplementation((cb) => cb([], null, 'none', 'auto'));
      chrome.runtime.sendMessage.mockImplementation((msg, cb) => {
        if (msg.type === 'YOUSUB_GET_GENERATED_CACHE') {
          const entries = [{ startMs: 0, endMs: 1000, original: 'Hi', text: 'Yo' }];
          cb({ cached: { entries, completedBatches: [0] } });
        } else if (cb) cb({ available: false });
      });
      chrome.storage.onChanged.addListener.mockClear();
      start('v-partial-gen');
      await flushMicrotasks();

      expect(mockOverlay.showStatus).toHaveBeenCalledWith(
        'Loaded partial subtitles from cache',
        'info',
        2500
      );
      // Cleared last, and the listener that could bring it back is gone.
      const listener = chrome.storage.onChanged.addListener.mock.calls.at(-1)[0];
      expect(chrome.storage.onChanged.removeListener).toHaveBeenCalledWith(listener);
    });

    test('a crash in the extraction callback shows the same error toast', async () => {
      const errorSpy = jest.spyOn(Logger, 'error').mockImplementation(() => {});
      const consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      mockVideoBinder.bind.mockImplementation(() => {
        throw new Error('cache restore exploded');
      });
      mockSubtitleExtractor.extract.mockImplementation((cb) => cb([], null, 'none', 'auto'));
      chrome.runtime.sendMessage.mockImplementation((msg, cb) => {
        if (msg.type === 'YOUSUB_GET_GENERATED_CACHE') {
          cb({
            cached: {
              entries: [{ startMs: 0, endMs: 1000, original: 'Hi', text: 'Yo' }],
              completedBatches: ['all'],
            },
          });
        } else if (cb) cb({});
      });

      start('v-h3-crash-cb');
      await flushMicrotasks();

      expect(mockOverlay.showStatus).toHaveBeenCalledWith(
        expect.stringContaining('cache restore exploded'),
        'error',
        0,
        expect.objectContaining({ id: 'pipeline-error', dismissible: true })
      );
      expect(errorSpy).toHaveBeenCalledWith('Pipeline', 'Subtitle pipeline crashed', {
        videoId: 'v-h3-crash-cb',
        error: 'cache restore exploded',
      });
      errorSpy.mockRestore();
      consoleSpy.mockRestore();
    });

    test('a synchronous throw from the extractor shows the same error toast, and Retry re-runs it', async () => {
      currentVideoId = 'v-h3-crash-sync';
      const errorSpy = jest.spyOn(Logger, 'error').mockImplementation(() => {});
      const consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      answerNoCacheNoGemini();
      mockSubtitleExtractor.extract.mockImplementation(() => {
        throw new Error('extractor exploded');
      });

      start('v-h3-crash-sync');
      await flushMicrotasks();

      const opts = lastToastOptions('pipeline-error');
      expect(opts).toEqual(
        expect.objectContaining({
          dismissible: true,
          onDismiss: expect.any(Function),
          actions: [expect.objectContaining({ label: 'Retry' })],
        })
      );
      expect(mockOverlay.showStatus).toHaveBeenCalledWith(
        expect.stringContaining('extractor exploded'),
        'error',
        0,
        opts
      );
      // The "Checking video subtitles..." toast does not stay behind the error toast.
      expect(mockOverlay.clearStatus).toHaveBeenCalledWith('extracting-status');
      expect(mockOverlay.setLoading).toHaveBeenLastCalledWith(false);
      expect(errorSpy.mock.calls.filter((c) => c[0] === 'Pipeline')).toEqual([
        [
          'Pipeline',
          'Subtitle pipeline crashed',
          { videoId: 'v-h3-crash-sync', error: 'extractor exploded' },
        ],
      ]);

      // The run is no longer active, so Retry starts a fresh extraction for the same video.
      mockSubtitleExtractor.extract.mockImplementation(() => {}); // the retried run stays pending
      const closeToast = jest.fn();
      opts.actions[0].onClick(closeToast);
      await flushMicrotasks();

      expect(closeToast).toHaveBeenCalledTimes(1);
      expect(mockSubtitleExtractor.extract).toHaveBeenCalledTimes(2);
      stopSession();
      errorSpy.mockRestore();
      consoleSpy.mockRestore();
    });
  });

  // Hotfix v0.3.2 H4: m.youtube.com replaces the placeholder <video> on the first play;
  // SyncEngine follows it and the other consumers of the bound video follow SyncEngine.
  describe('replaced <video> wiring (hotfix v0.3.2 H4)', () => {
    const ENTRIES = [{ startMs: 0, endMs: 1000, text: 'Hello.' }];

    function makeFakeVideo(duration = 600) {
      const listeners = new Map();
      return {
        currentTime: 0,
        duration,
        addEventListener: jest.fn((evt, fn) => {
          if (!listeners.has(evt)) listeners.set(evt, new Set());
          listeners.get(evt).add(fn);
        }),
        removeEventListener: jest.fn((evt, fn) => listeners.get(evt)?.delete(fn)),
        emit: (evt) => listeners.get(evt)?.forEach((fn) => fn()),
      };
    }

    afterEach(() => {
      mockSyncEngine.onVideoChange.mockImplementation(() => jest.fn());
    });

    test("an ad's playhead is never sent as the translation priority (D10)", async () => {
      const player = document.createElement('div');
      player.id = 'movie_player';
      player.className = 'html5-video-player ad-showing';
      document.body.appendChild(player);
      const video = makeFakeVideo();
      video.duration = 15;
      video.currentTime = 9; // 9 s into a pre-roll ad
      mockVideoBinder.bind.mockImplementation((cb) => cb(video));
      mockSubtitleExtractor.extract.mockImplementation((cb) =>
        cb([{ languageCode: 'en' }], ENTRIES, null, 'en')
      );
      messageListener(
        { type: 'YOUSUB_START_TRANSLATION', videoId: 'v-ad-seek', targetLang: 'ja' },
        {},
        jest.fn()
      );
      await flushMicrotasks();
      const sent = (type) =>
        activePort.postMessage.mock.calls.map((c) => c[0]).filter((m) => m.type === type);
      expect(sent('YOUSUB_TRANSLATE_STREAM')).toEqual([expect.objectContaining({ playheadMs: 0 })]);
      video.currentTime = 14;
      video.emit('seeking');
      expect(sent('SEEK_PRIORITY')).toEqual([]);

      player.remove(); // the ad is over; the player seeks the video to its resume point
      video.duration = 843;
      video.currentTime = 400;
      video.emit('seeking');
      expect(sent('SEEK_PRIORITY')).toEqual([{ type: 'SEEK_PRIORITY', playheadMs: 400000 }]);
    });

    test('seek-priority listeners follow the replacement video; the subscription ends with the stream', async () => {
      const first = makeFakeVideo();
      mockVideoBinder.bind.mockImplementation((cb) => cb(first));
      const unsubscribe = jest.fn();
      let onVideoChange = null;
      mockSyncEngine.onVideoChange.mockImplementation((fn) => {
        onVideoChange = fn;
        return unsubscribe;
      });
      mockSubtitleExtractor.extract.mockImplementation((cb) =>
        cb([{ languageCode: 'en' }], ENTRIES, null, 'en')
      );

      messageListener(
        { type: 'YOUSUB_START_TRANSLATION', videoId: 'v-h4-seek', targetLang: 'ja' },
        {},
        jest.fn()
      );
      await flushMicrotasks();
      expect(typeof onVideoChange).toBe('function');

      const second = makeFakeVideo();
      onVideoChange(second, first);
      expect(first.removeEventListener).toHaveBeenCalledWith('seeking', expect.any(Function));
      expect(second.addEventListener).toHaveBeenCalledWith('seeking', expect.any(Function));

      second.currentTime = 125;
      second.emit('seeking');
      expect(activePort.postMessage).toHaveBeenCalledWith({
        type: 'SEEK_PRIORITY',
        playheadMs: 125000,
      });

      activePort.emitMessage({ type: 'COMPLETE', translated: ['A'] });
      await flushMicrotasks();
      expect(unsubscribe).toHaveBeenCalledTimes(1);
    });

    test('the Gemini fallback scheduler follows the replacement video and unsubscribes on stop', async () => {
      const first = makeFakeVideo();
      mockVideoBinder.bind.mockImplementation((cb) => cb(first));
      const unsubscribe = jest.fn();
      let onVideoChange = null;
      mockSyncEngine.onVideoChange.mockImplementation((fn) => {
        onVideoChange = fn;
        return unsubscribe;
      });
      const geminiPort = makeMockPort();
      geminiPort.name = 'yousub-gemini-video';
      chrome.runtime.connect.mockReturnValue(geminiPort);
      mockSubtitleExtractor.extract.mockImplementation((cb) => cb([], null, 'none', 'auto'));
      chrome.runtime.sendMessage.mockImplementation((msg, cb) => {
        if (msg.type === 'YOUSUB_GET_GENERATED_CACHE') cb({ cached: null });
        else if (msg.type === 'YOUSUB_CHECK_GEMINI_AVAILABLE')
          cb({ available: true, hasKey: true });
        else if (cb) cb({});
      });

      messageListener(
        { type: 'YOUSUB_START_TRANSLATION', videoId: 'v-h4-gem', targetLang: 'ja' },
        {},
        jest.fn()
      );
      await flushMicrotasks();
      expect(typeof onVideoChange).toBe('function');
      expect(first.addEventListener).toHaveBeenCalledWith('timeupdate', expect.any(Function));

      const second = makeFakeVideo();
      onVideoChange(second, first);
      expect(first.removeEventListener).toHaveBeenCalledWith('timeupdate', expect.any(Function));
      expect(second.addEventListener).toHaveBeenCalledWith('timeupdate', expect.any(Function));

      messageListener({ type: 'YOUSUB_TOGGLE_TRANSLATION', enabled: false }, {}, jest.fn());
      expect(unsubscribe).toHaveBeenCalledTimes(1);
      expect(second.removeEventListener).toHaveBeenCalledWith('timeupdate', expect.any(Function));
    });
  });
});
