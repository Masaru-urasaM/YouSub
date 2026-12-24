import { Overlay } from './overlay.js';
import { isAdPlaying } from './ad-state.js';
import { getDisplayTimes } from './cue-display-times.js';
import { devLog, devWarn } from '../shared/constants.js';
import { Logger } from '../shared/logger.js';

let subtitles = [];
// When each line of `subtitles` is on screen (same order). Kept apart from the times of the
// lines, which are merged with later segments (Decision 46).
let displayTimes = [];
let videoElement = null;
let currentIndex = -1;
let onTimeUpdateBound = null;
let isRunning = false;
let isDualMode = false;
let hiddenForAd = false;
let translatedIndices = new Set();
let previewIndices = new Set(); // D24: shown from a batch that is not finished yet

// Hotfix v0.3.2 (H4, Decision 34): m.youtube.com replaces its placeholder <video> with a
// new element on the first play. An engine bound before that play would stay attached to
// the removed element and render nothing, so the engine follows the player's new video.
const FOLLOW_MEDIA_EVENTS = ['playing', 'timeupdate'];
const PLAYER_ROOT_SELECTOR =
  '#movie_player, .html5-video-player, #player-container-id, #shorts-player, ytd-shorts, ytd-reel-video-renderer';
let onDocumentMediaEventBound = null;
let followedPageVideoKey = null;
const videoChangeListeners = new Set();

/** Video id of the current page (watch, live or Shorts), so a follow never crosses videos. */
function getPageVideoKey() {
  const path = window.location.pathname || '';
  const idInPath = path.match(/^\/(?:shorts|live)\/([^/?#]+)/);
  if (idInPath) return idInPath[1];
  return new URLSearchParams(window.location.search).get('v') || path;
}

function isDisplayed(el) {
  return Boolean(el) && el.isConnected !== false && Boolean(el.offsetWidth || el.offsetHeight);
}

function adoptVideo(next) {
  const previous = videoElement;
  if (previous && onTimeUpdateBound && typeof previous.removeEventListener === 'function') {
    previous.removeEventListener('timeupdate', onTimeUpdateBound);
  }
  videoElement = next;
  currentIndex = -1;
  if (onTimeUpdateBound) next.addEventListener('timeupdate', onTimeUpdateBound);
  Logger.info('SyncEngine', 'Bound video element was replaced; following the new one', {
    videoKey: followedPageVideoKey,
    previousConnected: Boolean(previous && previous.isConnected),
  });
  for (const listener of videoChangeListeners) {
    try {
      listener(next, previous);
    } catch (err) {
      devWarn('[YouSub] SyncEngine: video change listener failed:', err);
    }
  }
  if (onTimeUpdateBound) onTimeUpdateBound();
}

/**
 * Capture-phase listener on the document (media events do not bubble, but they do pass
 * through the capture phase). Adopts another player video only when the bound one is
 * gone or hidden, the new one is visible inside a YouTube player, and the page still
 * shows the same video.
 */
function onDocumentMediaEvent(event) {
  const next = event.target;
  if (!videoElement || !next || next === videoElement || next.tagName !== 'VIDEO') return;
  if (isDisplayed(videoElement)) return;
  if (!isDisplayed(next) || typeof next.closest !== 'function') return;
  if (!next.closest(PLAYER_ROOT_SELECTOR)) return;
  if (getPageVideoKey() !== followedPageVideoKey) return;
  adoptVideo(next);
}

function startFollowingVideo() {
  stopFollowingVideo();
  followedPageVideoKey = getPageVideoKey();
  onDocumentMediaEventBound = onDocumentMediaEvent;
  for (const type of FOLLOW_MEDIA_EVENTS) {
    document.addEventListener(type, onDocumentMediaEventBound, true);
  }
}

function stopFollowingVideo() {
  if (onDocumentMediaEventBound) {
    for (const type of FOLLOW_MEDIA_EVENTS) {
      document.removeEventListener(type, onDocumentMediaEventBound, true);
    }
  }
  onDocumentMediaEventBound = null;
  followedPageVideoKey = null;
}

function setSubtitles(entries) {
  subtitles = entries;
  displayTimes = getDisplayTimes(entries);
}

// Binary search implementation to accurately and efficiently find matching subtitle
function findSubtitleAt(subs, timeMs) {
  let low = 0;
  let high = subs.length - 1;

  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const entry = subs[mid];

    if (timeMs < entry.startMs) {
      high = mid - 1;
    } else if (timeMs >= entry.endMs) {
      low = mid + 1;
    } else {
      return mid;
    }
  }
  return -1;
}

function onTimeUpdate() {
  if (!isRunning || !videoElement || !subtitles.length) return;

  // Phase 50.7: Safety check - if video element became invisible or detached,
  // we might be bound to a stale element (especially on Shorts swiping).
  if (videoElement.offsetWidth === 0 && videoElement.offsetHeight === 0) {
    // We don't stop, but we skip rendering to avoid sticking a UI element
    // to a hidden video's timestamp.
    return;
  }

  // D10: during an ad the playhead is the ad's, so no line of this video belongs on screen.
  if (isAdPlaying(videoElement)) {
    if (!hiddenForAd) {
      hiddenForAd = true;
      Logger.info('SyncEngine', 'Ad playing; subtitles hidden', { videoKey: followedPageVideoKey });
    }
    currentIndex = -1;
    Overlay.hide();
    return;
  }
  if (hiddenForAd) {
    hiddenForAd = false;
    Logger.info('SyncEngine', 'Ad ended; subtitles resume', { videoKey: followedPageVideoKey });
  }

  // At the end of the video no more time passes that could hide the last line.
  const timeMs = videoElement.ended ? Infinity : videoElement.currentTime * 1000;
  let foundIndex = -1;

  // Optimization: Temporal Locality
  // Check if we are still in the current subtitle
  if (currentIndex !== -1 && currentIndex < subtitles.length) {
    const current = displayTimes[currentIndex];
    if (timeMs >= current.startMs && timeMs < current.endMs) {
      foundIndex = currentIndex;
    }
    // Check if it's the next subtitle (most common case during playback)
    else if (currentIndex + 1 < subtitles.length) {
      const next = displayTimes[currentIndex + 1];
      if (timeMs >= next.startMs && timeMs < next.endMs) {
        foundIndex = currentIndex + 1;
      }
    }
  }

  // Fallback to Binary Search if temporal locality failed
  if (foundIndex === -1) {
    foundIndex = findSubtitleAt(displayTimes, timeMs);
  }

  if (foundIndex !== currentIndex) {
    currentIndex = foundIndex;
    if (currentIndex !== -1) {
      const entry = subtitles[currentIndex];
      const isTranslated = translatedIndices.has(currentIndex);
      Overlay.renderSubtitles(
        entry.text || entry.original,
        entry.original,
        isDualMode,
        isTranslated
      );
      Overlay.show();
    } else {
      Overlay.hide();
    }
  }
}

function isEntryTranslated(entry) {
  return Boolean(
    entry &&
    entry.text &&
    (entry.isAiGenerated || (entry.original !== undefined && entry.text !== entry.original))
  );
}

export const SyncEngine = {
  start: function (subs, video, options = {}) {
    this.stop();

    setSubtitles(Array.isArray(subs) ? subs.slice() : []);
    videoElement = video;
    currentIndex = -1;
    translatedIndices = new Set();
    previewIndices = new Set();
    for (let i = 0; i < subtitles.length; i++) {
      if (isEntryTranslated(subtitles[i])) {
        translatedIndices.add(i);
      }
    }

    if ((!subtitles.length && !options.allowEmpty) || !videoElement) {
      setSubtitles([]);
      videoElement = null;
      translatedIndices = new Set();
      previewIndices = new Set();
      devWarn('[YouSub] SyncEngine: Missing subtitles or video element.');
      return;
    }

    // Load Dual Mode preference
    chrome.storage.local.get(['yousub_dual_mode']).then((res) => {
      // Phase 66 (B2): guard the start() -> stop() race. If stop() ran while this
      // async storage read was pending, videoElement is now null — bail out so we
      // neither throw on addEventListener(null) nor re-arm a torn-down engine.
      // (Arrow callback also gives onTimeUpdate.bind() the correct lexical `this`.)
      if (!videoElement) {
        devLog('[YouSub] SyncEngine: start() canceled before storage resolved.');
        return;
      }

      isDualMode = !!res.yousub_dual_mode;

      onTimeUpdateBound = onTimeUpdate.bind(this);
      videoElement.addEventListener('timeupdate', onTimeUpdateBound);
      startFollowingVideo();
      isRunning = true;
      devLog('[YouSub] SyncEngine: Started (Dual Mode: ' + isDualMode + ')');

      // Force initial render in case video is currently paused
      onTimeUpdateBound();
    });
  },

  stop: function () {
    isRunning = false;
    stopFollowingVideo();
    if (videoElement && onTimeUpdateBound) {
      videoElement.removeEventListener('timeupdate', onTimeUpdateBound);
    }
    setSubtitles([]);
    videoElement = null;
    currentIndex = -1;
    hiddenForAd = false;
    onTimeUpdateBound = null;
    translatedIndices = new Set();
    previewIndices = new Set();

    Overlay.hide();
    devLog('[YouSub] SyncEngine: Stopped.');
  },

  setDualMode: function (enabled) {
    isDualMode = enabled;
    if (isRunning && currentIndex !== -1) {
      const entry = subtitles[currentIndex];
      const isTranslated = translatedIndices.has(currentIndex);
      Overlay.renderSubtitles(
        entry.text || entry.original,
        entry.original,
        isDualMode,
        isTranslated
      );
    }
  },

  pause: function () {
    isRunning = false;
  },

  resume: function () {
    isRunning = true;
    if (onTimeUpdateBound) {
      onTimeUpdateBound();
    }
  },

  /**
   * Update the subtitle data for a full result (Phase 35).
   */
  updateSubtitles: function (newSubs) {
    if (!Array.isArray(newSubs)) return;

    // Safety: If the count changed, reset current index
    if (newSubs.length !== subtitles.length) {
      currentIndex = -1;
    }

    setSubtitles(newSubs);
    for (let i = 0; i < newSubs.length; i++) {
      if (isEntryTranslated(newSubs[i])) {
        translatedIndices.add(i);
      }
    }
    devLog('[YouSub] SyncEngine: Full subtitles updated. Count: ' + subtitles.length);

    if (isRunning && onTimeUpdateBound) {
      onTimeUpdateBound();
    }
  },

  /**
   * Update a specific batch of subtitles (Phase 35.7).
   * @param {Array} batch New translated strings
   * @param {number} startIndex Starting index in the master array
   */
  updatePartial: function (batch, startIndex) {
    if (!subtitles.length || !Array.isArray(batch)) {
      devWarn('[YouSub] SyncEngine: updatePartial ignored (empty state or batch)');
      return;
    }

    // Phase 54.2: Validate startIndex bounds
    if (typeof startIndex !== 'number' || startIndex < 0 || startIndex >= subtitles.length) {
      devWarn('[YouSub] SyncEngine: updatePartial ignored (invalid startIndex:', startIndex, ')');
      return;
    }

    for (let i = 0; i < batch.length; i++) {
      const globalIndex = startIndex + i;
      if (globalIndex >= subtitles.length) break;
      const newItem = batch[i];

      if (subtitles[globalIndex]) {
        let newText;
        if (typeof newItem === 'string') {
          newText = newItem;
        } else if (newItem && typeof newItem === 'object' && newItem.text) {
          newText = newItem.text;
        }
        if (newText !== undefined) {
          subtitles[globalIndex].text = newText;
          if (newItem.isTranslated || newText !== subtitles[globalIndex].original) {
            translatedIndices.add(globalIndex);
            if (newItem.isPreview) previewIndices.add(globalIndex);
            else previewIndices.delete(globalIndex);
          }
        }
      }
    }

    devLog(`[YouSub] SyncEngine: Merged partial batch of ${batch.length} at index ${startIndex}`);

    if (isRunning && onTimeUpdateBound) {
      const endIndex = startIndex + batch.length - 1;
      if (currentIndex >= startIndex && currentIndex <= endIndex) {
        currentIndex = -1;
      }
      onTimeUpdateBound();
    }
  },

  /**
   * Convenience wrapper to start SyncEngine with an empty buffer while
   * streaming/windowed entries arrive incrementally.
   */
  startDynamic: function (video) {
    this.start([], video, { allowEmpty: true });
  },

  /**
   * Merge out-of-order subtitle entries (e.g. seek-jump windows) into the active
   * timeline, keeping entries sorted by startMs with non-overlapping boundaries.
   * @param {Array<{startMs:number, endMs:number, original?:string, text:string, isAiGenerated?:boolean}>} newEntries
   */
  mergeBatchEntries: function (newEntries) {
    if (!Array.isArray(newEntries) || newEntries.length === 0) return;

    const byRange = new Map();
    for (const existing of subtitles) {
      if (existing && typeof existing.startMs === 'number' && typeof existing.endMs === 'number') {
        byRange.set(`${existing.startMs}_${existing.endMs}`, existing);
      }
    }

    for (const item of newEntries) {
      if (!item || typeof item.startMs !== 'number' || typeof item.endMs !== 'number') continue;
      if (item.endMs <= item.startMs) continue;
      const text = item.text || item.original || '';
      const original = item.original !== undefined ? item.original : text;
      if (!text && !original) continue;

      byRange.set(`${item.startMs}_${item.endMs}`, {
        startMs: item.startMs,
        endMs: item.endMs,
        original,
        text,
        ...(item.isAiGenerated ? { isAiGenerated: true } : {}),
      });
    }

    const sorted = Array.from(byRange.values()).sort(
      (a, b) => a.startMs - b.startMs || a.endMs - b.endMs
    );

    const normalized = [];
    for (const entry of sorted) {
      if (normalized.length > 0) {
        const prev = normalized[normalized.length - 1];
        if (prev.endMs > entry.startMs) {
          prev.endMs = entry.startMs;
          if (prev.endMs <= prev.startMs) {
            normalized.pop();
          }
        }
      }
      normalized.push(entry);
    }

    setSubtitles(normalized);
    currentIndex = -1;
    translatedIndices = new Set();
    previewIndices = new Set();
    for (let i = 0; i < subtitles.length; i++) {
      if (isEntryTranslated(subtitles[i])) {
        translatedIndices.add(i);
      }
    }

    devLog(`[YouSub] SyncEngine: Merged dynamic batch. Total entries: ${subtitles.length}`);

    if (isRunning && onTimeUpdateBound) {
      onTimeUpdateBound();
      // The line on screen may have been held over the start of these entries.
      if (currentIndex === -1) Overlay.hide();
    }
  },

  isActive: function () {
    return isRunning;
  },

  /** The <video> element the engine currently renders against (null when stopped). */
  getVideo: function () {
    return videoElement;
  },

  /**
   * Subscribe to replacements of the bound <video> element (hotfix v0.3.2 H4), so other
   * consumers of the same element (seek priority, Gemini scheduler) can follow it too.
   * @param {function(HTMLVideoElement, HTMLVideoElement|null)} listener (next, previous)
   * @returns {function(): void} unsubscribe
   */
  onVideoChange: function (listener) {
    if (typeof listener !== 'function') return () => {};
    videoChangeListeners.add(listener);
    return () => {
      videoChangeListeners.delete(listener);
    };
  },

  // Phase 64 (b): number of lines currently holding a translation (vs original).
  // Used by the failure path to decide whether to preserve partial results
  // instead of tearing down the overlay.
  getTranslatedCount: function () {
    // A preview is no result: when nothing else arrives, the run has failed.
    return translatedIndices.size - previewIndices.size;
  },

  isDualModeActive: function () {
    return isDualMode;
  },
};

// Compatibility for legacy global access
if (typeof window !== 'undefined') {
  window.YouSub = window.YouSub || {};
  window.YouSub.SyncEngine = SyncEngine;
}
