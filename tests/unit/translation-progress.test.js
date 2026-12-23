import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';

/** Decision 43: the translation progress on the player (replaces the stage pill). */
const {
  buildSegments,
  createTranslationProgress,
  describeProgress,
  shortModelName,
  PROGRESS_DONE_HIDE_MS,
  PROGRESS_ERROR_HIDE_MS,
} = await import('../../src/content/translation-progress.js');

const batch = (batchIndex, startMs, endMs, status) => ({ batchIndex, startMs, endMs, status });
const running = {
  mode: 'transcript',
  stage: 'ROUTE',
  router: { activeModel: 'claude-haiku-5-5' },
  sink: { syncedCues: 50, totalCues: 130 },
  batches: [
    batch(0, 2000, 100000, 'IN_FLIGHT'),
    batch(1, 110000, 200000, 'DONE'),
    batch(2, 200000, 290000, 'PENDING'),
  ],
};

describe('describeProgress', () => {
  test('names the model without its vendor and counts translated lines', () => {
    expect(shortModelName('openai/gpt-oss-120b')).toBe('gpt-oss-120b');
    expect(['', null, 'unknown', 'auto'].map(shortModelName)).toEqual(['', '', '', '']);
    expect(describeProgress(running)).toEqual({
      state: 'translating',
      model: 'claude-haiku-5-5',
      percent: 38,
      cues: 50,
      cached: false,
    });
  });

  test.each([
    ['nothing yet', { stage: 'EXTRACT', batches: [] }, 'preparing'],
    ['the model is not chosen yet', { stage: 'ROUTE', batches: [] }, 'preparing'],
    ['a failure', { ...running, stage: 'ERROR' }, 'error'],
    ['the end', { ...running, stage: 'COMPLETE' }, 'done'],
  ])('%s', (_name, snapshot, state) => {
    expect(describeProgress(snapshot).state).toBe(state);
  });

  test('a finished Gemini part is not the end of the video', () => {
    const gemini = { ...running, mode: 'gemini-video', stage: 'COMPLETE' };
    expect(describeProgress(gemini)).toBeNull();
    const all = gemini.batches.map((b) => ({ ...b, status: 'DONE' }));
    expect(describeProgress({ ...gemini, batches: all }).state).toBe('done');
    // Gemini counts parts: the number of lines is not known in advance.
    expect(describeProgress({ ...gemini, stage: 'ROUTE' }).percent).toBe(33);
  });
});

describe('describeProgress in Gemini mode', () => {
  test('shows nothing until a part of the video is requested', () => {
    const idle = { mode: 'gemini-video', stage: 'EXTRACT', batches: [] };
    expect(describeProgress(idle)).toBeNull();
    expect(describeProgress({ ...idle, stage: 'ERROR' }).state).toBe('error');
  });
});

describe('buildSegments', () => {
  test('covers the whole video in order, without holes between the parts', () => {
    const segments = buildSegments([...running.batches].reverse(), 400);
    expect(segments).toEqual([
      { start: 0, width: 27.500000000000004, status: 'active', filled: 0 },
      { start: 27.500000000000004, width: 22.499999999999996, status: 'done', filled: 0 },
      { start: 50, width: 50, status: '', filled: 0 },
    ]);
  });

  test('uses the end of the last part while the duration is unknown, and survives bad input', () => {
    expect(
      buildSegments([batch(0, 0, 50000, 'DONE'), batch(1, 50000, 100000, 'FAILED')], 0)
    ).toEqual([
      { start: 0, width: 50, status: 'done', filled: 0 },
      { start: 50, width: 50, status: 'failed', filled: 0 },
    ]);
    expect(buildSegments(null, 100)).toEqual([]);
    expect(buildSegments([{ status: 'DONE', filled: 0 }], 100)).toEqual([]);
  });
});

describe('createTranslationProgress', () => {
  let player;
  let video;
  let view;
  let duration;
  const root = () => document.getElementById('yousub-progress');
  const hidden = () => root().classList.contains('yousub-progress-hidden');
  const words = () => root().textContent;
  const rect = (left, top, right, bottom) => () => ({
    left,
    top,
    right,
    bottom,
    width: right - left,
    height: bottom - top,
  });

  beforeEach(() => {
    jest.useFakeTimers();
    duration = 400;
    player = document.createElement('div');
    player.id = 'movie_player';
    player.className = 'html5-video-player';
    player.getBoundingClientRect = rect(100, 50, 1042, 580);
    video = document.createElement('video');
    Object.defineProperty(video, 'duration', { get: () => duration });
    player.appendChild(video);
    document.body.replaceChildren(player);
    view = createTranslationProgress(player);
  });

  afterEach(() => {
    view.destroy();
    jest.useRealTimers();
  });

  const addProgressBar = () => {
    // Two chapters, as measured on www.youtube.com (2026-12-23).
    for (const [left, right] of [
      [112, 500],
      [502, 1030],
    ]) {
      const list = document.createElement('div');
      list.className = 'ytp-progress-list';
      list.getBoundingClientRect = rect(left, 519, right, 523);
      player.appendChild(list);
    }
  };

  test('says which model translates and how far it is', () => {
    view.render(running);
    expect(words()).toBe('Translating with claude-haiku-5-5 · 38%');
    expect(hidden()).toBe(false);
    expect(root().dataset).toMatchObject({ state: 'translating', cues: '50', cached: 'false' });
    expect([...root().querySelectorAll('.yousub-progress-part')].map((n) => n.className)).toEqual([
      'yousub-progress-part active',
      'yousub-progress-part done',
      'yousub-progress-part',
    ]);
  });

  test('draws one block per batch with a gap between them, and one empty block before the first', () => {
    const blocks = () => [...root().querySelectorAll('.yousub-progress-part')];
    view.render({ stage: 'EXTRACT', batches: [] });
    expect(blocks().map((n) => n.className)).toEqual(['yousub-progress-part']);

    view.render(running);
    expect(blocks().map((n) => [n.style.left, n.style.width])).toEqual([
      ['0%', 'calc(27.5% - 4px)'],
      ['27.5%', 'calc(22.5% - 4px)'],
      ['50%', 'calc(50% - 0px)'],
    ]);
  });

  test('the running block fills up with the lines on screen, without being drawn again (D24)', () => {
    const withLines = (shownLines) => ({
      ...running,
      batches: running.batches.map((b, i) =>
        i === 0 ? { ...b, startLine: 1, endLine: 40, shownLines } : b
      ),
    });
    view.render(withLines(0));
    const block = root().querySelector('.active');
    const fill = block.querySelector('.yousub-progress-fill');
    expect(fill.style.width).toBe('0%');
    expect(words()).toContain('38%'); // 50 of 130 lines

    view.render(withLines(10));
    expect(root().querySelector('.active')).toBe(block);
    expect(fill.style.width).toBe('25%');
    expect(words()).toContain('46%'); // 60 of 130 lines

    // The try fails, the lines stay on screen: the percentage does not go back.
    const failed = withLines(10);
    failed.batches[0].status = 'FAILED';
    view.render(failed);
    expect(words()).toContain('46%');
  });

  test('many batches stay readable: the gap shrinks with the blocks', () => {
    const many = (n) =>
      Array.from({ length: n }, (_, i) => batch(i, i * 1000, (i + 1) * 1000, 'DONE'));
    const gapOfFirst = () =>
      root()
        .querySelector('.yousub-progress-part')
        .style.width.match(/- (\d)px/)[1];
    duration = 80;
    view.render({ ...running, batches: many(80) }); // 11.8 px each on this 942 px player
    expect(gapOfFirst()).toBe('2');
    duration = 300;
    view.render({ ...running, batches: many(300) }); // 3.1 px each
    expect(gapOfFirst()).toBe('0');
  });

  test('after an error no block looks as if it were still being translated', () => {
    view.render({ ...running, stage: 'ERROR' });
    const names = [...root().querySelectorAll('.yousub-progress-part')].map((n) => n.className);
    expect(names).toEqual([
      'yousub-progress-part failed',
      'yousub-progress-part done',
      'yousub-progress-part',
    ]);
  });

  test('sits just above the progress bar, with the text at its right end', () => {
    addProgressBar();
    view.render(running);
    const { style: track } = root().querySelector('.yousub-progress-track');
    const { style: label } = root().querySelector('.yousub-progress-label');
    expect([track.left, track.right, track.bottom]).toEqual(['12px', '12px', '64px']);
    expect([label.right, label.bottom]).toEqual(['12px', '75px']);

    // The controls hide: the track rests on the bottom edge of the player.
    player.classList.add('ytp-autohide');
    view.place();
    expect([track.left, track.right, track.bottom]).toEqual(['0px', '0px', '0px']);
    expect([label.right, label.bottom]).toEqual(['12px', '11px']);
  });

  test('follows the mobile controls, which YouTube builds outside the player and shows on a tap', () => {
    player.classList.add('ytp-hide-controls'); // always set on m.youtube.com
    view.render(running);
    const { style: track } = root().querySelector('.yousub-progress-track');
    expect([track.left, track.bottom]).toEqual(['0px', '0px']);

    const controls = document.createElement('div');
    controls.id = 'player-control-overlay';
    const line = document.createElement('div');
    line.className = 'ytProgressBarLineHost';
    line.getBoundingClientRect = rect(130, 556, 1012, 559);
    controls.appendChild(line);
    document.body.appendChild(controls);
    jest.advanceTimersByTime(300);
    expect([track.left, track.right, track.bottom]).toEqual(['30px', '30px', '27px']);

    line.style.visibility = 'hidden';
    jest.advanceTimersByTime(300);
    expect([track.left, track.bottom]).toEqual(['0px', '0px']);

    // Nothing keeps running once the status is gone.
    view.hide();
    expect(jest.getTimerCount()).toBe(0);
  });

  test('rests on the top edge of a Short, whose bottom holds the title and its own bar', () => {
    const before = location.pathname;
    history.replaceState(null, '', '/shorts/abc');
    try {
      addProgressBar();
      view.render(running);
      const { style: track } = root().querySelector('.yousub-progress-track');
      const label = root().querySelector('.yousub-progress-label');
      expect([track.left, track.top, track.bottom]).toEqual(['0px', '0px', 'auto']);
      expect([label.style.top, label.style.bottom]).toEqual(['11px', 'auto']);
      // Subtitles are at the bottom: nothing to stay clear of.
      label.getBoundingClientRect = rect(700, 58, 1030, 74);
      expect(view.getLabelRect()).toBeNull();

      history.replaceState(null, '', '/watch');
      view.place();
      expect([track.top, track.bottom]).toEqual(['auto', '64px']);
      expect(view.getLabelRect()).not.toBeNull();
    } finally {
      history.replaceState(null, '', before);
    }
  });

  test('is hidden during an ad and comes back with the duration of the video', () => {
    player.classList.add('ad-showing');
    duration = 15;
    view.render(running);
    expect(hidden()).toBe(true);
    expect(view.getLabelRect()).toBeNull();

    player.classList.remove('ad-showing');
    view.place(); // the ad clip is still loaded
    expect(hidden()).toBe(true);
    duration = 400;
    video.dispatchEvent(new Event('durationchange'));
    expect(hidden()).toBe(false);
    expect(root().querySelector('.yousub-progress-part').style.width).toBe('calc(27.5% - 4px)');
  });

  test('the end and an error leave by themselves; a newer stage keeps it on screen', () => {
    view.render({ ...running, stage: 'COMPLETE' });
    expect(words()).toBe('Translated with claude-haiku-5-5');
    // Every batch keeps its own block, all of them translated.
    expect(root().querySelectorAll('.yousub-progress-part.done')).toHaveLength(3);
    jest.advanceTimersByTime(PROGRESS_DONE_HIDE_MS);
    expect(hidden()).toBe(true);

    view.render({ ...running, stage: 'ERROR', error: { failureReason: 'X' } });
    expect(words()).toBe('Translation stopped');
    jest.advanceTimersByTime(PROGRESS_ERROR_HIDE_MS - 1);
    expect(hidden()).toBe(false);
    jest.advanceTimersByTime(1);
    expect(hidden()).toBe(true);

    view.render({ ...running, stage: 'ERROR' });
    view.render(running);
    jest.advanceTimersByTime(PROGRESS_ERROR_HIDE_MS * 2);
    expect(hidden()).toBe(false);
  });

  test('a cached translation says so, and every move of the text is reported once', () => {
    const onMove = jest.fn();
    view.destroy();
    view = createTranslationProgress(player, { onMove });
    view.render({ mode: 'cache', stage: 'COMPLETE', sink: { syncedCues: 34, totalCues: 34 } });
    expect(words()).toBe('Translation from cache');
    expect(root().dataset).toMatchObject({ state: 'done', cues: '34', cached: 'true' });
    expect(onMove).toHaveBeenCalledTimes(1);
    player.classList.add('ytp-autohide');
    view.place();
    view.place(); // nothing changed: nothing to report
    expect(onMove).toHaveBeenCalledTimes(1);
    addProgressBar();
    player.classList.remove('ytp-autohide');
    view.place();
    expect(onMove).toHaveBeenCalledTimes(2);
    view.hide();
    expect(onMove).toHaveBeenCalledTimes(3);
    expect(root().dataset.state).toBeUndefined();
  });
});
