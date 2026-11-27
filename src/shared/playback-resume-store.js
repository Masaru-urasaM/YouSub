import '../shared/libs/browser-polyfill.js';
import {
  devWarn,
  RESUME_STORAGE_KEY,
  RESUME_VIDEO_KEY_PREFIX,
  RESUME_INDEX_KEY,
  RESUME_SYNC_KEY,
  RESUME_SETTINGS_KEY,
  RESUME_CHANNEL_SPEEDS_KEY,
  DEFAULT_RESUME_SETTINGS,
  RESUME_HISTORY_LIMIT_OPTIONS,
  RESUME_BOOKMARKED_LIMIT_OPTIONS,
} from './constants.js';
import { Logger } from './logger.js';

export const MAX_LOCAL_VIDEOS = DEFAULT_RESUME_SETTINGS.historyLimit;
export const MAX_BOOKMARKED_VIDEOS = DEFAULT_RESUME_SETTINGS.bookmarkedLimit;
export const MAX_SYNC_VIDEOS = 40;
export const MAX_SYNC_BYTES = 7500;
export const MAX_CHECKPOINTS = 18;
export const CHECKPOINT_INTERVAL_SEC = 600;
export const MAX_BOOKMARKS_PER_VIDEO = 20;
export const MAX_CHANNEL_SPEEDS = 200;
export const SYNC_FLUSH_MIN_INTERVAL_MS = 60000;
export const SYNC_IO_TIMEOUT_MS = 2500;
export const SYNC_BACKOFF_MS = 5 * 60 * 1000;
export const SLEEP_TIMER_PRESETS = Object.freeze([15, 30, 45, 60]);

export function resumeVideoKey(videoId) {
  return `${RESUME_VIDEO_KEY_PREFIX}${videoId}`;
}

export function isExtensionContextInvalidated(err) {
  const msg = typeof err === 'string' ? err : err?.message || '';
  if (/Extension context invalidated/i.test(msg)) return true;
  const root =
    typeof browser !== 'undefined' ? browser : typeof chrome !== 'undefined' ? chrome : null;
  return Boolean(root && root.runtime && !root.runtime.id);
}

function sanitizePlaybackRate(val) {
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0.25 || n > 4.0) return null;
  return Math.round(n * 100) / 100;
}

function normalizeChannelKey(name) {
  if (typeof name !== 'string') return '';
  return name.trim().toLowerCase().slice(0, 80);
}

/**
 * Format remaining countdown seconds as MM:SS or H:MM:SS.
 * @param {number} totalSeconds
 * @returns {string}
 */
export function formatCountdown(totalSeconds) {
  const sec = Math.max(0, Math.ceil(Number(totalSeconds) || 0));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

let writeQueue = Promise.resolve();
let lastSyncFlushAt = 0;
let syncBackoffUntil = 0;
let inFlightMigration = null;

function isSyncBackedOff(now = Date.now()) {
  return syncBackoffUntil > now;
}

/**
 * Guard browser.storage.sync operations with a strict timeout + temporary backoff so
 * GeckoView / Firefox Android sync stalls (Bugzilla 1625257) never deadlock writeQueue.
 */
async function runSyncIo(opFn, opLabel = 'storage.sync') {
  if (isSyncBackedOff()) {
    throw new Error(`${opLabel} skipped during sync timeout backoff`);
  }
  let timer = null;
  let timedOut = false;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      syncBackoffUntil = Date.now() + SYNC_BACKOFF_MS;
      reject(new Error(`${opLabel} timed out after ${SYNC_IO_TIMEOUT_MS}ms`));
    }, SYNC_IO_TIMEOUT_MS);
    if (timer && typeof timer.unref === 'function') timer.unref();
  });
  try {
    return await Promise.race([Promise.resolve().then(opFn), timeoutPromise]);
  } finally {
    if (timer && !timedOut) clearTimeout(timer);
  }
}

function enqueueWrite(task) {
  const next = writeQueue.then(task, task);
  writeQueue = next.catch(() => {});
  return next;
}

function getStorageRoots() {
  const root =
    typeof browser !== 'undefined' ? browser : typeof chrome !== 'undefined' ? chrome : null;
  if (!root || !root.storage) return { local: null, sync: null };
  return {
    local: root.storage.local || null,
    sync: root.storage.sync || null,
  };
}

function toFiniteNonNegative(val, fallback = 0) {
  const n = Number(val);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function measureUtf8Bytes(str) {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(str).length;
  }
  return encodeURIComponent(String(str || '')).replace(/%[A-F\d]{2}/gi, 'U').length;
}

/**
 * Format seconds as M:SS or H:MM:SS for display.
 * @param {number} totalSeconds
 * @returns {string}
 */
export function formatTimestamp(totalSeconds) {
  const sec = Number(totalSeconds);
  if (!Number.isFinite(sec) || sec <= 0) return '0:00';
  const whole = Math.floor(sec);
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = whole % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${m}:${String(s).padStart(2, '0')}`;
}

/**
 * Build deduplicated quick-jump pill descriptors (Last, Last Active, Furthest) for a record.
 * Shared across Desktop Popup and Mobile In-Page Drawer.
 * @param {object | null} record
 * @param {(key: string, fallback?: string) => string} [msgFn]
 * @returns {Array<{ id: string, label: string, timeSec: number, primary: boolean }>}
 */
export function buildQuickJumpPills(record, msgFn = (_k, fb) => fb || '') {
  if (!record || typeof record !== 'object') return [];
  const pills = [];
  const lastSec = Math.floor(Number(record.lastTimeSec) || 0);
  const activeSec = Math.floor(Number(record.lastInteractionTimeSec) || 0);
  const furthestSec = Math.floor(Number(record.furthestTimeSec) || 0);

  if (lastSec > 0) {
    pills.push({
      id: 'last',
      label: msgFn('popupResumeLastLabel', 'Last'),
      timeSec: lastSec,
      primary: true,
    });
  }
  if (activeSec > 0 && Math.abs(activeSec - lastSec) >= 3) {
    pills.push({
      id: 'active',
      label: msgFn('popupResumeActiveLabel', 'Last Active'),
      timeSec: activeSec,
      primary: false,
    });
  }
  if (furthestSec > 0 && Math.abs(furthestSec - lastSec) >= 3) {
    pills.push({
      id: 'furthest',
      label: msgFn('popupResumeFurthestLabel', 'Furthest'),
      timeSec: furthestSec,
      primary: false,
    });
  }
  return pills;
}

const TIMELINE_KIND_ORDER = {
  start: 0,
  checkpoint: 1,
  active: 2,
  last: 3,
  furthest: 4,
};

/**
 * Build a chronologically ordered linear timeline model combining quick-jump
 * anchor points (Start 0:00, Last Active, Last / Current, Furthest) and rolling
 * 10-minute checkpoints. Shared across Desktop Popup and Mobile In-Page Drawer.
 *
 * @param {object | null} record
 * @param {object} [opts]
 * @param {number} [opts.currentTimeSec=0]
 * @param {number} [opts.durationSec=0]
 * @param {boolean} [opts.includeQuickJumps=true]
 * @param {boolean} [opts.includeCheckpoints=true]
 * @param {(key: string, fallback?: string) => string} [opts.msgFn]
 * @returns {{
 *   totalDurationSec: number,
 *   currentPct: number,
 *   watchedPct: number,
 *   hasQuickJumps: boolean,
 *   hasCheckpoints: boolean,
 *   nodes: Array<{
 *     id: string,
 *     kind: 'start' | 'checkpoint' | 'active' | 'last' | 'furthest',
 *     label: string,
 *     timeSec: number,
 *     pct: number,
 *     primary: boolean,
 *     isCheckpoint: boolean,
 *     allowResetToZero: boolean,
 *   }>
 * }}
 */
export function buildResumeTimelineModel(
  record,
  {
    currentTimeSec = 0,
    durationSec = 0,
    includeQuickJumps = true,
    includeCheckpoints = true,
    msgFn = (_k, fb) => fb || '',
  } = {}
) {
  const rec = record && typeof record === 'object' ? record : {};
  const savedLastSec = Math.max(0, Math.floor(Number(rec.lastTimeSec) || 0));
  const liveSec = Math.max(0, Math.floor(Number(currentTimeSec) || 0));
  const useLivePlayhead =
    liveSec >= 5 && (savedLastSec <= 0 || Math.abs(liveSec - savedLastSec) >= 3);
  const lastSec = useLivePlayhead ? liveSec : savedLastSec > 0 ? savedLastSec : 0;
  const isLiveFallback = useLivePlayhead && savedLastSec <= 0;
  const activeSec = Math.max(0, Math.floor(Number(rec.lastInteractionTimeSec) || 0));
  const rawFurthestSec = Math.max(0, Math.floor(Number(rec.furthestTimeSec) || 0), savedLastSec);
  const furthestSec = liveSec >= 5 ? Math.max(rawFurthestSec, liveSec) : rawFurthestSec;
  const knownDurationSec = Math.max(
    Math.floor(Number(rec.durationSec) || 0),
    Math.floor(Number(durationSec) || 0)
  );

  const rawCheckpoints = Array.isArray(rec.checkpoints) ? rec.checkpoints : [];
  const uniqueCpSecs = [];
  const seenCpSecs = new Set();
  for (const cp of rawCheckpoints) {
    const sec = Math.floor(Number(cp?.timeSec));
    if (!Number.isFinite(sec) || sec < 0 || seenCpSecs.has(sec)) continue;
    seenCpSecs.add(sec);
    uniqueCpSecs.push(sec);
  }
  uniqueCpSecs.sort((a, b) => a - b);

  const qjNodes = [];
  if (includeQuickJumps) {
    if (lastSec > 0) {
      qjNodes.push({
        id: 'last',
        kind: 'last',
        label: isLiveFallback
          ? msgFn('popupResumeNowLabel', 'Current')
          : msgFn('popupResumeLastLabel', 'Last'),
        timeSec: lastSec,
        primary: true,
        isCheckpoint: false,
        allowResetToZero: false,
      });
    }
    if (activeSec > 0 && Math.abs(activeSec - lastSec) >= 3) {
      qjNodes.push({
        id: 'active',
        kind: 'active',
        label: msgFn('popupResumeActiveLabel', 'Last Active'),
        timeSec: activeSec,
        primary: false,
        isCheckpoint: false,
        allowResetToZero: false,
      });
    }
    if (furthestSec > 0 && Math.abs(furthestSec - lastSec) >= 3) {
      qjNodes.push({
        id: 'furthest',
        kind: 'furthest',
        label: msgFn('popupResumeFurthestLabel', 'Furthest'),
        timeSec: furthestSec,
        primary: false,
        isCheckpoint: false,
        allowResetToZero: false,
      });
    }
    if (qjNodes.some((n) => n.timeSec >= 5)) {
      qjNodes.unshift({
        id: 'start',
        kind: 'start',
        label: msgFn('popupResumeStartLabel', 'Start'),
        timeSec: 0,
        primary: false,
        isCheckpoint: false,
        allowResetToZero: true,
      });
    } else if (qjNodes.length === 0 && knownDurationSec > 0) {
      // Newly opened video at 0:00..0:04 with known duration: render Start (and live Current if > 0s)
      // immediately so Playback Timeline is always visible on active /watch pages.
      qjNodes.push({
        id: 'start',
        kind: 'start',
        label: msgFn('popupResumeStartLabel', 'Start'),
        timeSec: 0,
        primary: liveSec <= 0,
        isCheckpoint: false,
        allowResetToZero: true,
      });
      if (liveSec > 0) {
        qjNodes.push({
          id: 'last',
          kind: 'last',
          label: msgFn('popupResumeNowLabel', 'Current'),
          timeSec: liveSec,
          primary: true,
          isCheckpoint: false,
          allowResetToZero: false,
        });
      }
    }
  }

  const cpNodes = [];
  if (includeCheckpoints) {
    const cpLabel = msgFn('popupResumeCheckpointNodeLabel', 'Checkpoint');
    for (const sec of uniqueCpSecs) {
      cpNodes.push({
        id: `cp_${sec}`,
        kind: 'checkpoint',
        label: cpLabel,
        timeSec: sec,
        primary: false,
        isCheckpoint: true,
        allowResetToZero: sec === 0,
      });
    }
  }

  const combined = [...qjNodes, ...cpNodes];
  if (combined.length === 0) {
    return {
      totalDurationSec: Math.max(
        Math.floor(Number(rec.durationSec) || 0),
        Math.floor(Number(durationSec) || 0)
      ),
      currentPct: 0,
      watchedPct: 0,
      hasQuickJumps: false,
      hasCheckpoints: false,
      nodes: [],
    };
  }

  const maxNodeSec = combined.reduce((m, n) => Math.max(m, n.timeSec), 0);
  const totalDurationSec = Math.max(
    Math.floor(Number(rec.durationSec) || 0),
    Math.floor(Number(durationSec) || 0),
    maxNodeSec
  );

  const toPct = (sec) =>
    totalDurationSec > 0
      ? Math.max(0, Math.min(100, Math.round((sec / totalDurationSec) * 100)))
      : 0;

  combined.sort((a, b) => {
    if (a.timeSec !== b.timeSec) return a.timeSec - b.timeSec;
    return (TIMELINE_KIND_ORDER[a.kind] ?? 9) - (TIMELINE_KIND_ORDER[b.kind] ?? 9);
  });

  const nodes = combined.map((n) => ({
    ...n,
    pct: toPct(n.timeSec),
  }));

  return {
    totalDurationSec,
    currentPct: toPct(lastSec),
    watchedPct: toPct(Math.max(furthestSec, lastSec)),
    hasQuickJumps: includeQuickJumps && qjNodes.length > 0,
    hasCheckpoints: includeCheckpoints && cpNodes.length > 0,
    nodes,
  };
}

/**
 * Render a shared linear timeline track + vertical node tree into caller containers.
 * Used identically by Popup and Mobile/Floating Drawer with theme prefix parameterization.
 *
 * @param {Document} doc
 * @param {object} opts
 */
export function populateResumeTimelineDom(
  doc,
  { trackEl, treeEl, spanEl, model, prefix = 'resume-tl', onSeek } = {}
) {
  if (!doc || !model) return;
  const make = (tag, className, text) => {
    const el = doc.createElement(tag);
    if (className) el.className = className;
    if (typeof text === 'string') el.textContent = text;
    return el;
  };

  if (spanEl) {
    spanEl.textContent =
      model.totalDurationSec > 0 ? `0:00 — ${formatTimestamp(model.totalDurationSec)}` : '';
  }

  if (trackEl) {
    trackEl.replaceChildren();
    const rail = make('div', `${prefix}-rail`);
    const watchedFill = make('div', `${prefix}-fill-furthest`);
    watchedFill.style.width = `${model.watchedPct}%`;
    const currentFill = make('div', `${prefix}-fill-current`);
    currentFill.style.width = `${model.currentPct}%`;
    rail.appendChild(watchedFill);
    rail.appendChild(currentFill);

    for (const node of model.nodes) {
      const pin = make('button', `${prefix}-pin ${prefix}-kind-${node.kind}`);
      pin.type = 'button';
      pin.style.left = `${node.pct}%`;
      pin.title = `${node.label} · ${formatTimestamp(node.timeSec)}`;
      pin.setAttribute('aria-label', `${node.label} ${formatTimestamp(node.timeSec)}`);
      pin.dataset.tlKind = node.kind;
      pin.dataset.timeSec = String(node.timeSec);
      pin.addEventListener('click', () => {
        if (typeof onSeek === 'function') onSeek(node);
      });
      rail.appendChild(pin);
    }
    trackEl.appendChild(rail);
  }

  if (treeEl) {
    treeEl.replaceChildren();
    for (const node of model.nodes) {
      const row = make('div', `${prefix}-row ${prefix}-kind-${node.kind}`);
      row.appendChild(make('span', `${prefix}-dot`));

      const btn = make(
        'button',
        node.primary ? `${prefix}-node ${prefix}-node-primary` : `${prefix}-node`
      );
      btn.type = 'button';
      btn.dataset.tlKind = node.kind;
      btn.dataset.timeSec = String(node.timeSec);
      btn.appendChild(make('span', `${prefix}-time`, formatTimestamp(node.timeSec)));
      btn.appendChild(make('span', `${prefix}-label`, node.label));
      if (model.totalDurationSec > 0) {
        btn.appendChild(make('span', `${prefix}-pct`, `${node.pct}%`));
      }
      btn.addEventListener('click', () => {
        if (typeof onSeek === 'function') onSeek(node);
      });
      row.appendChild(btn);
      treeEl.appendChild(row);
    }
  }
}

/**
 * Normalize either a full local record or compact sync record ({t, f, i, ia, d, u, n})
 * into the canonical local record schema.
 * @param {Object|null} raw
 * @param {string} [videoId]
 * @returns {Object|null}
 */
export function normalizeVideoRecord(raw, videoId) {
  if (!raw || typeof raw !== 'object') return null;
  const resolvedId = String(raw.videoId || videoId || '').trim();
  if (!resolvedId) return null;

  const isCompact = raw.t !== undefined || raw.u !== undefined || raw.n !== undefined;
  const lastTimeSec = toFiniteNonNegative(isCompact ? raw.t : raw.lastTimeSec, 0);
  const furthestTimeSec = Math.max(
    lastTimeSec,
    toFiniteNonNegative(isCompact ? raw.f : raw.furthestTimeSec, 0)
  );
  const lastInteractionTimeSec = toFiniteNonNegative(
    isCompact ? raw.i : raw.lastInteractionTimeSec,
    0
  );
  const lastInteractionAt = toFiniteNonNegative(isCompact ? raw.ia : raw.lastInteractionAt, 0);
  const durationSec = toFiniteNonNegative(isCompact ? raw.d : raw.durationSec, 0);
  const updatedAt = toFiniteNonNegative(isCompact ? raw.u : raw.updatedAt, 0);
  const createdAt = toFiniteNonNegative(raw.createdAt, updatedAt);
  const rawTitle = isCompact ? raw.n : raw.title;
  const title = typeof rawTitle === 'string' ? rawTitle.slice(0, 120) : '';
  const channelName = typeof raw.channelName === 'string' ? raw.channelName.slice(0, 100) : '';
  const playbackRate = sanitizePlaybackRate(isCompact ? raw.r : raw.playbackRate);

  const checkpoints = Array.isArray(raw.checkpoints)
    ? raw.checkpoints
        .filter((c) => c && Number.isFinite(Number(c.timeSec)) && Number(c.timeSec) >= 0)
        .map((c) => ({
          timeSec: Math.round(Number(c.timeSec)),
          savedAt: toFiniteNonNegative(c.savedAt, updatedAt),
        }))
        .slice(-MAX_CHECKPOINTS)
    : [];

  const bookmarks = Array.isArray(raw.bookmarks)
    ? raw.bookmarks
        .map((b, idx) => {
          if (typeof b === 'number' && Number.isFinite(b) && b >= 0) {
            const safeSec = Math.round(b);
            return {
              id: `bm_${safeSec}_${idx}`,
              timeSec: safeSec,
              label: '',
              createdAt: updatedAt,
            };
          }
          if (b && Number.isFinite(Number(b.timeSec)) && Number(b.timeSec) >= 0) {
            const safeSec = Math.round(Number(b.timeSec));
            return {
              id: String(b.id || `bm_${safeSec}_${idx}`),
              timeSec: safeSec,
              label: typeof b.label === 'string' ? b.label.slice(0, 80) : '',
              createdAt: toFiniteNonNegative(b.createdAt, updatedAt),
            };
          }
          return null;
        })
        .filter(Boolean)
        .slice(-MAX_BOOKMARKS_PER_VIDEO)
    : [];

  return {
    videoId: resolvedId,
    title,
    channelName,
    playbackRate,
    durationSec,
    lastTimeSec,
    furthestTimeSec,
    lastInteractionTimeSec,
    lastInteractionAt,
    checkpoints,
    bookmarks,
    updatedAt,
    createdAt,
  };
}

function mergeArrayByKey(listA, listB, getKey, sortFn, cap) {
  const map = new Map();
  for (const item of [...(listA || []), ...(listB || [])]) {
    if (!item) continue;
    const key = getKey(item);
    const prev = map.get(key);
    if (!prev || (item.savedAt || item.createdAt || 0) >= (prev.savedAt || prev.createdAt || 0)) {
      map.set(key, item);
    }
  }
  const merged = Array.from(map.values()).sort(sortFn);
  return merged.length > cap ? merged.slice(-cap) : merged;
}

/**
 * Merge local and sync records for the same videoId cleanly.
 * @param {Object|null} localRec
 * @param {Object|null} syncRec
 * @param {string} [videoId]
 * @returns {Object|null}
 */
export function mergeRecords(localRec, syncRec, videoId = '') {
  const fallbackId = videoId || localRec?.videoId || syncRec?.videoId || '';
  const a = normalizeVideoRecord(localRec, fallbackId);
  const b = normalizeVideoRecord(syncRec, fallbackId);
  if (!a) return b;
  if (!b) return a;

  const preferB = b.updatedAt > a.updatedAt;
  const primary = preferB ? b : a;
  const secondary = preferB ? a : b;

  let interactionSource = a;
  if (
    b.lastInteractionAt > a.lastInteractionAt ||
    (b.lastInteractionAt === a.lastInteractionAt &&
      b.lastInteractionTimeSec > a.lastInteractionTimeSec)
  ) {
    interactionSource = b;
  }

  return {
    videoId: primary.videoId,
    title: primary.title || secondary.title || '',
    channelName: primary.channelName || secondary.channelName || '',
    playbackRate: primary.playbackRate ?? secondary.playbackRate ?? null,
    durationSec: Math.max(a.durationSec, b.durationSec),
    lastTimeSec: primary.lastTimeSec,
    furthestTimeSec: Math.max(a.furthestTimeSec, b.furthestTimeSec),
    lastInteractionTimeSec: interactionSource.lastInteractionTimeSec,
    lastInteractionAt: interactionSource.lastInteractionAt,
    checkpoints: mergeArrayByKey(
      a.checkpoints,
      b.checkpoints,
      (c) => String(Math.round(c.timeSec)),
      (x, y) => x.savedAt - y.savedAt || x.timeSec - y.timeSec,
      MAX_CHECKPOINTS
    ),
    bookmarks: mergeArrayByKey(
      a.bookmarks,
      b.bookmarks,
      (bm) => bm.id || `${Math.round(bm.timeSec)}_${bm.label}`,
      (x, y) => x.timeSec - y.timeSec || x.createdAt - y.createdAt,
      MAX_BOOKMARKS_PER_VIDEO
    ),
    updatedAt: Math.max(a.updatedAt, b.updatedAt),
    createdAt:
      a.createdAt && b.createdAt ? Math.min(a.createdAt, b.createdAt) : a.createdAt || b.createdAt,
  };
}

/**
 * Deterministically resolve which timestamp to auto-seek to on video open,
 * defending against YouTube's 0:00 overwrite bug, accidental seeks, and sleep playback.
 */
export function resolveResumeTarget({
  localRecord = null,
  syncRecord = null,
  accountStartSec = 0,
  durationSec = 0,
  rewindSec = DEFAULT_RESUME_SETTINGS.rewindSec,
  minDurationSec = DEFAULT_RESUME_SETTINGS.minDurationSec,
} = {}) {
  const normLocal = normalizeVideoRecord(localRecord);
  const normSync = normalizeVideoRecord(syncRecord);
  const merged = mergeRecords(normLocal, normSync);

  const effectiveDuration = Math.max(
    toFiniteNonNegative(durationSec, 0),
    merged ? merged.durationSec : 0
  );
  const safeRewind = toFiniteNonNegative(rewindSec, DEFAULT_RESUME_SETTINGS.rewindSec);
  const safeMinDur = toFiniteNonNegative(minDurationSec, DEFAULT_RESUME_SETTINGS.minDurationSec);

  const emptyResult = (mergedRec) => ({
    shouldResume: false,
    targetSec: 0,
    rawTargetSec: 0,
    source: 'none',
    mergedRecord: mergedRec,
    alternatives: {
      lastSec: null,
      furthestSec: null,
      lastInteractionSec: null,
      accountSec: null,
    },
  });

  if (effectiveDuration > 0 && effectiveDuration < safeMinDur) {
    return emptyResult(merged);
  }

  const acct =
    Number.isFinite(Number(accountStartSec)) && Number(accountStartSec) > 0
      ? Number(accountStartSec)
      : 0;
  const localSec = merged ? merged.lastTimeSec : 0;
  const storedFurthestSec = merged ? Math.max(merged.furthestTimeSec || 0, localSec) : 0;

  let rawTargetSec = 0;
  let source = 'none';

  if (storedFurthestSec >= 5 && acct > storedFurthestSec + 15) {
    rawTargetSec = acct;
    source = 'youtube-account';
  } else if (storedFurthestSec >= 5) {
    rawTargetSec = storedFurthestSec;
    if (normLocal && (!normSync || normLocal.updatedAt >= normSync.updatedAt)) {
      source = 'local';
    } else {
      source = 'sync';
    }
  } else if (acct >= 5) {
    rawTargetSec = acct;
    source = 'youtube-account';
  } else {
    return emptyResult(merged);
  }

  if (effectiveDuration > 10 && rawTargetSec >= effectiveDuration - 5) {
    rawTargetSec = Math.max(0, effectiveDuration - safeRewind);
  }

  const targetSec = Math.max(0, Math.floor(rawTargetSec - safeRewind));
  const shouldResume = rawTargetSec >= 5 && targetSec >= 0;

  const bestFurthestSec = Math.max(storedFurthestSec, acct);

  const lastSec = localSec >= 5 ? Math.floor(localSec) : null;

  const furthestSec = bestFurthestSec >= 5 ? Math.floor(bestFurthestSec) : null;

  const lastInteractionSec =
    merged && merged.lastInteractionTimeSec >= 5 ? Math.floor(merged.lastInteractionTimeSec) : null;

  const accountSec = acct >= 5 && Math.abs(acct - rawTargetSec) >= 15 ? Math.floor(acct) : null;

  return {
    shouldResume,
    targetSec,
    rawTargetSec: Math.floor(rawTargetSec),
    source,
    mergedRecord: merged,
    alternatives: {
      lastSec,
      furthestSec,
      lastInteractionSec,
      accountSec,
    },
  };
}

/**
 * Keep only the most recently updated records.
 *
 * With only `maxEntries`, a single combined cap applies (used for sync).
 * When `maxBookmarked` is provided, videos that have bookmarks live in their
 * own pool with a separate cap, so heavy watch history never evicts bookmarks.
 * @param {Object} mapObj
 * @param {number} [maxEntries] cap for plain history (or combined cap)
 * @param {number} [maxBookmarked] separate cap for videos with bookmarks
 * @returns {Object}
 */
export function pruneRecordsMap(mapObj, maxEntries = MAX_LOCAL_VIDEOS, maxBookmarked) {
  if (!mapObj || typeof mapObj !== 'object') return {};
  const entries = Object.entries(mapObj)
    .map(([id, rec]) => [id, normalizeVideoRecord(rec, id)])
    .filter(([, rec]) => Boolean(rec));

  entries.sort((a, b) => b[1].updatedAt - a[1].updatedAt);

  let kept;
  if (maxBookmarked === undefined) {
    kept = entries.slice(0, Math.max(0, maxEntries));
  } else {
    const bookmarked = entries.filter(([, rec]) => rec.bookmarks.length > 0);
    const plain = entries.filter(([, rec]) => rec.bookmarks.length === 0);
    kept = [
      ...bookmarked.slice(0, Math.max(0, maxBookmarked)),
      ...plain.slice(0, Math.max(0, maxEntries)),
    ];
  }

  const out = {};
  for (const [id, rec] of kept) {
    out[id] = rec;
  }
  return out;
}

function sanitizeLimit(val, allowed, fallback) {
  const n = Number(val);
  return allowed.includes(n) ? n : fallback;
}

/**
 * Build a quota-safe compact sync payload (<= MAX_SYNC_VIDEOS and <= MAX_SYNC_BYTES).
 * @param {Object} localMap
 * @param {number} [maxEntries]
 * @returns {Object}
 */
export function buildCompactSyncMap(localMap, maxEntries = MAX_SYNC_VIDEOS) {
  const pruned = pruneRecordsMap(localMap, maxEntries);
  const sortedIds = Object.keys(pruned).sort(
    (a, b) => (pruned[b].updatedAt || 0) - (pruned[a].updatedAt || 0)
  );

  const compact = {};
  for (const id of sortedIds) {
    const rec = pruned[id];
    compact[id] = {
      t: Math.round(rec.lastTimeSec),
      f: Math.round(rec.furthestTimeSec),
      i: Math.round(rec.lastInteractionTimeSec),
      ia: Math.round(rec.lastInteractionAt),
      d: Math.round(rec.durationSec),
      u: Math.round(rec.updatedAt),
      n: (rec.title || '').slice(0, 50),
      ...(rec.playbackRate && rec.playbackRate !== 1 ? { r: rec.playbackRate } : {}),
    };
  }

  // Enforce strict per-item quota margin for storage.sync (~8 KB cap)
  while (sortedIds.length > 0 && measureUtf8Bytes(JSON.stringify(compact)) > MAX_SYNC_BYTES) {
    const oldestId = sortedIds.pop();
    delete compact[oldestId];
  }

  return compact;
}

function buildIndexEntry(rec) {
  return {
    u: Math.round(toFiniteNonNegative(rec?.updatedAt, 0)),
    d: Math.round(toFiniteNonNegative(rec?.durationSec, 0)),
    l: Math.round(toFiniteNonNegative(rec?.lastTimeSec, 0)),
    f: Math.round(toFiniteNonNegative(rec?.furthestTimeSec, 0)),
    b: Array.isArray(rec?.bookmarks) ? rec.bookmarks.length : 0,
    t: typeof rec?.title === 'string' ? rec.title.slice(0, 120) : '',
    c: typeof rec?.channelName === 'string' ? rec.channelName.slice(0, 100) : '',
  };
}

function normalizeIndex(raw) {
  const out = { v: 2, entries: {} };
  if (!raw || typeof raw !== 'object' || !raw.entries || typeof raw.entries !== 'object') {
    return out;
  }
  for (const [id, e] of Object.entries(raw.entries)) {
    if (!id || !e || typeof e !== 'object') continue;
    out.entries[id] = {
      u: Math.round(toFiniteNonNegative(e.u, 0)),
      d: Math.round(toFiniteNonNegative(e.d, 0)),
      l: Math.round(toFiniteNonNegative(e.l, 0)),
      f: Math.round(toFiniteNonNegative(e.f, 0)),
      b: Math.max(0, Math.floor(Number(e.b) || 0)),
      t: typeof e.t === 'string' ? e.t.slice(0, 120) : '',
      c: typeof e.c === 'string' ? e.c.slice(0, 100) : '',
    };
  }
  return out;
}

function pruneIndexEntries(
  index,
  historyLimit = MAX_LOCAL_VIDEOS,
  bookmarkedLimit = MAX_BOOKMARKED_VIDEOS
) {
  const entries = Object.entries(index?.entries || {});
  entries.sort((a, b) => (b[1]?.u || 0) - (a[1]?.u || 0));

  const bookmarked = entries.filter(([, e]) => (e?.b || 0) > 0);
  const plain = entries.filter(([, e]) => (e?.b || 0) === 0);

  const keptBookmarked = bookmarked.slice(0, Math.max(0, bookmarkedLimit));
  const keptPlain = plain.slice(0, Math.max(0, historyLimit));
  const keptSet = new Set([...keptBookmarked.map(([id]) => id), ...keptPlain.map(([id]) => id)]);

  const nextEntries = {};
  const evictedIds = [];
  for (const [id, entry] of entries) {
    if (keptSet.has(id)) {
      nextEntries[id] = entry;
    } else {
      evictedIds.push(id);
    }
  }
  return { nextIndex: { v: 2, entries: nextEntries }, evictedIds };
}

async function getRetentionLimits() {
  let historyLimit = MAX_LOCAL_VIDEOS;
  let bookmarkedLimit = MAX_BOOKMARKED_VIDEOS;
  try {
    const settings = await PlaybackResumeStore.getSettings();
    historyLimit = sanitizeLimit(settings.historyLimit, RESUME_HISTORY_LIMIT_OPTIONS, historyLimit);
    bookmarkedLimit = sanitizeLimit(
      settings.bookmarkedLimit,
      RESUME_BOOKMARKED_LIMIT_OPTIONS,
      bookmarkedLimit
    );
  } catch {
    // Fall back to defaults
  }
  return { historyLimit, bookmarkedLimit };
}

async function migrateLegacyData(local, legacyMap, existingIndexRaw) {
  if (!local || !legacyMap || typeof legacyMap !== 'object') {
    return { migratedCount: 0, index: normalizeIndex(existingIndexRaw), recordsById: {} };
  }
  if (inFlightMigration) return inFlightMigration;

  const task = (async () => {
    let baseIndexRaw = existingIndexRaw;
    if (baseIndexRaw === undefined) {
      try {
        const idxRes = await local.get([RESUME_INDEX_KEY]);
        baseIndexRaw = idxRes?.[RESUME_INDEX_KEY];
      } catch {
        baseIndexRaw = null;
      }
    }
    const index = normalizeIndex(baseIndexRaw);

    const legacyIds = Object.keys(legacyMap);
    const existingV2Map = {};
    if (legacyIds.length > 0 && Object.keys(index.entries).length > 0) {
      const overlapKeys = legacyIds.filter((id) => id in index.entries).map(resumeVideoKey);
      if (overlapKeys.length > 0) {
        try {
          const existingRes = await local.get(overlapKeys);
          for (const id of legacyIds) {
            const k = resumeVideoKey(id);
            if (existingRes?.[k]) existingV2Map[id] = existingRes[k];
          }
        } catch {
          // Proceed with legacy records
        }
      }
    }

    const toWrite = {};
    const recordsById = {};
    let migratedCount = 0;

    for (const [id, raw] of Object.entries(legacyMap)) {
      const normLegacy = normalizeVideoRecord(raw, id);
      if (!normLegacy) continue;
      const merged = existingV2Map[id]
        ? mergeRecords(normalizeVideoRecord(existingV2Map[id], id), normLegacy, id)
        : normLegacy;
      if (!merged) continue;
      toWrite[resumeVideoKey(id)] = merged;
      recordsById[id] = merged;
      index.entries[id] = buildIndexEntry(merged);
      migratedCount++;
    }

    if (migratedCount > 0 || Object.keys(index.entries).length > 0) {
      toWrite[RESUME_INDEX_KEY] = index;
      await local.set(toWrite);
    }
    await local.remove([RESUME_STORAGE_KEY]).catch(() => {});

    if (migratedCount > 0) {
      Logger.info('ResumeStore', 'Migrated legacy resume map to per-video keys', {
        migratedCount,
      });
    }
    return { migratedCount, index, recordsById };
  })();

  inFlightMigration = task;
  try {
    return await task;
  } finally {
    if (inFlightMigration === task) {
      inFlightMigration = null;
    }
  }
}

async function readSyncMap(sync) {
  if (!sync || isSyncBackedOff()) return {};
  try {
    const res = await runSyncIo(() => sync.get([RESUME_SYNC_KEY]), 'storage.sync.get');
    if (res && res[RESUME_SYNC_KEY] && typeof res[RESUME_SYNC_KEY] === 'object') {
      return { ...res[RESUME_SYNC_KEY] };
    }
  } catch (e) {
    if (!isExtensionContextInvalidated(e)) {
      Logger.warn('ResumeStore', 'Failed reading sync resume map', { error: e?.message });
    }
  }
  return {};
}

async function readLocalVideoAndIndex(local, videoId) {
  let localRaw = null;
  let index = { v: 2, entries: {} };
  if (!local) return { localRaw, index };

  const vKey = resumeVideoKey(videoId);
  try {
    const res = await local.get([vKey, RESUME_INDEX_KEY, RESUME_STORAGE_KEY]);
    if (res && res[RESUME_STORAGE_KEY] && typeof res[RESUME_STORAGE_KEY] === 'object') {
      const migrated = await migrateLegacyData(
        local,
        res[RESUME_STORAGE_KEY],
        res[RESUME_INDEX_KEY]
      );
      index = migrated.index;
      localRaw = migrated.recordsById[videoId] || res?.[vKey] || null;
    } else {
      localRaw = res?.[vKey] || null;
      index = normalizeIndex(res?.[RESUME_INDEX_KEY]);
    }
  } catch (e) {
    if (isExtensionContextInvalidated(e)) throw e;
    Logger.warn('ResumeStore', 'Failed reading local video record', { error: e?.message });
    devWarn('[YouSub] ResumeStore: Failed reading local video record:', e);
  }
  return { localRaw, index };
}

async function readLocalIndex(local) {
  if (!local) return { v: 2, entries: {} };
  try {
    const res = await local.get([RESUME_INDEX_KEY, RESUME_STORAGE_KEY]);
    if (res && res[RESUME_STORAGE_KEY] && typeof res[RESUME_STORAGE_KEY] === 'object') {
      const migrated = await migrateLegacyData(
        local,
        res[RESUME_STORAGE_KEY],
        res[RESUME_INDEX_KEY]
      );
      return migrated.index;
    }
    return normalizeIndex(res?.[RESUME_INDEX_KEY]);
  } catch (e) {
    if (!isExtensionContextInvalidated(e)) {
      Logger.warn('ResumeStore', 'Failed reading local resume index', { error: e?.message });
      devWarn('[YouSub] ResumeStore: Failed reading local index:', e);
    }
    return { v: 2, entries: {} };
  }
}

async function readLocalRecordsByIds(local, ids) {
  const out = {};
  if (!local || !Array.isArray(ids) || ids.length === 0) return out;
  const keys = ids.map(resumeVideoKey);
  try {
    const res = await local.get(keys);
    for (const id of ids) {
      const raw = res?.[resumeVideoKey(id)];
      if (raw) out[id] = raw;
    }
  } catch (e) {
    if (!isExtensionContextInvalidated(e)) {
      Logger.warn('ResumeStore', 'Failed reading local video batch', { error: e?.message });
    }
  }
  return out;
}

async function flushSyncFromIndex(
  local,
  sync,
  index,
  syncMap = {},
  { currentRecord = null, excludeVideoId = null } = {}
) {
  if (!sync || isSyncBackedOff()) return;
  try {
    const sortedLocalIds = Object.entries(index?.entries || {})
      .sort((a, b) => (b[1]?.u || 0) - (a[1]?.u || 0))
      .map(([id]) => id)
      .filter((id) => !excludeVideoId || id !== excludeVideoId);

    const topIds = sortedLocalIds.slice(0, MAX_SYNC_VIDEOS);
    if (
      currentRecord?.videoId &&
      currentRecord.videoId !== excludeVideoId &&
      !topIds.includes(currentRecord.videoId)
    ) {
      topIds.unshift(currentRecord.videoId);
    }

    const idsToRead = topIds.filter((id) => id !== currentRecord?.videoId);
    const localBatch = await readLocalRecordsByIds(local, idsToRead);
    if (currentRecord?.videoId && currentRecord.videoId !== excludeVideoId) {
      localBatch[currentRecord.videoId] = currentRecord;
    }

    const combinedForSync = {};
    const allIds = new Set([...Object.keys(syncMap || {}), ...Object.keys(localBatch)]);
    for (const id of allIds) {
      if (excludeVideoId && id === excludeVideoId) continue;
      const merged = mergeRecords(
        normalizeVideoRecord(localBatch[id], id),
        normalizeVideoRecord(syncMap?.[id], id),
        id
      );
      if (merged) combinedForSync[id] = merged;
    }
    const compactSync = buildCompactSyncMap(combinedForSync, MAX_SYNC_VIDEOS);
    await runSyncIo(() => sync.set({ [RESUME_SYNC_KEY]: compactSync }), 'storage.sync.set');
    lastSyncFlushAt = Date.now();
  } catch (e) {
    if (!isExtensionContextInvalidated(e)) {
      Logger.warn('ResumeStore', 'storage.sync flush failed (continuing with local)', {
        error: e?.message,
      });
    }
  }
}

async function persistSingleVideoWrite({
  local,
  sync,
  videoId,
  record,
  index,
  syncMap = {},
  forceIndexUpdate = false,
  forceSyncFlush = false,
  syncEnabled = true,
}) {
  const vKey = resumeVideoKey(videoId);
  const prevIdx = index.entries[videoId] || null;
  const nextEntry = buildIndexEntry(record);
  const isFirstEntry = !prevIdx;
  const metadataOrBookmarksChanged =
    !prevIdx ||
    prevIdx.t !== nextEntry.t ||
    prevIdx.c !== nextEntry.c ||
    prevIdx.d !== nextEntry.d ||
    prevIdx.b !== nextEntry.b;

  const shouldUpdateIndex = Boolean(
    forceIndexUpdate || forceSyncFlush || isFirstEntry || metadataOrBookmarksChanged
  );

  let nextIndex = index;
  if (local) {
    if (shouldUpdateIndex) {
      const draftIndex = {
        v: 2,
        entries: {
          ...index.entries,
          [videoId]: nextEntry,
        },
      };
      const { historyLimit, bookmarkedLimit } = await getRetentionLimits();
      const pruned = pruneIndexEntries(draftIndex, historyLimit, bookmarkedLimit);
      nextIndex = pruned.nextIndex;
      await local.set({
        [vKey]: record,
        [RESUME_INDEX_KEY]: nextIndex,
      });
      if (pruned.evictedIds.length > 0) {
        await local.remove(pruned.evictedIds.map(resumeVideoKey)).catch(() => {});
      }
    } else {
      // Routine 3s timeupdate: write ONLY the single per-video key (~350-500 bytes).
      await local.set({ [vKey]: record });
    }
  }

  const now = Date.now();
  if (
    sync &&
    syncEnabled &&
    (forceSyncFlush || now - lastSyncFlushAt >= SYNC_FLUSH_MIN_INTERVAL_MS)
  ) {
    await flushSyncFromIndex(local, sync, nextIndex, syncMap, { currentRecord: record });
  }
}

export const PlaybackResumeStore = {
  async ensureMigrated() {
    const { local } = getStorageRoots();
    if (!local || isExtensionContextInvalidated()) return false;
    try {
      const res = await local.get([RESUME_STORAGE_KEY, RESUME_INDEX_KEY]);
      if (res && res[RESUME_STORAGE_KEY] && typeof res[RESUME_STORAGE_KEY] === 'object') {
        await migrateLegacyData(local, res[RESUME_STORAGE_KEY], res[RESUME_INDEX_KEY]);
        return true;
      }
    } catch (e) {
      if (!isExtensionContextInvalidated(e)) {
        Logger.warn('ResumeStore', 'Migration check failed', { error: e?.message });
      }
    }
    return false;
  },

  async getSettings() {
    const { local } = getStorageRoots();
    if (!local || isExtensionContextInvalidated()) return { ...DEFAULT_RESUME_SETTINGS };
    try {
      const res = await local.get([RESUME_SETTINGS_KEY]);
      const saved = res && res[RESUME_SETTINGS_KEY];
      return {
        ...DEFAULT_RESUME_SETTINGS,
        ...(saved && typeof saved === 'object' ? saved : {}),
      };
    } catch (e) {
      if (!isExtensionContextInvalidated(e)) {
        Logger.warn('ResumeStore', 'Failed loading resume settings', { error: e?.message });
      }
      return { ...DEFAULT_RESUME_SETTINGS };
    }
  },

  async saveSettings(partial) {
    const current = await this.getSettings();
    const next = {
      ...current,
      ...(partial && typeof partial === 'object' ? partial : {}),
    };
    next.enabled = next.enabled !== false;
    next.syncEnabled = next.syncEnabled !== false;
    next.preventCompletionReset = next.preventCompletionReset !== false;
    next.rememberPlaybackSpeed = next.rememberPlaybackSpeed !== false;
    next.rewindSec = toFiniteNonNegative(next.rewindSec, DEFAULT_RESUME_SETTINGS.rewindSec);
    next.minDurationSec = toFiniteNonNegative(
      next.minDurationSec,
      DEFAULT_RESUME_SETTINGS.minDurationSec
    );
    next.historyLimit = sanitizeLimit(
      next.historyLimit,
      RESUME_HISTORY_LIMIT_OPTIONS,
      DEFAULT_RESUME_SETTINGS.historyLimit
    );
    next.bookmarkedLimit = sanitizeLimit(
      next.bookmarkedLimit,
      RESUME_BOOKMARKED_LIMIT_OPTIONS,
      DEFAULT_RESUME_SETTINGS.bookmarkedLimit
    );

    const { local } = getStorageRoots();
    if (local) {
      await local.set({ [RESUME_SETTINGS_KEY]: next });
    }
    return next;
  },

  async getVideoRecord(videoId) {
    if (!videoId) return { localRecord: null, syncRecord: null, mergedRecord: null };
    const { local, sync } = getStorageRoots();
    let localRaw = null;
    if (local) {
      try {
        const vKey = resumeVideoKey(videoId);
        const res = await local.get([vKey, RESUME_STORAGE_KEY]);
        if (res && res[RESUME_STORAGE_KEY] && typeof res[RESUME_STORAGE_KEY] === 'object') {
          const migrated = await migrateLegacyData(local, res[RESUME_STORAGE_KEY]);
          localRaw = migrated.recordsById[videoId] || res?.[vKey] || null;
        } else {
          localRaw = res?.[vKey] || null;
        }
      } catch (e) {
        if (!isExtensionContextInvalidated(e)) {
          Logger.warn('ResumeStore', 'Failed reading local video record', { error: e?.message });
          devWarn('[YouSub] ResumeStore: Failed reading local video record:', e);
        }
      }
    }

    const syncMap = await readSyncMap(sync);
    const localRecord = normalizeVideoRecord(localRaw, videoId);
    const syncRecord = normalizeVideoRecord(syncMap[videoId], videoId);
    const mergedRecord = mergeRecords(localRecord, syncRecord, videoId);
    return { localRecord, syncRecord, mergedRecord };
  },

  async updateProgress(
    videoId,
    {
      currentTimeSec = 0,
      durationSec = 0,
      title = '',
      channelName = '',
      isUserInteraction = false,
      allowResetToZero = false,
      forceSyncFlush = false,
      syncEnabled = true,
    } = {}
  ) {
    if (!videoId) return null;
    if (isExtensionContextInvalidated()) {
      throw new Error('Extension context invalidated');
    }

    return enqueueWrite(async () => {
      const { local, sync } = getStorageRoots();
      const { localRaw, index } = await readLocalVideoAndIndex(local, videoId);
      const now = Date.now();
      const needsSyncFlush = Boolean(
        sync &&
        syncEnabled &&
        (forceSyncFlush || now - lastSyncFlushAt >= SYNC_FLUSH_MIN_INTERVAL_MS)
      );
      const syncMap = sync && (needsSyncFlush || !localRaw) ? await readSyncMap(sync) : {};

      const prev = mergeRecords(
        normalizeVideoRecord(localRaw, videoId),
        normalizeVideoRecord(syncMap[videoId], videoId),
        videoId
      );

      const safeCurrent = toFiniteNonNegative(currentTimeSec, 0);
      const safeDuration = toFiniteNonNegative(durationSec, prev?.durationSec || 0);

      // Anti-zero-overwrite guard: block accidental 0:00..4s overwrites when substantial progress exists
      if (!allowResetToZero && prev && prev.lastTimeSec >= 15 && safeCurrent < 5) {
        Logger.debug('ResumeStore', '[ANTI_ZERO_LOCK] Preserved saved position against <5s write', {
          videoId,
          preservedSec: prev.lastTimeSec,
          ignoredSec: safeCurrent,
        });
        return prev;
      }

      const base = prev || {
        videoId,
        title: '',
        channelName: '',
        playbackRate: null,
        durationSec: 0,
        lastTimeSec: 0,
        furthestTimeSec: 0,
        lastInteractionTimeSec: 0,
        lastInteractionAt: 0,
        checkpoints: [],
        bookmarks: [],
        updatedAt: now,
        createdAt: now,
      };

      const nextTitle =
        typeof title === 'string' && title.trim() ? title.trim().slice(0, 120) : base.title;
      const nextChannel =
        typeof channelName === 'string' && channelName.trim()
          ? channelName.trim().slice(0, 100)
          : base.channelName || '';
      const nextDuration = Math.max(base.durationSec || 0, safeDuration);
      const nextFurthest = Math.max(base.furthestTimeSec || 0, safeCurrent);

      let nextInteractionTimeSec = base.lastInteractionTimeSec || 0;
      let nextInteractionAt = base.lastInteractionAt || 0;
      if (isUserInteraction && (safeCurrent >= 5 || allowResetToZero)) {
        nextInteractionTimeSec = safeCurrent;
        nextInteractionAt = now;
      }

      const checkpoints = Array.isArray(base.checkpoints) ? base.checkpoints.slice() : [];
      const lastCp = checkpoints.length > 0 ? checkpoints[checkpoints.length - 1] : null;
      if (
        safeCurrent >= 60 &&
        (!lastCp || Math.abs(safeCurrent - lastCp.timeSec) >= CHECKPOINT_INTERVAL_SEC)
      ) {
        checkpoints.push({ timeSec: Math.round(safeCurrent), savedAt: now });
        while (checkpoints.length > MAX_CHECKPOINTS) {
          checkpoints.shift();
        }
      }

      const updated = {
        ...base,
        videoId,
        title: nextTitle,
        channelName: nextChannel,
        durationSec: nextDuration,
        lastTimeSec: safeCurrent,
        furthestTimeSec: nextFurthest,
        lastInteractionTimeSec: nextInteractionTimeSec,
        lastInteractionAt: nextInteractionAt,
        checkpoints,
        bookmarks: Array.isArray(base.bookmarks) ? base.bookmarks.slice() : [],
        updatedAt: now,
        createdAt: base.createdAt || now,
      };

      await persistSingleVideoWrite({
        local,
        sync,
        videoId,
        record: updated,
        index,
        syncMap,
        forceIndexUpdate: false,
        forceSyncFlush,
        syncEnabled,
      });
      return updated;
    });
  },

  async addBookmark(
    videoId,
    { timeSec = 0, label = '', title = '', channelName = '', durationSec = 0 } = {}
  ) {
    if (!videoId) return null;

    return enqueueWrite(async () => {
      const { local, sync } = getStorageRoots();
      const { localRaw, index } = await readLocalVideoAndIndex(local, videoId);
      const syncMap = await readSyncMap(sync);
      const prev = mergeRecords(
        normalizeVideoRecord(localRaw, videoId),
        normalizeVideoRecord(syncMap[videoId], videoId),
        videoId
      );

      const now = Date.now();
      const safeTime = Math.round(toFiniteNonNegative(timeSec, 0));
      const cleanLabel =
        typeof label === 'string' && label.trim()
          ? label.trim().slice(0, 80)
          : `Bookmark ${formatTimestamp(safeTime)}`;

      const base = prev || {
        videoId,
        title: typeof title === 'string' ? title.trim().slice(0, 120) : '',
        channelName: typeof channelName === 'string' ? channelName.trim().slice(0, 100) : '',
        playbackRate: null,
        durationSec: toFiniteNonNegative(durationSec, 0),
        lastTimeSec: safeTime,
        furthestTimeSec: safeTime,
        lastInteractionTimeSec: safeTime,
        lastInteractionAt: now,
        checkpoints: [],
        bookmarks: [],
        updatedAt: now,
        createdAt: now,
      };

      const bookmarks = Array.isArray(base.bookmarks) ? base.bookmarks.slice() : [];
      bookmarks.push({
        id: `bm_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        timeSec: safeTime,
        label: cleanLabel,
        createdAt: now,
      });
      bookmarks.sort((a, b) => a.timeSec - b.timeSec || a.createdAt - b.createdAt);
      while (bookmarks.length > MAX_BOOKMARKS_PER_VIDEO) {
        bookmarks.shift();
      }

      const updated = {
        ...base,
        title:
          (typeof title === 'string' && title.trim() ? title.trim().slice(0, 120) : base.title) ||
          '',
        durationSec: Math.max(base.durationSec || 0, toFiniteNonNegative(durationSec, 0)),
        bookmarks,
        updatedAt: now,
      };

      await persistSingleVideoWrite({
        local,
        sync,
        videoId,
        record: updated,
        index,
        syncMap,
        forceIndexUpdate: true,
        forceSyncFlush: true,
        syncEnabled: true,
      });
      Logger.info('ResumeStore', 'Bookmark added', {
        videoId,
        timeSec: safeTime,
        label: cleanLabel,
      });
      return updated;
    });
  },

  async removeBookmark(videoId, bookmarkId) {
    if (!videoId || !bookmarkId) return null;

    return enqueueWrite(async () => {
      const { local, sync } = getStorageRoots();
      const { localRaw, index } = await readLocalVideoAndIndex(local, videoId);
      const syncMap = await readSyncMap(sync);
      const prev = mergeRecords(
        normalizeVideoRecord(localRaw, videoId),
        normalizeVideoRecord(syncMap[videoId], videoId),
        videoId
      );
      if (!prev) return null;

      const updated = {
        ...prev,
        bookmarks: prev.bookmarks.filter((b) => b.id !== bookmarkId),
        updatedAt: Date.now(),
      };
      await persistSingleVideoWrite({
        local,
        sync,
        videoId,
        record: updated,
        index,
        syncMap,
        forceIndexUpdate: true,
        forceSyncFlush: true,
        syncEnabled: true,
      });
      return updated;
    });
  },

  async updateBookmarkLabel(videoId, bookmarkId, label = '') {
    if (!videoId || !bookmarkId) return null;

    return enqueueWrite(async () => {
      const { local, sync } = getStorageRoots();
      const { localRaw, index } = await readLocalVideoAndIndex(local, videoId);
      const syncMap = localRaw ? {} : await readSyncMap(sync);
      const prev = mergeRecords(
        normalizeVideoRecord(localRaw, videoId),
        normalizeVideoRecord(syncMap[videoId], videoId),
        videoId
      );
      if (!prev) return null;

      let changed = false;
      const bookmarks = prev.bookmarks.map((bm) => {
        if (bm.id !== bookmarkId) return bm;
        changed = true;
        const clean =
          typeof label === 'string' && label.trim()
            ? label.trim().slice(0, 80)
            : `Bookmark ${formatTimestamp(bm.timeSec)}`;
        return { ...bm, label: clean };
      });
      if (!changed) return prev;

      const updated = {
        ...prev,
        bookmarks,
        updatedAt: Date.now(),
      };
      await persistSingleVideoWrite({
        local,
        sync,
        videoId,
        record: updated,
        index,
        syncMap,
        forceIndexUpdate: true,
        forceSyncFlush: false,
        syncEnabled: true,
      });
      return updated;
    });
  },

  async savePlaybackSpeed(
    videoId,
    playbackRate,
    { channelName = '', title = '', durationSec = 0 } = {}
  ) {
    const safeRate = sanitizePlaybackRate(playbackRate);
    if (!videoId || safeRate === null) return null;
    if (isExtensionContextInvalidated()) {
      throw new Error('Extension context invalidated');
    }

    return enqueueWrite(async () => {
      const { local, sync } = getStorageRoots();
      const { localRaw, index } = await readLocalVideoAndIndex(local, videoId);
      const now = Date.now();
      const needsSyncFlush = Boolean(sync && now - lastSyncFlushAt >= SYNC_FLUSH_MIN_INTERVAL_MS);
      const syncMap = sync && (needsSyncFlush || !localRaw) ? await readSyncMap(sync) : {};
      const prev = mergeRecords(
        normalizeVideoRecord(localRaw, videoId),
        normalizeVideoRecord(syncMap[videoId], videoId),
        videoId
      );
      const cleanChannel =
        typeof channelName === 'string' && channelName.trim()
          ? channelName.trim().slice(0, 100)
          : prev?.channelName || '';
      const cleanTitle =
        typeof title === 'string' && title.trim() ? title.trim().slice(0, 120) : prev?.title || '';

      const base = prev || {
        videoId,
        title: cleanTitle,
        channelName: cleanChannel,
        durationSec: toFiniteNonNegative(durationSec, 0),
        lastTimeSec: 0,
        furthestTimeSec: 0,
        lastInteractionTimeSec: 0,
        lastInteractionAt: 0,
        checkpoints: [],
        bookmarks: [],
        createdAt: now,
      };

      const updated = {
        ...base,
        videoId,
        title: cleanTitle,
        channelName: cleanChannel,
        playbackRate: safeRate,
        updatedAt: now,
      };
      await persistSingleVideoWrite({
        local,
        sync,
        videoId,
        record: updated,
        index,
        syncMap,
        forceIndexUpdate: false,
        forceSyncFlush: false,
        syncEnabled: true,
      });

      const chKey = normalizeChannelKey(cleanChannel);
      if (chKey && local) {
        try {
          const res = await local.get([RESUME_CHANNEL_SPEEDS_KEY]);
          const channelMap =
            res?.[RESUME_CHANNEL_SPEEDS_KEY] && typeof res[RESUME_CHANNEL_SPEEDS_KEY] === 'object'
              ? { ...res[RESUME_CHANNEL_SPEEDS_KEY] }
              : {};
          channelMap[chKey] = { rate: safeRate, updatedAt: now };
          const sorted = Object.entries(channelMap).sort(
            (a, b) => (b[1]?.updatedAt || 0) - (a[1]?.updatedAt || 0)
          );
          const bounded = {};
          for (const [k, v] of sorted.slice(0, MAX_CHANNEL_SPEEDS)) {
            bounded[k] = v;
          }
          await local.set({ [RESUME_CHANNEL_SPEEDS_KEY]: bounded });
        } catch {
          /* ignore channel speed persistence errors */
        }
      }

      return updated;
    });
  },

  async resolvePreferredSpeed(videoId, channelName = '') {
    if (!videoId) return null;
    const { mergedRecord } = await this.getVideoRecord(videoId);
    if (mergedRecord && mergedRecord.playbackRate !== null) {
      return mergedRecord.playbackRate;
    }

    const chKey = normalizeChannelKey(channelName || mergedRecord?.channelName || '');
    const { local } = getStorageRoots();
    if (!chKey || !local) return null;
    try {
      const res = await local.get([RESUME_CHANNEL_SPEEDS_KEY]);
      const entry = res?.[RESUME_CHANNEL_SPEEDS_KEY]?.[chKey];
      return sanitizePlaybackRate(entry?.rate);
    } catch {
      return null;
    }
  },

  async listRecentVideos(limit = 20) {
    const safeLimit = Math.max(0, Number(limit) || 0);
    if (safeLimit === 0) return [];
    const { local, sync } = getStorageRoots();
    const [index, syncMap] = await Promise.all([readLocalIndex(local), readSyncMap(sync)]);
    const allIds = Array.from(new Set([...Object.keys(index.entries), ...Object.keys(syncMap)]));
    if (allIds.length === 0) return [];

    allIds.sort((a, b) => {
      const ua = Math.max(index.entries[a]?.u || 0, syncMap[a]?.u || 0);
      const ub = Math.max(index.entries[b]?.u || 0, syncMap[b]?.u || 0);
      return ub - ua;
    });

    const candidateIds =
      safeLimit < allIds.length ? allIds.slice(0, Math.min(allIds.length, safeLimit + 20)) : allIds;
    const localIdsToFetch = candidateIds.filter((id) => id in index.entries);
    const localBatch = await readLocalRecordsByIds(local, localIdsToFetch);

    const records = [];
    for (const id of candidateIds) {
      const merged = mergeRecords(
        normalizeVideoRecord(localBatch[id], id),
        normalizeVideoRecord(syncMap[id], id),
        id
      );
      if (merged) records.push(merged);
    }

    records.sort((a, b) => b.updatedAt - a.updatedAt);
    return records.slice(0, safeLimit);
  },

  /**
   * List every video that has at least one bookmark (no limit), sorted by the
   * most recently created bookmark first. Used by the Options "Bookmarked" tab.
   * @returns {Promise<Object[]>}
   */
  async listBookmarkedVideos() {
    const { local, sync } = getStorageRoots();
    const [index, syncMap] = await Promise.all([readLocalIndex(local), readSyncMap(sync)]);

    const bookmarkedIds = new Set();
    for (const [id, entry] of Object.entries(index.entries)) {
      if ((entry?.b || 0) > 0) bookmarkedIds.add(id);
    }
    for (const [id, raw] of Object.entries(syncMap)) {
      if (Array.isArray(raw?.bookmarks) && raw.bookmarks.length > 0) {
        bookmarkedIds.add(id);
      }
    }

    const idList = Array.from(bookmarkedIds);
    if (idList.length === 0) return [];

    const localIdsToFetch = idList.filter((id) => id in index.entries);
    const localBatch = await readLocalRecordsByIds(local, localIdsToFetch);

    const records = [];
    for (const id of idList) {
      const merged = mergeRecords(
        normalizeVideoRecord(localBatch[id], id),
        normalizeVideoRecord(syncMap[id], id),
        id
      );
      if (merged && Array.isArray(merged.bookmarks) && merged.bookmarks.length > 0) {
        records.push(merged);
      }
    }

    const latestBm = (rec) =>
      rec.bookmarks.reduce((max, bm) => Math.max(max, bm.createdAt || 0), 0) || rec.updatedAt;
    return records.sort((a, b) => latestBm(b) - latestBm(a));
  },

  async clearVideoRecord(videoId) {
    if (!videoId) return;
    return enqueueWrite(async () => {
      const { local, sync } = getStorageRoots();
      const [index, syncMap] = await Promise.all([readLocalIndex(local), readSyncMap(sync)]);

      delete index.entries[videoId];
      delete syncMap[videoId];

      if (local) {
        await local.remove([resumeVideoKey(videoId)]).catch(() => {});
        if (Object.keys(index.entries).length === 0) {
          await local.remove([RESUME_INDEX_KEY]).catch(() => {});
        } else {
          await local.set({ [RESUME_INDEX_KEY]: index });
        }
      }

      if (sync) {
        await flushSyncFromIndex(local, sync, index, syncMap, { excludeVideoId: videoId });
      }
    });
  },

  /**
   * Clear plain watch history only. Videos that have bookmarks are kept intact.
   * @returns {Promise<number>} number of removed videos
   */
  async clearHistoryRecords() {
    return enqueueWrite(async () => {
      const { local, sync } = getStorageRoots();
      const [index, syncMap, settings] = await Promise.all([
        readLocalIndex(local),
        readSyncMap(sync),
        this.getSettings(),
      ]);
      const allIds = new Set([...Object.keys(index.entries), ...Object.keys(syncMap)]);
      const keptIndexEntries = {};
      const keptSync = {};
      const removedIds = [];
      let removed = 0;

      for (const id of allIds) {
        const hasLocalBm = (index.entries[id]?.b || 0) > 0;
        const hasSyncBm = Array.isArray(syncMap[id]?.bookmarks) && syncMap[id].bookmarks.length > 0;
        if (hasLocalBm || hasSyncBm) {
          if (index.entries[id]) {
            keptIndexEntries[id] = index.entries[id];
          }
          if (syncMap[id]) keptSync[id] = syncMap[id];
        } else {
          removedIds.push(id);
          removed++;
        }
      }

      if (local && removedIds.length > 0) {
        await local.remove(removedIds.map(resumeVideoKey)).catch(() => {});
      }

      const keptIdsCount = Object.keys(keptIndexEntries).length;
      const nextIndex = { v: 2, entries: keptIndexEntries };

      if (keptIdsCount === 0 && Object.keys(keptSync).length === 0) {
        if (local) await local.remove([RESUME_INDEX_KEY, RESUME_STORAGE_KEY]).catch(() => {});
        if (sync && !isSyncBackedOff()) {
          await runSyncIo(() => sync.remove([RESUME_SYNC_KEY]), 'storage.sync.remove').catch(
            () => {}
          );
        }
        lastSyncFlushAt = 0;
      } else {
        if (local) {
          await local.set({ [RESUME_INDEX_KEY]: nextIndex });
        }
        if (settings.syncEnabled === false) {
          if (sync && !isSyncBackedOff()) {
            await runSyncIo(() => sync.remove([RESUME_SYNC_KEY]), 'storage.sync.remove').catch(
              () => {}
            );
          }
        } else if (sync) {
          await flushSyncFromIndex(local, sync, nextIndex, keptSync);
        }
      }
      Logger.info('ResumeStore', 'Cleared watch history (bookmarks kept)', { removed });
      return removed;
    });
  },

  /**
   * Remove every bookmark. Playback positions stay in watch history.
   * @returns {Promise<number>} number of removed bookmarks
   */
  async clearAllBookmarks() {
    return enqueueWrite(async () => {
      const { local } = getStorageRoots();
      const index = await readLocalIndex(local);
      const bookmarkedIds = Object.entries(index.entries)
        .filter(([, entry]) => (entry?.b || 0) > 0)
        .map(([id]) => id);

      if (bookmarkedIds.length === 0) {
        Logger.info('ResumeStore', 'Cleared all bookmarks', { removed: 0 });
        return 0;
      }

      const localBatch = await readLocalRecordsByIds(local, bookmarkedIds);
      let removed = 0;
      const toWrite = {};

      for (const id of bookmarkedIds) {
        const rec = normalizeVideoRecord(localBatch[id], id);
        if (!rec) continue;
        if (rec.bookmarks.length > 0) {
          removed += rec.bookmarks.length;
          const clearedRec = { ...rec, bookmarks: [] };
          toWrite[resumeVideoKey(id)] = clearedRec;
          index.entries[id] = buildIndexEntry(clearedRec);
        } else if (index.entries[id]) {
          index.entries[id] = { ...index.entries[id], b: 0 };
        }
      }

      if (removed > 0 && local) {
        const { historyLimit, bookmarkedLimit } = await getRetentionLimits();
        const { nextIndex, evictedIds } = pruneIndexEntries(index, historyLimit, bookmarkedLimit);
        for (const evId of evictedIds) {
          delete toWrite[resumeVideoKey(evId)];
        }
        toWrite[RESUME_INDEX_KEY] = nextIndex;
        await local.set(toWrite);
        if (evictedIds.length > 0) {
          await local.remove(evictedIds.map(resumeVideoKey)).catch(() => {});
        }
      }
      Logger.info('ResumeStore', 'Cleared all bookmarks', { removed });
      return removed;
    });
  },

  async clearAllRecords() {
    return enqueueWrite(async () => {
      const { local, sync } = getStorageRoots();
      if (local) {
        const keysToRemove = new Set([
          RESUME_INDEX_KEY,
          RESUME_STORAGE_KEY,
          RESUME_CHANNEL_SPEEDS_KEY,
        ]);
        try {
          const allLocal = await local.get(null);
          if (allLocal && typeof allLocal === 'object') {
            for (const key of Object.keys(allLocal)) {
              if (key.startsWith(RESUME_VIDEO_KEY_PREFIX)) {
                keysToRemove.add(key);
              }
            }
          }
        } catch {
          const index = await readLocalIndex(local);
          for (const id of Object.keys(index.entries)) {
            keysToRemove.add(resumeVideoKey(id));
          }
        }
        await local.remove(Array.from(keysToRemove)).catch(() => {});
      }
      if (sync && !isSyncBackedOff()) {
        await runSyncIo(() => sync.remove([RESUME_SYNC_KEY]), 'storage.sync.remove').catch(
          () => {}
        );
      }
      lastSyncFlushAt = 0;
    });
  },

  resolveResumeTarget,
  buildQuickJumpPills,
  buildResumeTimelineModel,
  populateResumeTimelineDom,
  formatTimestamp,
  formatCountdown,
  SLEEP_TIMER_PRESETS,
  resumeVideoKey,
  isExtensionContextInvalidated,

  _resetInternalForTests() {
    writeQueue = Promise.resolve();
    lastSyncFlushAt = 0;
    syncBackoffUntil = 0;
    inFlightMigration = null;
  },
};

if (typeof window !== 'undefined') {
  window.YouSub = window.YouSub || {};
  window.YouSub.PlaybackResumeStore = PlaybackResumeStore;
}
