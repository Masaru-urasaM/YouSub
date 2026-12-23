import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';

/**
 * Advanced characterization tests for src/background/translator.js (technical-debt pass T8).
 *
 * Covers the complex paths not exercised by translator-translate.test.js:
 * - Streaming mode (Providers.chatStream + onChunk forwarding)
 * - MergeFixer pending re-translation (retranslateShiftedLines)
 * - Foreign-script contamination re-translation + empty fallback
 * - Untranslated-line LLM verification (retranslateWithVerification: keep & fix)
 * - Completeness sweep recovery + INCOMPLETE_AFTER_SWEEP failure
 * - Groq oversized-payload waterfall + non-Groq fallback
 * - 413 context-stripping retry when <= 2 segments
 */

const chat = jest.fn();
const chatStream = jest.fn();

jest.unstable_mockModule('../../src/background/providers.js', () => ({
  Providers: { chat, chatStream },
}));

const fixFn = jest.fn(async (_segments, outputLines) => ({
  lines: [...outputLines],
  pendingIndices: [],
}));

jest.unstable_mockModule('../../src/background/merge-fixer.js', () => ({
  MergeFixer: { fix: fixFn },
}));

const { translate, _internals } = await import('../../src/background/translator.js');
const { Logger } = await import('../../src/shared/logger.js');

const seg = (text, startMs) => ({ text, startMs });

function isJsonBatchPrompt(userPrompt) {
  try {
    const parsed = JSON.parse(userPrompt);
    return parsed && Array.isArray(parsed.lines);
  } catch {
    return false;
  }
}

function seedKeys(keys, extra = {}) {
  chrome.storage.local.store = {
    yousub_api_keys: keys,
    yousub_failover_enabled: true,
    yousub_model_rotation: false,
    yousub_streaming_mode: false,
    ...extra,
  };
}

describe('translator.js advanced & streaming paths (T8)', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    fixFn.mockImplementation(async (_segments, outputLines) => ({
      lines: [...outputLines],
      pendingIndices: [],
    }));
  });

  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  test('streaming mode uses Providers.chatStream when provider does not use JSON mode', async () => {
    // ollama has jsonMode=false -> streaming mode activates
    seedKeys([{ provider: 'ollama', apiKey: 'oll-1', model: 'llama3' }], {
      yousub_streaming_mode: true,
    });

    chat.mockResolvedValue({ success: true, text: 'Video context' });
    chatStream.mockImplementation(async (_p, _m, _k, _prompt, _opts, onChunk) => {
      onChunk('part-1');
      onChunk('part-2');
      return {
        success: true,
        text: '[00:00:00] Xin chao\n[00:00:01] The gioi',
        usage: { totalTokens: 12, promptTokens: 5, completionTokens: 7 },
        model: 'llama3',
      };
    });

    const segments = [seg('Hello', 0), seg('World', 1000)];
    const result = await translate(segments, 'en', 'vi');

    expect(chatStream).toHaveBeenCalledTimes(1);
    expect(result.success).toBe(true);
    expect(result.translated).toEqual(['Xin chao', 'The gioi']);
    expect(result.stats.totalTokens).toBe(12);
  });

  describe('Claude lines while the batch is being written (D24)', () => {
    const lines = ['One two three', 'Four five six', 'Seven eight nine'];
    const segments = () => lines.map((text, i) => seg(text, i * 1000));
    const item = (n, t, a = lines[n]) => JSON.stringify({ n, a, t });
    const claude = (apiKey) => [{ provider: 'anthropic', apiKey, model: 'claude-haiku-5-5' }];
    const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const whole = (items) => ({
      success: true,
      text: `{"lines":[${items.join(',')}]}`,
      usage: { totalTokens: 30, promptTokens: 20, completionTokens: 10 },
    });
    const run = async (options, videoId) => {
      const onBatch = jest.fn();
      const pending = translate(segments(), 'en', 'ja', 3, onBatch, null, null, {
        videoId,
        ...options,
      });
      await jest.advanceTimersByTimeAsync(20000);
      return { result: await pending, onBatch };
    };

    test('every line is handed over before the batch ends; the batch itself comes last', async () => {
      seedKeys(claude('d24-a'));
      chat.mockResolvedValue({ success: true, text: 'Video context' });
      const items = [item(0, '一'), item(1, '二'), item(2, '三')];
      const order = [];
      chatStream.mockImplementation(async (_p, _m, _k, _q, options, onChunk) => {
        expect(options).toMatchObject({ idleTimeoutMs: 35000, anthropicOutputFormat: {} });
        onChunk('{"lines":[');
        for (const text of items) {
          await pause(1000);
          onChunk(text + ',');
        }
        await pause(1000);
        order.push('answer complete');
        return whole(items);
      });
      const { result, onBatch } = await run(
        { onPartialLines: (start, texts) => order.push([start, texts]) },
        'd24-a'
      );

      expect(order).toEqual([[0, ['一']], [1, ['二']], [2, ['三']], 'answer complete']);
      expect(onBatch.mock.calls.map((c) => c.slice(0, 2))).toEqual([[0, ['一', '二', '三']]]);
      expect(result).toMatchObject({ success: true, translated: ['一', '二', '三'] });
      expect(result.stats.totalTokens).toBe(30);
    });

    test('lines that arrive together go out together; a gap makes two groups', async () => {
      seedKeys(claude('d24-b'));
      chat.mockResolvedValue({ success: true, text: 'Video context' });
      const partial = jest.fn();
      chatStream.mockImplementation(async (_p, _m, _k, _q, _o, onChunk) => {
        onChunk(item(1, '二'));
        onChunk(item(0, '一') + item(2, '三'));
        await pause(1000);
        return whole([item(0, '一'), item(1, '二'), item(2, '三')]);
      });
      await run({ onPartialLines: partial }, 'd24-b');
      expect(partial.mock.calls).toEqual([
        [1, ['二']],
        [0, ['一']],
        [2, ['三']],
      ]);
    });

    test('the result keeps only the finished batch, also after a broken first answer', async () => {
      seedKeys(claude('d24-c'));
      chat.mockResolvedValue({ success: true, text: 'Video context' });
      const partial = jest.fn();
      chatStream
        .mockImplementationOnce(async (_p, _m, _k, _q, _o, onChunk) => {
          onChunk('{"lines":[' + item(0, 'draft') + ',{"n":1,"a":"Fo');
          return { success: false, statusCode: 529, message: 'Stream error: busy' };
        })
        .mockImplementationOnce(async (_p, _m, _k, _q, _o, onChunk) => {
          onChunk('{"lines":[' + item(0, '一'));
          await pause(1000);
          return whole([item(0, '一'), item(1, '二'), item(2, '三')]);
        });
      const { result } = await run({ onPartialLines: partial }, 'd24-c');
      expect(partial.mock.calls).toEqual([
        [0, ['draft']],
        [0, ['一']],
      ]);
      expect(result.translated).toEqual(['一', '二', '三']);
    });

    test('a batch split after HTTP 413 still puts the lines in their places', async () => {
      seedKeys(claude('d24-d'));
      chat.mockResolvedValue({ success: true, text: 'Video context' });
      const partial = jest.fn();
      chatStream.mockImplementation(async (_p, _m, _k, question, _o, onChunk) => {
        const asked = JSON.parse(question).lines;
        if (asked.length === 3) return { success: false, statusCode: 413, message: 'too large' };
        const items = asked.map((l) => JSON.stringify({ n: l.n, a: l.a, t: `訳${l.s}` }));
        onChunk(items.join(','));
        await pause(1000);
        return whole(items);
      });
      const { result } = await run({ onPartialLines: partial }, 'd24-d');
      const shown = [];
      for (const [start, texts] of partial.mock.calls)
        texts.forEach((t, i) => (shown[start + i] = t));
      expect(shown).toEqual(lines.map((l) => `訳${l}`));
      expect(result.translated).toEqual(shown);
    });

    test('a stalled Claude gives way to the backup key at once', async () => {
      const backup = { provider: 'openai', apiKey: 'd24-backup', model: 'gpt-4o-mini' };
      seedKeys([...claude('d24-stall'), backup]);
      const items = [item(0, '一'), item(1, '二'), item(2, '三')];
      chat.mockImplementation(async (_p, _m, _k, question) =>
        isJsonBatchPrompt(question) ? whole(items) : { success: true, text: 'Video context' }
      );
      chatStream.mockResolvedValue({ success: false, message: 'Request timed out (35s)' });
      const { result } = await run({ onPartialLines: jest.fn() }, 'd24-stall');
      expect(result.translated).toEqual(['一', '二', '三']);
      expect(chatStream).toHaveBeenCalledTimes(1);
    });

    test('a stopped run hands over nothing more', async () => {
      seedKeys(claude('d24-e'));
      chat.mockResolvedValue({ success: true, text: 'Video context' });
      const partial = jest.fn();
      const stop = new AbortController();
      chatStream.mockImplementation(async (_p, _m, _k, _q, _o, onChunk) => {
        onChunk(item(0, '一'));
        onChunk(item(1, '二'));
        stop.abort();
        await pause(1000);
        onChunk(item(2, '三'));
        return { success: false, message: 'aborted' };
      });
      const pending = translate(segments(), 'en', 'ja', 3, null, stop.signal, null, {
        videoId: 'd24-e',
        onPartialLines: partial,
      });
      await jest.advanceTimersByTimeAsync(20000);
      expect((await pending).success).toBe(false);
      expect(partial.mock.calls).toEqual([[0, ['一']]]);
    });

    test('other providers, and callers that take no lines, use chat() as before', async () => {
      const answer = async (_p, _m, _k, question) =>
        isJsonBatchPrompt(question)
          ? whole([item(0, '一'), item(1, '二'), item(2, '三')])
          : { success: true, text: 'Video context' };
      chat.mockImplementation(answer);
      seedKeys(claude('d24-f'));
      expect((await run({}, 'd24-f')).result.success).toBe(true);
      seedKeys([{ provider: 'openai', apiKey: 'd24-g', model: 'gpt-4o-mini' }]);
      expect((await run({ onPartialLines: jest.fn() }, 'd24-g')).result.success).toBe(true);
      expect(chatStream).not.toHaveBeenCalled();
    });
  });

  test('streaming mode: an HTTP 5xx from chatStream is retried like chat() (D18)', async () => {
    seedKeys([{ provider: 'ollama', apiKey: 'oll-5xx', model: 'llama3' }], {
      yousub_streaming_mode: true,
    });
    const warnSpy = jest.spyOn(Logger, 'warn');
    const infoSpy = jest.spyOn(Logger, 'info');
    chat.mockResolvedValue({ success: true, text: 'Video context' });
    chatStream
      .mockResolvedValueOnce({ success: false, statusCode: 503, message: 'HTTP 503: busy' })
      .mockResolvedValueOnce({
        success: true,
        text: '[00:00:00] こんにちは\n[00:00:01] 世界',
        usage: { totalTokens: 12, promptTokens: 5, completionTokens: 7 },
        model: 'llama3',
      });

    const pending = translate([seg('Hello', 0), seg('World', 1000)], 'en', 'ja');
    await jest.advanceTimersByTimeAsync(5000);
    const result = await pending;

    try {
      expect(result.success).toBe(true);
      expect(chatStream).toHaveBeenCalledTimes(2);
      // Retried inside the same attempt (the status now reaches callProviderWithRetry),
      // not left to a sweep round as before.
      expect(warnSpy).toHaveBeenCalledWith('Translator', 'Retry 1/2 for ollama after 1000ms...');
      expect(infoSpy.mock.calls.some((c) => String(c[1]).startsWith('[SWEEP] Round'))).toBe(false);
    } finally {
      warnSpy.mockRestore();
      infoSpy.mockRestore();
    }
  });

  test('MergeFixer pendingIndices triggers retranslateShiftedLines and recovers', async () => {
    seedKeys([{ provider: 'openai', apiKey: 'mf-1', model: 'gpt-4o-mini' }]);

    fixFn.mockResolvedValueOnce({
      lines: ['Xin chao', ''],
      pendingIndices: [1],
    });

    let batchCall = 0;
    chat.mockImplementation(async (_p, _m, _k, userPrompt) => {
      if (isJsonBatchPrompt(userPrompt)) {
        batchCall++;
        const { lines } = JSON.parse(userPrompt);
        if (batchCall === 1) {
          return {
            success: true,
            text: JSON.stringify({
              lines: lines.map((l) => ({ n: l.n, t: 'Dich ' + (l.s ?? l.t) })),
            }),
          };
        }
        return {
          success: true,
          text: JSON.stringify({ lines: [{ n: 0, t: 'The gioi da sua' }] }),
        };
      }
      return { success: true, text: 'Summary' };
    });

    const segments = [seg('Hello', 0), seg('World', 1000)];
    const result = await translate(segments, 'en', 'vi');

    expect(result.success).toBe(true);
    expect(result.translated).toEqual(['Xin chao', 'The gioi da sua']);
  });

  test('foreign script triggers re-translation and falls back to original if still empty after 3 rounds', async () => {
    seedKeys([{ provider: 'openai', apiKey: 'fs-1', model: 'gpt-4o-mini' }]);

    let retranslateCalls = 0;
    let initialDone = false;
    chat.mockImplementation(async (_p, _m, _k, userPrompt) => {
      if (isJsonBatchPrompt(userPrompt)) {
        if (!initialDone) {
          initialDone = true;
          return {
            success: true,
            text: JSON.stringify({
              lines: [
                { n: 0, t: 'Xin chao 朋友' }, // contaminated CJK in Latin target 'vi'
                { n: 1, t: 'Tot lam' },
              ],
            }),
          };
        }
        retranslateCalls++;
        if (retranslateCalls === 1) {
          return {
            success: true,
            text: JSON.stringify({ lines: [{ n: 0, t: 'Van con 漢字' }] }),
          };
        }
        // Return whitespace on remaining rounds -> still empty -> falls back to original
        return {
          success: true,
          text: JSON.stringify({ lines: [{ n: 0, t: '   ' }] }),
        };
      }
      return { success: true, text: 'Summary' };
    });

    const segments = [seg('Original zero', 0), seg('Very good', 1000)];
    const result = await translate(segments, 'en', 'vi');

    expect(result.success).toBe(true);
    // Round 1 had 汉字 (foreign script); round 2 whitespace failed validCount so parseJsonResponse
    // kept original clean text ('Original zero'), terminating the loop cleanly after 2 rounds.
    expect(retranslateCalls).toBe(2);
    expect(result.translated).toEqual(['Original zero', 'Tot lam']);
  });

  test('untranslated lines trigger LLM verification (retranslateWithVerification) to keep or fix', async () => {
    seedKeys([{ provider: 'openai', apiKey: 'uv-1', model: 'gpt-4o-mini' }]);

    const srcLine0 = 'This whole sentence stays completely unchanged';
    const srcLine1 = 'Another long English sentence left verbatim';

    chat.mockImplementation(async (_p, _m, _k, userPrompt, opts) => {
      if (opts?.systemPrompt?.includes('language verifier')) {
        return {
          success: true,
          text: JSON.stringify({
            lines: [
              { n: 0, t: srcLine0, k: true },
              { n: 1, t: 'Mot cau tieng Anh khac da dich', k: false },
            ],
          }),
        };
      }
      if (isJsonBatchPrompt(userPrompt)) {
        return {
          success: true,
          text: JSON.stringify({
            lines: [
              { n: 0, t: srcLine0 },
              { n: 1, t: srcLine1 },
            ],
          }),
        };
      }
      return { success: true, text: 'Summary' };
    });

    const result = await translate([seg(srcLine0, 0), seg(srcLine1, 1000)], 'en', 'vi');
    expect(result.success).toBe(true);
    expect(result.translated).toEqual([srcLine0, 'Mot cau tieng Anh khac da dich']);
  });

  test('Phase 93: anchor realignment fixes domino shift with zero extra calls and missingIndices retranslates dropped short/CJK slot', async () => {
    seedKeys([{ provider: 'openai', apiKey: 'anc-1', model: 'gpt-4o-mini' }]);

    let batchCalls = 0;
    chat.mockImplementation(async (_p, _m, _k, userPrompt) => {
      if (isJsonBatchPrompt(userPrompt)) {
        batchCalls++;
        const parsed = JSON.parse(userPrompt);
        if (batchCalls === 1) {
          // Return shifted JSON where slot 1 ("OK") was omitted and slot 2 shifted into n:1!
          return {
            success: true,
            text: JSON.stringify({
              lines: [
                { n: 0, a: 'Hello world today', t: 'Xin chao the gioi hom nay' },
                { n: 1, a: 'Goodbye my friend', t: 'Tam biet ban cua toi' },
              ],
            }),
            usage: { totalTokens: 40, promptTokens: 20, completionTokens: 20 },
          };
        }
        // Targeted retranslation of ONLY the 1 missing short cue (index 1: "OK")
        expect(parsed.lines).toHaveLength(1);
        expect(parsed.lines[0].s).toBe('OK');
        return {
          success: true,
          text: JSON.stringify({
            lines: [{ n: 0, a: 'OK', t: 'Duoc roi' }],
          }),
          usage: { totalTokens: 10, promptTokens: 5, completionTokens: 5 },
        };
      }
      return { success: true, text: 'Summary' };
    });

    const segments = [seg('Hello world today', 0), seg('OK', 1000), seg('Goodbye my friend', 2000)];
    const result = await translate(segments, 'en', 'vi');

    expect(result.success).toBe(true);
    expect(batchCalls).toBe(2); // 1 initial + 1 targeted single-line retranslation
    expect(result.translated).toEqual([
      'Xin chao the gioi hom nay',
      'Duoc roi',
      'Tam biet ban cua toi',
    ]);
    expect(result.stats.verification.anchorRealignments).toBe(1);
    expect(result.stats.verification.retranslatedLines).toBeGreaterThanOrEqual(1);
  });

  test('completeness sweep retries missed batch and recovers after transient failure', async () => {
    seedKeys([
      { provider: 'openai', apiKey: 'sw-1', model: 'gpt-4o-mini' },
      { provider: 'openai', apiKey: 'sw-2', model: 'gpt-4o-mini' },
    ]);

    let batchCalls = 0;
    chat.mockImplementation(async (_p, _m, _k, userPrompt) => {
      if (!isJsonBatchPrompt(userPrompt)) return { success: true, text: 'Summary' };
      batchCalls++;
      // Fail first two attempts (1 per key in initial pass) with 429 so batch fails into sweep;
      // succeed in sweep round 1 after cooldown wait.
      if (batchCalls <= 2) {
        return { success: false, statusCode: 429, message: 'Rate limited' };
      }
      const { lines } = JSON.parse(userPrompt);
      return {
        success: true,
        text: JSON.stringify({ lines: lines.map((l) => ({ n: l.n, t: 'JA:' + (l.s ?? l.t) })) }),
      };
    });

    const onBatchComplete = jest.fn();
    const onProgress = jest.fn();

    const p = translate(
      [seg('One', 0), seg('Two', 1000)],
      'en',
      'ja',
      10,
      onBatchComplete,
      null,
      onProgress
    );
    // Advance past key cooldown (10s) so sweep round 1 executes immediately
    await jest.advanceTimersByTimeAsync(11000);
    const result = await p;

    expect(result.success).toBe(true);
    expect(result.translated).toEqual(['JA:One', 'JA:Two']);
    expect(onProgress).toHaveBeenCalled();
    expect(onBatchComplete).toHaveBeenCalledWith(0, ['JA:One', 'JA:Two']);
  });

  test('returns INCOMPLETE_AFTER_SWEEP when one batch stays failing across all 3 sweep rounds', async () => {
    seedKeys([{ provider: 'openai', apiKey: 'fail-sweep-1', model: 'gpt-4o-mini' }]);

    // 55 segments -> 2 batches (50 + 5). Batch 1 succeeds, batch 2 always fails.
    const segments = Array.from({ length: 55 }, (_, i) => seg(`Line ${i}`, i * 1000));

    chat.mockImplementation(async (_p, _m, _k, userPrompt) => {
      if (!isJsonBatchPrompt(userPrompt)) return { success: true, text: 'Summary' };
      const { lines } = JSON.parse(userPrompt);
      if (lines.length === 5) {
        return { success: false, statusCode: 400, message: 'Bad request for batch 2' };
      }
      return {
        success: true,
        text: JSON.stringify({ lines: lines.map((l) => ({ n: l.n, t: 'JA:' + (l.s ?? l.t) })) }),
      };
    });

    const p = translate(segments, 'en', 'ja');
    await jest.advanceTimersByTimeAsync(5000);
    const result = await p;

    expect(result.success).toBe(false);
    expect(result.failureReason).toBe('INCOMPLETE_AFTER_SWEEP');
    // Batch 1 translations preserved, batch 2 kept original text
    expect(result.translated[0]).toBe('JA:Line 0');
    expect(result.translated[50]).toBe('Line 50');
  });

  test('Groq oversized payload runs waterfall across Groq keys and falls back to non-Groq', async () => {
    seedKeys([
      { provider: 'groq', apiKey: 'gq-1', model: 'llama-3.3-70b-versatile' },
      { provider: 'groq', apiKey: 'gq-2', model: 'llama-3.3-70b-versatile' },
      { provider: 'ollama', apiKey: 'oll-bk', model: 'qwen2' },
    ]);

    // Build 4 segments totaling > MAX_PAYLOAD_BYTES (95000 bytes)
    const bigText = 'word '.repeat(3000); // ~15k chars = 30KB UTF-16 per line
    const segments = [
      seg('S0 ' + bigText, 0),
      seg('S1 ' + bigText, 1000),
      seg('S2 ' + bigText, 2000),
      seg('S3 ' + bigText, 3000),
    ];

    let groqCalls = 0;
    chat.mockImplementation(async (provider, _m, apiKey, userPrompt, opts) => {
      if (opts?.systemPrompt?.includes('FULL transcript')) {
        return { success: true, text: 'Context ok' };
      }
      if (provider === 'groq') {
        groqCalls++;
        const parsed = JSON.parse(userPrompt);
        if (apiKey === 'gq-1') {
          if (groqCalls === 1) {
            return {
              success: true,
              text: JSON.stringify({
                lines: parsed.lines.map((l, idx) => ({ n: l.n, t: `G1:S${idx}` })),
              }),
            };
          }
          return { success: false, statusCode: 429, message: 'Groq rate limit' };
        }
        if (apiKey === 'gq-2') {
          return { success: false, statusCode: 413, message: 'Too big for groq' };
        }
      }
      // Fallback to non-Groq (ollama) translates remaining lines
      if (provider === 'ollama') {
        return { success: true, text: '[00:00:02] OL:S2\n[00:00:03] OL:S3' };
      }
      return { success: false, statusCode: 500, message: 'unexpected' };
    });

    const result = await translate(segments, 'en', 'ja');

    expect(result.success).toBe(true);
    expect(result.translated).toEqual(['G1:S0', 'G1:S1', 'OL:S2', 'OL:S3']);
  });

  test('Groq waterfall: a key rejected with HTTP 401 is skipped in later batches (D18)', async () => {
    // Three lines per batch (set on the keys; the waterfall needs more than two); each line
    // is large enough that every batch goes through the Groq payload split and waterfall.
    seedKeys([
      { provider: 'groq', apiKey: 'gq-bad', model: 'llama-3.3-70b-versatile', maxLinesPerBatch: 3 },
      {
        provider: 'groq',
        apiKey: 'gq-good',
        model: 'llama-3.3-70b-versatile',
        maxLinesPerBatch: 3,
      },
    ]);
    const bigText = 'word '.repeat(5000); // ~25k chars per line
    const segments = [0, 1, 2, 3, 4, 5].map((i) => seg(`S${i} ${bigText}`, i * 1000));

    chat.mockImplementation(async (_provider, _m, apiKey, userPrompt, opts) => {
      if (opts?.systemPrompt?.includes('FULL transcript')) {
        return { success: true, text: 'Context ok' };
      }
      if (apiKey === 'gq-bad') {
        return { success: false, statusCode: 401, message: 'HTTP 401: Invalid API Key' };
      }
      const parsed = JSON.parse(userPrompt);
      return {
        success: true,
        text: JSON.stringify({
          lines: parsed.lines.map((l) => ({ n: l.n, t: `OK:${String(l.s ?? l.t).slice(0, 2)}` })),
        }),
      };
    });

    const pending = translate(segments, 'en', 'ja');
    await jest.advanceTimersByTimeAsync(5000);
    const result = await pending;

    const badBatchCalls = chat.mock.calls.filter(
      (c) => c[2] === 'gq-bad' && !c[4]?.systemPrompt?.includes('FULL transcript')
    ).length;
    expect(result.success).toBe(true);
    expect(result.translated).toEqual(['OK:S0', 'OK:S1', 'OK:S2', 'OK:S3', 'OK:S4', 'OK:S5']);
    // Batch 1 learns the key is invalid; batch 2 skips it without a request.
    expect(badBatchCalls).toBe(1);
  });

  test('413 on <=2 segments with context strips context and retries via _internals', async () => {
    seedKeys([{ provider: 'ollama', apiKey: 'oll-413', model: 'm1' }]);

    let callCount = 0;
    chat.mockImplementation(async (_p, _m, _k, _userPrompt, opts) => {
      callCount++;
      if (opts?.systemPrompt?.includes('Video context summary')) {
        return { success: false, statusCode: 413, message: 'Payload too large' };
      }
      return { success: true, text: '[00:00:00] Retried OK' };
    });

    // Trigger via normal 2-segment flow where context summary succeeds first
    let summaryDone = false;
    chat.mockImplementation(async (_p, _m, _k, userPrompt, opts) => {
      if (!summaryDone && !userPrompt.includes('[00:00:00]')) {
        summaryDone = true;
        return { success: true, text: 'Video context summary' };
      }
      callCount++;
      if (opts?.systemPrompt?.includes('Video context summary')) {
        return { success: false, statusCode: 413, message: 'Context pushed payload over limit' };
      }
      return { success: true, text: '[00:00:00] Stripped OK' };
    });

    const result = await translate([seg('Short line', 0)], 'en', 'ja');
    expect(result.success).toBe(true);
    expect(result.translated).toEqual(['Stripped OK']);
    expect(callCount).toBeGreaterThanOrEqual(2);
    expect(_internals.MAX_PAYLOAD_BYTES).toBe(95000);
  });

  test('enforces a safe minimum maxTokens floor (>= 1500) for short JSON batches', async () => {
    seedKeys([{ provider: 'groq', apiKey: 'gsk_short', model: 'openai/gpt-oss-120b' }]);

    const observedMaxTokens = [];
    chat.mockImplementation(async (_p, _m, _k, userPrompt, opts) => {
      if (opts?.systemPrompt?.includes('FULL transcript')) {
        return { success: true, text: 'Context ok' };
      }
      observedMaxTokens.push(opts.maxTokens);
      const parsed = JSON.parse(userPrompt);
      return {
        success: true,
        text: JSON.stringify({
          lines: parsed.lines.map((l) => ({ n: l.n, t: `VI:${l.s ?? l.t}` })),
        }),
      };
    });

    const result = await translate(
      [seg('Short one', 0), seg('Short two', 1000), seg('Short three', 2000)],
      'en',
      'vi'
    );
    expect(result.success).toBe(true);
    expect(observedMaxTokens[0]).toBeGreaterThanOrEqual(1500);
  });

  test('Fix A3 & A4: guards out-of-bounds pendingIndices without crashing and sets 35s batch timeout', async () => {
    seedKeys([{ provider: 'google', apiKey: 'AIza-a34', model: 'gemini-2.5-flash' }]);

    // Force MergeFixer to return out-of-bounds index 50 and -1 alongside valid index 1
    fixFn.mockResolvedValueOnce({
      lines: ['Xin chao', ''],
      pendingIndices: [1, 50, -1],
    });

    const observedTimeouts = [];
    let batchCall = 0;
    chat.mockImplementation(async (_p, _m, _k, userPrompt, opts) => {
      if (isJsonBatchPrompt(userPrompt)) {
        observedTimeouts.push(opts.timeoutMs);
        batchCall++;
        const { lines } = JSON.parse(userPrompt);
        if (batchCall === 1) {
          return {
            success: true,
            text: JSON.stringify({
              lines: lines.map((l) => ({ n: l.n, t: 'Dich ' + (l.s ?? l.t) })),
            }),
          };
        }
        return {
          success: true,
          text: JSON.stringify({ lines: [{ n: 0, t: 'The gioi da sua' }] }),
        };
      }
      return { success: true, text: 'Summary' };
    });

    const result = await translate([seg('Hello', 0), seg('World', 1000)], 'en', 'vi');
    expect(result.success).toBe(true);
    expect(result.translated).toEqual(['Xin chao', 'The gioi da sua']);
    expect(observedTimeouts[0]).toBe(35000);
  });

  test('resolves provider "auto" keys for JSON mode, threads isIndexedJson to MergeFixer, and isolates dedup by videoId', async () => {
    seedKeys([{ provider: 'auto', apiKey: 'AIzaAutoJsonKey', model: 'auto' }]);

    let sawJsonPrompt = false;
    chat.mockImplementation(async (_p, _m, _k, userPrompt) => {
      if (isJsonBatchPrompt(userPrompt)) {
        sawJsonPrompt = true;
        const { lines } = JSON.parse(userPrompt);
        return {
          success: true,
          text: JSON.stringify({
            lines: lines.map((l) => ({ n: l.n, t: 'VI:' + (l.s ?? l.t) })),
          }),
        };
      }
      return { success: true, text: 'Summary' };
    });

    const p1 = translate([seg('First video', 0)], 'en', 'vi', 77, null, null, null, {
      videoId: 'vid-one',
    });
    const p2 = translate([seg('Second video', 0)], 'en', 'vi', 77, null, null, null, {
      videoId: 'vid-two',
    });
    const [r1, r2] = await Promise.all([p1, p2]);

    expect(sawJsonPrompt).toBe(true);
    expect(r1.translated).toEqual(['VI:First video']);
    expect(r2.translated).toEqual(['VI:Second video']);
    expect(fixFn.mock.calls[0][5]).toEqual(expect.objectContaining({ isIndexedJson: true }));
  });
});
