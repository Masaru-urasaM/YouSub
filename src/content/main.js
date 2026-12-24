import {
  Constants,
  TRANSLATION_ACTIVATION_KEY,
  SKIP_MUSIC_VIDEOS_KEY,
  TRANSLATION_SOURCE_MODE_KEY,
  devLog,
  devWarn,
} from '../shared/constants.js';
import { evaluateSmartAutoEnable } from '../shared/video-context.js';
import { PageDetector } from './page-detector.js';
import { isAdPlaying } from './ad-state.js';
import { VideoBinder } from './video-binder.js';
import { SubtitleExtractor } from './subtitle-extractor.js';
import { SubtitleParser } from './subtitle-parser.js';
import { SubtitleCoalescer } from './subtitle-coalescer.js';
import { RoughTranslateBridge } from './rough-translate-bridge.js';
import { Overlay } from './overlay.js';
import { SyncEngine } from './sync-engine.js';
import {
  createGeminiFallbackScheduler,
  createGeminiPortFetcher,
  DEFAULT_GEMINI_WINDOW_SEC,
} from './gemini-fallback-scheduler.js';
import { TrustedTypes } from '../shared/trusted-types.js';
import { escapeHtml as esc } from '../shared/utils.js';
import { PipelineTelemetry, PIPELINE_KEY_PREFIX } from '../shared/pipeline-telemetry.js';
import { Logger } from '../shared/logger.js';
import { SLEEP_TIMER_PRESETS } from '../shared/playback-resume-store.js';
import { PlaybackResume } from './playback-resume.js';
import { MobileDrawer } from './mobile-drawer.js';
import { ShortsController } from './shorts-controller.js';

// Init Security Policy
TrustedTypes.init();
// Expose for other modules that might not have direct import access
if (typeof window !== 'undefined') {
  window.YouSub = window.YouSub || {};
  window.YouSub.TrustedTypes = TrustedTypes;
}

devLog('[YouSub] Main: Module loaded and executing...');

let activeGeminiFallback = null;
let geminiSessionGen = 0;
let pipelineSessionGen = 0;
let activeStreamPort = null;
let isPipelineActive = false;
let pipelineStorageListener = null;
let pipelineRunCounter = 0;
let metaProbeSeq = 0;
const manuallyStoppedVideos = new Set();
let activeVideoMeta = { videoId: null, videoTitle: '', channelName: '' };
let persistedSourceMode = 'auto';
let activeVideoSourceOverride = { videoId: null, mode: null };
let lastKnownTargetLang = 'vi';

function normalizePersistedSourceMode(mode) {
  return mode === 'transcript_only' ? 'transcript_only' : 'auto';
}

function resolveEffectiveSourceMode(videoId, storedMode = persistedSourceMode) {
  if (
    videoId &&
    activeVideoSourceOverride.videoId === videoId &&
    activeVideoSourceOverride.mode === 'ai_video'
  ) {
    return 'ai_video';
  }
  return normalizePersistedSourceMode(storedMode);
}

function resetVideoSourceOverride() {
  activeVideoSourceOverride = { videoId: null, mode: null };
}

function initSourceModeSync() {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return;
  try {
    chrome.storage.local.get([TRANSLATION_SOURCE_MODE_KEY, 'targetLang'], (res) => {
      if (chrome.runtime?.lastError) return;
      persistedSourceMode = normalizePersistedSourceMode(res?.[TRANSLATION_SOURCE_MODE_KEY]);
      if (res?.targetLang) lastKnownTargetLang = res.targetLang;
    });
    if (chrome.storage.onChanged?.addListener) {
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local' || !changes) return;
        if (TRANSLATION_SOURCE_MODE_KEY in changes) {
          persistedSourceMode = normalizePersistedSourceMode(
            changes[TRANSLATION_SOURCE_MODE_KEY].newValue
          );
          syncMobileDrawerState();
        }
        if ('targetLang' in changes && changes.targetLang.newValue) {
          lastKnownTargetLang = changes.targetLang.newValue;
        }
      });
    }
  } catch {
    /* ignore */
  }
}

function readDomVideoMetadata() {
  if (typeof document === 'undefined') return { title: '', channelName: '' };
  const rawTitle = String(document.title || '')
    .replace(/\s*-\s*YouTube$/, '')
    .trim();
  const chanEl =
    document.querySelector('#owner #channel-name a, #upload-info #channel-name a') ||
    document.querySelector(
      'ytm-slim-owner-renderer .slim-owner-channel-name, ytm-slim-owner-renderer a'
    );
  const channelName = String(chanEl?.textContent || '').trim();
  return { title: rawTitle, channelName };
}

function probePageVideoMetadata(videoId, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const domFallback = readDomVideoMetadata();
    const fallback = {
      title: domFallback.title,
      channelName: domFallback.channelName,
      category: '',
      captionLanguages: [],
      defaultCaptionLang: '',
    };
    if (!videoId || typeof window === 'undefined') {
      resolve(fallback);
      return;
    }

    const requestId = `yousub_meta_${++metaProbeSeq}`;
    let settled = false;
    let timer = null;

    const cleanup = () => {
      window.removeEventListener('message', onMsg);
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    };

    const finish = (data) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(data || fallback);
    };

    function onMsg(event) {
      if (event.source !== window || !event.data) return;
      if (event.data.type !== 'YOUSUB_RESUME_PLAYER_DATA' || event.data.requestId !== requestId) {
        return;
      }
      finish({
        title: String(event.data.title || domFallback.title || '').replace(/\s*-\s*YouTube$/, ''),
        channelName: String(event.data.channelName || domFallback.channelName || ''),
        category: String(event.data.category || ''),
        captionLanguages: Array.isArray(event.data.captionLanguages)
          ? event.data.captionLanguages
          : [],
        defaultCaptionLang: String(event.data.defaultCaptionLang || ''),
      });
    }

    window.addEventListener('message', onMsg);
    timer = setTimeout(() => finish(fallback), timeoutMs);
    try {
      window.postMessage({ type: 'YOUSUB_RESUME_PROBE_PLAYER', videoId, requestId }, '*');
    } catch {
      finish(fallback);
    }
  });
}

async function trySmartAutoEnable(videoId, settingsRes) {
  const activationMode = settingsRes?.[TRANSLATION_ACTIVATION_KEY] || 'manual';
  if (activationMode !== 'smart_auto' && activationMode !== 'always_auto') return false;

  const keys = Array.isArray(settingsRes?.yousub_api_keys) ? settingsRes.yousub_api_keys : [];
  const hasApiKeys = keys.some((k) => k && k.apiKey && k.apiKey.trim() !== '' && !k.disabled);
  const targetLang = settingsRes?.targetLang || 'vi';
  const skipMusicVideos = settingsRes?.[SKIP_MUSIC_VIDEOS_KEY] !== false;

  const meta = await probePageVideoMetadata(videoId);
  if (PageDetector.getCurrentVideoId() !== videoId) return false;
  if (getTranslationRuntimeState().isTranslationActive) return false;

  activeVideoMeta = {
    videoId,
    videoTitle: meta.title || '',
    channelName: meta.channelName || '',
  };

  const decision = evaluateSmartAutoEnable({
    activationMode,
    skipMusicVideos,
    targetLang,
    defaultCaptionLang: meta.defaultCaptionLang,
    captionLanguages: meta.captionLanguages,
    category: meta.category,
    title: meta.title,
    videoId,
    manuallyStoppedVideos,
    hasApiKeys,
  });

  if (decision.shouldStart) {
    devLog('[YouSub] Main: Smart Auto-Enable triggered pipeline:', decision);
    startSubtitlePipeline(videoId, targetLang);
    return true;
  }
  devLog('[YouSub] Main: Smart Auto-Enable skipped:', decision.reason);
  return false;
}

function getTranslationRuntimeState() {
  const currentId = PageDetector.getCurrentVideoId();
  return {
    isTranslationActive: isPipelineActive || SyncEngine.isActive() || Boolean(activeGeminiFallback),
    isDualMode: SyncEngine.isDualModeActive(),
    sourceMode: resolveEffectiveSourceMode(currentId, persistedSourceMode),
  };
}

function syncMobileDrawerState() {
  const state = getTranslationRuntimeState();
  if (typeof MobileDrawer?.setTranslationActive === 'function') {
    MobileDrawer.setTranslationActive(state.isTranslationActive);
  }
  if (typeof MobileDrawer?.setDualMode === 'function') {
    MobileDrawer.setDualMode(state.isDualMode);
  }
  if (typeof MobileDrawer?.setSourceMode === 'function') {
    MobileDrawer.setSourceMode(state.sourceMode);
  }
}

function stopTranslationSession() {
  pipelineSessionGen++;
  isPipelineActive = false;
  stopActiveStreamPort();
  stopPipelineTelemetryListener();
  stopActiveGeminiFallback();
  SyncEngine.stop();
  Overlay.destroy();
  syncMobileDrawerState();
}

function stopActiveStreamPort() {
  if (!activeStreamPort) return;
  const p = activeStreamPort;
  activeStreamPort = null;
  try {
    p.disconnect();
  } catch {
    /* already disconnected */
  }
}

function createPipelineRunId(videoId) {
  pipelineRunCounter++;
  return `${videoId || 'novideo'}:${Date.now().toString(36)}:${pipelineRunCounter}`;
}

function stopPipelineTelemetryListener() {
  if (pipelineStorageListener && chrome.storage && chrome.storage.onChanged) {
    try {
      chrome.storage.onChanged.removeListener(pipelineStorageListener);
    } catch {
      /* ignore */
    }
  }
  pipelineStorageListener = null;
  if (typeof Overlay.clearTranslationProgress === 'function') {
    Overlay.clearTranslationProgress();
  }
}

/**
 * The progress line on the player says that the translation is ready (Decision 43). A toast
 * over the subtitles is only needed when the user turned that line off.
 */
function announceTranslationReady(fromCache) {
  if (Overlay.isTranslationProgressEnabled?.() !== false) return;
  if (fromCache) Overlay.showStatus('Loaded from cache', 'info', 2000);
  else Overlay.showStatus('Translation complete!', 'success', 2000);
}

function subscribePipelineTelemetry(videoId) {
  stopPipelineTelemetryListener();
  if (!videoId || !chrome.storage || !chrome.storage.onChanged) return;
  const targetKey = `${PIPELINE_KEY_PREFIX}${videoId}`;

  pipelineStorageListener = (changes, area) => {
    if ((area === 'local' || area === 'session') && changes[targetKey]?.newValue) {
      if (typeof Overlay.updateTranslationProgress === 'function') {
        Overlay.updateTranslationProgress(changes[targetKey].newValue);
      }
    }
  };
  try {
    chrome.storage.onChanged.addListener(pipelineStorageListener);
  } catch {
    pipelineStorageListener = null;
  }
}

function stopActiveGeminiFallback() {
  geminiSessionGen++;
  if (!activeGeminiFallback) return;
  try {
    activeGeminiFallback.scheduler.stop();
  } catch {
    /* already stopped */
  }
  try {
    activeGeminiFallback.fetcher.dispose();
  } catch {
    /* already disposed */
  }
  if (typeof activeGeminiFallback.offVideoChange === 'function') {
    activeGeminiFallback.offVideoChange();
  }
  activeGeminiFallback = null;
}

function sendRuntimeMessage(payload, timeoutMs = 5000) {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(null);
      }
    }, timeoutMs);

    const finish = (val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(val);
    };

    try {
      if (!chrome.runtime || !chrome.runtime.id) {
        finish(null);
        return;
      }
      chrome.runtime.sendMessage(payload, (response) => {
        if (chrome.runtime.lastError) {
          finish(null);
          return;
        }
        finish(response || null);
      });
    } catch {
      finish(null);
    }
  });
}

// ---------------------------------------------------------------------------
// Translation helper
// ---------------------------------------------------------------------------

/**
 * Streaming Translation Helper (Phase 50.2)
 */
function requestTranslationStreaming(
  parsedEntries,
  videoId,
  sourceLang,
  providedTargetLang,
  onUpdate,
  streamOptions = {}
) {
  return new Promise(function (resolve) {
    let hasResolved = false;
    let keepaliveInterval = null;
    let port = null;
    let attachedVideo = null;
    let lastSentSeekMs = -1;
    let offVideoChange = null;

    const STREAM_IDLE_TIMEOUT_MS = 150000;
    let watchdog = null;

    const handleVideoSeek = () => {
      if (hasResolved || !port || !attachedVideo) return;
      if (isAdPlaying(attachedVideo)) return; // D10: the ad's playhead, not the video's
      const ms = Math.max(0, Math.round((attachedVideo.currentTime || 0) * 1000));
      if (lastSentSeekMs >= 0 && Math.abs(ms - lastSentSeekMs) < 1000) return;
      lastSentSeekMs = ms;
      try {
        port.postMessage({ type: 'SEEK_PRIORITY', playheadMs: ms });
      } catch {
        /* port already disconnected */
      }
    };

    const detachSeekListeners = () => {
      if (!attachedVideo || typeof attachedVideo.removeEventListener !== 'function') return;
      attachedVideo.removeEventListener('seeking', handleVideoSeek);
      attachedVideo.removeEventListener('seeked', handleVideoSeek);
      attachedVideo = null;
    };

    const attachSeekListeners = (videoEl) => {
      if (!videoEl || typeof videoEl.addEventListener !== 'function' || attachedVideo === videoEl) {
        return;
      }
      detachSeekListeners();
      attachedVideo = videoEl;
      attachedVideo.addEventListener('seeking', handleVideoSeek);
      attachedVideo.addEventListener('seeked', handleVideoSeek);
    };

    function finish(result) {
      if (hasResolved) return;
      hasResolved = true;
      if (activeStreamPort === port) {
        activeStreamPort = null;
      }
      detachSeekListeners();
      if (offVideoChange) {
        offVideoChange();
        offVideoChange = null;
      }
      if (watchdog) {
        clearTimeout(watchdog);
        watchdog = null;
      }
      if (keepaliveInterval) {
        clearInterval(keepaliveInterval);
        keepaliveInterval = null;
      }
      resolve(result);
    }

    function armWatchdog() {
      if (watchdog) clearTimeout(watchdog);
      watchdog = setTimeout(() => {
        if (hasResolved) return;
        console.error(
          '[YouSub] Main: Streaming translation stalled — no progress for ' +
            STREAM_IDLE_TIMEOUT_MS / 1000 +
            's'
        );
        try {
          if (port) port.disconnect();
        } catch {
          /* already gone */
        }
        finish({ success: false, failureReason: 'TIMEOUT_BACKGROUND' });
      }, STREAM_IDLE_TIMEOUT_MS);
    }

    try {
      if (!chrome.runtime || !chrome.runtime.id) {
        finish({ success: false, failureReason: 'CONTEXT_INVALIDATED' });
        return;
      }

      stopActiveStreamPort();
      port = chrome.runtime.connect({ name: 'yousub-stream' });
      activeStreamPort = port;
      armWatchdog();

      if (streamOptions.videoElement) {
        attachSeekListeners(streamOptions.videoElement);
      }
      if (typeof streamOptions.registerVideoBinder === 'function') {
        streamOptions.registerVideoBinder(attachSeekListeners);
      }
      // Hotfix v0.3.2 (H4): follow the player when it replaces the bound <video>.
      if (typeof SyncEngine.onVideoChange === 'function') {
        offVideoChange = SyncEngine.onVideoChange((nextVideo) => attachSeekListeners(nextVideo));
      }

      // Phase 52.1: Keepalive — ping every 25s to keep the SW/event page alive.
      keepaliveInterval = setInterval(() => {
        try {
          port.postMessage({ type: 'PING' });
        } catch {
          clearInterval(keepaliveInterval);
        }
      }, 25000);

      const targetLang =
        providedTargetLang ||
        (typeof Constants !== 'undefined' ? Constants.DEFAULT_TARGET_LANG : 'vi');
      const segments = parsedEntries.map((e) => ({
        text: e.text,
        startMs: e.startMs,
      }));
      const initialPlayheadMs =
        streamOptions.videoElement &&
        typeof streamOptions.videoElement.currentTime === 'number' &&
        !isAdPlaying(streamOptions.videoElement)
          ? Math.max(0, Math.round(streamOptions.videoElement.currentTime * 1000))
          : 0;
      lastSentSeekMs = initialPlayheadMs;

      const domMeta = readDomVideoMetadata();
      const videoTitle =
        activeVideoMeta.videoId === videoId && activeVideoMeta.videoTitle
          ? activeVideoMeta.videoTitle
          : domMeta.title;
      const channelName =
        activeVideoMeta.videoId === videoId && activeVideoMeta.channelName
          ? activeVideoMeta.channelName
          : domMeta.channelName;

      port.postMessage({
        type: 'YOUSUB_TRANSLATE_STREAM',
        videoId: videoId,
        segments: segments,
        sourceLang: sourceLang || 'auto',
        targetLang: targetLang,
        playheadMs: initialPlayheadMs,
        videoTitle,
        channelName,
        coalesceStats: streamOptions.coalesceStats || null,
        extractionSource: streamOptions.extractionSource || 'dom-transcript',
        mode: streamOptions.mode || 'transcript',
      });

      port.onMessage.addListener((response) => {
        if (hasResolved) return;

        if (response.type === 'CHUNK') {
          armWatchdog(); // Phase 64 (a): streaming progress resets the idle timer
          const startIndex = response.startIndex;
          const translatedBatch = response.translated.map((text, i) => {
            const entry = parsedEntries[startIndex + i];
            return {
              startMs: entry.startMs,
              endMs: entry.endMs,
              original: entry.text,
              text: text || entry.text,
              // A name or a number can stay the same: it still has its translation (D23).
              isTranslated: Boolean(text),
              ...(response.partial ? { isPreview: true } : {}),
            };
          });
          if (onUpdate) onUpdate(translatedBatch, startIndex);
          return;
        }

        if (response.type === 'PROGRESS') {
          armWatchdog(); // Phase 64 (a): a completed batch attempt (success or fail) is progress
          return;
        }

        if (response.type === 'PONG') {
          // Keepalive ack — intentionally does NOT reset the watchdog (see above).
          return;
        }

        if (response.type === 'COMPLETE') {
          const fullTranslated = parsedEntries.map((entry, i) => ({
            startMs: entry.startMs,
            endMs: entry.endMs,
            original: entry.text,
            text: response.translated[i] || entry.text,
          }));
          finish({ success: true, translated: fullTranslated, fromCache: !!response.fromCache });
          try {
            port.disconnect();
          } catch {
            /* already gone */
          }
          return;
        }

        if (response.type === 'ERROR') {
          finish({
            success: false,
            failureReason: response.failureReason,
            error: response.error,
            failures: response.failures,
          });
          try {
            port.disconnect();
          } catch {
            /* already gone */
          }
          return;
        }
      });

      port.onDisconnect.addListener(() => {
        finish({ success: false, failureReason: 'PORT_DISCONNECTED' });
      });
    } catch (e) {
      finish({ success: false, failureReason: 'INTERNAL_ERROR', error: e.toString() });
    }
  });
}

// ---------------------------------------------------------------------------
// Main flow
// ---------------------------------------------------------------------------

async function processEntries(entries, videoId, targetLang, sourceLang = 'auto', options = {}) {
  try {
    devLog('[YouSub] Main: processEntries started. Count:', entries.length);
    if (!entries || entries.length === 0) return;
    isPipelineActive = true;

    const { entries: coalescedEntries, stats: coalesceStats } = options.skipCoalesce
      ? {
          entries,
          stats: { rawCount: entries.length, coalescedCount: entries.length, mergedCues: 0 },
        }
      : SubtitleCoalescer.coalesce(entries, { bridgedDom: !!options.bridgedDom });
    const effectiveEntries = coalescedEntries.length > 0 ? coalescedEntries : entries;

    if (typeof Overlay.clearStatus === 'function') {
      Overlay.clearStatus('no-subtitles');
      Overlay.clearStatus('gemini-fallback');
    }

    SyncEngine.stop();
    Overlay.destroy();
    Overlay.setLoading(true);
    Overlay.show();

    if (videoId) {
      subscribePipelineTelemetry(videoId);
      // Await so this content-script write is persisted BEFORE the streaming port opens;
      // otherwise a fast service-worker COMPLETE (e.g. cache hit) can land first and get
      // overwritten by this COALESCE snapshot, leaving the progress status stuck forever.
      try {
        await PipelineTelemetry.reset(videoId, {
          runId: options.runId || createPipelineRunId(videoId),
          mode: options.mode || 'transcript',
          stage: 'COALESCE',
          extraction: {
            source: options.extractionSource || 'dom-transcript',
            sourceLang: sourceLang || 'auto',
            targetLang: targetLang || 'vi',
            steps: [
              {
                id: 'extract',
                label: options.extractionSource || 'dom-transcript',
                status: 'done',
                detail: `${coalesceStats.rawCount} raw`,
              },
              {
                id: 'coalesce',
                label: 'Coalesce',
                status: 'done',
                detail: `${coalesceStats.rawCount}→${coalesceStats.coalescedCount}`,
              },
            ],
          },
          coalescer: coalesceStats,
          sink: { totalCues: effectiveEntries.length },
        });
      } catch {
        /* telemetry is best-effort; never block translation */
      }
    }

    const subtitles = effectiveEntries.map(function (e) {
      return {
        startMs: e.startMs,
        endMs: e.endMs,
        original: e.text,
        text: e.text,
      };
    });

    let boundVideo = null;
    let deferredVideoAttach = null;
    devLog('[YouSub] Main: Starting SyncEngine with original text...');
    VideoBinder.bind(function (video) {
      devLog('[YouSub] Main: Video element available to SyncEngine');
      boundVideo = video;
      if (deferredVideoAttach) deferredVideoAttach(video);
      SyncEngine.start(subtitles, video);
    });

    devLog('[YouSub] Main: Requesting translation from worker...');

    const runGen = options.pipelineGen !== undefined ? options.pipelineGen : pipelineSessionGen;
    let response;
    response = await requestTranslationStreaming(
      effectiveEntries,
      videoId,
      sourceLang,
      targetLang,
      (partialBatch, startIndex) => {
        if (runGen !== pipelineSessionGen) return;
        SyncEngine.updatePartial(partialBatch, startIndex);
      },
      {
        videoElement: boundVideo,
        registerVideoBinder: (attachFn) => {
          deferredVideoAttach = attachFn;
        },
        coalesceStats,
        extractionSource: options.extractionSource || 'dom-transcript',
        mode: options.mode || 'transcript',
      }
    );

    if (runGen !== pipelineSessionGen) return;

    if (response.success === false) {
      isPipelineActive = false;
      devWarn('[YouSub] Main: Halting pipeline due to error');

      // Phase 64 (b): Preserve already-rendered partial translations on failure.
      // If any line was translated and streamed in via updatePartial, keep those
      // subtitles on screen instead of destroying the overlay; show a soft notice.
      const partialCount = SyncEngine.getTranslatedCount();
      if (partialCount > 0) {
        devWarn('[YouSub] Main: Preserving', partialCount, 'partial translations despite error');
        Overlay.setLoading(false);
        // D22: a lost background writes no final stage, so nothing else would hide this.
        if (['PORT_DISCONNECTED', 'TIMEOUT_BACKGROUND'].includes(response.failureReason)) {
          Overlay.clearTranslationProgress();
        }
        syncMobileDrawerState();
        const reason = response.failureReason || 'Error';
        const notice = `<strong>Translation incomplete:</strong> ${partialCount}/${effectiveEntries.length} lines translated. (${reason})`;
        Overlay.showStatus(TrustedTypes.toSafeHTML(notice), 'warning', 8000, {
          dismissible: true,
          onDismiss: dismissPipelineError,
        });
        return;
      }

      // Nothing translated yet — tear down and show the full error.
      SyncEngine.stop();
      Overlay.destroy();

      // Phase 66 (B1) / DEFERRED D1: esc is the imported escapeHtml(); it escapes any
      // value derived from API error text before it reaches innerHTML (the Overlay uses
      // a TrustedTypes passthrough policy). failureReason is an internal constant, but
      // escape it too for consistency.
      let msg = `<strong>Translation failed:</strong> ${esc(response.failureReason) || 'Error'}`;
      if (response.failures && response.failures.length > 0) {
        const unique = [];
        const seen = new Set();
        for (const f of response.failures) {
          const key = `${f.provider}_${f.model}_${f.status}`;
          if (!seen.has(key)) {
            seen.add(key);
            unique.push(f);
          }
        }
        const lines = unique.slice(0, 5).map((f) => {
          let detail = '';
          if (f.message) {
            const retryMatch = f.message.match(/try again in\s+([^\s.]+(?:\.\d+s?)?)/i);
            const limitMatch = f.message.match(/Limit\s+(\d+),\s*Used\s+(\d+)/);
            if (limitMatch) detail = `${esc(limitMatch[2])}/${esc(limitMatch[1])} used`;
            if (retryMatch) detail += (detail ? ', ' : '') + `retry ${esc(retryMatch[1])}`;
            if (!detail) detail = esc(f.message.substring(0, 80));
          }
          const status = f.status ? ` [${f.status}]` : '';
          return `${esc(f.provider)}/${esc(f.model)}${status}${detail ? ': ' + detail : ''}`;
        });
        msg += '<br><small>' + lines.join('<br>') + '</small>';
        if (unique.length > 5) msg += `<br><small>+ ${unique.length - 5} more</small>`;
        // Phase 64 (d): actionable hint when failures are rate-limit related.
        if (response.failures.some((f) => f.status === 429)) {
          msg += `<br><small>⚠ Rate limited — add more API keys or wait a minute.</small>`;
        }
      } else if (response.error) {
        msg += `<br><small>${response.error}</small>`;
      }

      // Sticky until the user acts: Retry restarts the run, ✕ clears the toast and the progress status.
      Overlay.showStatus(TrustedTypes.toSafeHTML(msg), 'error', 0, {
        id: 'translation-failed',
        dismissible: true,
        onDismiss: dismissPipelineError,
        actions: [createPipelineRetryAction(videoId, targetLang)],
      });
      Overlay.setLoading(false);
      syncMobileDrawerState();
      return;
    }

    if (response.translated && response.translated.length > 0) {
      devLog('[YouSub] Main: Final translated results merging...');
      announceTranslationReady(response.fromCache);

      SyncEngine.updateSubtitles(response.translated);

      if (options.saveGeneratedCache && videoId) {
        sendRuntimeMessage({
          type: 'YOUSUB_SAVE_GENERATED_CACHE',
          videoId,
          targetLang,
          payload: {
            entries: response.translated,
            completedBatches: ['all'],
          },
        });
      }
    }
    Overlay.setLoading(false);
    isPipelineActive = false;
    syncMobileDrawerState();
  } catch (err) {
    // A superseded run must not touch the state or UI of the run that replaced it.
    if (options.pipelineGen !== undefined && options.pipelineGen !== pipelineSessionGen) return;
    isPipelineActive = false;
    if (typeof Overlay.clearTranslationProgress === 'function') {
      Overlay.clearTranslationProgress();
    }
    console.error('[YouSub] Main: processEntries CRITICAL ERROR:', err);
    Overlay.setLoading(false);
    showPipelineCrashToast(videoId, targetLang, err);
    syncMobileDrawerState();
  }
}

async function handleImportedSubtitleFile(text, fileName, videoId, targetLang, removeToast) {
  const entries = SubtitleParser.parseSubtitleFile(text, fileName);
  if (!entries || entries.length === 0) {
    Overlay.showStatus('No valid subtitle entries found in file', 'warning', 4000);
    return;
  }

  stopActiveGeminiFallback();
  if (typeof removeToast === 'function') removeToast();
  if (typeof Overlay.clearStatus === 'function') {
    Overlay.clearStatus('gemini-fallback');
    Overlay.clearStatus('no-subtitles');
  }
  Overlay.showStatus(`Loaded ${entries.length} lines from ${esc(fileName)}`, 'info', 2500);
  await processEntries(entries, videoId, targetLang, 'auto', {
    saveGeneratedCache: true,
    bridgedDom: false,
    extractionSource: 'srt-import',
    mode: 'srt-import',
  });
}

const MAX_LOGGED_EXTRACTOR_CALLS = 8;

/**
 * Compact, log-safe summary of the MAIN-world extraction trace (no transcript text).
 * @param {Object|null} diagnostics
 * @returns {Object|null}
 */
export function summarizeExtractorDiagnostics(diagnostics) {
  if (!diagnostics || typeof diagnostics !== 'object') return null;
  const calls = Array.isArray(diagnostics.calls) ? diagnostics.calls : [];
  return {
    host: String(diagnostics.host || ''),
    pageClient: String(diagnostics.pageClient || ''),
    transcriptClient: String(diagnostics.transcriptClient || ''),
    strategy: diagnostics.strategy || null,
    domFallback: diagnostics.domFallback || null,
    calls: calls.slice(0, MAX_LOGGED_EXTRACTOR_CALLS).map((c) => ({
      endpoint: String(c?.endpoint || ''),
      status: Number(c?.status) || 0,
      client: String(c?.client || ''),
      ms: Number(c?.ms) || 0,
    })),
  };
}

/**
 * Write one structured JSONL entry per extraction attempt (exported from Options → About)
 * so a failed run can be diagnosed from the log alone. A failed run with a failed Innertube
 * call (HTTP error, timeout or network error) is logged at ERROR so it also lands in the
 * persistent yousub_error_logs buffer and survives a browser restart.
 */
function logExtractionResult(videoId, result) {
  const entries = Array.isArray(result.parsedEntries) ? result.parsedEntries.length : 0;
  const extractor = summarizeExtractorDiagnostics(result.diagnostics);
  const data = {
    videoId: videoId || null,
    entries,
    tracks: Array.isArray(result.tracks) ? result.tracks.length : 0,
    sourceLang: result.sourceLang || 'auto',
    sourceMode: result.sourceMode || 'auto',
    error: result.error || null,
    extractor,
  };
  const failedCall = extractor
    ? extractor.calls.find((c) => !(c.status >= 200 && c.status < 300))
    : null;
  try {
    if (entries > 0) {
      Logger.info('Extractor', 'Transcript extracted', data);
    } else if (failedCall) {
      Logger.error(
        'Extractor',
        `Transcript extraction failed: ${failedCall.endpoint} HTTP ${failedCall.status}`,
        data
      );
    } else {
      Logger.warn('Extractor', 'Transcript extraction returned no entries', data);
    }
  } catch {
    /* logging must never break the pipeline */
  }
}

// Status ids of the sticky error toasts owned by the subtitle pipeline.
const PIPELINE_ERROR_TOAST_IDS = ['no-subtitles', 'translation-failed', 'pipeline-error'];

/** Remove error toasts and the progress status left over from an earlier run. */
function clearPipelineErrorUi() {
  if (typeof Overlay.clearStatus === 'function') {
    for (const id of PIPELINE_ERROR_TOAST_IDS) Overlay.clearStatus(id);
  }
  if (typeof Overlay.clearTranslationProgress === 'function') Overlay.clearTranslationProgress();
}

/** ✕ on an error toast also removes the (non-interactive) progress status of the same error. */
function dismissPipelineError() {
  if (typeof Overlay.clearTranslationProgress === 'function') Overlay.clearTranslationProgress();
}

/**
 * "Retry" button for a pipeline error toast. It restarts the pipeline for the same video
 * (same path as the drawer's Translate button) only while the user is still on that video
 * and no other run is active; otherwise it just closes the toast.
 * @param {string} videoId
 * @param {string} targetLang
 */
export function createPipelineRetryAction(videoId, targetLang) {
  return {
    label: 'Retry',
    onClick: (closeToast) => {
      if (typeof closeToast === 'function') closeToast();
      dismissPipelineError();
      const currentId = PageDetector.getCurrentVideoId();
      if (!videoId || currentId !== videoId || isPipelineActive) {
        devLog('[YouSub] Main: Retry ignored (video changed or a run is active).', {
          videoId,
          currentId,
          isPipelineActive,
        });
        return;
      }
      manuallyStoppedVideos.delete(videoId);
      startSubtitlePipeline(videoId, targetLang);
    },
  };
}

/**
 * Error toast for an unexpected exception inside a pipeline run, so the user is never left
 * with a stopped spinner and no way to retry.
 * @param {string} videoId
 * @param {string} targetLang
 * @param {unknown} err
 */
function showPipelineCrashToast(videoId, targetLang, err) {
  const message = (err && err.message) || String(err || 'Unknown error');
  Logger.error('Pipeline', 'Subtitle pipeline crashed', { videoId, error: message });
  if (videoId) {
    PipelineTelemetry.update(videoId, {
      stage: 'ERROR',
      error: { failureReason: 'INTERNAL_ERROR', message },
    });
  }
  Overlay.showStatus(
    TrustedTypes.toSafeHTML(
      `<strong>Subtitles could not be loaded.</strong><br><small>${esc(message)}</small>`
    ),
    'error',
    0,
    {
      id: 'pipeline-error',
      dismissible: true,
      onDismiss: dismissPipelineError,
      actions: [createPipelineRetryAction(videoId, targetLang)],
    }
  );
}

function showNoSubtitlesPrompt({
  videoId,
  targetLang,
  detailMessage = '',
  showSettingsLink = false,
  retryAction = null,
  failureReason = 'NO_SUBTITLES',
  extractor = null,
}) {
  isPipelineActive = false;
  syncMobileDrawerState();
  if (videoId) {
    PipelineTelemetry.update(videoId, {
      stage: 'ERROR',
      error: {
        failureReason,
        message: detailMessage || 'Could not find subtitles',
        ...(extractor ? { extractor } : {}),
      },
    });
  }

  let msg = 'Could not find subtitles';
  if (detailMessage) {
    msg += `<br><small>${esc(detailMessage)}</small>`;
  }
  if (showSettingsLink) {
    msg +=
      '<br><small><a data-action="open-settings">Configure a Gemini key in Settings</a> for automatic AI fallback</small>';
  }

  // A live stream cannot succeed on retry; every other failure (network, quota, missing
  // key fixed in Settings, YouTube hiccup) can.
  const retry =
    retryAction ||
    (failureReason !== 'LIVE_STREAM_DETECTED'
      ? createPipelineRetryAction(videoId, targetLang)
      : null);
  const actions = retry ? [retry] : undefined;
  Overlay.showStatus(TrustedTypes.toSafeHTML(msg), 'warning', 0, {
    id: 'no-subtitles',
    dismissible: true,
    onDismiss: dismissPipelineError,
    importLabel: 'Import .srt / .vtt',
    onImportSubtitleFile: (text, fileName, removeToast) => {
      handleImportedSubtitleFile(text, fileName, videoId, targetLang, removeToast);
    },
    ...(actions ? { actions } : {}),
  });
}

function startGeminiVideoFallback(videoId, targetLang, cachedPartial = null, runId = null) {
  stopActiveGeminiFallback();
  isPipelineActive = true;
  subscribePipelineTelemetry(videoId);
  if (videoId) {
    PipelineTelemetry.reset(videoId, {
      runId: runId || createPipelineRunId(videoId),
      mode: 'gemini-video',
      stage: 'EXTRACT',
      extraction: {
        source: 'gemini-url',
        sourceLang: 'auto',
        targetLang: targetLang || 'vi',
        steps: [
          { id: 'dom', label: 'DOM Transcript', status: 'skipped', detail: 'none' },
          { id: 'gemini', label: 'Gemini Video URL', status: 'active', detail: '240s windows' },
        ],
      },
    });
  }
  const myGen = geminiSessionGen;

  VideoBinder.bind((videoElement) => {
    if (myGen !== geminiSessionGen || !videoElement) return;

    const seedEntries = Array.isArray(cachedPartial?.entries) ? cachedPartial.entries : [];
    SyncEngine.start(seedEntries, videoElement, { allowEmpty: true });

    const fetcher = createGeminiPortFetcher();
    const scheduler = createGeminiFallbackScheduler({
      videoId,
      videoElement,
      targetLang,
      windowSec: cachedPartial?.windowSec || DEFAULT_GEMINI_WINDOW_SEC,
      initialCompletedBatches: Array.isArray(cachedPartial?.completedBatches)
        ? cachedPartial.completedBatches
        : [],
      fetchBatch: fetcher.fetchBatch,
      onEntries: (entries) => {
        SyncEngine.mergeBatchEntries(entries);
      },
      onBatchStart: ({ batchIndex, isPrefetch, totalBatches }) => {
        if (isPrefetch) return;
        Overlay.setLoading(true);
        const totalLabel = totalBatches ? `/${totalBatches}` : '';
        const statusMsg = `No captions — transcribing segment ${batchIndex + 1}${totalLabel} via Gemini AI...`;
        Overlay.showStatus(TrustedTypes.toSafeHTML(statusMsg), 'info', 0, {
          id: 'gemini-fallback',
          dismissible: true,
          importLabel: 'Import .srt / .vtt',
          onImportSubtitleFile: (text, fileName, removeToast) => {
            handleImportedSubtitleFile(text, fileName, videoId, targetLang, removeToast);
          },
        });
      },
      onBatchComplete: ({ isPrefetch, entryCount }) => {
        if (isPrefetch) return;
        Overlay.setLoading(false);
        if (typeof Overlay.clearStatus === 'function') {
          Overlay.clearStatus('gemini-fallback');
        }
        if (entryCount === 0 && SyncEngine.getTranslatedCount() === 0) {
          Overlay.showStatus('No spoken dialogue detected in this segment', 'info', 3000);
        }
      },
      // D21: the new position may need no request, so nothing else would clear these.
      onBatchCancel: () => {
        Overlay.setLoading(false);
        if (typeof Overlay.clearStatus === 'function') {
          Overlay.clearStatus('gemini-fallback');
        }
      },
      onFatalError: ({ failureReason, error }) => {
        Overlay.setLoading(false);
        if (typeof Overlay.clearStatus === 'function') {
          Overlay.clearStatus('gemini-fallback');
        }
        stopActiveGeminiFallback();
        if (SyncEngine.getTranslatedCount() === 0) {
          SyncEngine.stop();
        }

        let detailMessage = error || failureReason;
        let showSettingsLink = false;
        if (failureReason === 'VIDEO_UNAVAILABLE_OR_PRIVATE') {
          detailMessage = 'Gemini cannot access private, unlisted, or restricted videos.';
        } else if (failureReason === 'NO_GEMINI_KEY' || failureReason === 'INVALID_API_KEY') {
          detailMessage = 'Invalid or missing Google Gemini API key.';
          showSettingsLink = true;
        }
        showNoSubtitlesPrompt({
          videoId,
          targetLang,
          detailMessage,
          showSettingsLink,
          failureReason: failureReason || 'GEMINI_ERROR',
        });
      },
      onBatchError: ({ failureReason, batchIndex, isPrefetch }) => {
        if (isPrefetch) return;
        Overlay.setLoading(false);
        if (typeof Overlay.clearStatus === 'function') {
          Overlay.clearStatus('gemini-fallback');
        }
        const segment = batchIndex + 1;
        let detailMessage = `Gemini request failed on segment ${segment}.`;
        if (failureReason === 'GEMINI_RATE_LIMITED') {
          detailMessage = `Gemini rate limit reached (429) on segment ${segment}.`;
        } else if (failureReason === 'GEMINI_BAD_RESPONSE') {
          detailMessage = `Gemini returned unusable subtitles for segment ${segment}.`;
        }
        showNoSubtitlesPrompt({
          videoId,
          targetLang,
          detailMessage,
          failureReason: failureReason || 'GEMINI_ERROR',
          retryAction: {
            label: 'Retry AI',
            onClick: (closeToast) => {
              if (closeToast) closeToast();
              isPipelineActive = true;
              scheduler.retry();
            },
          },
        });
      },
    });

    // Hotfix v0.3.2 (H4): keep scheduling against the player's current <video>.
    const offVideoChange =
      typeof SyncEngine.onVideoChange === 'function'
        ? SyncEngine.onVideoChange((nextVideo) => scheduler.setVideoElement(nextVideo))
        : null;
    activeGeminiFallback = { scheduler, fetcher, offVideoChange };
    // A segment from the cache starts no request, so nothing else would end the loading state.
    // onBatchStart turns it on again when this segment has to be transcribed.
    Overlay.setLoading(false);
    scheduler.start();
  });
}

async function startSubtitlePipeline(videoId, targetLang, opts = {}) {
  const myPipelineGen = ++pipelineSessionGen;
  const runId = createPipelineRunId(videoId);
  const resolvedTargetLang = targetLang || lastKnownTargetLang || 'vi';
  lastKnownTargetLang = resolvedTargetLang;

  let effectiveSourceMode;
  if (opts.sourceMode === 'ai_video') {
    activeVideoSourceOverride = { videoId, mode: 'ai_video' };
    effectiveSourceMode = 'ai_video';
  } else if (opts.sourceMode === 'auto' || opts.sourceMode === 'transcript_only') {
    resetVideoSourceOverride();
    effectiveSourceMode = opts.sourceMode;
  } else {
    effectiveSourceMode = resolveEffectiveSourceMode(videoId, persistedSourceMode);
  }

  try {
    devLog(
      '[YouSub] Main: startSubtitlePipeline triggered for:',
      videoId,
      'sourceMode:',
      effectiveSourceMode
    );
    Logger.info('Pipeline', 'Subtitle pipeline started', {
      videoId,
      sourceMode: effectiveSourceMode,
    });
    isPipelineActive = true;
    syncMobileDrawerState();
    stopActiveGeminiFallback();
    // The old run must not write its progress into the status of this one.
    stopActiveStreamPort();
    clearPipelineErrorUi();
    Overlay.setLoading(true);
    Overlay.show();

    // Branch 1: Per-video AI Audio/Video (Gemini) override — skips YouTube captions completely
    if (effectiveSourceMode === 'ai_video') {
      const genCacheRes = await sendRuntimeMessage({
        type: 'YOUSUB_GET_GENERATED_CACHE',
        videoId,
        targetLang: resolvedTargetLang,
      });
      if (myPipelineGen !== pipelineSessionGen) return;
      const cachedGen = genCacheRes && genCacheRes.cached;
      if (
        cachedGen &&
        Array.isArray(cachedGen.entries) &&
        cachedGen.entries.length > 0 &&
        Array.isArray(cachedGen.completedBatches) &&
        cachedGen.completedBatches.includes('all')
      ) {
        isPipelineActive = false;
        if (videoId) {
          subscribePipelineTelemetry(videoId);
          PipelineTelemetry.update(videoId, {
            mode: 'cache',
            stage: 'COMPLETE',
            sink: {
              syncedCues: cachedGen.entries.length,
              totalCues: cachedGen.entries.length,
              cached: true,
              cacheType: 'generated',
            },
          });
        }
        VideoBinder.bind((videoElement) => {
          SyncEngine.start(cachedGen.entries, videoElement);
          announceTranslationReady(true);
          Overlay.setLoading(false);
          syncMobileDrawerState();
        });
        return;
      }

      const geminiCheck = await sendRuntimeMessage({ type: 'YOUSUB_CHECK_GEMINI_AVAILABLE' });
      if (myPipelineGen !== pipelineSessionGen) return;
      if (geminiCheck && (geminiCheck.hasKey || geminiCheck.available)) {
        startGeminiVideoFallback(videoId, resolvedTargetLang, cachedGen || null, runId);
        return;
      }

      Overlay.setLoading(false);
      showNoSubtitlesPrompt({
        videoId,
        targetLang: resolvedTargetLang,
        detailMessage: 'AI Audio/Video mode requires an active Google Gemini API key.',
        showSettingsLink: true,
        failureReason: 'NO_GEMINI_KEY',
      });
      return;
    }

    if (videoId) {
      subscribePipelineTelemetry(videoId);
      PipelineTelemetry.reset(videoId, {
        runId,
        mode: 'transcript',
        stage: 'EXTRACT',
        extraction: {
          source: 'probing',
          sourceLang: 'auto',
          targetLang: resolvedTargetLang,
          steps: [
            {
              id: 'extract',
              label: 'Scan Captions',
              status: 'active',
              detail: 'DOM & Innertube',
            },
          ],
        },
      });
    }
    if (typeof Overlay.showStatus === 'function') {
      Overlay.showStatus('Checking video subtitles...', 'info', 0, { id: 'extracting-status' });
    }

    SubtitleExtractor.extract(async function (tracks, parsedEntries, error, sourceLang, diag) {
      if (myPipelineGen !== pipelineSessionGen) return;
      if (typeof Overlay.clearStatus === 'function') {
        Overlay.clearStatus('extracting-status');
      }
      const extractor = summarizeExtractorDiagnostics(diag);
      logExtractionResult(videoId, {
        tracks,
        parsedEntries,
        error,
        sourceLang,
        diagnostics: diag,
        sourceMode: effectiveSourceMode,
      });
      try {
        devLog(
          '[YouSub] Main: Extractor results received. Entries:',
          parsedEntries ? parsedEntries.length : 0,
          'Tracks:',
          tracks ? tracks.length : 0,
          'Error:',
          error,
          'SourceLang:',
          sourceLang
        );

        if (parsedEntries && parsedEntries.length > 0) {
          await processEntries(parsedEntries, videoId, resolvedTargetLang, sourceLang, {
            bridgedDom: true,
            extractionSource: 'dom-transcript',
            runId,
            pipelineGen: myPipelineGen,
          });
          return;
        }

        // Fallback: Use tracks directly (Phase 50.1.3)
        if (tracks && tracks.length > 0) {
          devLog('[YouSub] Main: Falling back to direct track fetch...');
          Overlay.showStatus('Fetching transcript data...', 'info', 2000);

          // Simple heuristic: Prefer English manual over English auto over first available
          let selectedTrack = tracks.find((t) => t.languageCode === 'en' && !t.isAutoGenerated);
          if (!selectedTrack) selectedTrack = tracks.find((t) => t.languageCode === 'en');
          if (!selectedTrack) selectedTrack = tracks[0];

          if (selectedTrack && selectedTrack.baseUrl) {
            try {
              const entries = await SubtitleParser.fetch(selectedTrack.baseUrl);
              if (myPipelineGen !== pipelineSessionGen) return;
              if (entries && entries.length > 0) {
                devLog('[YouSub] Main: Fallback fetch SUCCESS. Entries:', entries.length);
                // The fallback path fetched a specific track, so its languageCode is
                // the authoritative source language (main.js:114 coerces '' → 'auto').
                await processEntries(
                  entries,
                  videoId,
                  resolvedTargetLang,
                  selectedTrack.languageCode,
                  {
                    bridgedDom: false,
                    extractionSource: 'timedtext',
                    runId,
                    pipelineGen: myPipelineGen,
                  }
                );
                return;
              }
            } catch (fetchErr) {
              console.error('[YouSub] Main: Fallback fetch FAILED:', fetchErr);
            }
          }
        }

        if (!parsedEntries) {
          // Branch 2: Transcript-only mode — never invoke Gemini AI audio/video fallback
          if (effectiveSourceMode === 'transcript_only') {
            Overlay.setLoading(false);
            showNoSubtitlesPrompt({
              videoId,
              targetLang: resolvedTargetLang,
              detailMessage: 'Transcript-only mode is active — no captions found on this video.',
              failureReason: 'NO_SUBTITLES_TRANSCRIPT_ONLY',
              extractor,
            });
            return;
          }

          const genCacheRes = await sendRuntimeMessage({
            type: 'YOUSUB_GET_GENERATED_CACHE',
            videoId,
            targetLang: resolvedTargetLang,
          });
          if (myPipelineGen !== pipelineSessionGen) return;
          const cachedGen = genCacheRes && genCacheRes.cached;

          if (
            cachedGen &&
            Array.isArray(cachedGen.entries) &&
            cachedGen.entries.length > 0 &&
            Array.isArray(cachedGen.completedBatches) &&
            cachedGen.completedBatches.includes('all')
          ) {
            isPipelineActive = false;
            if (videoId) {
              PipelineTelemetry.update(videoId, {
                mode: 'cache',
                stage: 'COMPLETE',
                sink: {
                  syncedCues: cachedGen.entries.length,
                  totalCues: cachedGen.entries.length,
                  cached: true,
                  cacheType: 'generated',
                },
              });
            }
            VideoBinder.bind((videoElement) => {
              SyncEngine.start(cachedGen.entries, videoElement);
              announceTranslationReady(true);
              Overlay.setLoading(false);
            });
            return;
          }

          if (error === 'LIVE_STREAM_DETECTED') {
            Overlay.setLoading(false);
            showNoSubtitlesPrompt({
              videoId,
              targetLang: resolvedTargetLang,
              detailMessage: 'Live streams do not support transcript fallback.',
              failureReason: 'LIVE_STREAM_DETECTED',
              extractor,
            });
            return;
          }

          const geminiCheck = await sendRuntimeMessage({
            type: 'YOUSUB_CHECK_GEMINI_AVAILABLE',
          });
          if (myPipelineGen !== pipelineSessionGen) return;
          if (geminiCheck && geminiCheck.available) {
            startGeminiVideoFallback(videoId, resolvedTargetLang, cachedGen || null, runId);
            return;
          }

          if (cachedGen && Array.isArray(cachedGen.entries) && cachedGen.entries.length > 0) {
            isPipelineActive = false;
            stopPipelineTelemetryListener(); // nothing more is translated
            VideoBinder.bind((videoElement) => {
              SyncEngine.start(cachedGen.entries, videoElement);
              Overlay.showStatus('Loaded partial subtitles from cache', 'info', 2500);
              Overlay.setLoading(false);
            });
            return;
          }

          Overlay.setLoading(false);
          const disabledInSettings = geminiCheck && geminiCheck.enabled === false;
          const detailMessage = disabledInSettings
            ? 'Gemini video fallback is disabled in Settings.'
            : '';
          showNoSubtitlesPrompt({
            videoId,
            targetLang: resolvedTargetLang,
            detailMessage,
            showSettingsLink: !disabledInSettings,
            extractor,
          });
        }
      } catch (innerErr) {
        if (myPipelineGen !== pipelineSessionGen) return;
        isPipelineActive = false;
        if (typeof Overlay.clearStatus === 'function') {
          Overlay.clearStatus('extracting-status');
        }
        console.error('[YouSub] Main: startSubtitlePipeline callback error:', innerErr);
        Overlay.setLoading(false);
        showPipelineCrashToast(videoId, resolvedTargetLang, innerErr);
        syncMobileDrawerState();
      }
    });
  } catch (outerErr) {
    if (myPipelineGen !== pipelineSessionGen) return;
    isPipelineActive = false;
    if (typeof Overlay.clearStatus === 'function') {
      Overlay.clearStatus('extracting-status');
    }
    console.error('[YouSub] Main: startSubtitlePipeline critical error:', outerErr);
    Overlay.setLoading(false);
    showPipelineCrashToast(videoId, resolvedTargetLang, outerErr);
    syncMobileDrawerState();
  }
}

// Init Source Mode sync, global YouTube Shorts controller, Mobile Drawer & PageDetector
initSourceModeSync();
if (typeof ShortsController?.init === 'function') {
  ShortsController.init();
}

MobileDrawer.init({
  getTranslationState: getTranslationRuntimeState,
  onToggleTranslation: (enabled, lang, videoId, sourceMode) => {
    const targetId = videoId || PageDetector.getCurrentVideoId();
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      Promise.resolve(
        chrome.storage.local.set({ yousub_translation_enabled: Boolean(enabled) })
      ).catch(() => {});
    }
    if (!enabled) {
      if (targetId) manuallyStoppedVideos.add(targetId);
      stopTranslationSession();
    } else if (targetId) {
      manuallyStoppedVideos.delete(targetId);
      startSubtitlePipeline(targetId, lang || 'vi', sourceMode ? { sourceMode } : {});
    }
  },
  onToggleDualMode: (enabled) => {
    SyncEngine.setDualMode(Boolean(enabled));
    syncMobileDrawerState();
  },
  onChangeTargetLang: (newLang) => {
    lastKnownTargetLang = newLang || 'vi';
    if (getTranslationRuntimeState().isTranslationActive) {
      const targetId = PageDetector.getCurrentVideoId();
      if (targetId) startSubtitlePipeline(targetId, newLang || 'vi');
    }
  },
  onChangeSourceMode: (nextMode) => {
    applySourceModeSelection(nextMode, PageDetector.getCurrentVideoId(), lastKnownTargetLang);
  },
  onOpenSettings: () => {
    sendRuntimeMessage({ type: 'YOUSUB_OPEN_SETTINGS' });
  },
});

function applySourceModeSelection(nextMode, videoId, targetLang) {
  if (nextMode === 'ai_video') {
    if (videoId) {
      activeVideoSourceOverride = { videoId, mode: 'ai_video' };
    }
  } else {
    resetVideoSourceOverride();
    persistedSourceMode = normalizePersistedSourceMode(nextMode);
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      Promise.resolve(
        chrome.storage.local.set({ [TRANSLATION_SOURCE_MODE_KEY]: persistedSourceMode })
      ).catch(() => {});
    }
  }
  syncMobileDrawerState();
  if (videoId && getTranslationRuntimeState().isTranslationActive) {
    startSubtitlePipeline(videoId, targetLang || lastKnownTargetLang || 'vi', {
      sourceMode: nextMode,
    });
  }
  return resolveEffectiveSourceMode(videoId, persistedSourceMode);
}

if (typeof PlaybackResume?.onSleepTimerChange === 'function') {
  PlaybackResume.onSleepTimerChange((sleepState) => {
    if (typeof MobileDrawer?.setBadgeText === 'function') {
      MobileDrawer.setBadgeText(sleepState?.badgeText || '');
    }
    if (typeof MobileDrawer?.refresh === 'function') {
      MobileDrawer.refresh();
    }
  });
}

if (typeof MobileDrawer?.registerAddon === 'function') {
  MobileDrawer.registerAddon('sleep-timer', (host, ctx) => {
    if (!ctx?.videoId || window.location.pathname.startsWith('/shorts/')) return;
    if (ctx?.featureToggles?.resumeSleepTimer === false) return;
    const sleep =
      typeof PlaybackResume?.getSleepTimerState === 'function'
        ? PlaybackResume.getSleepTimerState()
        : { active: false };
    const wrap = document.createElement('div');
    wrap.id = 'ys-drawer-sleep-addon';
    wrap.className = 'yousub-drawer-chips';

    const label = document.createElement('span');
    label.textContent = sleep.active ? `Sleep: ${sleep.badgeText || 'ON'}` : 'Sleep Timer:';
    wrap.appendChild(label);

    for (const mins of SLEEP_TIMER_PRESETS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `yousub-drawer-btn${
        sleep.active && Math.round((sleep.totalSec || 0) / 60) === mins ? ' yousub-btn-on' : ''
      }`;
      btn.textContent = `${mins}m`;
      btn.addEventListener('click', () => {
        PlaybackResume.setSleepTimer(mins);
        ctx.refresh();
      });
      wrap.appendChild(btn);
    }

    if (sleep.active) {
      const offBtn = document.createElement('button');
      offBtn.type = 'button';
      offBtn.className = 'yousub-drawer-btn';
      offBtn.textContent = 'Off';
      offBtn.addEventListener('click', () => {
        PlaybackResume.cancelSleepTimer();
        ctx.refresh();
      });
      wrap.appendChild(offBtn);
    }

    host.appendChild(wrap);
  });

  MobileDrawer.registerAddon('ab-loop', (host, ctx) => {
    if (!ctx?.videoId || window.location.pathname.startsWith('/shorts/')) return;
    if (ctx?.featureToggles?.resumeAbLoop === false) return;
    const loop =
      typeof PlaybackResume?.getLoopState === 'function'
        ? PlaybackResume.getLoopState()
        : { active: false, pointA: null, pointB: null };
    const wrap = document.createElement('div');
    wrap.id = 'ys-drawer-ab-addon';
    wrap.className = 'yousub-drawer-chips';

    const label = document.createElement('span');
    if (loop.active) {
      label.textContent = `A-B: ${Math.floor(loop.pointA)}s-${Math.floor(loop.pointB)}s`;
    } else if (loop.pointA !== null) {
      label.textContent = `A: ${Math.floor(loop.pointA)}s`;
    } else {
      label.textContent = 'A-B Loop:';
    }
    wrap.appendChild(label);

    const setABtn = document.createElement('button');
    setABtn.type = 'button';
    setABtn.className = 'yousub-drawer-btn';
    setABtn.textContent = 'Set A';
    setABtn.addEventListener('click', () => {
      PlaybackResume.setLoopPointA();
      ctx.refresh();
    });
    wrap.appendChild(setABtn);

    const setBBtn = document.createElement('button');
    setBBtn.type = 'button';
    setBBtn.className = `yousub-drawer-btn${loop.active ? ' yousub-btn-on' : ''}`;
    setBBtn.textContent = 'Set B';
    setBBtn.addEventListener('click', () => {
      PlaybackResume.setLoopPointB();
      ctx.refresh();
    });
    wrap.appendChild(setBBtn);

    if (loop.active || loop.pointA !== null) {
      const clearBtn = document.createElement('button');
      clearBtn.type = 'button';
      clearBtn.className = 'yousub-drawer-btn';
      clearBtn.textContent = 'Clear';
      clearBtn.addEventListener('click', () => {
        PlaybackResume.clearLoop();
        ctx.refresh();
      });
      wrap.appendChild(clearBtn);
    }

    host.appendChild(wrap);
  });
}

devLog('[YouSub] Main: Registering PageDetector callbacks...');
PageDetector.init(
  function onEnter(videoId) {
    devLog('[YouSub] Main: ON_ENTER fired for video:', videoId);
    // D19: every auto-start step goes to the JSONL log (store builds drop devLog).
    Logger.info('AutoStart', 'Watch page entered', { videoId });

    if (activeVideoSourceOverride.videoId !== videoId) {
      resetVideoSourceOverride();
    }
    stopActiveGeminiFallback();
    Overlay.destroy();
    PlaybackResume.onEnter(videoId);
    MobileDrawer.onEnter(videoId);
    if (typeof ShortsController?.onEnter === 'function') {
      ShortsController.onEnter(videoId);
    }

    const bindStartedAt = Date.now();
    VideoBinder.bind(function (videoEl) {
      devLog('[YouSub] Main: Video element bound properly. Checking storage...');
      Logger.info('AutoStart', 'Video element bound', {
        videoId,
        waitedMs: Date.now() - bindStartedAt,
        readyState: videoEl ? videoEl.readyState : null,
      });

      chrome.storage.local.get(
        [
          'yousub_translation_enabled',
          'targetLang',
          'yousub_autostart_video',
          TRANSLATION_ACTIVATION_KEY,
          SKIP_MUSIC_VIDEOS_KEY,
          TRANSLATION_SOURCE_MODE_KEY,
          'yousub_api_keys',
        ],
        function (res) {
          if (chrome.runtime.lastError) {
            console.error('[YouSub] Main: Storage error:', chrome.runtime.lastError);
            Logger.error('AutoStart', 'Settings read failed; auto-start skipped', {
              videoId,
              error: chrome.runtime.lastError.message,
            });
            return;
          }

          const enabled = res.yousub_translation_enabled;
          const targetLang = res.targetLang || 'vi';
          lastKnownTargetLang = targetLang;
          if (TRANSLATION_SOURCE_MODE_KEY in res) {
            persistedSourceMode = normalizePersistedSourceMode(res[TRANSLATION_SOURCE_MODE_KEY]);
          }
          const autostartVideo = res.yousub_autostart_video;
          devLog('[YouSub] Main: Settings result:', { enabled, targetLang, autostartVideo });
          // Flags only: `res` also holds the API keys.
          Logger.info('AutoStart', 'Settings read', {
            videoId,
            enabled: Boolean(enabled),
            autostartFlag: Boolean(autostartVideo && autostartVideo === videoId),
          });

          if (autostartVideo && autostartVideo === videoId) {
            devLog('[YouSub] Main: Consuming autostart flag and starting pipeline:', videoId);
            Logger.info('AutoStart', 'Starting from the one-time auto-start flag', { videoId });
            chrome.storage.local.remove(['yousub_autostart_video']);
            startSubtitlePipeline(videoId, targetLang);
            return;
          }

          if (enabled) {
            devLog('[YouSub] Main: Auto-translation is ENABLED. Checking cache...');
            // Phase 52.1: Guard cache check with timeout
            let cacheCheckDone = false;
            const cacheCheckStartedAt = Date.now();
            const cacheTimeout = setTimeout(() => {
              if (!cacheCheckDone) {
                cacheCheckDone = true;
                devWarn('[YouSub] Main: Cache check timed out after 10s. Skipping auto-start.');
                Logger.warn('AutoStart', 'Cache check timed out after 10 s; auto-start skipped', {
                  videoId,
                });
              }
            }, 10000);

            try {
              chrome.runtime.sendMessage(
                {
                  type: 'YOUSUB_CHECK_CACHE',
                  videoId: videoId,
                  targetLang: targetLang,
                },
                function (checkRes) {
                  if (cacheCheckDone) return;
                  cacheCheckDone = true;
                  clearTimeout(cacheTimeout);

                  if (chrome.runtime.lastError) {
                    console.error(
                      '[YouSub] Main: Cache check message error:',
                      chrome.runtime.lastError
                    );
                    Logger.warn('AutoStart', 'Cache check failed; auto-start skipped', {
                      videoId,
                      error: chrome.runtime.lastError.message,
                    });
                    return;
                  }
                  if (checkRes && checkRes.exists) {
                    devLog('[YouSub] Main: Cache hit. Auto-starting pipeline.');
                    Logger.info('AutoStart', 'Cached translation found; starting the pipeline', {
                      videoId,
                      waitedMs: Date.now() - cacheCheckStartedAt,
                    });
                    startSubtitlePipeline(videoId, targetLang);
                  } else {
                    devLog('[YouSub] Main: Cache miss or no cache found.');
                    Logger.info('AutoStart', 'No cached translation; checking smart auto-enable', {
                      videoId,
                    });
                    trySmartAutoEnable(videoId, res).catch(() => {});
                  }
                }
              );
            } catch (e) {
              if (!cacheCheckDone) {
                cacheCheckDone = true;
                clearTimeout(cacheTimeout);
                console.error('[YouSub] Main: Cache check sendMessage threw:', e);
                Logger.error('AutoStart', 'Cache check could not be sent; auto-start skipped', {
                  videoId,
                  error: e.message,
                });
              }
            }
          } else {
            devLog('[YouSub] Main: Auto-translation is DISABLED.');
            Logger.debug('AutoStart', 'Translation is off; checking smart auto-enable', {
              videoId,
            });
            trySmartAutoEnable(videoId, res).catch(() => {});
          }
        }
      );
    });
  },
  function onLeave() {
    devLog('[YouSub] Main: ON_LEAVE fired.');
    resetVideoSourceOverride();
    activeVideoMeta = { videoId: null, videoTitle: '', channelName: '' };
    stopTranslationSession();
    PlaybackResume.onLeave();
    MobileDrawer.onLeave();
  }
);

// Phase 53.1: Guard against duplicate listener registration on content script reload
let _messageListenerRegistered = false;
if (!_messageListenerRegistered) {
  _messageListenerRegistered = true;
  chrome.runtime.onMessage.addListener(function (request, sender, sendResponse) {
    const currentVideoId = PageDetector.getCurrentVideoId();

    // Rough back-translation delegated from the service worker (MergeFixer
    // verification). Runs the on-device Translator in the page main world and
    // replies with { translations } (Array<string|null>, length === texts.length).
    if (request.type === 'YOUSUB_ROUGH_TRANSLATE') {
      RoughTranslateBridge.translateBatch(request.texts, request.src, request.tgt)
        .then((translations) => sendResponse({ translations }))
        .catch(() => sendResponse({ translations: (request.texts || []).map(() => null) }));
      return true; // async sendResponse — keep the message channel open
    }

    if (
      request.type === 'YOUSUB_START_TRANSLATION' ||
      request.type === 'YOUSUB_TOGGLE_TRANSLATION'
    ) {
      devLog('[YouSub] Main: Translation toggle/start received:', request);

      if (request.enabled === false) {
        devLog('[YouSub] Main: Disabling translation.');
        if (currentVideoId) manuallyStoppedVideos.add(currentVideoId);
        stopTranslationSession();
      } else {
        const videoId = request.videoId || currentVideoId;
        if (videoId) {
          manuallyStoppedVideos.delete(videoId);
          devLog('[YouSub] Main: Starting pipeline for', videoId);
          startSubtitlePipeline(
            videoId,
            request.targetLang || 'vi',
            request.sourceMode ? { sourceMode: request.sourceMode } : {}
          );
        } else {
          devWarn('[YouSub] Main: Cannot start translation, no video ID found.');
        }
      }
    }

    if (request.type === 'YOUSUB_SET_SOURCE_MODE') {
      const targetId = request.videoId || currentVideoId;
      const effectiveMode = applySourceModeSelection(
        request.sourceMode,
        targetId,
        request.targetLang || lastKnownTargetLang
      );
      sendResponse({ ok: true, sourceMode: effectiveMode });
      return false;
    }

    if (request.type === 'YOUSUB_SHORTS_SET_QUALITY') {
      if (typeof ShortsController?.applyQuality === 'function') {
        ShortsController.applyQuality(request.quality, {
          persist: request.persist !== false,
        })
          .then((result) => sendResponse({ ok: true, result }))
          .catch(() => sendResponse({ ok: false, result: null }));
        return true;
      }
      sendResponse({ ok: false, result: null });
      return false;
    }

    if (request.type === 'YOUSUB_SHORTS_GET_STATE') {
      const shortsState =
        typeof ShortsController?.getState === 'function' ? ShortsController.getState() : null;
      sendResponse(shortsState);
      return false;
    }

    if (request.type === 'YOUSUB_TOGGLE_DUAL_MODE') {
      devLog('[YouSub] Main: Dual mode toggle received:', request.enabled);
      SyncEngine.setDualMode(request.enabled);
      syncMobileDrawerState();
    }

    if (request.type === 'YOUSUB_CACHE_CLEARED' || request.type === 'YOUSUB_CLEAR_VIDEO_CACHE') {
      devLog('[YouSub] Main: Cache cleared message received.');
      stopTranslationSession();
    }

    if (request.type === 'YOUSUB_GET_STATE') {
      const state = getTranslationRuntimeState();
      devLog('[YouSub] Main: Reporting state to popup:', state);
      sendResponse(state);
      return false; // Sync response
    }

    if (request.type === 'YOUSUB_RESUME_GET_STATE') {
      PlaybackResume.getCurrentState()
        .then((res) => sendResponse(res))
        .catch(() => sendResponse(null));
      return true;
    }

    if (request.type === 'YOUSUB_RESUME_SEEK_TO') {
      PlaybackResume.seekTo(request.timeSec, {
        allowResetToZero: !!request.allowResetToZero,
      })
        .then((ok) => sendResponse({ ok }))
        .catch(() => sendResponse({ ok: false }));
      return true;
    }

    if (request.type === 'YOUSUB_RESUME_ADD_BOOKMARK') {
      PlaybackResume.addCurrentBookmark(request.label)
        .then((record) => sendResponse({ ok: !!record, record }))
        .catch(() => sendResponse({ ok: false, record: null }));
      return true;
    }

    if (request.type === 'YOUSUB_RESUME_SET_SLEEP_TIMER') {
      const sleepTimer =
        typeof PlaybackResume?.setSleepTimer === 'function'
          ? PlaybackResume.setSleepTimer(request.minutes)
          : { active: false };
      sendResponse({ ok: true, sleepTimer });
      return false;
    }

    if (request.type === 'YOUSUB_RESUME_SET_AB_LOOP') {
      let abLoop = { active: false, pointA: null, pointB: null };
      if (request.action === 'setA' && typeof PlaybackResume?.setLoopPointA === 'function') {
        abLoop = PlaybackResume.setLoopPointA(request.timeSec);
      } else if (request.action === 'setB' && typeof PlaybackResume?.setLoopPointB === 'function') {
        abLoop = PlaybackResume.setLoopPointB(request.timeSec);
      } else if (request.action === 'clear' && typeof PlaybackResume?.clearLoop === 'function') {
        abLoop = PlaybackResume.clearLoop();
      }
      sendResponse({ ok: true, abLoop });
      return false;
    }

    // Return true if we want to send a response asynchronously (though not needed here)
    return false;
  });
} // Phase 53.1: end duplicate listener guard
