/**
 * subtitle-timing.js — Timestamps of Gemini video answers (Decision 45)
 *
 * Gemini thinks about video time as MM:SS. Asked for seconds, it can switch to minutes.seconds
 * in the middle of an answer: 57.09, 59.99, 1.01 (= 1:01), 1.02, ... Read as seconds, three
 * minutes of dialogue end up inside a few seconds. This module recognizes that notation, and
 * tells an answer whose timing cannot be real from one that can.
 */

/** A line this short in plain seconds is no subtitle; in minutes.seconds it lasts up to 15 s. */
const CLOCK_MAX_RAW_DURATION_SEC = 0.15;
/** Share of lines that must look like minutes.seconds before a whole answer is converted. */
const CLOCK_MIN_SHARE = 0.8;
const ORDER_TOLERANCE_SEC = 1;
const WINDOW_TOLERANCE_SEC = 15;
const DEFAULT_LINE_SEC = 3;
/** For a line that ends when it starts (whole seconds); the next line cuts it if needed. */
const EMPTY_LINE_SEC = 1.5;

/** Nobody can speak this many subtitle lines within this time. */
export const DENSE_LINE_COUNT = 5;
const DENSE_SPAN_MS = 1000;

/**
 * Parse a timestamp value (seconds number, numeric string, or MM:SS / HH:MM:SS) to ms.
 */
export function parseTimestampToMs(val) {
  if (typeof val === 'number' && Number.isFinite(val) && val >= 0) {
    return Math.round(val * 1000);
  }
  if (typeof val !== 'string') return NaN;

  const trimmed = val
    .trim()
    .replace(/^\[|\]$/g, '')
    .replace(',', '.') // decimal comma
    .replace(/^(\d+:\d{1,2}):(\d{3})$/, '$1.$2'); // MM:SS:mmm
  if (!trimmed) return NaN;

  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    return Math.round(parseFloat(trimmed) * 1000);
  }

  // Without an hour, minutes may pass 59 ("75:10" in a long video).
  const partsMatch = trimmed.match(/^(?:(\d+):)?(\d{1,3}):(\d{1,2}(?:\.\d+)?)$/);
  if (!partsMatch) return NaN;

  const hours = partsMatch[1] ? parseInt(partsMatch[1], 10) : 0;
  const mins = parseInt(partsMatch[2], 10);
  const secs = parseFloat(partsMatch[3]);
  if ((partsMatch[1] && mins >= 60) || secs >= 60) return NaN;
  return Math.round((hours * 3600 + mins * 60 + secs) * 1000);
}

/** Value of a plain number read as minutes.seconds (1.1 = 1:10), or null if it cannot be one. */
function readAsClock(val) {
  const num = typeof val === 'string' && /^\d+(?:\.\d+)?$/.test(val.trim()) ? Number(val) : val;
  if (typeof num !== 'number' || !Number.isFinite(num) || num < 0) return null;
  const hundredths = Math.round(num * 100);
  if (Math.abs(num * 100 - hundredths) > 1e-6) return null; // more than two decimals
  const secs = hundredths % 100;
  return secs < 60 ? Math.floor(hundredths / 100) * 60 + secs : null;
}

function readLine({ start, end }) {
  const startSec = parseTimestampToMs(start) / 1000;
  const endMs = parseTimestampToMs(end);
  const endSec = Number.isNaN(endMs) ? startSec + DEFAULT_LINE_SEC : endMs / 1000;
  const startClock = readAsClock(start);
  const endClock = readAsClock(end);
  const clockLength = startClock !== null && endClock !== null ? endClock - startClock : -1;
  return {
    startSec,
    endSec,
    startClock,
    endClock,
    // Far too short in seconds, but a normal line in minutes.seconds (also across a minute).
    looksLikeClock:
      clockLength >= 0 &&
      clockLength <= CLOCK_MAX_RAW_DURATION_SEC * 100 &&
      endSec - startSec < CLOCK_MAX_RAW_DURATION_SEC + 0.4,
  };
}

/** Lines at the start that are clearly in seconds, before a switch hidden by a long silence. */
const MIN_CLOCK_LINES_AFTER_LEAD = 3;

const isTooShort = (line) =>
  line.endSec > line.startSec && line.endSec - line.startSec <= CLOCK_MAX_RAW_DURATION_SEC + 1e-6;

/**
 * The lines of an answer that is in minutes.seconds without a jump back that would show it:
 * from the first line on, or after a few opening lines in seconds.
 * @returns {Set<object>} empty when the answer is not of this kind
 */
function findClockLines(lines, limitSec) {
  const first = lines.findIndex((l) => l.looksLikeClock);
  const lead = lines.slice(0, Math.max(0, first));
  const leadIsSeconds =
    lead.length > 0 &&
    lines.length - first >= MIN_CLOCK_LINES_AFTER_LEAD &&
    lead.every((l) => l.endSec - l.startSec >= 0.5 && l.startSec <= lines[first].startClock);
  const rest = leadIsSeconds ? lines.slice(first) : lines;

  if (!rest.every((l) => l.startClock !== null && l.startClock <= limitSec)) return new Set();
  const clockLike = rest.filter((l) => l.looksLikeClock);
  const isClock = clockLike.some(isTooShort) && clockLike.length >= rest.length * CLOCK_MIN_SHARE;
  return new Set(isClock ? rest : []);
}

/**
 * Times in ms of the lines of one answer, in the order in which the model wrote them.
 * Lines in minutes.seconds are converted; everything else is taken as it is.
 * @param {Array<{start: *, end: *}>} rawLines
 * @param {number} windowEndSec end of the requested part of the video
 * @returns {{times: Array<{startMs: number, endMs: number}>, converted: number}}
 *   startMs is NaN for a line without a readable start.
 */
export function resolveLineTimes(rawLines, windowEndSec) {
  const lines = rawLines.map(readLine);
  const limitSec = windowEndSec + WINDOW_TOLERANCE_SEC;
  const readable = lines.filter((l) => !Number.isNaN(l.startSec));
  const clockLines = findClockLines(readable, limitSec);

  let prevSec = null;
  let inClock = false;
  let converted = 0;
  const times = lines.map((line) => {
    let { startSec, endSec } = line;
    if (Number.isNaN(startSec)) return { startMs: NaN, endMs: NaN };

    const jumpsBack = prevSec !== null && startSec < prevSec - ORDER_TOLERANCE_SEC;
    // Once the notation is known, speakers who overlap may be out of order by more.
    const toleranceSec = inClock ? WINDOW_TOLERANCE_SEC : ORDER_TOLERANCE_SEC;
    const clockFits =
      line.startClock !== null &&
      line.startClock <= limitSec &&
      (prevSec === null || line.startClock >= prevSec - toleranceSec);
    // The notation starts where the time jumps back although the text goes on.
    inClock = clockLines.has(line) || (jumpsBack && clockFits && (inClock || line.looksLikeClock));

    if (inClock) {
      startSec = line.startClock;
      endSec = line.endClock ?? startSec + DEFAULT_LINE_SEC;
      converted++;
    } else if (
      endSec < startSec &&
      line.endClock !== null &&
      line.endClock > startSec &&
      line.endClock - startSec <= WINDOW_TOLERANCE_SEC
    ) {
      endSec = line.endClock; // the switch happened inside this line: 59.99 -> 1.01
      converted++;
    }
    if (endSec <= startSec) endSec = startSec + EMPTY_LINE_SEC;
    prevSec = prevSec === null ? startSec : Math.max(prevSec, startSec);
    return { startMs: Math.round(startSec * 1000), endMs: Math.round(endSec * 1000) };
  });
  return { times, converted };
}

/**
 * True when more lines start within a moment than anybody can speak.
 * @param {Array<{startMs: number}>} entries sorted by startMs
 */
export function hasImpossibleTiming(entries) {
  for (let i = DENSE_LINE_COUNT - 1; i < entries.length; i++) {
    if (entries[i].startMs - entries[i - DENSE_LINE_COUNT + 1].startMs < DENSE_SPAN_MS) return true;
  }
  return false;
}
