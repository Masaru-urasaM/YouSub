import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';

/**
 * Characterization tests for the exported translate() in src/background/translator.js.
 *
 * Purpose: pin the CURRENT externally-observable behavior of the translation
 * pipeline so a future behavior-preserving refactor of tryKeyForBatch can be
 * gated. These assert DECISIONS and OUTPUTS (success, ordering, recovery), not
 * line execution.
 *
 * Strategy:
 * - Mock the providers.js MODULE (not fetch). The engine talks to the LLM only
 *   through Providers.chat / Providers.chatStream. The default path is
 *   non-streaming (yousub_streaming_mode unset/false) so only chat is scripted.
 * - Mock merge-fixer.js to a clean 1:1 pass-through. The real MergeFixer is a
 *   large, network-capable post-processor (via RoughTranslator); stubbing it
 *   isolates translate()'s own decision logic, which is what gates the refactor.
 * - Use targetLang 'ja' (in NON_LATIN_TARGETS) so the foreign-script and
 *   untranslated-line re-translation cascades are short-circuited — the engine
 *   then makes exactly the Providers.chat calls we script.
 * - APIManager and the chrome storage mock are REAL: keys are seeded into
 *   chrome.storage.local and APIManager.getValidKeys() reads them, exercising
 *   the real key-selection path.
 */

const chat = jest.fn();
const chatStream = jest.fn();

jest.unstable_mockModule('../../src/background/providers.js', () => ({
  Providers: { chat, chatStream },
}));

// Clean 1:1 pass-through: no merges, nothing pending. Keeps translate()'s
// post-parse path deterministic and free of RoughTranslator/network calls.
// Named so the delegate-forwarding tests can inspect fix()'s 5th argument (the
// rough-translate delegate built by finalizeSuccessfulBatch). The constructor
// implementation survives jest.clearAllMocks() (only mockReset would drop it, and
// the config sets no resetMocks), so it stays a valid 1:1 pass-through per test.
const fixFn = jest.fn(async (segments, outputLines) => ({
  lines: [...outputLines],
  pendingIndices: [],
}));

jest.unstable_mockModule('../../src/background/merge-fixer.js', () => ({
  MergeFixer: { fix: fixFn },
}));

const { translate, _internals } = await import('../../src/background/translator.js');
const { Logger } = await import('../../src/shared/logger.js');
const { PipelineTelemetry } = await import('../../src/shared/pipeline-telemetry.js');
const { APIManager } = await import('../../src/background/api-manager.js');

// ─── Helpers ──────────────────────────────────────────────────────────

const TGT = 'ja'; // non-Latin target → skips sanitize/foreign/untranslated cascades

function seg(text, startMs) {
  return { text, startMs };
}

// Is this Providers.chat call a per-batch translation request? Batch prompts are
// JSON ({"lines":[{n,t},...]}); the context-summary call passes raw transcript.
function isBatchPrompt(userPrompt) {
  try {
    const parsed = JSON.parse(userPrompt);
    return parsed && Array.isArray(parsed.lines);
  } catch {
    return false;
  }
}

// Echo the parsed lines back with transformed text so validCount === length and
// index mapping holds (hadMismatch stays false). Marks each translation with a
// "JA:" prefix so tests can assert the mocked translation was actually applied.
function translateBatchResponse(userPrompt) {
  const { lines } = JSON.parse(userPrompt);
  const out = lines.map((l) => ({
    n: l.n,
    ...(l.a !== undefined ? { a: l.a } : {}),
    t: 'JA:' + (l.s !== undefined ? l.s : l.t),
  }));
  return { success: true, text: JSON.stringify({ lines: out }) };
}

const summaryResponse = { success: true, text: 'a short context summary' };

// Default content-aware chat: summary call → summary; batch call → echo lines.
function defaultChatImpl() {
  return async (_provider, _model, _apiKey, userPrompt) => {
    if (isBatchPrompt(userPrompt)) return translateBatchResponse(userPrompt);
    return summaryResponse;
  };
}

// Count only batch (translation) calls — the summary call fires first and must
// not be confused with the first batch attempt when scripting failover.
function batchCallCount() {
  return chat.mock.calls.filter((c) => isBatchPrompt(c[3])).length;
}

function seedKeys(keys) {
  chrome.storage.local.store = {
    yousub_api_keys: keys,
    yousub_failover_enabled: true,
    yousub_model_rotation: false,
    yousub_streaming_mode: false,
  };
}

// ─── Lifecycle ────────────────────────────────────────────────────────

describe('translate() characterization', () => {
  beforeEach(() => {
    // Fake timers: translate() can leave the 10 s context-summary timer pending after
    // it resolves (Promise.race does not cancel the loser), and a hung run waits for
    // the force timeout. Virtual timers keep both from hanging Jest.
    jest.useFakeTimers();
    jest.clearAllMocks();
    chat.mockImplementation(defaultChatImpl());
    // Distinct apiKey per test would be ideal, but each test seeds explicitly and
    // uses 429 (no retry wait) so the 10s keyCooldowns Map never blocks a later
    // test within a single batch attempt. Tests that exercise 429 use fresh keys.
  });

  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  // ── Behavior 1: Happy path ──────────────────────────────────────────
  test('happy path: resolves with same-length, in-order, translated output', async () => {
    seedKeys([{ provider: 'openai', apiKey: 'k1', model: 'gpt-4o-mini' }]);

    const segments = [seg('Hello', 0), seg('Good morning', 1000), seg('How are you', 2000)];

    const result = await translate(segments, 'en', TGT);

    expect(result.success).toBe(true);
    expect(Array.isArray(result.translated)).toBe(true);
    expect(result.translated).toHaveLength(segments.length);
    // Output items are translated STRINGS (finalResults holds the parsed lines),
    // in input order, with the mocked "JA:" translation applied.
    expect(result.translated).toEqual(['JA:Hello', 'JA:Good morning', 'JA:How are you']);
    // One summary call + one batch call (3 segments fit in a single batch).
    expect(batchCallCount()).toBe(1);
  });

  // ── Behavior 2: Failover (first batch attempt 429, next key recovers) ─
  test('failover: 429 on first key then success on second → recovers', async () => {
    // Two physical keys so a 429 on the first triggers the next-key attempt.
    seedKeys([
      { provider: 'openai', apiKey: 'fk1', model: 'gpt-4o-mini' },
      { provider: 'openai', apiKey: 'fk2', model: 'gpt-4o-mini' },
    ]);

    let batchAttempts = 0;
    chat.mockImplementation(async (_provider, _model, _apiKey, userPrompt) => {
      if (!isBatchPrompt(userPrompt)) return summaryResponse;
      batchAttempts += 1;
      // First batch attempt (first key) → rate limited; next key succeeds.
      if (batchAttempts === 1) {
        return { success: false, message: 'rate limited', statusCode: 429 };
      }
      return translateBatchResponse(userPrompt);
    });

    const segments = [seg('Alpha', 0), seg('Bravo', 1000)];

    const result = await translate(segments, 'en', TGT);

    // Recovery is observed via success + the mocked translation being applied,
    // NOT via hadFallback (a clean second-key success reports hadFallback=false;
    // translateBatchWithFailover returns the winning key's own flag).
    expect(result.success).toBe(true);
    expect(result.translated).toEqual(['JA:Alpha', 'JA:Bravo']);
    // Two batch attempts: the 429 on key #1, then the success on key #2.
    expect(batchCallCount()).toBe(2);
  });

  // ── Behavior 3: Abort via already-aborted external signal ────────────
  test('abort: already-aborted externalSignal resolves quickly without hanging', async () => {
    seedKeys([{ provider: 'openai', apiKey: 'ak1', model: 'gpt-4o-mini' }]);

    const ac = new AbortController();
    ac.abort();

    const segments = [seg('One', 0), seg('Two', 1000), seg('Three', 2000)];

    // No real network (all mocked) and globalAbort is tripped immediately, so the
    // batch loop breaks before any batch call. Must resolve, not hang.
    const result = await translate(segments, 'en', TGT, null, null, ac.signal);

    expect(result).toBeDefined();
    // No batch ever succeeded → reported as failure; nothing translated.
    expect(result.success).toBe(false);
    expect(batchCallCount()).toBe(0);
  });

  // ── Behavior 4: Empty / invalid input guard ──────────────────────────
  test('empty input returns {translated:[], hadFallback:false} with no chat calls', async () => {
    seedKeys([{ provider: 'openai', apiKey: 'k1', model: 'gpt-4o-mini' }]);

    const result = await translate([], 'en', TGT);

    expect(result).toEqual({ translated: [], hadFallback: false });
    expect(chat).not.toHaveBeenCalled();
  });

  test('all-invalid segments (missing text / non-numeric startMs) hit the same guard', async () => {
    seedKeys([{ provider: 'openai', apiKey: 'k1', model: 'gpt-4o-mini' }]);

    const segments = [
      { startMs: 0 }, // missing text
      { text: 'no timestamp' }, // missing/invalid startMs
      { text: '', startMs: 1000 }, // empty text
    ];

    const result = await translate(segments, 'en', TGT);

    // The top-of-translate() filter strips all of these, then the empty guard fires.
    expect(result).toEqual({ translated: [], hadFallback: false });
    expect(chat).not.toHaveBeenCalled();
  });

  // ── Behavior 5: 5xx transient failure retries the SAME key (D6 gate) ──
  test('5xx transient failure retries the same key and recovers', async () => {
    seedKeys([{ provider: 'openai', apiKey: 'rk1', model: 'gpt-4o-mini' }]);

    let batchAttempts = 0;
    chat.mockImplementation(async (_provider, _model, _apiKey, userPrompt) => {
      if (!isBatchPrompt(userPrompt)) return summaryResponse;
      batchAttempts += 1;
      // First attempt: a retryable 5xx (statusCode >= 500). The retry on the SAME
      // key then succeeds — distinct from the 429 test, which switches keys.
      if (batchAttempts === 1) {
        return { success: false, statusCode: 503, message: 'Service Unavailable' };
      }
      return translateBatchResponse(userPrompt);
    });

    const segments = [seg('Hello', 0), seg('World', 1000)];

    // tryKeyForBatch's retry loop does `await wait(RETRY_DELAYS_MS[0])` (1000ms)
    // between attempt 0 and attempt 1, so the pending promise must be driven by the
    // fake clock before it can resolve.
    const p = translate(segments, 'en', TGT);
    await jest.advanceTimersByTimeAsync(1000);
    const result = await p;

    expect(result.success).toBe(true);
    expect(result.translated).toEqual(['JA:Hello', 'JA:World']);
    // Two calls to the SAME key (503 then the retry success) — not a failover.
    expect(batchCallCount()).toBe(2);
  });

  // ── Behavior 6: non-JSON timestamped text → text parser (D6 gate) ─────
  test('non-JSON timestamped text falls through to the text parser', async () => {
    seedKeys([{ provider: 'openai', apiKey: 'tk1', model: 'gpt-4o-mini' }]);

    chat.mockImplementation(async (_provider, _model, _apiKey, userPrompt) => {
      if (!isBatchPrompt(userPrompt)) return summaryResponse;
      // NOT JSON → parseJsonResponse returns null → the engine falls through to the
      // timestamp text parser, which keys translations off the [HH:MM:SS] tags that
      // formatTimestamp(startMs) emits (0 → [00:00:00], 1000 → [00:00:01]).
      return { success: true, text: '[00:00:00] TXT:Hello\n[00:00:01] TXT:World' };
    });

    const segments = [seg('Hello', 0), seg('World', 1000)];

    const result = await translate(segments, 'en', TGT);

    expect(result.success).toBe(true);
    // Both timestamped lines matched and were applied in input order.
    expect(result.translated).toEqual(['TXT:Hello', 'TXT:World']);
    expect(batchCallCount()).toBe(1);
  });

  // ── Behavior 7: 413 (payload too large) → recursive split (D6 gate) ───
  test('413 on the full batch recursively splits and still translates all lines', async () => {
    seedKeys([{ provider: 'openai', apiKey: 'pk1', model: 'gpt-4o-mini' }]);

    chat.mockImplementation(async (_provider, _model, _apiKey, userPrompt) => {
      if (!isBatchPrompt(userPrompt)) return summaryResponse;
      const { lines } = JSON.parse(userPrompt);
      // Reject any batch with more than 2 lines as 413; accept smaller batches. The
      // failover layer's "all keys returned 413" safety net then recursively splits
      // (segments.length > 2 && depth < MAX_RECURSION_DEPTH).
      if (lines.length > 2) {
        return { success: false, statusCode: 413, message: 'Payload Too Large' };
      }
      return translateBatchResponse(userPrompt);
    });

    const segments = [seg('A', 0), seg('B', 1000), seg('C', 2000), seg('D', 3000)];

    const result = await translate(segments, 'en', TGT);

    expect(result.success).toBe(true);
    expect(result.translated).toEqual(['JA:A', 'JA:B', 'JA:C', 'JA:D']);
    // The 4-line batch 413s, then it is split into halves that each succeed →
    // strictly more than one batch attempt.
    expect(batchCallCount()).toBeGreaterThan(1);
  });

  // ── Behavior 8: low-quality output accepted on the last/only key ──────
  test('low-quality (zero valid lines) JSON is accepted on the last/only key', async () => {
    seedKeys([{ provider: 'openai', apiKey: 'qk1', model: 'gpt-4o-mini' }]);

    chat.mockImplementation(async (_provider, _model, _apiKey, userPrompt) => {
      if (!isBatchPrompt(userPrompt)) return summaryResponse;
      // Valid JSON shape but an EMPTY lines array → validCount 0 (below threshold).
      // Because this is the only key (isLastKey), the engine accepts it rather than
      // failing the batch — pinning the accept-on-last-key escape hatch. With no
      // line replaced, the original source text is preserved.
      return { success: true, text: JSON.stringify({ lines: [] }) };
    });

    const segments = [seg('Hello', 0), seg('World', 1000)];

    const result = await translate(segments, 'en', TGT);

    expect(result.success).toBe(true);
    expect(result.translated).toEqual(['Hello', 'World']);
    expect(batchCallCount()).toBe(1);
  });

  // ── Behavior 9: rough-translate delegate forwarding (Phase B-d seam) ──
  // finalizeSuccessfulBatch builds the SW->content rough-translate delegate from
  // (tabId, options.src) and forwards it as MergeFixer.fix's 5th argument. That
  // wiring is otherwise mocked away, so assert it directly on the recorded fix()
  // call — a dropped/undefined forward would silently disable on-device rough
  // back-translation on the real path yet pass every other test.
  test('forwards a delegate function to MergeFixer.fix when a tabId + concrete src are present', async () => {
    seedKeys([{ provider: 'openai', apiKey: 'dk1', model: 'gpt-4o-mini' }]);

    const segments = [seg('Hello', 0), seg('World', 1000)];
    // tabId is translate()'s 4th positional argument.
    await translate(segments, 'en', TGT, 42);

    expect(fixFn).toHaveBeenCalledTimes(1);
    const args = fixFn.mock.calls[0];
    expect(args[2]).toBe('en'); // options.src threaded through
    expect(args[3]).toBe(TGT); // options.tgt threaded through
    expect(typeof args[4]).toBe('function'); // the built delegate
  });

  test('forwards a delegate function when src === "auto" + tabId are present (D8 LanguageDetector)', async () => {
    seedKeys([{ provider: 'openai', apiKey: 'dk2', model: 'gpt-4o-mini' }]);

    const segments = [seg('Hello', 0), seg('World', 1000)];
    await translate(segments, 'auto', TGT, 42);

    expect(fixFn).toHaveBeenCalledTimes(1);
    expect(fixFn.mock.calls[0][2]).toBe('auto');
    expect(typeof fixFn.mock.calls[0][4]).toBe('function');
  });

  test('passes no delegate (undefined) when there is no tabId', async () => {
    seedKeys([{ provider: 'openai', apiKey: 'dk3', model: 'gpt-4o-mini' }]);

    const segments = [seg('Hello', 0), seg('World', 1000)];
    await translate(segments, 'en', TGT, null);

    expect(fixFn).toHaveBeenCalledTimes(1);
    expect(fixFn.mock.calls[0][4]).toBeUndefined();
  });

  // ── Behavior 10: Seek-Aware Batch Priority Queue (Phase 79c) ───────
  test('prioritizes playhead batch, lookahead +1, forward batches, then backfills earlier batches', async () => {
    // 180 segments -> 4 batches (0..49, 50..99, 100..149, 150..179).
    seedKeys([{ provider: 'openai', apiKey: 'seek-k1', model: 'gpt-4o-mini' }]);

    const batchOrder = [];
    chat.mockImplementation(async (_provider, _model, _apiKey, userPrompt) => {
      if (!isBatchPrompt(userPrompt)) return summaryResponse;
      const { lines } = JSON.parse(userPrompt);
      batchOrder.push(lines[0].s ?? lines[0].t);
      return translateBatchResponse(userPrompt);
    });

    const segments = Array.from({ length: 180 }, (_, i) => seg(`Line_${i}`, i * 1000));
    // Playhead starts at 110s -> Batch 2 (Line_100..149). Expect: Batch 2, Batch 3 (forward), Batch 0, Batch 1.
    const p = translate(segments, 'en', TGT, null, null, null, null, {
      initialPlayheadMs: 110000,
    });
    for (let i = 0; i < 6; i++) {
      await jest.advanceTimersByTimeAsync(100);
    }
    const result = await p;

    expect(result.success).toBe(true);
    expect(batchOrder).toEqual(['Line_100', 'Line_150', 'Line_0', 'Line_50']);
  });

  test('dynamically jumps queue via getPlayheadMs when user seeks mid-translation', async () => {
    seedKeys([{ provider: 'openai', apiKey: 'seek-dyn-k1', model: 'gpt-4o-mini' }]);

    let simulatedPlayheadMs = 0;
    const batchOrder = [];
    chat.mockImplementation(async (_provider, _model, _apiKey, userPrompt) => {
      if (!isBatchPrompt(userPrompt)) return summaryResponse;
      const { lines } = JSON.parse(userPrompt);
      batchOrder.push(lines[0].s ?? lines[0].t);
      if (batchOrder.length === 1) {
        // User seeks ahead to 160s (Batch 3) right after Batch 0 finishes!
        simulatedPlayheadMs = 160000;
      }
      return translateBatchResponse(userPrompt);
    });

    const segments = Array.from({ length: 180 }, (_, i) => seg(`Seg_${i}`, i * 1000));
    const p = translate(segments, 'en', TGT, null, null, null, null, {
      getPlayheadMs: () => simulatedPlayheadMs,
    });
    for (let i = 0; i < 6; i++) {
      await jest.advanceTimersByTimeAsync(100);
    }
    const result = await p;

    expect(result.success).toBe(true);
    // Batch 0 runs first, then jumps straight to Batch 3 (Seg_150), then backfills Batch 1 (Seg_50) and Batch 2 (Seg_100)
    expect(batchOrder).toEqual(['Seg_0', 'Seg_150', 'Seg_50', 'Seg_100']);
  });

  // ── Behavior 11: Style Preset, Glossary & Video Metadata Context (Phase 90) ──
  test('injects style preset, glossary, and video/channel metadata into context prompts', async () => {
    seedKeys([{ provider: 'openai', apiKey: 'ctx-k1', model: 'gpt-4o-mini' }]);

    const capturedSystemPrompts = [];
    chat.mockImplementation(async (_provider, _model, _apiKey, userPrompt, chatOpts) => {
      const sysText =
        typeof chatOpts === 'string' ? chatOpts : String(chatOpts?.systemPrompt || '');
      capturedSystemPrompts.push(sysText);
      if (!isBatchPrompt(userPrompt)) return summaryResponse;
      return translateBatchResponse(userPrompt);
    });

    const segments = [seg('Stateful components use hooks.', 0)];
    const result = await translate(segments, 'en', TGT, null, null, null, null, {
      styleId: 'technical',
      glossary: {
        keepTermsText: 'React, Hooks',
        glossaryPairsText: 'stateful => có trạng thái',
        pronounRule: 'Use neutral tone',
      },
      videoTitle: 'Mastering React Architecture',
      channelName: 'Tech Explained',
    });

    expect(result.success).toBe(true);
    expect(capturedSystemPrompts[0]).toContain('Mastering React Architecture');
    expect(capturedSystemPrompts[0]).toContain('Tech Explained');
    expect(capturedSystemPrompts[1]).toContain('Technical / IT');
    expect(capturedSystemPrompts[1]).toContain('KEEP UNTRANSLATED: React, Hooks');
    expect(capturedSystemPrompts[1]).toContain('stateful => có trạng thái');
    expect(capturedSystemPrompts[1]).toContain('Use neutral tone');
  });

  test('prompts AI tone/register detection automatically in context summary when styleId defaults to auto', async () => {
    seedKeys([{ provider: 'openai', apiKey: 'ctx-k2', model: 'gpt-4o-mini' }]);

    const capturedSystemPrompts = [];
    chat.mockImplementation(async (_provider, _model, _apiKey, userPrompt, chatOpts) => {
      capturedSystemPrompts.push(String(chatOpts?.systemPrompt || ''));
      if (!isBatchPrompt(userPrompt)) return summaryResponse;
      return translateBatchResponse(userPrompt);
    });

    const segments = [seg('Welcome to Kubernetes deep dive.', 0)];
    const result = await translate(segments, 'en', TGT, null, null, null, null, {
      videoTitle: 'Kubernetes Architecture Explained',
      channelName: 'Cloud Native Lab',
    });

    expect(result.success).toBe(true);
    expect(capturedSystemPrompts[0]).toContain('tone/register');
    expect(capturedSystemPrompts[0]).toContain('Kubernetes Architecture Explained');
  });

  test('persists 24h lock on daily quota 429, sticks to fallback model, and skips locked primary on next run', async () => {
    chrome.storage.local.store = {
      yousub_api_keys: [
        { provider: 'google', apiKey: 'AIzaRotateDailyTest', model: 'gemini-2.5-flash' },
      ],
      yousub_failover_enabled: true,
      yousub_model_rotation: true,
      yousub_streaming_mode: false,
    };

    const modelsTried = [];
    chat.mockImplementation(async (_provider, model, _apiKey, userPrompt) => {
      if (!isBatchPrompt(userPrompt)) return summaryResponse;
      modelsTried.push(model);
      if (model === 'gemini-2.5-flash') {
        return {
          success: false,
          statusCode: 429,
          message: 'Quota exceeded for quota metric Requests per day (RPD)',
        };
      }
      return translateBatchResponse(userPrompt);
    });

    const segs1 = [seg('First video line', 0)];
    const res1 = await translate(segs1, 'en', TGT);
    expect(res1.success).toBe(true);
    expect(modelsTried[0]).toBe('gemini-2.5-flash');
    expect(modelsTried.length).toBeGreaterThanOrEqual(2);
    const activeFallback = modelsTried[1];

    const storedState = chrome.storage.local.store.yousub_model_rotation_state;
    expect(storedState).toBeDefined();
    const stateEntry = Object.values(storedState)[0];
    expect(stateEntry.primaryModel).toBe('gemini-2.5-flash');
    expect(stateEntry.activeModel).toBe(activeFallback);
    expect(stateEntry.exhaustedModels['gemini-2.5-flash'].expiresAt).toBeGreaterThan(Date.now());

    // Second run on the same key must lead directly with the sticky fallback without hitting locked primary
    modelsTried.length = 0;
    const res2 = await translate([seg('Second video line', 0)], 'en', TGT);
    expect(res2.success).toBe(true);
    expect(modelsTried).toEqual([activeFallback]);
  });
});

// ─── D11: the force timeout belongs to the run it guards ──────────────

describe('translate() force timeout (D11)', () => {
  const isForceTimeoutLog = (call) => String(call[1]).startsWith('Force timeout');
  const isForceTimeoutTelemetry = (call) =>
    call[1]?.error?.failureReason === 'TRANSLATOR_FORCE_TIMEOUT';
  let errorSpy;
  let telemetrySpy;
  let keysSpy = null;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    chat.mockImplementation(defaultChatImpl());
    errorSpy = jest.spyOn(Logger, 'error');
    telemetrySpy = jest.spyOn(PipelineTelemetry, 'update');
  });

  afterEach(() => {
    // Restored here, not in the test: a run that never settles must not leave
    // getValidKeys hanging for the tests that follow.
    keysSpy?.mockRestore();
    keysSpy = null;
    errorSpy.mockRestore();
    telemetrySpy.mockRestore();
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  test('a finished run reports no force timeout afterwards', async () => {
    seedKeys([{ provider: 'openai', apiKey: 'd11-done-key', model: 'gpt-4o-mini' }]);

    const result = await translate([seg('Hello', 0)], 'en', TGT, 7, null, null, null, {
      videoId: 'd11-done',
    });
    expect(result.success).toBe(true);

    // Well past the longest force timeout the run could have armed.
    await jest.advanceTimersByTimeAsync(_internals.MAX_FORCE_TIMEOUT_MS + 1000);

    expect(errorSpy.mock.calls.filter(isForceTimeoutLog)).toEqual([]);
    expect(telemetrySpy.mock.calls.filter(isForceTimeoutTelemetry)).toEqual([]);
  });

  test('a run that failed keeps its own failure reason', async () => {
    seedKeys([]);

    const result = await translate([seg('Hello', 0)], 'en', TGT, 7, null, null, null, {
      videoId: 'd11-failed',
    });
    expect(result.success).not.toBe(true);

    await jest.advanceTimersByTimeAsync(_internals.MAX_FORCE_TIMEOUT_MS + 1000);

    // The late timer used to overwrite NO_API_KEYS with TRANSLATOR_FORCE_TIMEOUT.
    expect(errorSpy.mock.calls.filter(isForceTimeoutLog)).toEqual([]);
    expect(telemetrySpy.mock.calls.filter(isForceTimeoutTelemetry)).toEqual([]);
    expect(telemetrySpy.mock.calls.map((call) => call[1]?.error?.failureReason)).toContain(
      'NO_API_KEYS'
    );
  });

  test('a run that hangs still ends with TRANSLATOR_FORCE_TIMEOUT', async () => {
    seedKeys([{ provider: 'openai', apiKey: 'd11-hang-key', model: 'gpt-4o-mini' }]);
    // Hang before the batch loop so no per-batch timeout can end the run first.
    keysSpy = jest
      .spyOn(APIManager, 'getValidKeys')
      .mockImplementation(() => new Promise(() => {}));
    const forceTimeoutMs = _internals.computeForceTimeoutMs(1);

    const pending = translate([seg('Hello', 0)], 'en', TGT, 7, null, null, null, {
      videoId: 'd11-hang',
    });
    await jest.advanceTimersByTimeAsync(forceTimeoutMs);
    // A run that never settles fails here with a readable diff, not a Jest timeout.
    const result = await Promise.race([pending, Promise.resolve('STILL_PENDING')]);

    expect(result).toEqual({ success: false, failureReason: 'TRANSLATOR_FORCE_TIMEOUT' });
    expect(errorSpy.mock.calls.filter(isForceTimeoutLog)).toEqual([
      ['Translator', `Force timeout after ${forceTimeoutMs / 1000}s`],
    ]);
    expect(telemetrySpy.mock.calls.filter(isForceTimeoutTelemetry)).toEqual([
      ['d11-hang', { stage: 'ERROR', error: { failureReason: 'TRANSLATOR_FORCE_TIMEOUT' } }],
    ]);
  });
});

// ─── D12 (b): a run stopped between two batches is not a finished translation ─

describe('translate() stopped between batches (D12 b)', () => {
  let telemetrySpy;
  let warnSpy;

  // Stages a run wrote for its video. emitTelemetry() passes an updater function, other
  // writes pass a patch object.
  const stagesWritten = () =>
    telemetrySpy.mock.calls.map((call) =>
      typeof call[1] === 'function' ? call[1]({}).stage : call[1]?.stage
    );

  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    chat.mockImplementation(defaultChatImpl());
    telemetrySpy = jest.spyOn(PipelineTelemetry, 'update');
    warnSpy = jest.spyOn(Logger, 'warn');
  });

  afterEach(() => {
    telemetrySpy.mockRestore();
    warnSpy.mockRestore();
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  // Two lines per batch, set on the key (not the batch-size constant): 4 lines -> 2 batches.
  const twoBatchKey = (apiKey) => ({
    provider: 'openai',
    apiKey,
    model: 'gpt-4o-mini',
    maxLinesPerBatch: 2,
  });
  const fourLines = () => [seg('One', 0), seg('Two', 1000), seg('Three', 2000), seg('Four', 3000)];

  test('a stop between batches ends the run as ABORTED, with the missing lines left null', async () => {
    seedKeys([twoBatchKey('d12b-stop-key')]);
    const ac = new AbortController();
    // The port disconnects (navigation, a new run) right after the first batch arrives,
    // while the loop waits before the second batch.
    const onBatchComplete = jest.fn(() => ac.abort());

    const pending = translate(fourLines(), 'en', TGT, 7, onBatchComplete, ac.signal, null, {
      videoId: 'd12b-stop',
    });
    await jest.advanceTimersByTimeAsync(1000);
    const result = await pending;

    expect(onBatchComplete).toHaveBeenCalledTimes(1);
    expect(batchCallCount()).toBe(1);
    expect(result).toMatchObject({ success: false, failureReason: 'ABORTED' });
    expect(result.translated).toEqual(['JA:One', 'JA:Two', null, null]);
    // A stopped run claims no terminal stage for the video: no COMPLETE (it is not
    // complete) and no ERROR (nothing failed; a replacement run may own the video now).
    expect(stagesWritten()).not.toContain('COMPLETE');
    expect(stagesWritten()).not.toContain('ERROR');
    expect(warnSpy).toHaveBeenCalledWith(
      'Translator',
      '[ABORTED] Run stopped with 1 of 2 batch(es) not translated.',
      { videoId: 'd12b-stop', doneBatches: 1, totalBatches: 2 }
    );
  });

  test('a stop after the last batch keeps the finished translation', async () => {
    seedKeys([twoBatchKey('d12b-late-key')]);
    const ac = new AbortController();
    let completed = 0;
    const onBatchComplete = jest.fn(() => {
      completed += 1;
      if (completed === 2) ac.abort();
    });

    const pending = translate(fourLines(), 'en', TGT, 7, onBatchComplete, ac.signal, null, {
      videoId: 'd12b-late',
    });
    await jest.advanceTimersByTimeAsync(1000);
    const result = await pending;

    expect(result.success).toBe(true);
    expect(result.failureReason).toBeUndefined();
    expect(result.translated).toEqual(['JA:One', 'JA:Two', 'JA:Three', 'JA:Four']);
    expect(stagesWritten()).toContain('COMPLETE');
  });
});

// ─── D12 (a, c): a stopped run neither answers a new request nor writes for it ────

describe('translate() after its run was stopped (D12 a, c)', () => {
  let telemetrySpy;
  let releaseFirstBatch;

  const key = (apiKey) => ({
    provider: 'openai',
    apiKey,
    model: 'gpt-4o-mini',
    maxLinesPerBatch: 2,
  });
  const lines = () => [seg('One', 0), seg('Two', 1000), seg('Three', 2000)];
  const stageOf = (call) =>
    typeof call[1] === 'function' ? call[1]({}).stage : (call[1]?.stage ?? null);

  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    telemetrySpy = jest.spyOn(PipelineTelemetry, 'update');
    // The first batch request hangs until the test releases it; later ones answer at once.
    let first = true;
    chat.mockImplementation(async (_p, _m, _k, userPrompt) => {
      if (!isBatchPrompt(userPrompt)) return summaryResponse;
      if (first) {
        first = false;
        await new Promise((resolve) => {
          releaseFirstBatch = resolve;
        });
        return { success: false, statusCode: 0, message: 'aborted' };
      }
      return translateBatchResponse(userPrompt);
    });
  });

  afterEach(() => {
    telemetrySpy.mockRestore();
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  test('(a) turning Translate off and on again starts a new run with its own batches', async () => {
    seedKeys([key('d12a-key')]);
    const oldRun = new AbortController();
    const stopped = translate(lines(), 'en', TGT, 7, jest.fn(), oldRun.signal, null, {
      videoId: 'd12a',
    });
    await jest.advanceTimersByTimeAsync(100);
    oldRun.abort(); // Translate off: the port disconnects while a request is in flight

    const onBatchComplete = jest.fn();
    const restarted = translate(
      lines(),
      'en',
      TGT,
      7,
      onBatchComplete,
      new AbortController().signal,
      null,
      { videoId: 'd12a' }
    );
    await jest.advanceTimersByTimeAsync(100);
    releaseFirstBatch();
    await jest.advanceTimersByTimeAsync(5000);

    expect(await stopped).toMatchObject({ success: false, failureReason: 'ABORTED' });
    expect(await restarted).toMatchObject({
      success: true,
      translated: ['JA:One', 'JA:Two', 'JA:Three'],
    });
    expect(onBatchComplete.mock.calls.map((c) => c[0])).toEqual([0, 2]);
  });

  test('(a) a request that joined a running translation starts its own when the owner stops', async () => {
    seedKeys([key('d12a-join-key')]);
    const owner = new AbortController();
    const first = translate(lines(), 'en', TGT, 7, null, owner.signal, null, { videoId: 'd12aj' });
    await jest.advanceTimersByTimeAsync(100);
    const joined = translate(lines(), 'en', TGT, 7, null, null, null, { videoId: 'd12aj' });
    await jest.advanceTimersByTimeAsync(100);
    owner.abort();
    releaseFirstBatch();
    await jest.advanceTimersByTimeAsync(5000);

    expect(await first).toMatchObject({ failureReason: 'ABORTED' });
    expect(await joined).toMatchObject({ success: true });
  });

  test('(c) a stopped run writes nothing more to the snapshot or the live stats', async () => {
    seedKeys([key('d12c-stop-key')]);
    const ac = new AbortController();
    const onStatsUpdate = jest.fn();
    const pending = translate(lines(), 'en', TGT, 7, null, ac.signal, null, {
      videoId: 'd12c-stop',
      onStatsUpdate,
    });
    await jest.advanceTimersByTimeAsync(100);
    ac.abort();
    telemetrySpy.mockClear(); // from here on the snapshot belongs to the next run
    releaseFirstBatch();
    await jest.advanceTimersByTimeAsync(5000);

    expect(await pending).toMatchObject({ failureReason: 'ABORTED' });
    expect(telemetrySpy.mock.calls.map(stageOf)).toEqual([]);
    expect(onStatsUpdate).not.toHaveBeenCalled();
  });

  test('(c) a run stopped before its force timeout does not report the timeout later', async () => {
    seedKeys([key('d12c-late-timer-key')]);
    const forceTimeoutMs = _internals.computeForceTimeoutMs(3);
    const ac = new AbortController();
    const pending = translate(lines(), 'en', TGT, 7, null, ac.signal, null, {
      videoId: 'd12c-late-timer',
    });
    await jest.advanceTimersByTimeAsync(100);
    ac.abort(); // the request in flight never answers, so the old run is still open
    telemetrySpy.mockClear();
    await jest.advanceTimersByTimeAsync(forceTimeoutMs);
    expect(await pending).toMatchObject({ success: false });
    expect(telemetrySpy.mock.calls.map(stageOf)).toEqual([]);
  });

  test('(c) a stopped run that still finishes leaves the snapshot to the run that replaced it', async () => {
    seedKeys([key('d12c-own-key')]);
    // The old run is stopped inside the post-processing of its last batch.
    let releaseFix;
    chat.mockImplementation(defaultChatImpl());
    fixFn.mockImplementationOnce(async (_segments, outputLines) => {
      await new Promise((resolve) => {
        releaseFix = resolve;
      });
      return { lines: [...outputLines], pendingIndices: [] };
    });
    const twoLines = () => lines().slice(0, 2);
    const ac = new AbortController();
    const old = translate(twoLines(), 'en', TGT, 7, null, ac.signal, null, { videoId: 'd12c-own' });
    await jest.advanceTimersByTimeAsync(100);
    ac.abort();
    // The replacement hangs in its first request while the old run finishes.
    let answer;
    chat.mockImplementation(async (_p, _m, _k, userPrompt) => {
      if (!isBatchPrompt(userPrompt)) return summaryResponse;
      await new Promise((resolve) => {
        answer = resolve;
      });
      return translateBatchResponse(userPrompt);
    });
    const replacement = translate(twoLines(), 'en', TGT, 7, null, null, null, {
      videoId: 'd12c-own',
    });
    await jest.advanceTimersByTimeAsync(100);
    telemetrySpy.mockClear();
    releaseFix();
    await jest.advanceTimersByTimeAsync(1000);
    expect(await old).toMatchObject({ success: true, superseded: true });
    expect(telemetrySpy.mock.calls.map(stageOf)).toEqual([]);

    answer();
    await jest.advanceTimersByTimeAsync(1000);
    const result = await replacement;
    expect(result.success).toBe(true);
    expect(result.superseded).toBeUndefined();
    expect(telemetrySpy.mock.calls.map(stageOf).at(-1)).toBe('COMPLETE');
  });

  test('(c) TRANSLATOR_FORCE_TIMEOUT stays the last stage while the losing work winds down', async () => {
    seedKeys([key('d12c-force-key')]);
    const forceTimeoutMs = _internals.computeForceTimeoutMs(3);
    chat.mockImplementation(async (_p, _m, _k, userPrompt) => {
      if (!isBatchPrompt(userPrompt)) return summaryResponse;
      // Slower than the force timeout, and it ignores the abort signal like a dead socket.
      await new Promise((resolve) => setTimeout(resolve, forceTimeoutMs + 5000));
      return translateBatchResponse(userPrompt);
    });
    const pending = translate(lines(), 'en', TGT, 7, null, null, null, { videoId: 'd12c-force' });
    await jest.advanceTimersByTimeAsync(forceTimeoutMs);
    expect(await pending).toEqual({ success: false, failureReason: 'TRANSLATOR_FORCE_TIMEOUT' });

    await jest.advanceTimersByTimeAsync(forceTimeoutMs * 2);
    expect(stageOf(telemetrySpy.mock.calls.at(-1))).toBe('ERROR');
    expect(telemetrySpy.mock.calls.at(-1)[1].error).toEqual({
      failureReason: 'TRANSLATOR_FORCE_TIMEOUT',
    });
  });
});

// ─── D18: a key the provider rejects is not tried again in the same run ──────

describe('translate() names the model at work in the telemetry (Decision 43)', () => {
  let telemetrySpy;
  let snapshots;

  beforeEach(() => {
    jest.clearAllMocks();
    snapshots = [];
    telemetrySpy = jest
      .spyOn(PipelineTelemetry, 'update')
      .mockImplementation(async (_id, patch) => snapshots.push(patch({})));
  });
  afterEach(() => telemetrySpy.mockRestore());

  const run = async (videoId, failingModel = null) => {
    const seen = [];
    chat.mockImplementation(async (_provider, model, _key, userPrompt) => {
      if (!isBatchPrompt(userPrompt)) return summaryResponse;
      const active = snapshots.at(-1).batches.find((b) => b.status === 'IN_FLIGHT');
      seen.push([model, active?.model]);
      if (model === failingModel) return { success: false, statusCode: 401, message: 'bad key' };
      return translateBatchResponse(userPrompt);
    });
    const result = await translate(
      [seg('One', 0), seg('Two', 1000), seg('Three', 2000)],
      'en',
      TGT,
      7,
      jest.fn(),
      null,
      null,
      { videoId }
    );
    expect(result.success).toBe(true);
    return seen;
  };
  const keys = () => [
    { provider: 'openai', apiKey: 'name-a', model: 'gpt-4o-mini', maxLinesPerBatch: 2 },
    { provider: 'deepseek', apiKey: 'name-b', model: 'deepseek-chat', maxLinesPerBatch: 2 },
  ];

  test('two providers taking turns: every request finds its own model in the snapshot', async () => {
    seedKeys(keys());
    const seen = await run('name-turns');
    expect(new Set(seen.map(([sent]) => sent)).size).toBe(2);
    for (const [sent, shown] of seen) expect(shown).toBe(sent);
  });

  test('a failed request moves the name on to the model that takes over', async () => {
    seedKeys(keys());
    const seen = await run('name-failover', 'gpt-4o-mini');
    expect(seen.map(([sent]) => sent)).toContain('gpt-4o-mini');
    for (const [sent, shown] of seen) expect(shown).toBe(sent);
  });
});

describe('translate() keys rejected with HTTP 401/403 (D18)', () => {
  let warnSpy;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    chat.mockImplementation(defaultChatImpl());
    warnSpy = jest.spyOn(Logger, 'warn');
  });

  afterEach(() => {
    warnSpy.mockRestore();
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  // Batch size set on the key (not the batch-size constant): 2 lines per batch.
  const entry = (apiKey, model, provider = 'openai') => ({
    provider,
    apiKey,
    model,
    maxLinesPerBatch: 2,
  });
  const lines = (n) => Array.from({ length: n }, (_, i) => seg(`Line ${i + 1}`, i * 1000));
  const callsFor = (fn, apiKey, model) =>
    fn.mock.calls.filter((c) => c[2] === apiKey && (model === undefined || c[1] === model)).length;
  const unauthorized = { success: false, statusCode: 401, message: 'HTTP 401: Invalid API Key' };
  const rejectionLogs = () =>
    warnSpy.mock.calls.filter((c) => String(c[1]).includes('for the rest of this run'));

  async function run(segments, options = {}) {
    const pending = translate(segments, 'en', TGT, 7, null, null, null, {
      videoId: 'd18-video',
      ...options,
    });
    await jest.advanceTimersByTimeAsync(5000);
    return pending;
  }

  test('an invalid key (HTTP 401) is sent one request for the whole run', async () => {
    // One physical key with two models, as model rotation lists it; 4 lines -> 2 batches.
    // Before the fix: 2 summary + 2x2 batch + 3 sweep rounds x 2 batches x 2 models = 18.
    seedKeys([entry('d18-bad-key', 'gpt-4o-mini'), entry('d18-bad-key', 'gpt-4o')]);
    chat.mockImplementation(async () => unauthorized);

    const result = await run(lines(4));

    expect(chat).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ success: false, failureReason: 'INCOMPLETE_AFTER_SWEEP' });
    // Lines that were never sent keep their original text, like failed batches.
    expect(result.translated).toEqual(['Line 1', 'Line 2', 'Line 3', 'Line 4']);
    // The failure toast still names every model with the provider's message.
    expect(result.failures).toEqual(
      expect.arrayContaining([
        { provider: 'openai', model: 'gpt-4o-mini', message: 'HTTP 401: Invalid API Key' },
        { provider: 'openai', model: 'gpt-4o', message: 'HTTP 401: Invalid API Key' },
      ])
    );
    expect(rejectionLogs()).toHaveLength(1);
    expect(rejectionLogs()[0][2]).toEqual({
      provider: 'openai',
      model: 'gpt-4o-mini',
      status: 401,
      scope: 'key',
    });
    // The key itself never reaches the log.
    expect(JSON.stringify(warnSpy.mock.calls)).not.toContain('d18-bad-key');
  });

  test('a mixed key set: the invalid key is tried once and the valid key translates everything', async () => {
    seedKeys([entry('d18-mixed-bad', 'gpt-4o-mini'), entry('d18-mixed-good', 'gpt-4o-mini')]);
    const valid = defaultChatImpl();
    chat.mockImplementation(async (provider, model, apiKey, prompt) =>
      apiKey === 'd18-mixed-bad' ? unauthorized : valid(provider, model, apiKey, prompt)
    );

    const result = await run(lines(6));

    expect(result.success).toBe(true);
    expect(result.translated).toEqual(lines(6).map((s) => 'JA:' + s.text));
    expect(callsFor(chat, 'd18-mixed-bad')).toBe(1);
  });

  test('HTTP 403 skips only that model; the same key still translates with its other model', async () => {
    seedKeys([entry('d18-403-key', 'gpt-4o'), entry('d18-403-key', 'gpt-4o-mini')]);
    const valid = defaultChatImpl();
    chat.mockImplementation(async (provider, model, apiKey, prompt) =>
      model === 'gpt-4o'
        ? { success: false, statusCode: 403, message: 'HTTP 403: model not allowed' }
        : valid(provider, model, apiKey, prompt)
    );

    const result = await run(lines(4));

    expect(result.success).toBe(true);
    expect(callsFor(chat, 'd18-403-key', 'gpt-4o')).toBe(1);
    expect(callsFor(chat, 'd18-403-key', 'gpt-4o-mini')).toBeGreaterThanOrEqual(2);
    expect(rejectionLogs().map((c) => c[2])).toEqual([
      { provider: 'openai', model: 'gpt-4o', status: 403, scope: 'model' },
    ]);
  });

  test.each([429, 500])('HTTP %i is not a rejected key', async (statusCode) => {
    seedKeys([entry(`d18-${statusCode}-key`, 'gpt-4o-mini')]);
    const valid = defaultChatImpl();
    let failedOnce = false;
    chat.mockImplementation(async (provider, model, apiKey, prompt) => {
      if (!failedOnce && !isBatchPrompt(prompt)) {
        failedOnce = true;
        return { success: false, statusCode, message: `HTTP ${statusCode}` };
      }
      return valid(provider, model, apiKey, prompt);
    });

    const result = await run(lines(4));

    expect(result.success).toBe(true);
    expect(batchCallCount()).toBe(2);
    expect(rejectionLogs()).toEqual([]);
  });

  test('streaming mode: a 401 from chatStream also rejects the key for the run', async () => {
    // OpenRouter has no JSON mode, so streaming mode sends batches through chatStream.
    seedKeys([entry('d18-stream-key', 'openrouter/auto', 'openrouter')]);
    chrome.storage.local.store.yousub_streaming_mode = true;
    chatStream.mockImplementation(async () => unauthorized);

    const result = await run(lines(4));

    // Before the fix: 2 batches + 3 sweep rounds x 2 batches = 8 streaming requests.
    expect(chatStream).toHaveBeenCalledTimes(1);
    expect(result.success).toBe(false);
    expect(rejectionLogs()).toHaveLength(1);
  });
});
