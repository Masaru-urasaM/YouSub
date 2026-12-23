import { Logger } from '../shared/logger.js';
import { YOUSUB_PROVIDERS } from '../shared/providers-registry.js';

export const MAX_PAYLOAD_BYTES = 95000; // ~95KB safe limit for Groq (most restrictive provider)
export const MIN_WORDS_FOR_UNTRANSLATED = 4;
export const UNTRANSLATED_OVERLAP_THRESHOLD = 0.85;

export const NON_LATIN_TARGETS = new Set([
  'zh',
  'ja',
  'ko',
  'ar',
  'hi',
  'th',
  'ru',
  'uk',
  'el',
  'he',
  'bn',
]);

// eslint-disable-next-line no-misleading-character-class, no-irregular-whitespace -- intentional: matches foreign-script (incl. combining/ideographic-space) chars to detect contamination
export const FOREIGN_SCRIPT_DETECT = /[Ѐ-ԯ֐-ۿऀ-৿฀-๿　-〿぀-ゟ゠-ヿ㐀-䶿一-鿿가-힯豈-﫿]/;
// eslint-disable-next-line no-misleading-character-class, no-irregular-whitespace -- intentional: strips foreign-script (incl. combining/ideographic-space) chars from text
export const FOREIGN_SCRIPT_STRIP = /[Ѐ-ԯ֐-ۿऀ-৿฀-๿　-〿぀-ゟ゠-ヿ㐀-䶿一-鿿가-힯豈-﫿]/g;

export function detectForeignScriptLines(lines, tgt) {
  if (NON_LATIN_TARGETS.has(tgt)) return [];
  const contaminated = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line && typeof line === 'string' && FOREIGN_SCRIPT_DETECT.test(line)) {
      contaminated.push(i);
    }
  }
  return contaminated;
}

export function sanitizeForeignScript(lines, segments, tgt) {
  if (NON_LATIN_TARGETS.has(tgt)) return lines;
  return lines.map((line, i) => {
    if (!line || typeof line !== 'string') return line;
    const cleaned = line
      .replace(FOREIGN_SCRIPT_STRIP, '')
      .replace(/\s{2,}/g, ' ')
      .trim();
    if (cleaned !== line)
      Logger.debug('Translator', `[SANITIZE] Stripped foreign script from line`);
    if (!cleaned && segments && segments[i]) return segments[i].text;
    return cleaned;
  });
}

export function detectUntranslatedLines(lines, segments, tgt) {
  if (NON_LATIN_TARGETS.has(tgt)) return [];
  const untranslated = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const source = segments[i]?.text;
    if (!line || !source || typeof line !== 'string' || typeof source !== 'string') continue;

    const sourceWords = source.trim().split(/\s+/);
    if (sourceWords.length <= MIN_WORDS_FOR_UNTRANSLATED) continue;

    if (line.trim() === source.trim()) {
      untranslated.push(i);
      continue;
    }

    const lineWords = line.trim().toLowerCase().split(/\s+/);
    const srcWords = source.trim().toLowerCase().split(/\s+/);
    const srcSet = new Set(srcWords);
    const shared = lineWords.filter((w) => srcSet.has(w)).length;
    const overlap = shared / Math.max(srcWords.length, lineWords.length);
    if (overlap >= UNTRANSLATED_OVERLAP_THRESHOLD) {
      untranslated.push(i);
    }
  }
  return untranslated;
}

/**
 * Helper: Format milliseconds to [HH:MM:SS]
 */
export function formatTimestamp(ms) {
  const totalSeconds = Math.floor(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  const h = String(hours).padStart(2, '0');
  const m = String(minutes).padStart(2, '0');
  const s = String(seconds).padStart(2, '0');

  return `[${h}:${m}:${s}]`;
}

/**
 * Helper: Normalize any H:M:S format into a canonical H:M:S key (numbers only)
 * Handles [0:01:05], [00:1:5], [00:01:05] etc.
 */
export function normalizeTs(tsString) {
  if (!tsString) return '';
  const parts = tsString.replace(/[[\]]/g, '').split(':');
  if (parts.length !== 3) return tsString;
  const h = parseInt(parts[0], 10);
  const m = parseInt(parts[1], 10);
  const s = parseInt(parts[2], 10);
  return `${h}:${m}:${s}`;
}

/**
 * Noise reduction: Strip common LLM artifacts to extract raw subtitle lines.
 */
export function cleanResponse(text) {
  if (!text) return '';

  let cleaned = text.trim();

  // 1. Strip Markdown code blocks (``` ... ```)
  const codeBlockRegex = /```(?:\w+)?\n([\s\S]+?)```/;
  const match = cleaned.match(codeBlockRegex);
  if (match && match[1]) {
    cleaned = match[1].trim();
  }

  // 2. Clear common introductory noise (e.g., "Certainly!", "Here is the translation:")
  const noisePatterns = [
    /^Certainly!.*?\n/i,
    /^Sure!.*?\n/i,
    /^Here is the translation.*?\n/i,
    /^Translation:.*?\n/i,
    /^Please see below.*?\n/i,
  ];

  noisePatterns.forEach((pattern) => {
    cleaned = cleaned.replace(pattern, '').trim();
  });

  return cleaned;
}

// Phase 57: Build the system prompt template (extracted for reuse by Groq waterfall)
// Never change UNFILTERED & FAITHFUL rule, it is the most important rule.
export function buildSystemPrompt(context, src, tgt, segmentCount) {
  return `You are a professional subtitle translator for youtube. The input is a list of subtitle lines with timestamps of youtube's auto-generated subtitles.
VIDEO CONTEXT:
${context}

Translate the following subtitle lines from ${src} to ${tgt}.
CRITICAL RULES:
1. PRESERVE THE LINE COUNT EXACTLY. Return exactly ${segmentCount} lines, with exact format as the rules below.
2. REQUIRED FORMAT: #N [HH:MM:SS] {Translated Text}
   Example: #1 [00:00:12] Hello, #2 [00:00:13] Good morning
3. THE TIMESTAMP IS THE POINTER. I use timestamp to sync subtitles. So you must return the same timestamp for each translated line as provided in the input.
4. ONE-TO-ONE MAPPING: Output line #N must be the translation of ONLY input line #N. Do NOT merge content from multiple input lines into one output line. If a sentence spans multiple input lines, split the translation across the same line numbers.
5. Return ONLY the translated lines. No explanations. The translated text must be in ${tgt}.
6. UNFILTERED & FAITHFUL: Preserve all profanity, slang, and offensive language as-is. Do NOT censor, refine, or "beautify" the translation. If the source is vulgar, the translation MUST be equally vulgar in ${tgt}. 100% honesty to the source is mandatory, even if it is a swear word, slur, curse, profanity, or any other offensive, criminal, illegal language.
`;
}

const ANCHOR_CJK_THAI_REGEX = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\u0e00-\u0e7f]/;
const ANCHOR_PUNCT_STRIP =
  /[\s.,!?;:'"()[\]{}<>«»「」『』【】（）—–\-…·。、！？：；~`@#$%^&*+=|/\\]/g;

/**
 * Extract a short, deterministic source anchor snippet from a subtitle line.
 * CJK / Kana / Hangul / Thai: first 4-6 non-punctuation chars.
 * Space-delimited scripts: first 2-3 words (capped at 24 chars).
 */
export function extractSourceAnchor(text) {
  if (!text || typeof text !== 'string') return '';
  const trimmed = text.trim();
  if (!trimmed) return '';

  if (ANCHOR_CJK_THAI_REGEX.test(trimmed)) {
    const cleaned = trimmed.replace(ANCHOR_PUNCT_STRIP, '');
    return (cleaned || trimmed.replace(/\s+/g, '')).slice(0, 6);
  }

  const words = trimmed.split(/\s+/).filter(Boolean);
  return words.slice(0, 3).join(' ').slice(0, 24).trim();
}

export function normalizeAnchorText(text) {
  if (!text || typeof text !== 'string') return '';
  return text.toLowerCase().normalize('NFKC').replace(ANCHOR_PUNCT_STRIP, '').trim();
}

export function anchorsMatch(returnedNorm, expectedNorm) {
  if (!returnedNorm || !expectedNorm) return false;
  if (returnedNorm === expectedNorm) return true;
  const minLen = Math.min(returnedNorm.length, expectedNorm.length);
  if (minLen >= 3) {
    return returnedNorm.startsWith(expectedNorm) || expectedNorm.startsWith(returnedNorm);
  }
  return false;
}

/**
 * Deterministically realign parsed JSON items back to their true source slot
 * using echoed source anchors ("a") across delta in [-maxShift..+maxShift].
 * Requires zero extra API calls and reports any genuinely skipped/merged slots.
 */
export function realignBySourceAnchors(parsedItems, segments, { maxShift = 3 } = {}) {
  const expected = Array.isArray(segments) ? segments.length : 0;
  const placed = new Array(expected).fill(null);
  const lockedSlots = new Set();
  const expectedAnchors = (segments || []).map((s) =>
    normalizeAnchorText(extractSourceAnchor(s?.text || ''))
  );

  let anyAnchorReturned = false;
  for (const item of parsedItems || []) {
    if (normalizeAnchorText(item?.anchor || '')) {
      anyAnchorReturned = true;
      break;
    }
  }

  let anchorRealignments = 0;
  let hadReorder = false;

  if (!anyAnchorReturned) {
    for (const item of parsedItems || []) {
      const idx = item.idx;
      if (idx >= 0 && idx < expected && item.text) {
        placed[idx] = item.text;
        lockedSlots.add(idx);
        if (idx !== item.arrayPos) hadReorder = true;
      }
    }
  } else {
    const mismatched = [];

    // Pass 1: Lock all items whose echoed anchor matches their declared slot (or lack an anchor)
    for (const item of parsedItems || []) {
      const idx = item.idx;
      if (idx < 0 || idx >= expected || !item.text) continue;
      if (idx !== item.arrayPos) hadReorder = true;

      const itemNorm = normalizeAnchorText(item.anchor || '');
      if (!itemNorm || anchorsMatch(itemNorm, expectedAnchors[idx])) {
        if (!lockedSlots.has(idx)) {
          placed[idx] = item.text;
          lockedSlots.add(idx);
        }
      } else {
        mismatched.push({ ...item, normAnchor: itemNorm });
      }
    }

    // Pass 2: Realign mismatched items deterministically to their unique nearest matching slot
    const unresolved = [];
    for (const item of mismatched) {
      let bestDist = Infinity;
      let bestCandidates = [];
      for (let delta = -maxShift; delta <= maxShift; delta++) {
        if (delta === 0) continue;
        const candIdx = item.idx + delta;
        if (candIdx < 0 || candIdx >= expected || lockedSlots.has(candIdx)) continue;
        if (anchorsMatch(item.normAnchor, expectedAnchors[candIdx])) {
          const dist = Math.abs(delta);
          if (dist < bestDist) {
            bestDist = dist;
            bestCandidates = [candIdx];
          } else if (dist === bestDist) {
            bestCandidates.push(candIdx);
          }
        }
      }

      if (bestCandidates.length === 1) {
        const targetIdx = bestCandidates[0];
        placed[targetIdx] = item.text;
        lockedSlots.add(targetIdx);
        anchorRealignments++;
      } else {
        unresolved.push(item);
      }
    }

    // Pass 3: If an item's anchor wasn't matched anywhere nearby (e.g., model translated "a"),
    // keep its translation at its declared slot only if that slot is still unoccupied.
    for (const item of unresolved) {
      if (item.idx >= 0 && item.idx < expected && !lockedSlots.has(item.idx)) {
        placed[item.idx] = item.text;
        lockedSlots.add(item.idx);
      }
    }
  }

  const lines = [];
  const missingIndices = [];
  for (let i = 0; i < expected; i++) {
    if (placed[i] !== null) {
      lines.push(placed[i]);
    } else {
      lines.push(segments[i]?.text ?? '');
      missingIndices.push(i);
    }
  }

  return {
    lines,
    validCount: expected - missingIndices.length,
    hadReorder,
    anchorRealignments,
    missingIndices,
    usedAnchors: anyAnchorReturned,
  };
}

// Phase 58 & 93: JSON Structured Output — returns provider-specific config or null
export function getProviderJsonConfig(providerId, segmentCount, { sourceAnchorLock = true } = {}) {
  const provider = YOUSUB_PROVIDERS.getProvider(providerId);
  if (!provider || !provider.supportsJsonMode) return null;

  if (provider.apiStyle === 'gemini') {
    const itemProperties = sourceAnchorLock
      ? {
          n: { type: 'INTEGER' },
          a: { type: 'STRING' },
          t: { type: 'STRING' },
        }
      : {
          n: { type: 'INTEGER' },
          t: { type: 'STRING' },
        };
    return {
      responseFormat: true,
      responseSchema: {
        type: 'OBJECT',
        properties: {
          lines: {
            type: 'ARRAY',
            items: {
              type: 'OBJECT',
              properties: itemProperties,
              required: sourceAnchorLock ? ['n', 'a', 't'] : ['n', 't'],
            },
            minItems: segmentCount,
            maxItems: segmentCount,
          },
        },
        required: ['lines'],
      },
    };
  }

  if (provider.apiStyle === 'openai') {
    return { responseFormat: { type: 'json_object' } };
  }

  if (provider.apiStyle === 'anthropic') {
    const itemProperties = sourceAnchorLock
      ? {
          n: { type: 'integer' },
          a: { type: 'string' },
          t: { type: 'string' },
        }
      : {
          n: { type: 'integer' },
          t: { type: 'string' },
        };
    return {
      responseFormat: true,
      anthropicOutputFormat: {
        type: 'json_schema',
        schema: {
          type: 'object',
          properties: {
            lines: {
              type: 'array',
              description: `Must contain exact ${segmentCount} items`,
              items: {
                type: 'object',
                properties: itemProperties,
                required: sourceAnchorLock ? ['n', 'a', 't'] : ['n', 't'],
                additionalProperties: false,
              },
            },
          },
          required: ['lines'],
          additionalProperties: false,
        },
      },
    };
  }

  return null;
}

// Phase 58 & 93: JSON-in / JSON-out prompt with optional Source-Anchor Lock ("a")
export function buildJsonSystemPrompt(
  context,
  src,
  tgt,
  segmentCount,
  { sourceAnchorLock = true } = {}
) {
  if (!sourceAnchorLock) {
    return `You are a professional subtitle translator for youtube.
VIDEO CONTEXT:
${context}

The input is a JSON object containing ${segmentCount} subtitle lines.
Translate each line from ${src} to ${tgt} and return the same JSON structure with translated text.
Input/Output format: {"lines": [{"n": 0, "t": "..."}, {"n": 1, "t": "..."}, ...]}

CRITICAL RULES:
1. The output "lines" array MUST contain EXACTLY ${segmentCount} objects, same as input.
2. Each "n" value must match the input. Translate "t" only, keep "n" unchanged.
3. Object with "n": i is the translation of ONLY input "n": i. Do NOT merge multiple input lines into one.
4. If a sentence spans multiple lines, split the translation across the same line numbers.
5. UNFILTERED & FAITHFUL: Preserve all profanity, slang, and offensive language as-is. Do NOT censor, refine, or "beautify" the translation. If the source is vulgar, the translation MUST be equally vulgar in ${tgt}. 100% honesty to the source is mandatory, even if it is a swear word, slur, curse, profanity, or any other offensive, criminal, illegal language.
6. Return ONLY the JSON object. No explanations, no markdown.`;
  }

  return `You are a professional subtitle translator for youtube.
VIDEO CONTEXT:
${context}

The input is a JSON object containing ${segmentCount} subtitle lines:
Input format: {"lines": [{"n": 0, "a": "source anchor", "s": "source text"}, ...]}
Translate each line's "s" from ${src} to ${tgt} and return:
Output format: {"lines": [{"n": 0, "a": "source anchor", "t": "translated text"}, ...]}

CRITICAL RULES:
1. The output "lines" array MUST contain EXACTLY ${segmentCount} objects, same as input.
2. For every index "n": i, copy "n" unchanged AND copy input "a" (the source anchor) VERBATIM into output "a" BEFORE writing "t". Do NOT translate "a".
3. Output "t" for "n": i MUST translate ONLY input "s" of that exact same "n": i. NEVER merge adjacent lines or shift translations to another line index.
4. If a sentence spans multiple lines, split the translation across the exact same line numbers.
5. UNFILTERED & FAITHFUL: Preserve all profanity, slang, and offensive language as-is. Do NOT censor, refine, or "beautify" the translation. If the source is vulgar, the translation MUST be equally vulgar in ${tgt}. 100% honesty to the source is mandatory, even if it is a swear word, slur, curse, profanity, or any other offensive, criminal, illegal language.
6. Return ONLY the JSON object. No explanations, no markdown.`;
}

// Phase 58 & 93: User prompt for JSON mode — includes mini source anchor "a" when enabled
export function buildJsonUserPrompt(segments, { sourceAnchorLock = true } = {}) {
  const lines = sourceAnchorLock
    ? segments.map((s, i) => ({
        n: i,
        a: extractSourceAnchor(s.text),
        s: s.text,
      }))
    : segments.map((s, i) => ({ n: i, t: s.text }));
  return JSON.stringify({ lines });
}

export function buildVerificationPrompt(src, tgt, count) {
  return `You are a subtitle translator and language verifier.

The lines below may not have been translated properly from ${src} to ${tgt}.
For each line, translate it to ${tgt}.

HOWEVER: If a line is a proper noun, a name, a simple universal word, a brand name, or genuinely cannot be translated to ${tgt} — keep the original text and mark it.

Return JSON: {"lines": [{"n": 0, "t": "translated text", "k": false}, ...]}
- "n": line index (keep unchanged from input)
- "t": the correct translation in ${tgt}, OR the original text if keeping
- "k": true ONLY if the text is a proper noun / name / untranslatable. false if you translated it.

The output "lines" array MUST contain EXACTLY ${count} objects.
Return ONLY the JSON object. No explanations, no markdown.`;
}

export function parseVerificationResponse(responseText, expectedCount) {
  let cleaned = cleanResponse(responseText);
  let parsed;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    const jsonMatch = cleaned.match(/\{[\s\S]*"lines"\s*:\s*\[[\s\S]*\]\s*\}/);
    if (jsonMatch) {
      try {
        parsed = JSON.parse(jsonMatch[0]);
      } catch {
        return null;
      }
    } else {
      return null;
    }
  }

  let rawLines;
  if (Array.isArray(parsed)) rawLines = parsed;
  else if (parsed && Array.isArray(parsed.lines)) rawLines = parsed.lines;
  else return null;

  const result = [];
  for (let i = 0; i < rawLines.length && i < expectedCount; i++) {
    const entry = rawLines[i];
    if (entry && typeof entry === 'object') {
      result.push({
        index: typeof entry.n === 'number' ? entry.n : i,
        text: typeof entry.t === 'string' ? entry.t.trim() : '',
        keep: !!entry.k,
      });
    }
  }
  return result.length > 0 ? result : null;
}

// Phase 58: Parse JSON translation response, validate array length
export function parseJsonResponse(responseText, segments) {
  let cleaned = cleanResponse(responseText);

  let parsed;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    const jsonMatch = cleaned.match(/\{[\s\S]*"lines"\s*:\s*\[[\s\S]*\]\s*\}/);
    if (jsonMatch) {
      try {
        parsed = JSON.parse(jsonMatch[0]);
      } catch {
        return null;
      }
    } else {
      return null;
    }
  }

  let rawLines;
  if (Array.isArray(parsed)) {
    rawLines = parsed;
  } else if (parsed && Array.isArray(parsed.lines)) {
    rawLines = parsed.lines;
  } else {
    return null;
  }

  const expected = segments.length;
  let result = segments.map((s) => s.text);
  let validCount = 0;
  let hadReorder = false;
  let anchorRealignments = 0;
  let missingIndices = [];
  let usedAnchors = false;

  const isObjectFormat =
    rawLines.length > 0 &&
    typeof rawLines[0] === 'object' &&
    rawLines[0] !== null &&
    't' in rawLines[0];

  if (isObjectFormat) {
    const parsedItems = [];
    let minIdx = Infinity;
    let maxIdx = -Infinity;
    let hasZero = false;

    for (let i = 0; i < rawLines.length; i++) {
      const entry = rawLines[i];
      if (!entry || typeof entry !== 'object') continue;
      const rawN =
        typeof entry.n === 'number' && Number.isInteger(entry.n)
          ? entry.n
          : typeof entry.n === 'string' && /^\d+$/.test(entry.n.trim())
            ? Number(entry.n.trim())
            : -1;
      const text = typeof entry.t === 'string' ? entry.t.trim() : '';
      const anchor = typeof entry.a === 'string' ? entry.a.trim() : '';
      if (rawN >= 0 && text) {
        parsedItems.push({ rawIndex: rawN, arrayPos: i, text, anchor });
        if (rawN === 0) hasZero = true;
        if (rawN < minIdx) minIdx = rawN;
        if (rawN > maxIdx) maxIdx = rawN;
      }
    }

    const isOneBased =
      parsedItems.length > 0 &&
      !hasZero &&
      minIdx === 1 &&
      maxIdx <= expected &&
      (maxIdx === expected || (rawLines.length === expected && parsedItems.length === expected));
    const indexOffset = isOneBased ? 1 : 0;

    const normalizedItems = parsedItems.map((item) => ({
      idx: item.rawIndex - indexOffset,
      arrayPos: item.arrayPos,
      text: item.text,
      anchor: item.anchor,
    }));

    const aligned = realignBySourceAnchors(normalizedItems, segments);
    result = aligned.lines;
    validCount = aligned.validCount;
    hadReorder = aligned.hadReorder;
    anchorRealignments = aligned.anchorRealignments;
    missingIndices = aligned.missingIndices;
    usedAnchors = aligned.usedAnchors;

    Logger.trace(
      'Translator',
      `[JSON_PARSE] Object format: ${validCount}/${expected} placed by index${isOneBased ? ' (normalized 1-based)' : ''}${anchorRealignments > 0 ? ` (realigned ${anchorRealignments} via anchors)` : ''}`
    );
  } else {
    const filled = new Set();
    for (let i = 0; i < rawLines.length && i < expected; i++) {
      const text = typeof rawLines[i] === 'string' ? rawLines[i].trim() : '';
      if (text) {
        result[i] = text;
        filled.add(i);
        validCount++;
      }
    }
    for (let i = 0; i < expected; i++) {
      if (!filled.has(i)) missingIndices.push(i);
    }
  }

  if (rawLines.length !== expected) {
    Logger.warn(
      'Translator',
      `[JSON_PARSE] Array length mismatch: expected=${expected} actual=${rawLines.length}`
    );
  }

  return {
    lines: result,
    validCount,
    hadMismatch: rawLines.length !== expected || hadReorder || anchorRealignments > 0,
    anchorRealignments,
    missingIndices,
    usedAnchors,
  };
}

// Phase D6 (DEFERRED): timestamp text parser. Mirrors parseJsonResponse's shape.
// Maps [HH:MM:SS]-tagged response text back onto segments by normalized timestamp
// (queued FIFO per tag), keeping the original segment text where no tag matched.
export function parseTimestampedText(responseText, segments) {
  let cleanedText = cleanResponse(responseText);
  cleanedText = cleanedText.replace(/#\d+\s+(?=\[)/g, '');

  const tagRegex = /\[(\d{1,2}:\d{1,2}:\d{1,2})\]/g;
  const parsedQueues = {};
  let pendingTags = [];
  let lastEnd = 0;
  let match;

  while ((match = tagRegex.exec(cleanedText)) !== null) {
    const textBetween = cleanedText.substring(lastEnd, match.index).trim();
    if (textBetween && pendingTags.length > 0) {
      pendingTags.forEach((tag) => {
        const norm = normalizeTs(tag);
        if (!parsedQueues[norm]) parsedQueues[norm] = [];
        parsedQueues[norm].push(textBetween);
      });
      pendingTags = [];
    }
    pendingTags.push(match[1]);
    lastEnd = tagRegex.lastIndex;
  }

  const finalContent = cleanedText.substring(lastEnd).trim();
  if (finalContent && pendingTags.length > 0) {
    pendingTags.forEach((tag) => {
      const norm = normalizeTs(tag);
      if (!parsedQueues[norm]) parsedQueues[norm] = [];
      parsedQueues[norm].push(finalContent);
    });
  }

  let validLinesCount = 0;
  const resultLines = segments.map((s) => {
    const rawTs = formatTimestamp(s.startMs);
    const normTs = normalizeTs(rawTs);
    if (parsedQueues[normTs] && parsedQueues[normTs].length > 0) {
      validLinesCount++;
      return parsedQueues[normTs].shift();
    }
    return s.text;
  });

  return { lines: resultLines, validCount: validLinesCount };
}

// Phase 57: Partition keys into Groq and non-Groq groups (preserves ordering)
export function partitionKeysByProvider(apiKeys) {
  const groqKeys = [];
  const nonGroqKeys = [];
  for (const key of apiKeys) {
    if (key.provider === 'groq') {
      groqKeys.push(key);
    } else {
      nonGroqKeys.push(key);
    }
  }
  return { groqKeys, nonGroqKeys };
}

// Phase 57 & 93: Split segments into chunks that each fit within MAX_PAYLOAD_BYTES for Groq
export function splitForGroqPayload(segments, src, tgt, context, { sourceAnchorLock = true } = {}) {
  const chunks = [];
  let start = 0;

  while (start < segments.length) {
    let end = segments.length;

    while (end > start + 1) {
      const testSegments = segments.slice(start, end);
      const groqJson = getProviderJsonConfig('groq', testSegments.length, { sourceAnchorLock });
      const testSystemPrompt = groqJson
        ? buildJsonSystemPrompt(context, src, tgt, testSegments.length, { sourceAnchorLock })
        : buildSystemPrompt(context, src, tgt, testSegments.length);
      const testUserPrompt = groqJson
        ? buildJsonUserPrompt(testSegments, { sourceAnchorLock })
        : testSegments
            .map((s, i) => `#${i + 1} ${formatTimestamp(s.startMs)} ${s.text}`)
            .join('\n');
      const estimatedBytes = (testSystemPrompt.length + testUserPrompt.length) * 2;

      if (estimatedBytes <= MAX_PAYLOAD_BYTES) break;
      end = Math.floor((start + end) / 2);
    }

    if (end === start) end = start + 1;
    chunks.push(segments.slice(start, end));
    start = end;
  }

  return chunks;
}
