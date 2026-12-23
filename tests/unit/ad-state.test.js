import { jest, describe, test, expect, beforeEach } from '@jest/globals';

/** D10 (Decision 41): when does the player show a video ad? */
const { isAdPlaying } = await import('../../src/content/ad-state.js');

function makePlayer(className, id = '') {
  const player = document.createElement('div');
  player.className = `html5-video-player ${className}`.trim();
  if (id) player.id = id;
  const video = document.createElement('video');
  player.appendChild(video);
  document.body.appendChild(player);
  return { player, video };
}

describe('isAdPlaying (D10)', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  test.each(['ad-showing', 'ad-interrupting', 'ad-created ad-showing ad-interrupting'])(
    'is true for the player class "%s"',
    (className) => {
      const { video } = makePlayer(className, 'movie_player');
      expect(isAdPlaying(video)).toBe(true);
      expect(isAdPlaying()).toBe(true);
    }
  );

  test('is false without an ad, and for "ad-created", which stays after an ad has ended', () => {
    const { player, video } = makePlayer('', 'movie_player');
    expect(isAdPlaying(video)).toBe(false);
    player.classList.add('ad-created');
    expect(isAdPlaying(video)).toBe(false);
  });

  test("asks the video's own player, not another player on the page", () => {
    makePlayer('ad-showing', 'movie_player');
    const other = makePlayer('');
    expect(isAdPlaying(other.video)).toBe(false);
  });

  test('still counts as an ad until the element has loaded another clip, for 3 s at most', () => {
    jest.useFakeTimers();
    try {
      const { player, video } = makePlayer('ad-showing', 'movie_player');
      let duration = 15;
      Object.defineProperty(video, 'duration', { get: () => duration });
      expect(isAdPlaying(video)).toBe(true);

      player.classList.remove('ad-showing'); // the ad clip is still loaded
      expect(isAdPlaying(video)).toBe(true);
      duration = NaN; // emptied
      expect(isAdPlaying(video)).toBe(true);
      duration = 843.7; // metadata of the page's video
      expect(isAdPlaying(video)).toBe(false);

      // A player that never swaps the clip must not stay "in an ad".
      player.classList.add('ad-showing');
      expect(isAdPlaying(video)).toBe(true);
      player.classList.remove('ad-showing');
      jest.advanceTimersByTime(2900);
      expect(isAdPlaying(video)).toBe(true);
      jest.advanceTimersByTime(200);
      expect(isAdPlaying(video)).toBe(false);
    } finally {
      jest.useRealTimers();
    }
  });

  test('is false when the page has no player', () => {
    expect(isAdPlaying()).toBe(false);
    expect(isAdPlaying(document.createElement('video'))).toBe(false);
  });
});
