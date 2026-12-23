/**
 * Ad state of the YouTube player (D10, Decision 41).
 *
 * A video ad plays in the player's own <video> element, so during an ad `currentTime`,
 * `duration` and the media events belong to the ad, not to the video of the page.
 * Everything that reads the playhead has to ask here first.
 */

// Set on the player root while a video ad plays. `ad-created` is not a signal: it stays on
// the player after the ad has ended (measured on www.youtube.com, 2026-12-23).
const AD_CLASSES = ['ad-showing', 'ad-interrupting'];
const PLAYER_ROOT_SELECTOR = '.html5-video-player, #movie_player';

// When an ad ends, the classes go first and the element loads the page's video a moment
// later. Until then it still holds the ad (or nothing), so it still counts as an ad, for at
// most this long (an estimate; the measured gap was below 0.1 s).
const CLIP_SWITCH_GRACE_MS = 3000;
/** Last ad clip seen in each <video>: { src, durationSec, seenAt }. */
const lastAdClips = new WeakMap();

function clipDurationSec(videoEl) {
  const duration = Number(videoEl.duration);
  return Number.isFinite(duration) && duration > 0 ? duration : 0;
}

function isStillLeavingAd(videoEl) {
  const clip = lastAdClips.get(videoEl);
  if (!clip) return false;
  const durationSec = clipDurationSec(videoEl);
  const sameClip = durationSec === clip.durationSec && (videoEl.currentSrc || '') === clip.src;
  if ((sameClip || !durationSec) && Date.now() - clip.seenAt < CLIP_SWITCH_GRACE_MS) return true;
  lastAdClips.delete(videoEl);
  return false;
}

function findPlayerRoot(videoEl) {
  const own =
    videoEl && typeof videoEl.closest === 'function' ? videoEl.closest(PLAYER_ROOT_SELECTOR) : null;
  if (own) return own;
  if (typeof document === 'undefined') return null;
  return document.getElementById('movie_player') || document.querySelector('.html5-video-player');
}

/**
 * Is the player that holds this video showing a video ad right now (or still switching from
 * the ad back to the page's video)?
 * @param {HTMLVideoElement|null} [videoEl] Without it, the main player of the page is used.
 * @returns {boolean}
 */
export function isAdPlaying(videoEl = null) {
  const root = findPlayerRoot(videoEl);
  const adShown = Boolean(root) && AD_CLASSES.some((name) => root.classList.contains(name));
  if (!videoEl) return adShown;
  if (!adShown) return isStillLeavingAd(videoEl);
  const durationSec = clipDurationSec(videoEl);
  if (durationSec) {
    lastAdClips.set(videoEl, { src: videoEl.currentSrc || '', durationSec, seenAt: Date.now() });
  }
  return true;
}
