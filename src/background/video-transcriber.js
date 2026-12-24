import { Logger } from '../shared/logger.js';
import { YOUSUB_PROVIDERS } from '../shared/providers-registry.js';
import { APIManager } from './api-manager.js';
import { Providers } from './providers.js';
import { HealthManager } from './health.js';
import { Cache } from './cache.js';
import { cleanResponse } from './translator-prompts.js';
import { saveDebugBatch } from './translator-quality.js';
import { maskApiKey } from '../shared/pipeline-telemetry.js';
import {
  DENSE_LINE_COUNT,
  hasImpossibleTiming,
  parseTimestampToMs,
  resolveLineTimes,
} from './subtitle-timing.js';

export { parseTimestampToMs };

/**
 * video-transcriber.js — Gemini YouTube URL Video Transcription Fallback
 *
 * Generates timestamped (and translated) subtitles directly from a public
 * YouTube URL using the user's configured Google Gemini API key when native
 * YouTube transcripts / caption tracks are unavailable.
 *
 * Designed for windowed playback-driven fetching:
 * - Fixed safe window size W = 240s (4 minutes), calibrated with
 *   MEDIA_RESOLUTION_LOW + fps = 0.2 so even two consecutive batches fit
 *   comfortably under ~80% of Free Tier TPM/RPM ceilings.
 */

export const DEFAULT_WINDOW_SEC = 240;
export const DEFAULT_FPS = 0.2;
export const MEDIA_RESOLUTION_LOW = 'MEDIA_RESOLUTION_LOW';
export const VIDEO_REQUEST_TIMEOUT_MS = 90000;
export const GEMINI_VIDEO_FALLBACK_MODELS = ['gemini-2.5-flash', 'gemini-2.0-flash'];
/** Requests spent on one window when the answers are unusable (each one costs quota). */
export const MAX_UNUSABLE_ANSWERS = 3;

const SUBTITLE_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    lines: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          // Text, not numbers: MM:SS is Gemini's own notation for video time (Decision 45).
          start: { type: 'STRING' },
          end: { type: 'STRING' },
          original: { type: 'STRING' },
          translated: { type: 'STRING' },
        },
        required: ['start', 'end', 'original', 'translated'],
      },
    },
  },
  required: ['lines'],
};

/**
 * Normalize a YouTube video ID (regular watch or Shorts) into a canonical public watch URL.
 */
export function normalizeYouTubeVideoUrl(videoId) {
  if (!videoId || typeof videoId !== 'string') return null;
  const trimmed = videoId.trim();
  if (!/^[A-Za-z0-9_-]{6,32}$/.test(trimmed)) return null;
  return `https://www.youtube.com/watch?v=${trimmed}`;
}

/**
 * Compute start/end boundaries for 0-indexed window `batchIndex`.
 */
export function computeBatchRange(batchIndex, durationSec, windowSec = DEFAULT_WINDOW_SEC) {
  if (
    !Number.isInteger(batchIndex) ||
    batchIndex < 0 ||
    !Number.isFinite(windowSec) ||
    windowSec <= 0
  ) {
    return null;
  }

  const startSec = batchIndex * windowSec;
  const hasKnownDuration = Number.isFinite(durationSec) && durationSec > 0;
  if (hasKnownDuration && startSec >= durationSec) return null;

  const endSec = hasKnownDuration
    ? Math.min((batchIndex + 1) * windowSec, durationSec)
    : (batchIndex + 1) * windowSec;
  if (endSec <= startSec) return null;

  return {
    batchIndex,
    startSec,
    endSec,
    startMs: Math.round(startSec * 1000),
    endMs: Math.round(endSec * 1000),
  };
}

export function getTotalBatches(durationSec, windowSec = DEFAULT_WINDOW_SEC) {
  if (!Number.isFinite(durationSec) || durationSec <= 0) return null;
  if (!Number.isFinite(windowSec) || windowSec <= 0) return null;
  return Math.ceil(durationSec / windowSec);
}

/**
 * Select a Gemini model suitable for YouTube URL multimodal input.
 */
export function resolveGeminiVideoModel(configuredModel) {
  if (!configuredModel || configuredModel === 'auto' || /^gemini-1\.5-/i.test(configuredModel)) {
    return 'gemini-2.5-flash';
  }
  return configuredModel;
}

function formatSecLabel(sec) {
  const whole = Math.max(0, Math.floor(sec));
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = whole % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function buildGeminiVideoPrompt(targetLang, startSec, endSec) {
  const langObj = YOUSUB_PROVIDERS.languages.find((l) => l.code === targetLang);
  const targetLangName = langObj ? langObj.name : targetLang || 'Vietnamese';
  const startLabel = formatSecLabel(startSec);
  const endLabel = formatSecLabel(endSec);

  return (
    `Transcribe all spoken dialogue in this video clip (${startLabel} to ${endLabel}) ` +
    `and translate each subtitle cue naturally into ${targetLangName}.\n` +
    `Rules:\n` +
    `1. Return JSON matching the schema: {"lines":[{"start":"MM:SS.s","end":"MM:SS.s","original":string,"translated":string}]}.\n` +
    `2. "start" and "end" are ABSOLUTE times from the start of the full video, between ${startLabel} and ${endLabel}. ` +
    `Always write minutes, a colon and two-digit seconds with one decimal, for example "00:59.5", "01:05.2"` +
    `${endSec >= 3600 ? ' (with hours from one hour on, for example "1:02:05.2")' : ''}. Never write plain seconds.\n` +
    `3. Split into concise, natural subtitle cues (about 1 to 2 sentences, roughly 2 to 7 seconds each) in chronological order.\n` +
    `4. "original" must be in the spoken language; "translated" must be natural ${targetLangName}.\n` +
    `5. If there is NO spoken speech in this segment (only silence, music, or sound effects), return {"lines":[]}. Never invent or hallucinate dialogue.`
  );
}

export function buildGeminiVideoPayloadOptions({
  videoUrl,
  startSec,
  endSec,
  fps = DEFAULT_FPS,
  targetLang = 'vi',
  model = 'gemini-2.5-flash',
  signal = null,
}) {
  const prompt = buildGeminiVideoPrompt(targetLang, startSec, endSec);
  const supportsThinkingConfig = /^gemini-(?:2\.5|3)/i.test(model);

  return {
    prompt,
    options: {
      temperature: 0.2,
      maxTokens: 65535,
      timeoutMs: VIDEO_REQUEST_TIMEOUT_MS,
      mediaResolution: MEDIA_RESOLUTION_LOW,
      ...(supportsThinkingConfig ? { thinkingBudget: 0 } : {}),
      responseFormat: { type: 'json_schema' },
      responseSchema: SUBTITLE_RESPONSE_SCHEMA,
      parts: [
        {
          fileData: {
            fileUri: videoUrl,
          },
          videoMetadata: {
            startOffset: `${startSec}s`,
            endOffset: `${endSec}s`,
            fps,
          },
        },
        { text: prompt },
      ],
      ...(signal ? { signal } : {}),
    },
  };
}

function extractJsonPayload(rawText) {
  if (!rawText || typeof rawText !== 'string') return null;
  const cleaned = cleanResponse(rawText);
  try {
    return JSON.parse(cleaned);
  } catch {
    const objStart = cleaned.indexOf('{');
    const objEnd = cleaned.lastIndexOf('}');
    if (objStart !== -1 && objEnd > objStart) {
      try {
        return JSON.parse(cleaned.slice(objStart, objEnd + 1));
      } catch {
        /* continue */
      }
    }
    const arrStart = cleaned.indexOf('[');
    const arrEnd = cleaned.lastIndexOf(']');
    if (arrStart !== -1 && arrEnd > arrStart) {
      try {
        return JSON.parse(cleaned.slice(arrStart, arrEnd + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

/**
 * Read one Gemini video answer: parse, repair minutes.seconds notation, offset-normalize,
 * clamp, sort and de-overlap. An answer that cannot be right is reported, so that it is never
 * taken for a part of the video without speech.
 * @returns {{entries: Array<object>, problem: string|null, lineCount: number,
 *   converted: number, discarded: number}} discarded: lines without a time inside the window
 */
export function readGeminiVideoAnswer(rawText, batchStartMs, batchEndMs) {
  const parsed = extractJsonPayload(rawText);
  const rawLines = Array.isArray(parsed) ? parsed : parsed?.lines;
  if (!Array.isArray(rawLines)) {
    return { entries: [], problem: 'INVALID_JSON', lineCount: 0, converted: 0, discarded: 0 };
  }

  const spoken = [];
  for (const item of rawLines) {
    if (!item || typeof item !== 'object') continue;
    const original = String(item.original ?? item.source ?? item.text ?? '').trim();
    const translated = String(item.translated ?? item.text ?? item.translation ?? original).trim();
    if (!original && !translated) continue;
    spoken.push({
      start: item.start ?? item.startSec ?? item.startMs,
      end: item.end ?? item.endSec ?? item.endMs,
      original: original || translated,
      text: translated || original,
    });
  }

  const { times, converted } = resolveLineTimes(spoken, batchEndMs / 1000);
  const parsedItems = spoken
    .map(({ original, text }, i) => ({ ...times[i], original, text }))
    .filter((it) => !Number.isNaN(it.startMs));
  const { entries, placed, distinct } = placeInWindow(parsedItems, batchStartMs, batchEndMs);

  let problem = null;
  if (placed * 2 < spoken.length) problem = 'TIMES_OUTSIDE_WINDOW';
  // A few lines with one and the same time share it; many of them are no transcript.
  else if (
    (placed >= DENSE_LINE_COUNT && distinct.length * 2 < placed) ||
    hasImpossibleTiming(distinct)
  ) {
    problem = 'IMPOSSIBLE_TIMING';
  }
  return {
    entries,
    problem,
    lineCount: spoken.length,
    converted,
    discarded: spoken.length - placed,
  };
}

/** Entries of one Gemini video answer (see readGeminiVideoAnswer). */
export function sanitizeGeminiVideoEntries(rawText, batchStartMs, batchEndMs) {
  return readGeminiVideoAnswer(rawText, batchStartMs, batchEndMs).entries;
}

function placeInWindow(parsedItems, batchStartMs, batchEndMs) {
  // Detect whether Gemini returned chunk-relative timestamps (0..window) for a batch > 0.
  const windowMs = Math.max(1000, batchEndMs - batchStartMs);
  let shouldShiftByBatchStart = false;
  if (batchStartMs > 0) {
    const allInRelativeWindow = parsedItems.every(
      (it) => it.startMs >= 0 && it.startMs <= windowMs + 15000
    );
    const hasStrictlyBeforeBatchStart = parsedItems.some(
      (it) => it.startMs < Math.max(0, batchStartMs - 15000)
    );
    const allStrictlyBelowBatchStart = parsedItems.every((it) => it.startMs < batchStartMs);
    if (allInRelativeWindow && (hasStrictlyBeforeBatchStart || allStrictlyBelowBatchStart)) {
      shouldShiftByBatchStart = true;
    }
  }

  const clamped = [];
  for (const item of parsedItems) {
    let startMs = shouldShiftByBatchStart ? item.startMs + batchStartMs : item.startMs;
    let endMs = shouldShiftByBatchStart ? item.endMs + batchStartMs : item.endMs;

    if (endMs <= batchStartMs || startMs >= batchEndMs) continue;
    startMs = Math.max(batchStartMs, Math.min(startMs, batchEndMs));
    endMs = Math.min(batchEndMs, Math.max(startMs + 200, endMs));
    if (endMs <= startMs) continue;

    clamped.push({
      startMs,
      endMs,
      original: item.original,
      text: item.text,
      isAiGenerated: true,
    });
  }

  // Lines that start together stay in the order in which they were written.
  clamped.sort((a, b) => a.startMs - b.startMs);

  const ranges = new Set();
  const distinct = clamped.filter((e) => {
    const range = `${e.startMs}_${e.endMs}`;
    return !ranges.has(range) && ranges.add(range);
  });

  return { entries: separateLines(clamped), placed: clamped.length, distinct };
}

/**
 * End every line where the next one starts. Lines that start together, which is common with
 * times in whole seconds, share the time up to the next line instead of replacing each other.
 * @param {Array<object>} lines sorted by startMs
 */
function separateLines(lines) {
  const separated = [];
  for (let i = 0; i < lines.length;) {
    const { startMs } = lines[i];
    let nextIndex = i;
    while (nextIndex < lines.length && lines[nextIndex].startMs === startMs) nextIndex++;
    const texts = new Set();
    const group = lines.slice(i, nextIndex).filter(({ original, text }) => {
      const key = `${original}\n${text}`;
      return !texts.has(key) && texts.add(key);
    });
    i = nextIndex;

    const lastEndMs = Math.max(...group.map((line) => line.endMs));
    const endMs = Math.min(lastEndMs, lines[nextIndex]?.startMs ?? Infinity);
    const totalChars = group.reduce((sum, line) => sum + line.text.length, 0);
    let chars = 0;
    let from = startMs;
    for (const line of group) {
      chars += line.text.length;
      const to = Math.round(startMs + ((endMs - startMs) * chars) / totalChars);
      if (to > from) separated.push({ ...line, startMs: from, endMs: to });
      from = to;
    }
  }
  return separated;
}

/**
 * Categorize Gemini video API failures so the scheduler knows whether to retry/rotate or abort fatally.
 */
export function classifyGeminiVideoError(status, message = '') {
  const msg = String(message || '').toLowerCase();

  if (
    status === 429 ||
    msg.includes('resource_exhausted') ||
    msg.includes('rate limit') ||
    msg.includes('quota')
  ) {
    return { failureReason: 'GEMINI_RATE_LIMITED', retryable: true };
  }

  if (
    status === 401 ||
    msg.includes('api_key_invalid') ||
    msg.includes('api key not valid') ||
    msg.includes('invalid api key')
  ) {
    return { failureReason: 'INVALID_API_KEY', retryable: true };
  }

  const mentionsApiOrModel =
    msg.includes('api key') ||
    msg.includes('model') ||
    msg.includes('billing') ||
    msg.includes('safety');

  if (!mentionsApiOrModel && (!status || status === 400 || status === 403 || status === 404)) {
    const isMediaInaccessible =
      msg.includes('private') ||
      msg.includes('unavailable') ||
      msg.includes('not accessible') ||
      msg.includes('cannot access') ||
      msg.includes('permission') ||
      msg.includes('youtube') ||
      msg.includes('video') ||
      msg.includes('fileuri') ||
      msg.includes('age') ||
      msg.includes('restricted') ||
      status === 403 ||
      status === 404;

    if (isMediaInaccessible) {
      return { failureReason: 'VIDEO_UNAVAILABLE_OR_PRIVATE', retryable: false };
    }
  }

  if (status >= 500 || msg.includes('timed out') || msg.includes('timeout')) {
    return { failureReason: 'GEMINI_TRANSIENT_ERROR', retryable: true };
  }

  return { failureReason: 'GEMINI_ERROR', retryable: true };
}

export async function getActiveGeminiKeys() {
  const keys = await APIManager.getValidKeys();
  return keys
    .filter((k) => {
      if (!k || !k.apiKey) return false;
      if (k.provider === 'google') return true;
      if (k.provider === 'auto') {
        return YOUSUB_PROVIDERS.detectProviderFromKey(k.apiKey) === 'google';
      }
      return false;
    })
    .map((k) => ({ ...k, provider: 'google' }));
}

export async function hasActiveGeminiKey() {
  const keys = await getActiveGeminiKeys();
  return keys.length > 0;
}

/**
 * Transcribe & translate one video time window `[startSec, endSec]` via Gemini YouTube URL input.
 */
export async function transcribeVideoWindow({
  videoId,
  batchIndex,
  startSec,
  endSec,
  durationSec = null,
  targetLang = 'vi',
  windowSec = DEFAULT_WINDOW_SEC,
  fps = DEFAULT_FPS,
  signal = null,
}) {
  if (signal?.aborted) {
    return { success: false, failureReason: 'ABORTED', batchIndex };
  }

  const videoUrl = normalizeYouTubeVideoUrl(videoId);
  if (!videoUrl) {
    return {
      success: false,
      failureReason: 'INVALID_VIDEO_ID',
      error: 'Invalid YouTube video ID',
      batchIndex,
    };
  }

  const range =
    typeof startSec === 'number' && typeof endSec === 'number' && endSec > startSec
      ? {
          batchIndex,
          startSec,
          endSec,
          startMs: Math.round(startSec * 1000),
          endMs: Math.round(endSec * 1000),
        }
      : computeBatchRange(batchIndex, durationSec, windowSec);

  if (!range) {
    return {
      success: false,
      failureReason: 'INVALID_BATCH_RANGE',
      error: 'Batch start exceeds video duration',
      batchIndex,
    };
  }

  const geminiKeys = await getActiveGeminiKeys();
  if (geminiKeys.length === 0) {
    return {
      success: false,
      failureReason: 'NO_GEMINI_KEY',
      error: 'No active Google Gemini API key configured',
      batchIndex,
    };
  }

  let lastError = 'Gemini video transcription failed';
  let lastReason = 'GEMINI_ERROR';
  let unusableAnswers = 0;
  let unusableError = '';
  const spent = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
  const triedPairs = new Set();

  keys: for (const keyObj of geminiKeys) {
    const primaryModel = resolveGeminiVideoModel(keyObj.model);
    const candidateModels = [
      primaryModel,
      ...GEMINI_VIDEO_FALLBACK_MODELS.filter((m) => m !== primaryModel),
    ];

    for (const model of candidateModels) {
      if (signal?.aborted) {
        return { success: false, failureReason: 'ABORTED', batchIndex };
      }

      const pairKey = `${keyObj.apiKey.slice(-6)}_${model}`;
      if (triedPairs.has(pairKey)) continue;
      triedPairs.add(pairKey);

      const { prompt, options } = buildGeminiVideoPayloadOptions({
        videoUrl,
        startSec: range.startSec,
        endSec: range.endSec,
        fps,
        targetLang,
        model,
        signal,
      });

      Logger.info(
        'VideoTranscriber',
        `Transcribing ${videoId} batch #${batchIndex + 1} (${range.startSec}s-${range.endSec}s) using ${model}`
      );

      const startTime = performance.now();
      const res = await Providers.chat('google', model, keyObj.apiKey, prompt, options);
      const elapsedMs = Math.round(performance.now() - startTime);

      if (signal?.aborted) {
        return { success: false, failureReason: 'ABORTED', batchIndex };
      }

      if (res.success && typeof res.text === 'string') {
        const answer = readGeminiVideoAnswer(res.text, range.startMs, range.endMs);
        const { entries, converted } = answer;
        for (const field of Object.keys(spent)) spent[field] += res.usage?.[field] || 0;
        await HealthManager.report('google', keyObj.apiKey, true, elapsedMs);

        if (answer.problem) {
          // The key works, the answer does not: ask the next model, and cache nothing.
          lastReason = 'GEMINI_BAD_RESPONSE';
          lastError = `Unusable answer from ${model} (${answer.problem})`;
          unusableError = lastError;
          saveDebugBatch({
            timestamp: new Date().toISOString(),
            provider: 'google',
            model,
            mode: 'gemini-video',
            windowRange: `${range.startSec}s-${range.endSec}s`,
            input: `[Gemini Video URL] ${videoUrl} (${range.startSec}s-${range.endSec}s)\n${prompt}`,
            output: res.text,
            systemPrompt: `mediaResolution=${MEDIA_RESOLUTION_LOW}, fps=${fps}`,
            success: false,
            duration: `${elapsedMs}ms`,
          });
          Logger.warn('VideoTranscriber', `Batch #${batchIndex + 1}: ${lastError}`, {
            videoId,
            batchIndex,
            model,
            problem: answer.problem,
            lineCount: answer.lineCount,
            entryCount: entries.length,
            converted,
            answerStart: res.text.slice(0, 200),
            answerEnd: res.text.slice(-200),
          });
          if (++unusableAnswers >= MAX_UNUSABLE_ANSWERS) {
            break keys;
          }
          continue;
        }

        if (converted > 0) {
          Logger.info('VideoTranscriber', 'Converted times written as minutes.seconds', {
            videoId,
            batchIndex,
            model,
            converted,
            lineCount: answer.lineCount,
          });
        }
        await Cache.mergeGeneratedBatch(videoId, targetLang, {
          windowSec,
          durationSec,
          batchIndex,
          entries,
        });
        saveDebugBatch({
          timestamp: new Date().toISOString(),
          provider: 'google',
          model,
          mode: 'gemini-video',
          windowRange: `${range.startSec}s-${range.endSec}s`,
          input: `[Gemini Video URL] ${videoUrl} (${range.startSec}s-${range.endSec}s)\n${prompt}`,
          output: res.text,
          systemPrompt: `mediaResolution=${MEDIA_RESOLUTION_LOW}, fps=${fps}`,
          success: true,
          duration: `${elapsedMs}ms`,
        });

        Logger.info(
          'VideoTranscriber',
          `Batch #${batchIndex + 1} complete for ${videoId}: ${entries.length} entries (${elapsedMs}ms)`,
          {
            videoId,
            batchIndex,
            model,
            keyMask: maskApiKey(keyObj.apiKey),
            entryCount: entries.length,
            discarded: answer.discarded,
            elapsedMs,
            usage: res.usage,
          }
        );

        return {
          success: true,
          batchIndex,
          entries,
          model,
          provider: 'google',
          keyMask: maskApiKey(keyObj.apiKey),
          usage: spent, // with the answers that were thrown away
          durationMs: elapsedMs,
          startMs: range.startMs,
          endMs: range.endMs,
        };
      }

      const classified = classifyGeminiVideoError(res.status ?? res.statusCode, res.message);
      lastError = res.message || lastError;
      lastReason = classified.failureReason;

      await HealthManager.report('google', keyObj.apiKey, false, elapsedMs);
      saveDebugBatch({
        timestamp: new Date().toISOString(),
        provider: 'google',
        model,
        mode: 'gemini-video',
        windowRange: `${range.startSec}s-${range.endSec}s`,
        input: `[Gemini Video URL] ${videoUrl} (${range.startSec}s-${range.endSec}s)`,
        output: lastError,
        systemPrompt: `mediaResolution=${MEDIA_RESOLUTION_LOW}, fps=${fps}`,
        success: false,
        duration: `${elapsedMs}ms`,
      });
      Logger.warn(
        'VideoTranscriber',
        `Batch #${batchIndex + 1} failed on ${model} (${classified.failureReason}): ${lastError}`
      );

      if (!classified.retryable) {
        return {
          success: false,
          failureReason: classified.failureReason,
          error: lastError,
          batchIndex,
        };
      }

      // Invalid key: skip remaining models on this same key and try next key.
      if (classified.failureReason === 'INVALID_API_KEY') break;
    }
  }

  // An invalid spare key is no reason to stop everything when another key has answered.
  if (unusableAnswers > 0 && lastReason === 'INVALID_API_KEY') {
    lastReason = 'GEMINI_BAD_RESPONSE';
    lastError = unusableError;
  }
  return {
    success: false,
    failureReason: lastReason,
    error: lastError,
    batchIndex,
    ...(spent.totalTokens > 0 ? { usage: spent } : {}),
  };
}
