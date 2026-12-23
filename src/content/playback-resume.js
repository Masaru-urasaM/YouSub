import {
  devLog,
  FEATURE_TOGGLES_KEY,
  RESUME_SETTINGS_KEY,
  DEFAULT_RESUME_SETTINGS,
} from '../shared/constants.js';
import { normalizeFeatureToggles } from '../shared/feature-toggles.js';
import { Logger } from '../shared/logger.js';
import { escapeHtml as esc } from '../shared/utils.js';
import {
  PlaybackResumeStore,
  resolveResumeTarget,
  formatTimestamp,
  formatCountdown,
} from '../shared/playback-resume-store.js';
import { Overlay } from './overlay.js';
import { isAdPlaying } from './ad-state.js';

const SAVE_THROTTLE_MS = 3000;
const WATCHTIME_PUSH_INTERVAL_MS = 30000;
const USER_INTERACTION_WINDOW_MS = 5000;
const GUARD_DURATION_MS = 15000;
const PROBE_TIMEOUT_MS = 4000;
// D10: how often a wait for the end of an ad looks, and how long the 0:00 watchtime guard
// covers such a wait (it is armed again with GUARD_DURATION_MS when the ad is over).
const AD_POLL_MS = 200;
const AD_GUARD_DURATION_MS = 10 * 60 * 1000;
const VIDEO_WAIT_TIMEOUT_MS = 2500;
const SLEEP_FADE_DURATION_MS = 5000;
const SLEEP_FADE_STEPS = 10;

const VIDEO_SELECTORS = [
  '#player-container-id video',
  'ytm-player video',
  'video.html5-main-video',
  '#movie_player video',
  'video',
];

const PRIMARY_PLAYER_VIDEO_SELECTORS = [
  '#player-container-id video.html5-main-video',
  '#player-container-id video',
  'ytm-player video',
  '#movie_player video.html5-main-video',
  '#movie_player video',
  'video.html5-main-video',
];

let sessionGen = 0;
let probeCounter = 0;

let activeVideoId = null;
let activeVideoEl = null;
let activeTitle = '';
let activeChannelName = '';
let activeDurationSec = 0;
let currentSettings = null;

let lastLocalSaveAt = 0;
let lastWatchtimePushAt = 0;
let lastInteractionEventAt = 0;
let isAutoSeeking = false;
let isApplyingSavedSpeed = false;
// D10: last playhead of the page's own video, for reads that happen while an ad plays.
let lastContentTimeSec = null;
let speedPendingAfterAd = null;
let seekPendingAfterAd = null;
let userJumpCount = 0; // positions the user picked on this video

let loopPointA = null;
let loopPointB = null;
let loopEnabled = false;

let activeObserver = null;
let activeVideoTimeout = null;
let activeVideoPollTimer = null;
let autoSeekTimer = null;
let earlyResetCleanupTimer = null;
let cleanupProbe = null;
let cleanupVideoListeners = null;
let cleanupGlobalListeners = null;
let cleanupDeferredActivation = null;
let cleanupSettingsListener = null;
let rebindCurrentVideoFn = null;
let logBridgeRegistered = false;

let sleepEndAt = 0;
let sleepTotalSec = 0;
let sleepTickTimer = null;
let sleepFadeTimer = null;
let isSleepFading = false;
let preFadeVolume = null;
let isApplyingSleepFadeVolume = false;
const sleepListeners = new Set();

function getSleepRemainingSec(now = Date.now()) {
  if (!sleepEndAt || sleepEndAt <= now) return 0;
  return Math.max(0, Math.ceil((sleepEndAt - now) / 1000));
}

function buildSleepState(now = Date.now()) {
  const active = Boolean(sleepEndAt > 0 || isSleepFading);
  const remainingSec = isSleepFading ? 0 : getSleepRemainingSec(now);
  const badgeText = !active
    ? ''
    : isSleepFading
      ? '00:00'
      : remainingSec >= 3600
        ? `${Math.ceil(remainingSec / 60)}m`
        : formatCountdown(remainingSec);
  return {
    active,
    remainingSec,
    totalSec: sleepTotalSec,
    endAt: sleepEndAt,
    isFading: isSleepFading,
    badgeText,
  };
}

function notifySleepListeners() {
  const st = buildSleepState();
  for (const fn of sleepListeners) {
    try {
      fn(st);
    } catch {
      /* isolate subscriber errors */
    }
  }
  return st;
}

function setVolumeSafely(videoEl, vol) {
  if (!videoEl || typeof vol !== 'number' || !Number.isFinite(vol)) return;
  const clamped = Math.max(0, Math.min(1, vol));
  isApplyingSleepFadeVolume = true;
  try {
    videoEl.volume = clamped;
  } catch {
    /* some environments expose read-only volume */
  } finally {
    isApplyingSleepFadeVolume = false;
  }
}

function restorePreFadeVolume() {
  if (preFadeVolume !== null && activeVideoEl) {
    setVolumeSafely(activeVideoEl, preFadeVolume);
  }
  preFadeVolume = null;
}

function clearSleepTimers() {
  if (sleepTickTimer) {
    clearInterval(sleepTickTimer);
    sleepTickTimer = null;
  }
  if (sleepFadeTimer) {
    clearInterval(sleepFadeTimer);
    sleepFadeTimer = null;
  }
}

function cancelSleepTimerInternal({ silent = false } = {}) {
  clearSleepTimers();
  const wasFading = isSleepFading;
  isSleepFading = false;
  sleepEndAt = 0;
  sleepTotalSec = 0;
  restorePreFadeVolume();
  if (wasFading && activeVideoEl) {
    Logger.info('PlaybackResume', '[SLEEP_TIMER] Fade cancelled and volume restored');
  }
  return silent ? buildSleepState() : notifySleepListeners();
}

function buildAbLoopState() {
  return {
    active: Boolean(loopEnabled && loopPointA !== null && loopPointB !== null),
    pointA: loopPointA,
    pointB: loopPointB,
  };
}

function clearAbLoopState() {
  loopPointA = null;
  loopPointB = null;
  loopEnabled = false;
  return buildAbLoopState();
}

function isNonPlaybackShortcutKey(event) {
  if (!event) return false;
  if (event.ctrlKey || event.metaKey || event.altKey) return true;
  const key = typeof event.key === 'string' ? event.key : '';
  return (
    /^F\d{1,2}$/i.test(key) ||
    key === 'Escape' ||
    key === 'Tab' ||
    key === 'Shift' ||
    key === 'Control' ||
    key === 'Alt' ||
    key === 'Meta'
  );
}

function isContextInvalidated(err) {
  const msg = typeof err === 'string' ? err : err?.message || '';
  if (/Extension context invalidated/i.test(msg)) return true;
  const root =
    typeof browser !== 'undefined' ? browser : typeof chrome !== 'undefined' ? chrome : null;
  return Boolean(root && root.runtime && !root.runtime.id);
}

function handleContextInvalidation(err) {
  if (!isContextInvalidated(err)) return false;
  PlaybackResume.onLeave();
  return true;
}

/** Duration of the page's own video; 0 while an ad plays or before metadata is loaded. */
function readContentDurationSec(videoEl) {
  if (!videoEl || isAdPlaying(videoEl)) return 0;
  const measured = Number(videoEl.duration);
  return Number.isFinite(measured) && measured > 0 ? measured : 0;
}

/** Playhead of the page's own video; null while an ad plays before it was ever seen. */
function readContentTimeSec() {
  if (!activeVideoEl) return null;
  if (isAdPlaying(activeVideoEl)) return lastContentTimeSec;
  return Number(activeVideoEl.currentTime) || 0;
}

/**
 * Wait until the ad is over and the page's own video has its metadata back.
 * @returns {Promise<boolean>} false when the user left the video in the meantime
 */
function waitForAdEnd(myGen) {
  return new Promise((resolve) => {
    let clearChecks = 0;
    const timer = setInterval(() => {
      if (myGen !== sessionGen) {
        clearInterval(timer);
        resolve(false);
        return;
      }
      ensureLiveVideoRef();
      // Two checks in a row: the ad class can drop for a moment between two ads.
      clearChecks = readContentDurationSec(activeVideoEl) > 0 ? clearChecks + 1 : 0;
      if (clearChecks < 2) return;
      clearInterval(timer);
      resolve(true);
    }, AD_POLL_MS);
  });
}

function persistCurrentProgressSnapshot({
  myGen = sessionGen,
  forceSyncFlush = false,
  pushWatchtime = false,
  markInteraction = true,
  state = 'paused',
} = {}) {
  if (myGen !== sessionGen || !activeVideoId) return;
  if (currentSettings?.enabled === false) return;
  if (isContextInvalidated()) {
    PlaybackResume.onLeave();
    return;
  }
  ensureLiveVideoRef();
  if (!activeVideoEl) return;

  // During an ad only the last playhead of the page's own video may be saved, if there is one.
  const currentSec = isAdPlaying(activeVideoEl)
    ? (lastContentTimeSec ?? NaN)
    : Number(activeVideoEl.currentTime);
  if (!Number.isFinite(currentSec) || currentSec < 0) return;

  activeDurationSec = readContentDurationSec(activeVideoEl) || activeDurationSec;

  const minDur = currentSettings?.minDurationSec ?? 60;
  if (activeDurationSec > 0 && activeDurationSec < minDur) return;

  const now = Date.now();
  const syncEnabled = currentSettings?.syncEnabled !== false;

  lastLocalSaveAt = now;
  PlaybackResumeStore.updateProgress(activeVideoId, {
    currentTimeSec: currentSec,
    durationSec: activeDurationSec,
    title: activeTitle,
    channelName: activeChannelName,
    isUserInteraction: markInteraction && hasRecentUserInteraction(),
    forceSyncFlush,
    syncEnabled,
  }).catch((err) => {
    handleContextInvalidation(err);
  });

  if (pushWatchtime && syncEnabled && currentSec >= 5) {
    lastWatchtimePushAt = now;
    postWatchtimePush({
      videoId: activeVideoId,
      currentTimeSec: currentSec,
      durationSec: activeDurationSec,
      state,
    });
  }
}

async function completeSleepTimer(myGen) {
  clearSleepTimers();
  isSleepFading = false;
  sleepEndAt = 0;
  sleepTotalSec = 0;

  if (myGen !== sessionGen || !activeVideoEl || !activeVideoId) {
    restorePreFadeVolume();
    notifySleepListeners();
    return;
  }

  const contentTimeSec = readContentTimeSec();
  const pauseTimeSec = Math.max(0, Math.floor(contentTimeSec || 0));
  try {
    if (typeof activeVideoEl.pause === 'function') {
      activeVideoEl.pause();
    }
  } catch {
    /* ignore */
  }
  restorePreFadeVolume();
  lastInteractionEventAt = Date.now();
  persistCurrentProgressSnapshot({
    myGen,
    forceSyncFlush: true,
    pushWatchtime: true,
    state: 'paused',
  });

  // An ad before the video ever played: there is no position to bookmark.
  if (contentTimeSec !== null) {
    try {
      await PlaybackResumeStore.addBookmark(activeVideoId, {
        timeSec: pauseTimeSec,
        label: 'Sleep stop',
        title: activeTitle,
        durationSec: Math.max(activeDurationSec, readContentDurationSec(activeVideoEl)),
      });
    } catch {
      /* ignore */
    }
  }

  Logger.info(
    'PlaybackResume',
    '[SLEEP_TIMER] Completed fade, paused & saved Sleep stop bookmark',
    {
      videoId: activeVideoId,
      pauseTimeSec,
    }
  );

  Overlay.showStatus(
    contentTimeSec !== null
      ? `🌙 Sleep timer paused at ${esc(formatTimestamp(pauseTimeSec))} ("Sleep stop" saved)`
      : '🌙 Sleep timer paused',
    'info',
    7000,
    { id: 'sleep-timer-stop', dismissible: true }
  );
  notifySleepListeners();
}

function beginSleepFadeOut(myGen) {
  clearSleepTimers();
  if (myGen !== sessionGen || !activeVideoEl || !activeVideoId) {
    cancelSleepTimerInternal();
    return;
  }

  isSleepFading = true;
  const rawVol = Number(activeVideoEl.volume);
  preFadeVolume = Number.isFinite(rawVol) ? Math.max(0, Math.min(1, rawVol)) : 1;
  notifySleepListeners();

  let step = 0;
  const stepMs = Math.round(SLEEP_FADE_DURATION_MS / SLEEP_FADE_STEPS);
  sleepFadeTimer = setInterval(() => {
    if (myGen !== sessionGen || !activeVideoEl) {
      cancelSleepTimerInternal();
      return;
    }
    step += 1;
    const ratio = Math.max(0, 1 - step / SLEEP_FADE_STEPS);
    setVolumeSafely(activeVideoEl, preFadeVolume * ratio);
    if (step >= SLEEP_FADE_STEPS) {
      completeSleepTimer(myGen).catch(() => {});
    }
  }, stepMs);
}

function isShortsPath() {
  return typeof window !== 'undefined' && window.location.pathname.startsWith('/shorts/');
}

function isVideoVisible(el) {
  if (!el) return false;
  return !!(
    el.offsetWidth ||
    el.offsetHeight ||
    (typeof el.getClientRects === 'function' && el.getClientRects().length)
  );
}

function findActiveVideoElement({ allowHiddenPrimary = false } = {}) {
  for (let i = 0; i < VIDEO_SELECTORS.length; i++) {
    const el = document.querySelector(VIDEO_SELECTORS[i]);
    if (el && el.tagName === 'VIDEO' && isVideoVisible(el)) {
      return el;
    }
  }
  const allVideos = document.querySelectorAll('video');
  for (let j = 0; j < allVideos.length; j++) {
    if (isVideoVisible(allVideos[j])) return allVideos[j];
  }
  const isDocHidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
  if (allowHiddenPrimary || isDocHidden) {
    for (let k = 0; k < PRIMARY_PLAYER_VIDEO_SELECTORS.length; k++) {
      const el = document.querySelector(PRIMARY_PLAYER_VIDEO_SELECTORS[k]);
      if (el && el.tagName === 'VIDEO' && el.isConnected !== false) {
        return el;
      }
    }
  }
  return null;
}

function waitForActiveVideo(myGen) {
  return new Promise((resolve) => {
    const existing = findActiveVideoElement();
    if (existing) {
      resolve(existing);
      return;
    }

    let settled = false;
    const finish = (video) => {
      if (settled) return;
      settled = true;
      if (activeObserver) {
        activeObserver.disconnect();
        activeObserver = null;
      }
      if (activeVideoTimeout) {
        clearTimeout(activeVideoTimeout);
        activeVideoTimeout = null;
      }
      if (activeVideoPollTimer) {
        clearInterval(activeVideoPollTimer);
        activeVideoPollTimer = null;
      }
      resolve(video || null);
    };

    if (typeof MutationObserver !== 'undefined') {
      activeObserver = new MutationObserver(() => {
        if (myGen !== sessionGen) {
          finish(null);
          return;
        }
        const v = findActiveVideoElement();
        if (v) finish(v);
      });
      const target = document.body || document.documentElement;
      if (target) {
        activeObserver.observe(target, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['src', 'class', 'style'],
        });
      }
    }

    activeVideoPollTimer = setInterval(() => {
      if (myGen !== sessionGen) {
        finish(null);
        return;
      }
      const v = findActiveVideoElement();
      if (v) finish(v);
    }, 500);
    if (activeVideoPollTimer && typeof activeVideoPollTimer.unref === 'function') {
      activeVideoPollTimer.unref();
    }

    activeVideoTimeout = setTimeout(() => {
      const fallbackVideo =
        myGen === sessionGen ? findActiveVideoElement({ allowHiddenPrimary: true }) : null;
      finish(fallbackVideo);
    }, VIDEO_WAIT_TIMEOUT_MS);
  });
}

function postGuardConfig({
  videoId,
  protectedMinTimeSec,
  guardDurationMs = GUARD_DURATION_MS,
  preventCompletionReset = true,
  durationSec = 0,
}) {
  if (!videoId || typeof window === 'undefined') return;
  try {
    window.postMessage(
      {
        type: 'YOUSUB_RESUME_SET_GUARD',
        videoId,
        protectedMinTimeSec,
        guardDurationMs,
        preventCompletionReset,
        durationSec,
      },
      '*'
    );
  } catch {}
}

function postWatchtimePush({ videoId, currentTimeSec, durationSec, state }) {
  if (!videoId || typeof window === 'undefined') return;
  try {
    window.postMessage(
      {
        type: 'YOUSUB_RESUME_PUSH_WATCHTIME',
        videoId,
        currentTimeSec,
        durationSec,
        state,
      },
      '*'
    );
  } catch {}
}

function probePlayerData(videoId, myGen) {
  return new Promise((resolve) => {
    const fallback = {
      accountStartSec: 0,
      watchtimeBaseUrl: '',
      durationSec: 0,
      isLive: false,
      title: typeof document !== 'undefined' ? document.title || '' : '',
    };

    if (!videoId || typeof window === 'undefined') {
      resolve(fallback);
      return;
    }

    const requestId = `yousub_resume_${++probeCounter}`;
    let settled = false;
    let timer = null;

    const cleanup = () => {
      window.removeEventListener('message', onMsg);
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (cleanupProbe === cleanup) cleanupProbe = null;
    };

    const finish = (data) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(data || fallback);
    };

    function onMsg(event) {
      if (event.source !== window || !event.data) return;
      if (event.data.type !== 'YOUSUB_RESUME_PLAYER_DATA') return;
      if (event.data.requestId !== requestId) return;
      finish(event.data);
    }

    if (cleanupProbe) cleanupProbe();
    cleanupProbe = () => finish(fallback);

    window.addEventListener('message', onMsg);
    timer = setTimeout(() => {
      if (myGen === sessionGen) {
        Logger.warn('PlaybackResume', 'Player probe timed out', { videoId, requestId });
      }
      finish(fallback);
    }, PROBE_TIMEOUT_MS);

    try {
      window.postMessage({ type: 'YOUSUB_RESUME_PROBE_PLAYER', videoId, requestId }, '*');
    } catch {
      finish(fallback);
    }
  });
}

function ensureMainWorldLogBridge() {
  if (logBridgeRegistered || typeof window === 'undefined') return;
  logBridgeRegistered = true;
  window.addEventListener('message', (event) => {
    if (event.source !== window || !event.data || event.data.type !== 'YOUSUB_RESUME_LOG') return;
    const { level, tag, msg, data } = event.data;
    const safeLevel = ['INFO', 'WARN', 'ERROR', 'DEBUG', 'TRACE'].includes(level) ? level : 'INFO';
    Logger.log(safeLevel, tag || 'MainWorldResume', String(msg || ''), data || {});
  });
}

function attachResumeSettingsListener(videoId, myGen) {
  if (cleanupSettingsListener) {
    cleanupSettingsListener();
    cleanupSettingsListener = null;
  }
  const storageRoot =
    typeof browser !== 'undefined' && browser.storage?.onChanged
      ? browser.storage
      : typeof chrome !== 'undefined' && chrome.storage?.onChanged
        ? chrome.storage
        : null;
  if (!storageRoot?.onChanged?.addListener) return;

  const onStorageChanged = (changes, area) => {
    if (myGen !== sessionGen || area !== 'local' || !changes || !(RESUME_SETTINGS_KEY in changes)) {
      return;
    }
    const nextRaw = changes[RESUME_SETTINGS_KEY]?.newValue;
    const nextSettings = {
      ...DEFAULT_RESUME_SETTINGS,
      ...(nextRaw && typeof nextRaw === 'object' ? nextRaw : {}),
    };
    currentSettings = nextSettings;
    if (
      nextSettings.enabled !== false &&
      activeVideoId === videoId &&
      !cleanupVideoListeners &&
      !cleanupDeferredActivation &&
      !isShortsPath()
    ) {
      PlaybackResume.onEnter(videoId);
    }
  };

  storageRoot.onChanged.addListener(onStorageChanged);
  cleanupSettingsListener = () => {
    try {
      storageRoot.onChanged.removeListener(onStorageChanged);
    } catch {
      /* ignore */
    }
  };
}

function ensureLiveVideoRef() {
  if (rebindCurrentVideoFn) {
    rebindCurrentVideoFn();
  }
  if (activeVideoId && (!activeVideoEl || activeVideoEl.isConnected === false)) {
    const found = findActiveVideoElement({ allowHiddenPrimary: true });
    if (found) activeVideoEl = found;
  }
  return activeVideoEl;
}

function hasRecentUserInteraction() {
  return Date.now() - lastInteractionEventAt <= USER_INTERACTION_WINDOW_MS;
}

function performAutoSeek(videoEl, targetSec, myGen) {
  if (!videoEl || myGen !== sessionGen) return;

  isAutoSeeking = true;
  if (autoSeekTimer) clearTimeout(autoSeekTimer);
  autoSeekTimer = setTimeout(() => {
    autoSeekTimer = null;
    isAutoSeeking = false;
  }, 1200);

  try {
    videoEl.currentTime = targetSec;
    lastContentTimeSec = targetSec;
  } catch (e) {
    Logger.warn('PlaybackResume', 'Failed setting video.currentTime on auto-seek', {
      error: e?.message,
    });
  }

  // Re-assert once if YouTube resets currentTime back to 0 during metadata/buffer settle
  let reasserted = false;
  const jumpsBefore = userJumpCount;
  const onEarlyResetCheck = () => {
    if (reasserted || myGen !== sessionGen) return;
    if (isAdPlaying(videoEl)) {
      // D10: an ad started right after the seek. Look again when the video is back.
      reasserted = true;
      detachEarlyCheck();
      waitForAdEnd(myGen).then((ended) => {
        if (!ended || userJumpCount !== jumpsBefore || !activeVideoEl) return;
        if ((activeVideoEl.currentTime || 0) < 3 && targetSec >= 10) {
          performAutoSeek(activeVideoEl, targetSec, myGen);
        }
      });
      return;
    }
    if ((videoEl.currentTime || 0) < 3 && targetSec >= 10) {
      reasserted = true;
      try {
        videoEl.currentTime = targetSec;
        Logger.info('PlaybackResume', '[EARLY_RESET_GUARD] Re-asserted targetSec after 0s reset', {
          videoId: activeVideoId,
          targetSec,
        });
      } catch {}
    }
    detachEarlyCheck();
  };

  const detachEarlyCheck = () => {
    if (typeof videoEl.removeEventListener === 'function') {
      videoEl.removeEventListener('loadedmetadata', onEarlyResetCheck);
      videoEl.removeEventListener('canplay', onEarlyResetCheck);
    }
    if (earlyResetCleanupTimer) {
      clearTimeout(earlyResetCleanupTimer);
      earlyResetCleanupTimer = null;
    }
  };

  if (typeof videoEl.addEventListener === 'function') {
    videoEl.addEventListener('loadedmetadata', onEarlyResetCheck);
    videoEl.addEventListener('canplay', onEarlyResetCheck);
    earlyResetCleanupTimer = setTimeout(detachEarlyCheck, 3500);
  }
}

function showResumeToast(res, { showQuickJumps = true } = {}) {
  const actions = showQuickJumps
    ? [
        {
          label: '0:00',
          onClick: (closeToast) => {
            if (closeToast) closeToast();
            PlaybackResume.seekTo(0, { allowResetToZero: true });
          },
        },
      ]
    : [];

  if (showQuickJumps && res.alternatives && res.alternatives.lastSec != null) {
    const lastSec = res.alternatives.lastSec;
    actions.push({
      label: `Last ${formatTimestamp(lastSec)}`,
      onClick: (closeToast) => {
        if (closeToast) closeToast();
        PlaybackResume.seekTo(lastSec);
      },
    });
  }

  if (showQuickJumps && res.alternatives && res.alternatives.lastInteractionSec !== null) {
    const activeSec = res.alternatives.lastInteractionSec;
    actions.push({
      label: `Last Active ${formatTimestamp(activeSec)}`,
      onClick: (closeToast) => {
        if (closeToast) closeToast();
        PlaybackResume.seekTo(activeSec);
      },
    });
  }

  if (showQuickJumps && res.alternatives && res.alternatives.furthestSec !== null) {
    const farSec = res.alternatives.furthestSec;
    actions.push({
      label: `Furthest ${formatTimestamp(farSec)}`,
      onClick: (closeToast) => {
        if (closeToast) closeToast();
        PlaybackResume.seekTo(farSec);
      },
    });
  }

  const label = `⏱ Resumed at ${esc(formatTimestamp(res.targetSec))}`;
  Overlay.showStatus(label, 'info', 6500, {
    id: 'playback-resume',
    dismissible: true,
    actions,
  });
}

function applyPlaybackSpeedSafely(videoEl, savedSpeed, videoId) {
  if (!videoEl || !savedSpeed) return;
  if (Math.abs((Number(videoEl.playbackRate) || 1) - savedSpeed) < 0.01) return;
  isApplyingSavedSpeed = true;
  try {
    videoEl.playbackRate = savedSpeed;
    Logger.info('PlaybackResume', '[SPEED_RESTORED] Applied saved playback speed', {
      videoId,
      channelName: activeChannelName,
      playbackRate: savedSpeed,
    });
  } catch {
    /* ignore read-only playbackRate */
  } finally {
    isApplyingSavedSpeed = false;
  }
}

function attachSessionListeners(videoEl, myGen, preferredSpeed = null) {
  if (!videoEl || typeof videoEl.addEventListener !== 'function') return;

  const markUserInteraction = () => {
    lastInteractionEventAt = Date.now();
    if (isSleepFading && !isApplyingSleepFadeVolume) {
      cancelSleepTimerInternal();
    }
  };

  const persistSnapshot = (opts) => persistCurrentProgressSnapshot({ myGen, ...opts });

  const onTimeUpdate = () => {
    if (myGen !== sessionGen || isAutoSeeking || isAdPlaying(activeVideoEl)) return;
    lastContentTimeSec = Number(activeVideoEl?.currentTime) || 0;
    if (speedPendingAfterAd) {
      const speed = speedPendingAfterAd;
      speedPendingAfterAd = null;
      applyPlaybackSpeedSafely(activeVideoEl, speed, activeVideoId);
    }
    if (
      loopEnabled &&
      loopPointA !== null &&
      loopPointB !== null &&
      Number(activeVideoEl?.currentTime) >= loopPointB
    ) {
      isAutoSeeking = true;
      if (autoSeekTimer) clearTimeout(autoSeekTimer);
      autoSeekTimer = setTimeout(() => {
        autoSeekTimer = null;
        isAutoSeeking = false;
      }, 250);
      try {
        activeVideoEl.currentTime = loopPointA;
        lastContentTimeSec = loopPointA;
      } catch {
        /* ignore */
      }
      return;
    }

    const now = Date.now();
    if (now - lastLocalSaveAt < SAVE_THROTTLE_MS) return;

    const shouldPush = now - lastWatchtimePushAt >= WATCHTIME_PUSH_INTERVAL_MS;
    persistSnapshot({
      forceSyncFlush: false,
      pushWatchtime: shouldPush,
      state: activeVideoEl?.paused ? 'paused' : 'playing',
    });
  };

  const onPause = () => {
    if (myGen !== sessionGen || isAutoSeeking || isAdPlaying(activeVideoEl)) return;
    const isVisible = typeof document === 'undefined' || document.visibilityState !== 'hidden';
    if (isVisible) markUserInteraction();
    persistSnapshot({
      forceSyncFlush: true,
      pushWatchtime: true,
      markInteraction: isVisible,
      state: 'paused',
    });
  };

  const onSeeked = () => {
    if (myGen !== sessionGen || isAutoSeeking || isAdPlaying(activeVideoEl)) return;
    markUserInteraction();
    persistSnapshot({
      forceSyncFlush: true,
      pushWatchtime: true,
      state: activeVideoEl?.paused ? 'paused' : 'playing',
    });
  };

  const onPlayOrVolume = () => {
    if (!isAutoSeeking && !isApplyingSleepFadeVolume) markUserInteraction();
  };

  const onMetadataOrDuration = () => {
    if (myGen !== sessionGen || !activeVideoEl) return;
    activeDurationSec = readContentDurationSec(activeVideoEl) || activeDurationSec;
  };

  const onKeyDown = (event) => {
    if (!isNonPlaybackShortcutKey(event)) markUserInteraction();
  };

  const onRateChange = () => {
    if (isApplyingSavedSpeed || myGen !== sessionGen || !activeVideoId || !activeVideoEl) return;
    if (isAdPlaying(activeVideoEl)) return; // the speed of the ad, not a choice of the user
    if (isContextInvalidated()) {
      PlaybackResume.onLeave();
      return;
    }
    if (currentSettings?.rememberPlaybackSpeed === false) return;
    if (typeof PlaybackResumeStore?.savePlaybackSpeed !== 'function') return;
    const rate = Number(activeVideoEl.playbackRate);
    if (!Number.isFinite(rate) || rate < 0.25 || rate > 4.0) return;
    markUserInteraction();
    PlaybackResumeStore.savePlaybackSpeed(activeVideoId, rate, {
      channelName: activeChannelName,
      title: activeTitle,
      durationSec: activeDurationSec,
    }).catch((err) => {
      handleContextInvalidation(err);
    });
  };

  const bindToVideoElement = (targetEl) => {
    if (!targetEl || typeof targetEl.addEventListener !== 'function') return;
    if (cleanupVideoListeners) {
      cleanupVideoListeners();
      cleanupVideoListeners = null;
    }
    activeVideoEl = targetEl;
    targetEl.addEventListener('timeupdate', onTimeUpdate);
    targetEl.addEventListener('pause', onPause);
    targetEl.addEventListener('seeked', onSeeked);
    targetEl.addEventListener('play', onPlayOrVolume);
    targetEl.addEventListener('volumechange', onPlayOrVolume);
    targetEl.addEventListener('ratechange', onRateChange);
    targetEl.addEventListener('loadedmetadata', onMetadataOrDuration);
    targetEl.addEventListener('durationchange', onMetadataOrDuration);

    cleanupVideoListeners = () => {
      targetEl.removeEventListener('timeupdate', onTimeUpdate);
      targetEl.removeEventListener('pause', onPause);
      targetEl.removeEventListener('seeked', onSeeked);
      targetEl.removeEventListener('play', onPlayOrVolume);
      targetEl.removeEventListener('volumechange', onPlayOrVolume);
      targetEl.removeEventListener('ratechange', onRateChange);
      targetEl.removeEventListener('loadedmetadata', onMetadataOrDuration);
      targetEl.removeEventListener('durationchange', onMetadataOrDuration);
    };
  };

  const maybeRebindVideo = (candidateHint = null) => {
    if (myGen !== sessionGen || !activeVideoId) return activeVideoEl;
    const isDisconnected = !activeVideoEl || activeVideoEl.isConnected === false;
    let nextVideo = null;

    if (isDisconnected) {
      nextVideo =
        candidateHint &&
        candidateHint.tagName === 'VIDEO' &&
        candidateHint.isConnected !== false &&
        isVideoVisible(candidateHint)
          ? candidateHint
          : findActiveVideoElement({ allowHiddenPrimary: true });
    } else if (
      candidateHint &&
      candidateHint.tagName === 'VIDEO' &&
      candidateHint !== activeVideoEl &&
      candidateHint.isConnected !== false
    ) {
      const primary = findActiveVideoElement();
      if (primary && primary !== activeVideoEl) {
        nextVideo = primary;
      }
    }

    if (nextVideo && nextVideo !== activeVideoEl) {
      const prevRate = Number(activeVideoEl?.playbackRate);
      const speedToCarry =
        preferredSpeed ||
        (Number.isFinite(prevRate) && Math.abs(prevRate - 1) >= 0.01 ? prevRate : null);
      bindToVideoElement(nextVideo);
      activeDurationSec = readContentDurationSec(nextVideo) || activeDurationSec;
      if (currentSettings?.rememberPlaybackSpeed !== false && speedToCarry) {
        if (isAdPlaying(nextVideo)) speedPendingAfterAd = speedToCarry;
        else applyPlaybackSpeedSafely(nextVideo, speedToCarry, activeVideoId);
      }
      Logger.info(
        'PlaybackResume',
        '[VIDEO_REBOUND] Re-attached listeners to replaced video element',
        { videoId: activeVideoId }
      );
    }
    return activeVideoEl;
  };

  const onDocMediaCapture = (event) => {
    if (myGen !== sessionGen) return;
    const target = event?.target;
    if (target && target.tagName === 'VIDEO' && target !== activeVideoEl) {
      maybeRebindVideo(target);
    }
  };

  const onVisibilityChange = () => {
    if (myGen !== sessionGen) return;
    maybeRebindVideo();
    if (
      typeof document !== 'undefined' &&
      document.visibilityState === 'hidden' &&
      !isAutoSeeking
    ) {
      persistSnapshot({
        forceSyncFlush: true,
        pushWatchtime: true,
        markInteraction: false,
        state: 'paused',
      });
    }
  };

  const onPageHide = () => {
    if (isAutoSeeking) return;
    maybeRebindVideo();
    persistSnapshot({
      forceSyncFlush: true,
      pushWatchtime: true,
      markInteraction: false,
      state: 'paused',
    });
  };

  bindToVideoElement(videoEl);
  rebindCurrentVideoFn = () => maybeRebindVideo();

  const CAPTURE_MEDIA_EVENTS = ['loadedmetadata', 'playing', 'play', 'seeked'];
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange);
    document.addEventListener('pointerdown', markUserInteraction, { passive: true });
    document.addEventListener('keydown', onKeyDown, { passive: true });
    document.addEventListener('touchstart', markUserInteraction, { passive: true });
    for (const evt of CAPTURE_MEDIA_EVENTS) {
      document.addEventListener(evt, onDocMediaCapture, true);
    }
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', onPageHide);
  }

  cleanupGlobalListeners = () => {
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      document.removeEventListener('pointerdown', markUserInteraction);
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('touchstart', markUserInteraction);
      for (const evt of CAPTURE_MEDIA_EVENTS) {
        document.removeEventListener(evt, onDocMediaCapture, true);
      }
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('pagehide', onPageHide);
    }
  };
}

/** Protect the saved position from YouTube's first watchtime ping at 0:00. */
function armInitialGuard(videoId, stored, settings, guardDurationMs = GUARD_DURATION_MS) {
  const record = stored?.mergedRecord;
  const protectedSec = record ? Math.max(record.lastTimeSec || 0, record.furthestTimeSec || 0) : 0;
  if (protectedSec < 15) return;
  postGuardConfig({
    videoId,
    protectedMinTimeSec: protectedSec,
    guardDurationMs,
    preventCompletionReset: settings.preventCompletionReset,
    durationSec: record.durationSec,
  });
}

async function activateVideoSession(videoEl, myGen, { videoId, settings, stored, playerData }) {
  if (myGen !== sessionGen || !videoEl) return;

  activeVideoEl = videoEl;
  const authoritativeDur = Number(playerData?.durationSec) || 0;
  const storedDur = Number(stored?.mergedRecord?.durationSec) || 0;
  const measuredDur = readContentDurationSec(videoEl);
  activeDurationSec =
    authoritativeDur > 0
      ? Math.max(authoritativeDur, measuredDur)
      : Math.max(activeDurationSec, storedDur, measuredDur);

  let preferredSpeed = null;
  if (
    settings.rememberPlaybackSpeed !== false &&
    typeof PlaybackResumeStore?.resolvePreferredSpeed === 'function'
  ) {
    preferredSpeed = await PlaybackResumeStore.resolvePreferredSpeed(
      videoId,
      activeChannelName
    ).catch(() => null);
    if (myGen !== sessionGen) return;
    if (isAdPlaying(videoEl)) speedPendingAfterAd = preferredSpeed;
    else applyPlaybackSpeedSafely(videoEl, preferredSpeed, videoId);
  }

  // Attach listeners BEFORE auto-seek / toast UI so toast or storage errors
  // can never abort progress tracking, and so MWEB playlist transitions stay tracked.
  attachSessionListeners(videoEl, myGen, preferredSpeed);

  // D10: a seek during an ad lands on the ad (it can even end it) and never reaches the
  // video, so the resume waits until the ad is over.
  if (isAdPlaying(activeVideoEl)) {
    Logger.info('PlaybackResume', '[AD_WAIT] Ad playing; resume waits for its end', { videoId });
    armInitialGuard(videoId, stored, settings, AD_GUARD_DURATION_MS);
    if (!(await waitForAdEnd(myGen))) return;
    armInitialGuard(videoId, stored, settings);
    activeDurationSec = readContentDurationSec(activeVideoEl) || activeDurationSec;
    Logger.info('PlaybackResume', '[AD_WAIT] Ad over', {
      videoId,
      userJumpCount,
    });
    // The user picked a position, or turned Auto-Resume off, while the ad played.
    if (userJumpCount > 0 || currentSettings?.enabled === false) return;
    settings = currentSettings || settings;
  }

  if (activeDurationSec > 0 && activeDurationSec < settings.minDurationSec) {
    Logger.debug('PlaybackResume', 'Deferring resume until duration meets minDurationSec', {
      videoId,
      durationSec: activeDurationSec,
      minDurationSec: settings.minDurationSec,
    });
    return;
  }

  const resolution = resolveWithSettings(stored, playerData, activeDurationSec, settings);
  if (resolution.shouldResume) {
    postGuardConfig({
      videoId,
      protectedMinTimeSec: resolution.rawTargetSec,
      guardDurationMs: GUARD_DURATION_MS,
      preventCompletionReset: settings.preventCompletionReset,
      durationSec: activeDurationSec,
    });

    const liveVideo = activeVideoEl || videoEl;
    if (Math.abs((liveVideo.currentTime || 0) - resolution.targetSec) > 5) {
      lastLocalSaveAt = Date.now();
      performAutoSeek(liveVideo, resolution.targetSec, myGen);
      let showQuickJumps = true;
      try {
        const storageApi =
          typeof browser !== 'undefined' && browser.storage?.local
            ? browser.storage.local
            : typeof chrome !== 'undefined' && chrome.storage?.local
              ? chrome.storage.local
              : null;
        if (storageApi) {
          const toggleRes = await storageApi.get([FEATURE_TOGGLES_KEY]);
          showQuickJumps =
            normalizeFeatureToggles(toggleRes?.[FEATURE_TOGGLES_KEY]).resumeQuickJumps !== false;
        }
      } catch {
        showQuickJumps = true;
      }
      if (myGen === sessionGen) {
        try {
          showResumeToast(resolution, { showQuickJumps });
        } catch (toastErr) {
          Logger.warn('PlaybackResume', 'Failed showing resume toast (tracking continues)', {
            videoId,
            error: toastErr?.message,
          });
        }
      }
      Logger.info('PlaybackResume', '[AUTO_RESUMED] Restored playback position', {
        videoId,
        targetSec: resolution.targetSec,
        rawTargetSec: resolution.rawTargetSec,
        source: resolution.source,
        accountStartSec: playerData?.accountStartSec || 0,
      });
    }
  } else if (settings.preventCompletionReset && activeDurationSec >= 600) {
    postGuardConfig({
      videoId,
      protectedMinTimeSec: 0,
      guardDurationMs: 0,
      preventCompletionReset: true,
      durationSec: activeDurationSec,
    });
  }
}

function armDeferredVideoActivation(myGen, { videoId, playerData }) {
  if (cleanupDeferredActivation) {
    cleanupDeferredActivation();
    cleanupDeferredActivation = null;
  }

  let triggered = false;
  let deferredObs = null;
  const DEFERRED_EVENTS = ['loadedmetadata', 'playing', 'play', 'timeupdate', 'canplay'];

  const detach = () => {
    if (deferredObs) {
      deferredObs.disconnect();
      deferredObs = null;
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', checkNow);
      for (const evt of DEFERRED_EVENTS) {
        document.removeEventListener(evt, onMediaCapture, true);
      }
    }
    if (cleanupDeferredActivation === detach) {
      cleanupDeferredActivation = null;
    }
  };

  const triggerWithVideo = async (foundVideo) => {
    if (triggered || myGen !== sessionGen || !foundVideo) return;
    triggered = true;
    detach();
    try {
      const [latestSettings, latestStored] = await Promise.all([
        PlaybackResumeStore.getSettings(),
        PlaybackResumeStore.getVideoRecord(videoId),
      ]);
      if (myGen !== sessionGen) return;
      currentSettings = latestSettings;
      if (!latestSettings.enabled) return;
      Logger.info('PlaybackResume', '[LATE_VIDEO_BOUND] Activated resume on late-mounted video', {
        videoId,
      });
      await activateVideoSession(foundVideo, myGen, {
        videoId,
        settings: latestSettings,
        stored: latestStored,
        playerData,
      });
    } catch (err) {
      handleContextInvalidation(err);
    }
  };

  function checkNow() {
    if (triggered || myGen !== sessionGen) {
      detach();
      return;
    }
    const v = findActiveVideoElement({ allowHiddenPrimary: true });
    if (v) {
      triggerWithVideo(v);
    }
  }

  function onMediaCapture(event) {
    if (triggered || myGen !== sessionGen) {
      detach();
      return;
    }
    const target = event?.target;
    if (target && target.tagName === 'VIDEO' && target.isConnected !== false) {
      const primary = findActiveVideoElement({ allowHiddenPrimary: true }) || target;
      triggerWithVideo(primary);
    }
  }

  if (typeof MutationObserver !== 'undefined' && typeof document !== 'undefined') {
    const root = document.body || document.documentElement;
    if (root) {
      deferredObs = new MutationObserver(checkNow);
      deferredObs.observe(root, { childList: true, subtree: true });
    }
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', checkNow);
    for (const evt of DEFERRED_EVENTS) {
      document.addEventListener(evt, onMediaCapture, true);
    }
  }

  cleanupDeferredActivation = detach;
}

export const PlaybackResume = {
  init: function () {
    ensureMainWorldLogBridge();
  },

  onEnter: async function (videoId) {
    this.onLeave();
    ensureMainWorldLogBridge();

    if (!videoId || isShortsPath()) return;

    const myGen = sessionGen;
    activeVideoId = videoId;
    ensureLiveVideoRef();
    attachResumeSettingsListener(videoId, myGen);
    devLog('[YouSub] PlaybackResume: Entering watch page:', videoId);

    try {
      const settings = await PlaybackResumeStore.getSettings();
      if (myGen !== sessionGen) return;
      currentSettings = settings;
      if (!settings.enabled) return;

      const stored = await PlaybackResumeStore.getVideoRecord(videoId);
      if (myGen !== sessionGen) return;

      // Arm premature 0:00 watchtime guard immediately before player sends initial ping
      armInitialGuard(videoId, stored, settings);

      const immediateVideo = ensureLiveVideoRef();
      const [playerData, videoEl] = await Promise.all([
        probePlayerData(videoId, myGen),
        immediateVideo ? Promise.resolve(immediateVideo) : waitForActiveVideo(myGen),
      ]);

      if (myGen !== sessionGen) return;
      if (playerData && playerData.isLive) {
        Logger.debug('PlaybackResume', 'Skipping live stream', { videoId });
        return;
      }

      const authoritativeDur = Number(playerData?.durationSec) || 0;
      if (authoritativeDur > 0 && authoritativeDur < settings.minDurationSec) {
        Logger.debug('PlaybackResume', 'Skipping short video below minDurationSec', {
          videoId,
          durationSec: authoritativeDur,
          minDurationSec: settings.minDurationSec,
        });
        return;
      }

      activeTitle = String(
        playerData?.title || (typeof document !== 'undefined' ? document.title : '') || ''
      )
        .replace(/\s*-\s*YouTube$/, '')
        .trim();
      activeChannelName = String(playerData?.channelName || '')
        .trim()
        .slice(0, 100);
      const storedDur = Number(stored?.mergedRecord?.durationSec) || 0;
      activeDurationSec = Math.max(authoritativeDur, storedDur, readContentDurationSec(videoEl));

      if (!videoEl) {
        // Firefox Mobile autoplay-blocked poster or background tab: keep watching without timeout!
        Logger.debug(
          'PlaybackResume',
          'Video element not mounted yet; arming deferred activation',
          {
            videoId,
          }
        );
        armDeferredVideoActivation(myGen, { videoId, playerData });
        return;
      }

      await activateVideoSession(videoEl, myGen, {
        videoId,
        settings,
        stored,
        playerData,
      });
    } catch (err) {
      if (handleContextInvalidation(err)) return;
      Logger.error('PlaybackResume', 'onEnter initialization failed', {
        videoId,
        error: err?.message,
      });
    }
  },

  onLeave: function () {
    sessionGen++;
    cancelSleepTimerInternal({ silent: false });
    if (activeObserver) {
      activeObserver.disconnect();
      activeObserver = null;
    }
    if (activeVideoTimeout) {
      clearTimeout(activeVideoTimeout);
      activeVideoTimeout = null;
    }
    if (activeVideoPollTimer) {
      clearInterval(activeVideoPollTimer);
      activeVideoPollTimer = null;
    }
    if (autoSeekTimer) {
      clearTimeout(autoSeekTimer);
      autoSeekTimer = null;
    }
    if (earlyResetCleanupTimer) {
      clearTimeout(earlyResetCleanupTimer);
      earlyResetCleanupTimer = null;
    }
    if (cleanupProbe) {
      cleanupProbe();
      cleanupProbe = null;
    }
    if (cleanupVideoListeners) {
      cleanupVideoListeners();
      cleanupVideoListeners = null;
    }
    if (cleanupGlobalListeners) {
      cleanupGlobalListeners();
      cleanupGlobalListeners = null;
    }
    if (cleanupDeferredActivation) {
      cleanupDeferredActivation();
      cleanupDeferredActivation = null;
    }
    if (cleanupSettingsListener) {
      cleanupSettingsListener();
      cleanupSettingsListener = null;
    }
    rebindCurrentVideoFn = null;

    activeVideoId = null;
    activeVideoEl = null;
    activeTitle = '';
    activeChannelName = '';
    activeDurationSec = 0;
    currentSettings = null;
    lastLocalSaveAt = 0;
    lastWatchtimePushAt = 0;
    lastInteractionEventAt = 0;
    isAutoSeeking = false;
    isApplyingSavedSpeed = false;
    lastContentTimeSec = null;
    speedPendingAfterAd = null;
    seekPendingAfterAd = null;
    userJumpCount = 0;
    clearAbLoopState();
  },

  destroy: function () {
    this.onLeave();
  },

  seekTo: async function (timeSec, { allowResetToZero = false } = {}) {
    ensureLiveVideoRef();
    if (!activeVideoId || !activeVideoEl) return false;
    const safeSec = Math.max(0, Number(timeSec) || 0);
    // The latest choice wins over a waiting resume and over an older jump.
    userJumpCount += 1;
    seekPendingAfterAd = null;
    const jump = () => {
      isAutoSeeking = true;
      if (autoSeekTimer) clearTimeout(autoSeekTimer);
      autoSeekTimer = setTimeout(() => {
        autoSeekTimer = null;
        isAutoSeeking = false;
      }, 800);
      activeVideoEl.currentTime = safeSec;
      lastContentTimeSec = safeSec;
    };

    if (isAdPlaying(activeVideoEl)) {
      // D10: jump when the ad is over.
      const myGen = sessionGen;
      const request = { sec: safeSec };
      seekPendingAfterAd = request;
      lastContentTimeSec = safeSec;
      waitForAdEnd(myGen).then((ended) => {
        if (!ended || seekPendingAfterAd !== request) return;
        seekPendingAfterAd = null;
        try {
          jump();
        } catch {
          /* the position is saved; the next visit resumes there */
        }
      });
    } else {
      try {
        jump();
      } catch {
        return false;
      }
    }

    lastInteractionEventAt = Date.now();
    const syncEnabled = currentSettings?.syncEnabled !== false;
    await PlaybackResumeStore.updateProgress(activeVideoId, {
      currentTimeSec: safeSec,
      durationSec: activeDurationSec,
      title: activeTitle,
      isUserInteraction: true,
      allowResetToZero,
      forceSyncFlush: true,
      syncEnabled,
    });

    if (syncEnabled) {
      postWatchtimePush({
        videoId: activeVideoId,
        currentTimeSec: safeSec,
        durationSec: activeDurationSec,
        state: activeVideoEl.paused ? 'paused' : 'playing',
      });
    }
    return true;
  },

  addCurrentBookmark: async function (label = '') {
    ensureLiveVideoRef();
    if (!activeVideoId) return null;
    const timeSec = activeVideoEl ? readContentTimeSec() : 0;
    if (timeSec === null) return null; // an ad plays and the video has not started yet
    const dur = Math.max(activeDurationSec, readContentDurationSec(activeVideoEl));
    return PlaybackResumeStore.addBookmark(activeVideoId, {
      timeSec,
      label,
      title: activeTitle,
      channelName: activeChannelName,
      durationSec: dur,
    });
  },

  setLoopPointA: function (timeSec) {
    ensureLiveVideoRef();
    if (!activeVideoId || !activeVideoEl || isShortsPath()) return buildAbLoopState();
    const raw = timeSec !== undefined ? Number(timeSec) : (readContentTimeSec() ?? 0);
    loopPointA = Math.max(0, Math.floor(Number.isFinite(raw) ? raw : 0));
    if (loopPointB !== null && loopPointB <= loopPointA + 0.5) {
      loopPointB = null;
      loopEnabled = false;
    } else if (loopPointB !== null) {
      loopEnabled = true;
    }
    return buildAbLoopState();
  },

  setLoopPointB: function (timeSec) {
    ensureLiveVideoRef();
    if (!activeVideoId || !activeVideoEl || isShortsPath()) return buildAbLoopState();
    const raw = timeSec !== undefined ? Number(timeSec) : (readContentTimeSec() ?? 0);
    let b = Math.max(0, Math.floor(Number.isFinite(raw) ? raw : 0));
    if (loopPointA === null) {
      loopPointA = 0;
    }
    if (b < loopPointA) {
      const tmp = loopPointA;
      loopPointA = b;
      b = tmp;
    }
    if (b - loopPointA < 1) {
      b = loopPointA + 1;
    }
    loopPointB = b;
    loopEnabled = true;
    return buildAbLoopState();
  },

  clearLoop: function () {
    return clearAbLoopState();
  },

  getLoopState: function () {
    return buildAbLoopState();
  },

  getCurrentState: async function () {
    ensureLiveVideoRef();
    const settings = await PlaybackResumeStore.getSettings();
    const stored = activeVideoId ? await PlaybackResumeStore.getVideoRecord(activeVideoId) : null;
    let record = stored ? stored.mergedRecord : null;

    const rawCurrent = readContentTimeSec() ?? 0;
    const currentTimeSec =
      Number.isFinite(rawCurrent) && rawCurrent > 0 ? Math.floor(rawCurrent) : 0;
    const durationSec = Math.max(activeDurationSec, readContentDurationSec(activeVideoEl));

    if (
      activeVideoId &&
      activeVideoEl &&
      settings.enabled !== false &&
      !isAutoSeeking &&
      !isAdPlaying(activeVideoEl) &&
      !isContextInvalidated() &&
      currentTimeSec >= 5 &&
      (durationSec === 0 || durationSec >= (settings.minDurationSec ?? 60))
    ) {
      const savedLast = Number(record?.lastTimeSec) || 0;
      if (Math.abs(currentTimeSec - savedLast) >= 3) {
        lastLocalSaveAt = Date.now();
        const flushed = await PlaybackResumeStore.updateProgress(activeVideoId, {
          currentTimeSec: rawCurrent,
          durationSec,
          title: activeTitle,
          channelName: activeChannelName,
          isUserInteraction: false,
          forceSyncFlush: false,
          syncEnabled: settings.syncEnabled !== false,
        }).catch((err) => {
          handleContextInvalidation(err);
          return null;
        });
        if (flushed && typeof flushed === 'object' && 'lastTimeSec' in flushed) {
          record = flushed;
        }
      }
    }

    return {
      videoId: activeVideoId,
      title: activeTitle,
      channelName: activeChannelName,
      currentTimeSec,
      durationSec,
      playbackRate: activeVideoEl ? Number(activeVideoEl.playbackRate) || 1 : 1,
      record,
      settings,
      sleepTimer: buildSleepState(),
      abLoop: buildAbLoopState(),
    };
  },

  setSleepTimer: function (minutes) {
    const mins = Number(minutes);
    if (!Number.isFinite(mins) || mins <= 0) {
      return cancelSleepTimerInternal();
    }
    ensureLiveVideoRef();
    if (!activeVideoId || !activeVideoEl || isShortsPath()) {
      return cancelSleepTimerInternal();
    }

    cancelSleepTimerInternal({ silent: true });
    const myGen = sessionGen;
    const clampedMins = Math.min(360, Math.max(0.05, mins));
    const totalMs = Math.round(clampedMins * 60 * 1000);
    sleepTotalSec = Math.max(1, Math.round(totalMs / 1000));
    sleepEndAt = Date.now() + totalMs;

    Logger.info('PlaybackResume', '[SLEEP_TIMER] Armed', {
      videoId: activeVideoId,
      minutes: clampedMins,
    });

    sleepTickTimer = setInterval(() => {
      if (myGen !== sessionGen || !activeVideoEl) {
        cancelSleepTimerInternal();
        return;
      }
      if (Date.now() >= sleepEndAt) {
        beginSleepFadeOut(myGen);
      } else {
        notifySleepListeners();
      }
    }, 1000);

    return notifySleepListeners();
  },

  cancelSleepTimer: function () {
    return cancelSleepTimerInternal();
  },

  getSleepTimerState: function () {
    return buildSleepState();
  },

  onSleepTimerChange: function (listener) {
    if (typeof listener !== 'function') return () => {};
    sleepListeners.add(listener);
    return () => {
      sleepListeners.delete(listener);
    };
  },
};

function resolveWithSettings(stored, playerData, durationSec, settings) {
  return resolveResumeTarget({
    localRecord: stored.localRecord,
    syncRecord: stored.syncRecord,
    accountStartSec: playerData?.accountStartSec || 0,
    durationSec,
    rewindSec: settings.rewindSec,
    minDurationSec: settings.minDurationSec,
  });
}

if (typeof window !== 'undefined') {
  window.YouSub = window.YouSub || {};
  window.YouSub.PlaybackResume = PlaybackResume;
}
