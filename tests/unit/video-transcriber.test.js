import { jest, describe, test, expect, beforeEach } from '@jest/globals';

const mockAPIManager = {
  getValidKeys: jest.fn(),
};
const mockProviders = {
  chat: jest.fn(),
};
const mockHealthManager = {
  report: jest.fn(),
};
const mockCache = {
  mergeGeneratedBatch: jest.fn(),
};

jest.unstable_mockModule('../../src/background/api-manager.js', () => ({
  APIManager: mockAPIManager,
}));
jest.unstable_mockModule('../../src/background/providers.js', () => ({
  Providers: mockProviders,
}));
jest.unstable_mockModule('../../src/background/health.js', () => ({
  HealthManager: mockHealthManager,
}));
jest.unstable_mockModule('../../src/background/cache.js', () => ({
  Cache: mockCache,
}));

const {
  DEFAULT_WINDOW_SEC,
  DEFAULT_FPS,
  MEDIA_RESOLUTION_LOW,
  normalizeYouTubeVideoUrl,
  computeBatchRange,
  getTotalBatches,
  resolveGeminiVideoModel,
  buildGeminiVideoPrompt,
  buildGeminiVideoPayloadOptions,
  parseTimestampToMs,
  sanitizeGeminiVideoEntries,
  readGeminiVideoAnswer,
  MAX_UNUSABLE_ANSWERS,
  classifyGeminiVideoError,
  getActiveGeminiKeys,
  hasActiveGeminiKey,
  transcribeVideoWindow,
} = await import('../../src/background/video-transcriber.js');

describe('video-transcriber.js (Phase 78)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockHealthManager.report.mockResolvedValue();
    mockCache.mergeGeneratedBatch.mockResolvedValue();
  });

  describe('URL normalization & window math', () => {
    test('normalizeYouTubeVideoUrl accepts watch & Shorts IDs and rejects invalid values', () => {
      expect(normalizeYouTubeVideoUrl('dQw4w9WgXcQ')).toBe(
        'https://www.youtube.com/watch?v=dQw4w9WgXcQ'
      );
      expect(normalizeYouTubeVideoUrl('  ALWp-RMMP5k  ')).toBe(
        'https://www.youtube.com/watch?v=ALWp-RMMP5k'
      );
      expect(normalizeYouTubeVideoUrl('')).toBeNull();
      expect(normalizeYouTubeVideoUrl(null)).toBeNull();
      expect(normalizeYouTubeVideoUrl('bad id with spaces')).toBeNull();
      expect(normalizeYouTubeVideoUrl('abc')).toBeNull();
    });

    test('computeBatchRange & getTotalBatches clamp to duration and reject invalid bounds', () => {
      expect(computeBatchRange(0, 600, 240)).toEqual({
        batchIndex: 0,
        startSec: 0,
        endSec: 240,
        startMs: 0,
        endMs: 240000,
      });
      expect(computeBatchRange(2, 600, 240)).toEqual({
        batchIndex: 2,
        startSec: 480,
        endSec: 600,
        startMs: 480000,
        endMs: 600000,
      });
      expect(computeBatchRange(3, 600, 240)).toBeNull();
      expect(computeBatchRange(-1, 600, 240)).toBeNull();
      expect(computeBatchRange(0, NaN, 240)).toEqual({
        batchIndex: 0,
        startSec: 0,
        endSec: 240,
        startMs: 0,
        endMs: 240000,
      });

      expect(getTotalBatches(600, 240)).toBe(3);
      expect(getTotalBatches(480, 240)).toBe(2);
      expect(getTotalBatches(0, 240)).toBeNull();
      expect(getTotalBatches(NaN, 240)).toBeNull();
    });

    test('resolveGeminiVideoModel upgrades auto and legacy 1.5 models', () => {
      expect(resolveGeminiVideoModel('auto')).toBe('gemini-2.5-flash');
      expect(resolveGeminiVideoModel('gemini-1.5-flash')).toBe('gemini-2.5-flash');
      expect(resolveGeminiVideoModel('gemini-1.5-pro')).toBe('gemini-2.5-flash');
      expect(resolveGeminiVideoModel('gemini-2.0-flash')).toBe('gemini-2.0-flash');
      expect(resolveGeminiVideoModel('gemini-2.5-flash')).toBe('gemini-2.5-flash');
    });
  });

  describe('payload construction & timestamp parsing', () => {
    test('buildGeminiVideoPayloadOptions constructs v1beta REST multimodal options', () => {
      const prompt = buildGeminiVideoPrompt('vi', 240, 480);
      expect(prompt).toContain('04:00 to 08:00');
      expect(prompt).toContain('Vietnamese');
      // Decision 45: MM:SS text, no plain seconds; hours only where the part needs them.
      expect(prompt).toContain('"start":"MM:SS.s"');
      expect(prompt).not.toMatch(/\b240\b|startSec/);
      expect(prompt).not.toContain('with hours');
      expect(buildGeminiVideoPrompt('vi', 3600, 3840)).toContain('1:00:00 to 1:04:00');
      expect(buildGeminiVideoPrompt('vi', 3600, 3840)).toContain('with hours');

      const built25 = buildGeminiVideoPayloadOptions({
        videoUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        startSec: 240,
        endSec: 480,
        fps: DEFAULT_FPS,
        targetLang: 'vi',
        model: 'gemini-2.5-flash',
      });
      expect(built25.options.mediaResolution).toBe(MEDIA_RESOLUTION_LOW);
      expect(built25.options.thinkingBudget).toBe(0);
      const lineSchema = built25.options.responseSchema.properties.lines.items;
      expect(lineSchema.properties.start).toEqual({ type: 'STRING' });
      expect(lineSchema.required).toEqual(['start', 'end', 'original', 'translated']);
      expect(built25.options.parts[0]).toEqual({
        fileData: { fileUri: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' },
        videoMetadata: { startOffset: '240s', endOffset: '480s', fps: DEFAULT_FPS },
      });

      const built20 = buildGeminiVideoPayloadOptions({
        videoUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        startSec: 0,
        endSec: 120,
        targetLang: 'ja',
        model: 'gemini-2.0-flash',
      });
      expect(built20.options.thinkingBudget).toBeUndefined();
      expect(built20.prompt).toContain('Japanese');
    });

    test('parseTimestampToMs parses numbers, seconds strings, MM:SS, and HH:MM:SS', () => {
      expect(parseTimestampToMs(12.5)).toBe(12500);
      expect(parseTimestampToMs('245.25')).toBe(245250);
      expect(parseTimestampToMs('[04:05]')).toBe(245000);
      expect(parseTimestampToMs('01:02:03.5')).toBe(3723500);
      expect(parseTimestampToMs('bad')).toBeNaN();
      expect(parseTimestampToMs('00:65')).toBeNaN();
      expect(parseTimestampToMs(-1)).toBeNaN();
    });
  });

  describe('sanitizeGeminiVideoEntries', () => {
    test('handles absolute timestamps, sorts, clamps, and de-overlaps entries', () => {
      const raw =
        '```json\n' +
        JSON.stringify({
          lines: [
            { startSec: 255, endSec: 262, original: 'Second', translated: 'Thu hai' },
            { startSec: 240, endSec: 257, original: 'First', translated: 'Thu nhat' },
            { startSec: 270, endSec: 275, original: '', translated: '' },
          ],
        }) +
        '\n```';

      const entries = sanitizeGeminiVideoEntries(raw, 240000, 480000);
      expect(entries).toEqual([
        {
          startMs: 240000,
          endMs: 255000,
          original: 'First',
          text: 'Thu nhat',
          isAiGenerated: true,
        },
        {
          startMs: 255000,
          endMs: 262000,
          original: 'Second',
          text: 'Thu hai',
          isAiGenerated: true,
        },
      ]);
    });

    test('lines that start in the same second share the time and keep their order', () => {
      const answer = (lines) =>
        sanitizeGeminiVideoEntries(
          JSON.stringify({
            lines: lines.map(([start, end, text]) => ({
              start,
              end,
              original: text,
              translated: text,
            })),
          }),
          0,
          240000
        ).map(({ startMs, endMs, text }) => [startMs, endMs, text]);

      expect(
        answer([
          ['00:10.0', '00:13.0', 'aaaaaa'],
          ['00:10.0', '00:11.0', 'bbb'],
          ['00:20.0', '00:21.0', 'c'],
        ])
      ).toEqual([
        [10000, 12000, 'aaaaaa'],
        [12000, 13000, 'bbb'],
        [20000, 21000, 'c'],
      ]);
      // The next line still limits them, and the same line written twice is one line.
      expect(
        answer([
          ['00:10.0', '00:14.0', 'aaa'],
          ['00:10.0', '00:14.0', 'aaa'],
          ['00:10.0', '00:14.0', 'bbb'],
          ['00:12.0', '00:14.0', 'c'],
        ])
      ).toEqual([
        [10000, 11000, 'aaa'],
        [11000, 12000, 'bbb'],
        [12000, 14000, 'c'],
      ]);
    });

    test('automatically shifts chunk-relative timestamps by batchStartMs for batch > 0', () => {
      const raw = JSON.stringify({
        lines: [
          { startSec: 2.5, endSec: 6.0, original: 'Hello', translated: 'Xin chao' },
          { startSec: 10.0, endSec: 14.0, original: 'World', translated: 'The gioi' },
        ],
      });

      const entries = sanitizeGeminiVideoEntries(raw, 240000, 480000);
      expect(entries[0].startMs).toBe(242500);
      expect(entries[0].endMs).toBe(246000);
      expect(entries[1].startMs).toBe(250000);
      expect(entries[1].endMs).toBe(254000);
    });

    test('shifts batch #1 chunk-relative cues even when trailing relative cue exceeds 240s boundary slightly', () => {
      const raw = JSON.stringify({
        lines: [
          { startSec: 5.0, endSec: 9.0, original: 'Early line', translated: 'Dong dau' },
          { startSec: 241.0, endSec: 244.0, original: 'Tail line', translated: 'Dong cuoi' },
        ],
      });

      const entries = sanitizeGeminiVideoEntries(raw, 240000, 480000);
      expect(entries[0]).toMatchObject({ startMs: 245000, endMs: 249000, text: 'Dong dau' });
    });

    test('returns empty array for silent/music segments or invalid JSON', () => {
      expect(sanitizeGeminiVideoEntries('{"lines":[]}', 0, 240000)).toEqual([]);
      expect(sanitizeGeminiVideoEntries('not json at all', 0, 240000)).toEqual([]);
    });
  });

  describe('readGeminiVideoAnswer (Decision 45)', () => {
    const line = (start, end, n = 1) => ({ start, end, original: `O${n}`, translated: `T${n}` });
    const answer = (...lines) => JSON.stringify({ lines });

    test('reads MM:SS answers, absolute and relative to the part', () => {
      const absolute = readGeminiVideoAnswer(answer(line('04:01.5', '04:03.0')), 240000, 480000);
      const relative = readGeminiVideoAnswer(answer(line('00:01.5', '00:03.0')), 240000, 480000);
      for (const { entries, problem } of [absolute, relative]) {
        expect(problem).toBeNull();
        expect(entries).toEqual([
          { startMs: 241500, endMs: 243000, original: 'O1', text: 'T1', isAiGenerated: true },
        ]);
      }
    });

    test('repairs a switch to minutes.seconds and reports how many lines', () => {
      const raw = answer(line(57.09, 58.19, 1), line(59.99, 1.01, 2), line(1.1, 1.15, 3));
      const { entries, problem, converted } = readGeminiVideoAnswer(raw, 0, 240000);
      expect(problem).toBeNull();
      expect(converted).toBe(2);
      expect(entries.map((e) => [e.startMs, e.endMs])).toEqual([
        [57090, 58190],
        [59990, 61000],
        [70000, 75000],
      ]);
    });

    test('tells a broken answer from a part without speech', () => {
      const problemOf = (raw) => readGeminiVideoAnswer(raw, 0, 240000).problem;
      expect(problemOf('{"lines":[]}')).toBeNull();
      expect(problemOf('{"lines":[{"start":"00:01","end":"00:02","orig')).toBe('INVALID_JSON');
      expect(problemOf('{"answer":"none"}')).toBe('INVALID_JSON');
      expect(problemOf(answer(line('10:01', '10:03'), line('11:01', '11:03')))).toBe(
        'TIMES_OUTSIDE_WINDOW'
      );
      expect(problemOf(answer(line('soon', 'later')))).toBe('TIMES_OUTSIDE_WINDOW');
      const squeezed = [1, 2, 3, 4, 5].map((n) => line(`00:01.${n}`, `00:01.${n + 1}`, n));
      expect(problemOf(answer(...squeezed))).toBe('IMPOSSIBLE_TIMING');

      // Lines with a repeated time share it; an answer that is mostly one time is refused.
      const good = [10, 20, 30, 40, 50, 55].map((s) => line(`01:${s}`, `01:${s + 3}`, s));
      const same = [1, 2, 3, 4, 5].map((n) => line('03:50.0', '03:58.0', n));
      const merged = readGeminiVideoAnswer(answer(...good, ...same), 0, 240000);
      expect(merged).toMatchObject({ problem: null, discarded: 0 });
      expect(merged.entries).toHaveLength(11);
      expect(problemOf(answer(...same.slice(0, 3)))).toBeNull(); // three quick words, no more
      expect(problemOf(answer(...same))).toBe('IMPOSSIBLE_TIMING');
    });
  });

  describe('classifyGeminiVideoError', () => {
    test('classifies rate limit, invalid key, private/unavailable video, model 404, and 5xx', () => {
      expect(classifyGeminiVideoError(429, 'RESOURCE_EXHAUSTED')).toEqual({
        failureReason: 'GEMINI_RATE_LIMITED',
        retryable: true,
      });
      expect(classifyGeminiVideoError(400, 'API key not valid')).toEqual({
        failureReason: 'INVALID_API_KEY',
        retryable: true,
      });
      expect(classifyGeminiVideoError(403, 'Private YouTube video is not accessible')).toEqual({
        failureReason: 'VIDEO_UNAVAILABLE_OR_PRIVATE',
        retryable: false,
      });
      expect(classifyGeminiVideoError(404, 'Model not found')).toEqual({
        failureReason: 'GEMINI_ERROR',
        retryable: true,
      });
      expect(classifyGeminiVideoError(503, 'Server error')).toEqual({
        failureReason: 'GEMINI_TRANSIENT_ERROR',
        retryable: true,
      });
    });
  });

  describe('transcribeVideoWindow & key discovery', () => {
    test('filters active keys to google provider (including auto AIza keys)', async () => {
      mockAPIManager.getValidKeys.mockResolvedValue([
        { provider: 'groq', model: 'auto', apiKey: 'gsk_123' },
        { provider: 'auto', model: 'auto', apiKey: 'AIzaAutoKey' },
      ]);

      expect(await hasActiveGeminiKey()).toBe(true);
      const keys = await getActiveGeminiKeys();
      expect(keys).toHaveLength(1);
      expect(keys[0].provider).toBe('google');
    });

    test('returns NO_GEMINI_KEY when only non-Gemini keys exist', async () => {
      mockAPIManager.getValidKeys.mockResolvedValue([
        { provider: 'groq', model: 'auto', apiKey: 'gsk_123' },
      ]);

      const res = await transcribeVideoWindow({
        videoId: 'dQw4w9WgXcQ',
        batchIndex: 0,
        durationSec: 300,
        targetLang: 'vi',
      });
      expect(res.success).toBe(false);
      expect(res.failureReason).toBe('NO_GEMINI_KEY');
      expect(mockProviders.chat).not.toHaveBeenCalled();
    });

    test('transcribes window, reports health, and persists incrementally in Cache', async () => {
      mockAPIManager.getValidKeys.mockResolvedValue([
        { provider: 'google', model: 'auto', apiKey: 'AIzaKeyOne' },
      ]);
      mockProviders.chat.mockResolvedValue({
        success: true,
        text: JSON.stringify({
          lines: [{ startSec: 1.5, endSec: 4.5, original: 'Hi', translated: 'Chao' }],
        }),
      });

      const res = await transcribeVideoWindow({
        videoId: 'dQw4w9WgXcQ',
        batchIndex: 0,
        durationSec: 600,
        targetLang: 'vi',
      });

      expect(res.success).toBe(true);
      expect(res.model).toBe('gemini-2.5-flash');
      expect(res.entries).toEqual([
        { startMs: 1500, endMs: 4500, original: 'Hi', text: 'Chao', isAiGenerated: true },
      ]);
      expect(mockHealthManager.report).toHaveBeenCalledWith(
        'google',
        'AIzaKeyOne',
        true,
        expect.any(Number)
      );
      expect(mockCache.mergeGeneratedBatch).toHaveBeenCalledWith('dQw4w9WgXcQ', 'vi', {
        windowSec: DEFAULT_WINDOW_SEC,
        durationSec: 600,
        batchIndex: 0,
        entries: res.entries,
      });
    });

    test('an unusable answer is not cached; the next model is asked', async () => {
      mockAPIManager.getValidKeys.mockResolvedValue([
        { provider: 'google', model: 'gemini-2.5-flash-lite', apiKey: 'AIzaKeyOne' },
      ]);
      const good = { start: '00:01.5', end: '00:04.5', original: 'Hi', translated: 'Chao' };
      mockProviders.chat
        .mockResolvedValueOnce({ success: true, text: '{"lines":[{"start":"00:01' })
        .mockResolvedValueOnce({ success: true, text: JSON.stringify({ lines: [good] }) });

      const res = await transcribeVideoWindow({
        videoId: 'dQw4w9WgXcQ',
        batchIndex: 0,
        durationSec: 600,
      });
      expect(res).toMatchObject({ success: true, model: 'gemini-2.5-flash' });
      expect(res.entries).toHaveLength(1);
      expect(mockProviders.chat.mock.calls.map((c) => c[1])).toEqual([
        'gemini-2.5-flash-lite',
        'gemini-2.5-flash',
      ]);
      expect(mockCache.mergeGeneratedBatch).toHaveBeenCalledTimes(1);
      // The key did its job: a bad answer must not mark it as failing.
      expect(mockHealthManager.report.mock.calls.every((c) => c[2] === true)).toBe(true);
    });

    test('an invalid spare key does not hide that another key answered; all tokens count', async () => {
      mockAPIManager.getValidKeys.mockResolvedValue([
        { provider: 'google', model: 'gemini-2.5-flash', apiKey: 'AIzaKeyOne' },
        { provider: 'google', model: 'gemini-2.5-flash', apiKey: 'AIzaKeyTwo' },
      ]);
      const usage = { promptTokens: 10, completionTokens: 5, totalTokens: 15 };
      mockProviders.chat
        .mockResolvedValueOnce({ success: true, text: 'broken', usage })
        .mockResolvedValueOnce({ success: true, text: 'broken', usage })
        .mockResolvedValueOnce({ success: false, statusCode: 400, message: 'API key not valid' });

      const res = await transcribeVideoWindow({
        videoId: 'dQw4w9WgXcQ',
        batchIndex: 0,
        durationSec: 600,
      });
      expect(res).toMatchObject({
        success: false,
        failureReason: 'GEMINI_BAD_RESPONSE', // INVALID_API_KEY would stop the whole run
        error: expect.stringContaining('INVALID_JSON'),
        usage: { promptTokens: 20, completionTokens: 10, totalTokens: 30 },
      });
    });

    test('gives up after a fixed number of unusable answers, whatever keys are left', async () => {
      mockAPIManager.getValidKeys.mockResolvedValue([
        { provider: 'google', model: 'gemini-2.5-flash-lite', apiKey: 'AIzaKeyOne' },
        { provider: 'google', model: 'gemini-2.5-flash-lite', apiKey: 'AIzaKeyTwo' },
      ]);
      mockProviders.chat.mockResolvedValue({ success: true, text: 'no JSON here' });

      const res = await transcribeVideoWindow({
        videoId: 'dQw4w9WgXcQ',
        batchIndex: 0,
        durationSec: 600,
      });
      expect(res).toMatchObject({ success: false, failureReason: 'GEMINI_BAD_RESPONSE' });
      expect(mockProviders.chat).toHaveBeenCalledTimes(MAX_UNUSABLE_ANSWERS);
      expect(mockCache.mergeGeneratedBatch).not.toHaveBeenCalled();
    });

    test('rotates on 429 and aborts immediately without retry on private video', async () => {
      mockAPIManager.getValidKeys.mockResolvedValue([
        { provider: 'google', model: 'gemini-2.5-flash', apiKey: 'AIzaKey1' },
        { provider: 'google', model: 'gemini-2.5-flash', apiKey: 'AIzaKey2' },
      ]);
      mockProviders.chat
        .mockResolvedValueOnce({ success: false, status: 429, message: 'RESOURCE_EXHAUSTED' })
        .mockResolvedValueOnce({ success: false, status: 429, message: 'RESOURCE_EXHAUSTED' })
        .mockResolvedValueOnce({
          success: true,
          text: JSON.stringify({
            lines: [{ startSec: 245, endSec: 250, original: 'Next', translated: 'Tiep' }],
          }),
        });

      const okRes = await transcribeVideoWindow({
        videoId: 'dQw4w9WgXcQ',
        batchIndex: 1,
        durationSec: 600,
        targetLang: 'vi',
      });
      expect(okRes.success).toBe(true);
      expect(mockProviders.chat).toHaveBeenCalledTimes(3);

      // Private video stops immediately on first error without trying fallback models/keys
      jest.clearAllMocks();
      mockProviders.chat.mockResolvedValueOnce({
        success: false,
        status: 403,
        message: 'Private YouTube video cannot be accessed',
      });
      const privRes = await transcribeVideoWindow({
        videoId: 'dQw4w9WgXcQ',
        batchIndex: 0,
        durationSec: 600,
        targetLang: 'vi',
      });
      expect(privRes.success).toBe(false);
      expect(privRes.failureReason).toBe('VIDEO_UNAVAILABLE_OR_PRIVATE');
      expect(mockProviders.chat).toHaveBeenCalledTimes(1);
    });

    test('returns ABORTED cleanly when signal is aborted before or during request', async () => {
      const controller = new AbortController();
      controller.abort();

      const preAborted = await transcribeVideoWindow({
        videoId: 'dQw4w9WgXcQ',
        batchIndex: 0,
        durationSec: 300,
        signal: controller.signal,
      });
      expect(preAborted.failureReason).toBe('ABORTED');

      const liveController = new AbortController();
      mockAPIManager.getValidKeys.mockResolvedValue([
        { provider: 'google', model: 'gemini-2.5-flash', apiKey: 'AIzaKey1' },
      ]);
      mockProviders.chat.mockImplementation(async () => {
        liveController.abort();
        return { success: false, message: 'Request timed out (90s)' };
      });
      const midAborted = await transcribeVideoWindow({
        videoId: 'dQw4w9WgXcQ',
        batchIndex: 0,
        durationSec: 300,
        signal: liveController.signal,
      });
      expect(midAborted.failureReason).toBe('ABORTED');
      expect(mockHealthManager.report).not.toHaveBeenCalled();
    });
  });
});
