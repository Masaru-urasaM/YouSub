/**
 * cue-display-times.js — When a line made by Gemini is on screen (Decision 46)
 *
 * Gemini writes most times in whole seconds and often ends a line before the voice does, so a
 * line shown exactly from its start to its end disappears before anybody can read it. The times
 * in the cache stay as Gemini gave them; this module derives the times for the screen:
 *
 * 1. A line stays until it can be read, and a moment longer than its speech, if there is room.
 * 2. If there is no room, the next line waits for it, by MAX_DELAY_MS at most. When both are
 *    short of time, they share it according to their length.
 * 3. A short blank between two lines is closed, so that the box does not flicker.
 *
 * No line gets less time than it needs to be read or than Gemini gave it, whichever is shorter.
 * Captions with times made by people or by YouTube are left as they are.
 */

/** Reading speed in characters per second (Netflix Timed Text Style Guides, adult programs). */
const CHARS_PER_SEC = 17;
const CHARS_PER_SEC_KOREAN = 12;
const CHARS_PER_SEC_CHINESE = 9;
/** The guide for hearing-impaired viewers: like these lines, it is close to word for word. */
const CHARS_PER_SEC_JAPANESE = 7;

export const MIN_DISPLAY_MS = 1200;
export const MAX_DISPLAY_MS = 7000;
/** Whole seconds put the end of a line up to one second before the end of its speech. */
export const HOLD_AFTER_SPEECH_MS = 1000;
/** Less than the error of the start times themselves (about one second). */
export const MAX_DELAY_MS = 750;
export const MIN_BLANK_MS = 500;

const KANA_REGEX = /[\u3040-\u30ff]/;
const HAN_REGEX = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g;
const HANGUL_REGEX = /[\uac00-\ud7af]/g;

/** Time a viewer needs to read a line, within the limits for one subtitle. */
export function getReadingTimeMs(text) {
  const chars = String(text || '')
    .replace(/\s+/g, ' ')
    .trim();
  let seconds;
  if (KANA_REGEX.test(chars)) {
    seconds = chars.length / CHARS_PER_SEC_JAPANESE;
  } else {
    const han = (chars.match(HAN_REGEX) || []).length;
    const hangul = (chars.match(HANGUL_REGEX) || []).length;
    seconds =
      han / CHARS_PER_SEC_CHINESE +
      hangul / CHARS_PER_SEC_KOREAN +
      (chars.length - han - hangul) / CHARS_PER_SEC;
  }
  return Math.min(MAX_DISPLAY_MS, Math.max(MIN_DISPLAY_MS, Math.round(seconds * 1000)));
}

const readingTimeOf = (cue) => getReadingTimeMs(cue.text || cue.original);
const latestStartOf = (cue) => cue.startMs + (cue.isAiGenerated ? MAX_DELAY_MS : 0);

/**
 * When the line after `cue` should start, if it only depended on the time to read both.
 * @param {number} startMs start of `cue` on screen
 */
function getHandoverMs(cue, next, afterNext, startMs) {
  const needMs = readingTimeOf(cue);
  if (!next.isAiGenerated || !afterNext) return startMs + needMs;
  const nextNeedMs = readingTimeOf(next);
  const roomMs = latestStartOf(afterNext) - startMs;
  if (roomMs >= needMs + nextNeedMs) return startMs + needMs;

  const shareMs = Math.round((roomMs * needMs) / (needMs + nextNeedMs));
  const owedMs = Math.min(cue.endMs - cue.startMs, needMs);
  return startMs + Math.max(owedMs, shareMs);
}

/**
 * Times for the screen, one per cue and in the same order.
 * @param {Array<{startMs: number, endMs: number, text?: string, original?: string,
 *   isAiGenerated?: boolean}>} cues sorted by startMs, without overlaps
 * @returns {Array<{startMs: number, endMs: number}>} `cues` itself when nothing is to be changed
 */
export function getDisplayTimes(cues) {
  if (!cues.some((cue) => cue?.isAiGenerated)) return cues;

  const times = [];
  let startMs = cues[0].startMs;
  for (let i = 0; i < cues.length; i++) {
    const cue = cues[i];
    const next = cues[i + 1];
    if (!cue.isAiGenerated) {
      times.push({ startMs, endMs: cue.endMs });
      startMs = next?.startMs;
      continue;
    }

    const readEndMs = startMs + readingTimeOf(cue);
    const holdEndMs = Math.min(cue.endMs + HOLD_AFTER_SPEECH_MS, startMs + MAX_DISPLAY_MS);
    let endMs = Math.max(cue.endMs, readEndMs, holdEndMs);

    let nextStartMs = next?.startMs;
    if (next) {
      const handoverMs = getHandoverMs(cue, next, cues[i + 2], startMs);
      nextStartMs = Math.min(Math.max(next.startMs, handoverMs), latestStartOf(next));
      if (nextStartMs - endMs < MIN_BLANK_MS) endMs = nextStartMs;
    }
    times.push({ startMs, endMs });
    startMs = nextStartMs;
  }
  return times;
}
