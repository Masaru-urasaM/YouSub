import { describe, test, expect } from '@jest/globals';

const { resolveLineTimes, hasImpossibleTiming, parseTimestampToMs } =
  await import('../../src/background/subtitle-timing.js');

/**
 * Times of a real answer (gemini-2.5-flash-lite, part 0-240 s, 2026-12-24): plain seconds up to
 * 59.99, then minutes.seconds. Read as seconds, 47 of its 57 lines land between 1 s and 4 s.
 */
export const REAL_SWITCHED_TIMES = [
  [2.01, 4.99],
  [14.35, 15.49],
  [15.49, 17.89],
  [25.35, 28.99],
  [45.35, 49.29],
  [50.09, 51.09],
  [51.79, 53.09],
  [54.09, 55.49],
  [57.09, 58.19],
  [59.99, 1.01],
  [1.01, 1.03],
  [1.02, 1.04],
  [1.04, 1.06],
  [1.1, 1.15],
  [1.16, 1.18],
  [1.18, 1.19],
  [1.19, 1.21],
  [1.23, 1.24],
  [1.25, 1.28],
  [1.36, 1.39],
  [1.37, 1.39],
  [1.4, 1.42],
  [1.42, 1.43],
  [1.45, 1.46],
  [1.46, 1.48],
  [1.49, 1.51],
  [2.01, 2.03],
  [2.04, 2.05],
  [2.06, 2.09],
  [2.1, 2.13],
  [2.14, 2.15],
  [2.2, 2.23],
  [2.24, 2.25],
  [2.25, 2.27],
  [2.29, 2.31],
  [2.31, 2.34],
  [2.35, 2.39],
  [2.4, 2.45],
  [2.46, 2.48],
  [2.49, 2.5],
  [2.59, 3.01],
  [3.04, 3.05],
  [3.06, 3.08],
  [3.09, 3.11],
  [3.13, 3.14],
  [3.15, 3.17],
  [3.17, 3.2],
  [3.25, 3.27],
  [3.28, 3.29],
  [3.32, 3.33],
  [3.33, 3.34],
  [3.35, 3.38],
  [3.4, 3.41],
  [3.46, 3.47],
  [3.49, 3.5],
  [3.51, 3.53],
  [3.55, 3.56],
];

const toLines = (times) => times.map(([start, end]) => ({ start, end }));
const seconds = (result) => result.times.map((t) => [t.startMs / 1000, t.endMs / 1000]);

describe('subtitle-timing.js (Decision 45)', () => {
  test('real answer: the lines after 59.99 are converted and stay in order', () => {
    const result = resolveLineTimes(toLines(REAL_SWITCHED_TIMES), 240);
    const out = seconds(result);

    expect(out.slice(0, 9)).toEqual(REAL_SWITCHED_TIMES.slice(0, 9)); // seconds, untouched
    expect(out[9]).toEqual([59.99, 61]); // the switch is inside this line
    expect(out[10]).toEqual([61, 63]);
    expect(out[13]).toEqual([70, 75]); // 1.1 is 1:10
    expect(out.at(-1)).toEqual([235, 236]);
    expect(result.converted).toBe(48);
    out.forEach(([start, end], i) => {
      expect(end).toBeGreaterThan(start);
      if (i) expect(start).toBeGreaterThanOrEqual(out[i - 1][0]);
    });
    expect(hasImpossibleTiming(result.times)).toBe(false);
  });

  test('an answer that is in minutes.seconds from the first line on', () => {
    const lines = toLines([
      [0.14, 0.15],
      [0.45, 0.49],
      [1.58, 2.01],
      [3.4, 3.41],
    ]);
    expect(seconds(resolveLineTimes(lines, 240))).toEqual([
      [14, 15],
      [45, 49],
      [118, 121],
      [220, 221],
    ]);
    // Later part of the video, also as text.
    expect(seconds(resolveLineTimes([{ start: '4.01', end: '4.05' }], 480))).toEqual([[241, 245]]);
  });

  test('the switch is found when the first line after it has no length', () => {
    const lines = toLines([
      [55, 58],
      [1.01, 1.01],
      [1.05, 1.08],
    ]);
    expect(seconds(resolveLineTimes(lines, 240))).toEqual([
      [55, 58],
      [61, 62.5],
      [65, 68],
    ]);
  });

  test('overlapping speakers after the switch stay where they belong', () => {
    const lines = toLines([
      [50, 53],
      [58, 59.5],
      [1.01, 1.04],
      [1.3, 1.35],
      [1.28, 1.31],
      [1.36, 1.39],
    ]);
    expect(seconds(resolveLineTimes(lines, 240)).slice(2)).toEqual([
      [61, 64],
      [90, 95],
      [88, 91],
      [96, 99],
    ]);
  });

  test('opening lines in seconds, a long silence, then minutes.seconds', () => {
    for (const opening of [
      [2.01, 4.99],
      [0.5, 3],
    ]) {
      const lines = toLines([opening, [1.1, 1.15], [1.3, 1.35], [2.2, 2.25]]);
      expect(seconds(resolveLineTimes(lines, 240))).toEqual([
        opening,
        [70, 75],
        [90, 95],
        [140, 145],
      ]);
    }
  });

  test('a model that goes back to seconds is followed', () => {
    const lines = toLines([
      [58, 59],
      [1.02, 1.05],
      [70.5, 72],
      [75, 78],
    ]);
    expect(seconds(resolveLineTimes(lines, 240))).toEqual([
      [58, 59],
      [62, 65],
      [70.5, 72],
      [75, 78],
    ]);
  });

  test('plain seconds are never converted', () => {
    const cases = [
      [
        [1.01, 1.4], // fast speech
        [1.4, 2.3],
        [2.3, 4.1],
      ],
      [
        [15, 22], // out of order, normal lengths
        [2.3, 5],
        [30, 35],
      ],
      [
        [241.23, 241.83],
        [242.63, 243.33],
        [349, 350],
      ],
    ];
    for (const times of cases) {
      const result = resolveLineTimes(toLines(times), 480);
      expect(seconds(result)).toEqual(times);
      expect(result.converted).toBe(0);
    }
  });

  test('MM:SS text, long videos, missing ends and unreadable starts', () => {
    const { times, converted } = resolveLineTimes(
      [
        { start: '00:59.5', end: '01:01.2' },
        { start: '01:05', end: '01:05' },
        { start: '01:10', end: undefined },
        { start: 'soon', end: '01:20' },
      ],
      240
    );
    expect(converted).toBe(0);
    expect(times.slice(0, 3)).toEqual([
      { startMs: 59500, endMs: 61200 },
      { startMs: 65000, endMs: 66500 },
      { startMs: 70000, endMs: 73000 },
    ]);
    expect(times[3].startMs).toBeNaN();
    expect(parseTimestampToMs('75:10.5')).toBe(4510500);
    expect(parseTimestampToMs('1:75:10')).toBeNaN();
    expect(parseTimestampToMs('00:01:500')).toBe(1500);
    expect(parseTimestampToMs('00:01,5')).toBe(1500);
    expect(parseTimestampToMs('1:02:05')).toBe(3725000);
  });

  test('hasImpossibleTiming: five lines within one second, never normal fast dialogue', () => {
    const at = (...starts) => starts.map((startMs) => ({ startMs }));
    expect(hasImpossibleTiming(at(1010, 1020, 1040, 1100, 1160))).toBe(true);
    expect(hasImpossibleTiming(at(0, 5000, 9000, 9010, 9020, 9040, 9100))).toBe(true);
    expect(hasImpossibleTiming(at(1000, 1400, 1900, 2300, 2800, 3200))).toBe(false);
    expect(hasImpossibleTiming(at(1000, 1010, 1020))).toBe(false);
    expect(hasImpossibleTiming([])).toBe(false);
  });
});
