import { describe, test, expect } from '@jest/globals';
import {
  getDisplayTimes,
  getReadingTimeMs,
  HOLD_AFTER_SPEECH_MS,
  MAX_DELAY_MS,
  MAX_DISPLAY_MS,
  MIN_DISPLAY_MS,
} from '../../src/content/cue-display-times.js';

/** A line of `chars` characters made by Gemini. */
const line = (startMs, endMs, chars = 10) => ({
  startMs,
  endMs,
  original: 'x',
  text: 'a'.repeat(chars),
  isAiGenerated: true,
});
const lengthOf = ({ startMs, endMs }) => endMs - startMs;

describe('getReadingTimeMs', () => {
  test('follows the reading speed of the script', () => {
    expect(getReadingTimeMs('a'.repeat(34))).toBe(2000);
    expect(getReadingTimeMs('\uac00'.repeat(24))).toBe(2000);
    expect(getReadingTimeMs('\u4f60'.repeat(18))).toBe(2000);
    expect(getReadingTimeMs('\u3042\u65e5'.repeat(7))).toBe(2000);
  });

  test('stays within the limits for one subtitle and ignores extra spaces', () => {
    expect(getReadingTimeMs('Ok')).toBe(MIN_DISPLAY_MS);
    expect(getReadingTimeMs(undefined)).toBe(MIN_DISPLAY_MS);
    expect(getReadingTimeMs('a'.repeat(500))).toBe(MAX_DISPLAY_MS);
    expect(getReadingTimeMs(`  ${'a'.repeat(17)}   ${'a'.repeat(16)} `)).toBe(2000);
  });
});

describe('getDisplayTimes', () => {
  test('a line that ends too early stays on screen while nothing else is said', () => {
    const [short, long] = getDisplayTimes([line(1000, 1600, 34), line(20000, 21000, 10)]);
    expect(short).toEqual({ startMs: 1000, endMs: 3000 }); // time to read it
    expect(long).toEqual({ startMs: 20000, endMs: 21000 + HOLD_AFTER_SPEECH_MS });
  });

  test('the next line waits until the one before it can be read', () => {
    const times = getDisplayTimes([line(0, 1000, 27), line(1000, 2000, 10), line(9000, 10000)]);
    expect(times[0]).toEqual({ startMs: 0, endMs: 1588 });
    expect(times[1]).toEqual({ startMs: 1588, endMs: 3000 });
    expect(times[2].startMs).toBe(9000);
  });

  test('two short lines before a third share the time according to their length', () => {
    // Both start in the same second in the answer; the third one follows at once.
    const cues = [line(10000, 10507, 38), line(10507, 11000, 37), line(11000, 16000, 25)];
    const [first, second, third] = getDisplayTimes(cues).map(lengthOf);
    expect(Math.abs(first - second)).toBeLessThan(50);
    expect(second).toBeGreaterThan(850);
    expect(third).toBeGreaterThan(getReadingTimeMs(cues[2].text));
  });

  test('a line is never late by more than the limit, however dense the dialogue is', () => {
    const cues = Array.from({ length: 40 }, (_, i) => line(i * 1000, i * 1000 + 1000, 60));
    getDisplayTimes(cues).forEach(({ startMs }, i) => {
      expect(startMs - cues[i].startMs).toBeGreaterThanOrEqual(0);
      expect(startMs - cues[i].startMs).toBeLessThanOrEqual(MAX_DELAY_MS);
    });
  });

  test('closes a short blank and keeps a real pause', () => {
    const [first] = getDisplayTimes([line(0, 2000), line(3300, 5000)]);
    expect(first.endMs).toBe(3300);
    const [paused] = getDisplayTimes([line(0, 2000), line(3500, 5000)]);
    expect(paused.endMs).toBe(3000);
  });

  test('does not hold a line longer than one subtitle may stay, nor cut a longer one', () => {
    const [held, own] = getDisplayTimes([line(0, 6500), line(20000, 29000), line(60000, 61000)]);
    expect(lengthOf(held)).toBe(MAX_DISPLAY_MS);
    expect(lengthOf(own)).toBe(9000);
  });

  test('no line gets less time than it needs or than it had, and none overlap', () => {
    // Repeatable pseudo-random cues: whole seconds and fractions, short and long texts.
    let seed = 7;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let round = 0; round < 300; round++) {
      let at = 0;
      const cues = Array.from({ length: 30 }, () => {
        const startMs = at + (random() < 0.5 ? 0 : Math.round(random() * 4000));
        at = startMs + (random() < 0.5 ? 1000 : 200 + Math.round(random() * 5000));
        return line(startMs, at, 1 + Math.floor(random() * 110));
      });
      const times = getDisplayTimes(cues);
      expect(times).toHaveLength(cues.length);
      times.forEach((time, i) => {
        const owed = Math.min(lengthOf(cues[i]), getReadingTimeMs(cues[i].text));
        expect(lengthOf(time)).toBeGreaterThanOrEqual(owed);
        if (i > 0) expect(time.startMs).toBeGreaterThanOrEqual(times[i - 1].endMs);
      });
    }
  });

  test('leaves captions with authored times alone', () => {
    const authored = { startMs: 1000, endMs: 1500, original: 'a', text: 'a'.repeat(50) };
    const cues = [authored, { ...authored, startMs: 1500, endMs: 9000 }];
    expect(getDisplayTimes(cues)).toBe(cues);
    expect(getDisplayTimes([])).toEqual([]);

    const mixed = getDisplayTimes([line(0, 1000, 60), ...cues]);
    expect(mixed.slice(1)).toEqual(cues.map(({ startMs, endMs }) => ({ startMs, endMs })));
    expect(mixed[0].endMs).toBe(1000);
  });
});
