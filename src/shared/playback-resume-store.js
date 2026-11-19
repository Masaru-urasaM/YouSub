import '../shared/libs/browser-polyfill.js';
import {
  devWarn,
  RESUME_STORAGE_KEY,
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
export const SLEEP_TIMER_PRESETS = Object.freeze([15, 30, 45, 60]);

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
  const lastSec = savedLastSec > 0 ? savedLastSec : liveSec >= 5 ? liveSec : 0;
  const isLiveFallback = savedLastSec <= 0 && lastSec > 0;
  const activeSec = Math.max(0, Math.floor(Number(rec.lastInteractionTimeSec) || 0));
  const furthestSec = Math.max(0, Math.floor(Number(rec.furthestTimeSec) || 0));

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

async function readMaps() {
  const { local, sync } = getStorageRoots();
  let localMap = {};
  let syncMap = {};

  if (local) {
    try {
      const res = await local.get([RESUME_STORAGE_KEY]);
      if (res && res[RESUME_STORAGE_KEY] && typeof res[RESUME_STORAGE_KEY] === 'object') {
        localMap = res[RESUME_STORAGE_KEY];
      }
    } catch (e) {
      Logger.warn('ResumeStore', 'Failed reading local resume map', { error: e?.message });
      devWarn('[YouSub] ResumeStore: Failed reading local map:', e);
    }
  }

  if (sync) {
    try {
      const res = await sync.get([RESUME_SYNC_KEY]);
      if (res && res[RESUME_SYNC_KEY] && typeof res[RESUME_SYNC_KEY] === 'object') {
        syncMap = res[RESUME_SYNC_KEY];
      }
    } catch (e) {
      Logger.warn('ResumeStore', 'Failed reading sync resume map', { error: e?.message });
    }
  }

  return { localMap, syncMap };
}

async function persistMaps(
  localMap,
  syncMap = {},
  { forceSyncFlush = false, syncEnabled = true, excludeVideoId = null } = {}
) {
  const { local, sync } = getStorageRoots();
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
  const prunedLocal = pruneRecordsMap(localMap, historyLimit, bookmarkedLimit);

  if (local) {
    await local.set({ [RESUME_STORAGE_KEY]: prunedLocal });
  }

  const now = Date.now();
  if (
    sync &&
    syncEnabled &&
    (forceSyncFlush || now - lastSyncFlushAt >= SYNC_FLUSH_MIN_INTERVAL_MS)
  ) {
    try {
      // Preserve records synced from other devices before pruning top-N for storage.sync
      const combinedForSync = {};
      const allIds = new Set([...Object.keys(syncMap || {}), ...Object.keys(prunedLocal)]);
      for (const id of allIds) {
        if (excludeVideoId && id === excludeVideoId) continue;
        const merged = mergeRecords(
          normalizeVideoRecord(prunedLocal[id], id),
          normalizeVideoRecord(syncMap?.[id], id)
        );
        if (merged) combinedForSync[id] = merged;
      }
      const compactSync = buildCompactSyncMap(combinedForSync, MAX_SYNC_VIDEOS);
      await sync.set({ [RESUME_SYNC_KEY]: compactSync });
      lastSyncFlushAt = now;
    } catch (e) {
      Logger.warn('ResumeStore', 'storage.sync flush failed (continuing with local)', {
        error: e?.message,
      });
    }
  }

  return prunedLocal;
}

export const PlaybackResumeStore = {
  async getSettings() {
    const { local } = getStorageRoots();
    if (!local) return { ...DEFAULT_RESUME_SETTINGS };
    try {
      const res = await local.get([RESUME_SETTINGS_KEY]);
      const saved = res && res[RESUME_SETTINGS_KEY];
      return {
        ...DEFAULT_RESUME_SETTINGS,
        ...(saved && typeof saved === 'object' ? saved : {}),
      };
    } catch (e) {
      Logger.warn('ResumeStore', 'Failed loading resume settings', { error: e?.message });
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
    const { localMap, syncMap } = await readMaps();
    const localRecord = normalizeVideoRecord(localMap[videoId], videoId);
    const syncRecord = normalizeVideoRecord(syncMap[videoId], videoId);
    const mergedRecord = mergeRecords(localRecord, syncRecord);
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

    return enqueueWrite(async () => {
      const { localMap, syncMap } = await readMaps();
      const prev = mergeRecords(
        normalizeVideoRecord(localMap[videoId], videoId),
        normalizeVideoRecord(syncMap[videoId], videoId)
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

      const now = Date.now();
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

      localMap[videoId] = updated;
      await persistMaps(localMap, syncMap, { forceSyncFlush, syncEnabled });
      return updated;
    });
  },

  async addBookmark(
    videoId,
    { timeSec = 0, label = '', title = '', channelName = '', durationSec = 0 } = {}
  ) {
    if (!videoId) return null;

    return enqueueWrite(async () => {
      const { localMap, syncMap } = await readMaps();
      const prev = mergeRecords(
        normalizeVideoRecord(localMap[videoId], videoId),
        normalizeVideoRecord(syncMap[videoId], videoId)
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

      localMap[videoId] = updated;
      await persistMaps(localMap, syncMap, { forceSyncFlush: true, syncEnabled: true });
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
      const { localMap, syncMap } = await readMaps();
      const prev = mergeRecords(
        normalizeVideoRecord(localMap[videoId], videoId),
        normalizeVideoRecord(syncMap[videoId], videoId)
      );
      if (!prev) return null;

      const updated = {
        ...prev,
        bookmarks: prev.bookmarks.filter((b) => b.id !== bookmarkId),
        updatedAt: Date.now(),
      };
      localMap[videoId] = updated;
      await persistMaps(localMap, syncMap, { forceSyncFlush: true, syncEnabled: true });
      return updated;
    });
  },

  async updateBookmarkLabel(videoId, bookmarkId, label = '') {
    if (!videoId || !bookmarkId) return null;

    return enqueueWrite(async () => {
      const { localMap, syncMap } = await readMaps();
      const prev = mergeRecords(
        normalizeVideoRecord(localMap[videoId], videoId),
        normalizeVideoRecord(syncMap[videoId], videoId)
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
      localMap[videoId] = updated;
      await persistMaps(localMap, syncMap, { forceSyncFlush: false, syncEnabled: true });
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

    return enqueueWrite(async () => {
      const { localMap, syncMap } = await readMaps();
      const prev = mergeRecords(
        normalizeVideoRecord(localMap[videoId], videoId),
        normalizeVideoRecord(syncMap[videoId], videoId)
      );
      const now = Date.now();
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
      localMap[videoId] = updated;
      await persistMaps(localMap, syncMap, { forceSyncFlush: false, syncEnabled: true });

      const chKey = normalizeChannelKey(cleanChannel);
      const { local } = getStorageRoots();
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
    const { localMap, syncMap } = await readMaps();
    const allIds = new Set([...Object.keys(localMap), ...Object.keys(syncMap)]);
    const records = [];

    for (const id of allIds) {
      const merged = mergeRecords(
        normalizeVideoRecord(localMap[id], id),
        normalizeVideoRecord(syncMap[id], id)
      );
      if (merged) records.push(merged);
    }

    records.sort((a, b) => b.updatedAt - a.updatedAt);
    return records.slice(0, Math.max(0, limit));
  },

  /**
   * List every video that has at least one bookmark (no limit), sorted by the
   * most recently created bookmark first. Used by the Options "Bookmarked" tab.
   * @returns {Promise<Object[]>}
   */
  async listBookmarkedVideos() {
    const all = await this.listRecentVideos(Number.MAX_SAFE_INTEGER);
    const latestBm = (rec) =>
      rec.bookmarks.reduce((max, bm) => Math.max(max, bm.createdAt || 0), 0) || rec.updatedAt;
    return all
      .filter((rec) => Array.isArray(rec.bookmarks) && rec.bookmarks.length > 0)
      .sort((a, b) => latestBm(b) - latestBm(a));
  },

  async clearVideoRecord(videoId) {
    if (!videoId) return;
    return enqueueWrite(async () => {
      const { localMap, syncMap } = await readMaps();
      delete localMap[videoId];
      delete syncMap[videoId];
      await persistMaps(localMap, syncMap, {
        forceSyncFlush: true,
        syncEnabled: true,
        excludeVideoId: videoId,
      });
    });
  },

  /**
   * Clear plain watch history only. Videos that have bookmarks are kept intact.
   * @returns {Promise<number>} number of removed videos
   */
  async clearHistoryRecords() {
    return enqueueWrite(async () => {
      const [{ localMap, syncMap }, settings] = await Promise.all([readMaps(), this.getSettings()]);
      const allIds = new Set([...Object.keys(localMap), ...Object.keys(syncMap)]);
      const keptLocal = {};
      const keptSync = {};
      let removed = 0;
      for (const id of allIds) {
        const merged = mergeRecords(
          normalizeVideoRecord(localMap[id], id),
          normalizeVideoRecord(syncMap[id], id)
        );
        if (merged && merged.bookmarks.length > 0) {
          keptLocal[id] = merged;
          if (syncMap[id]) keptSync[id] = syncMap[id];
        } else if (merged) {
          removed++;
        }
      }
      const { local, sync } = getStorageRoots();
      if (Object.keys(keptLocal).length === 0) {
        if (local) await local.remove([RESUME_STORAGE_KEY]).catch(() => {});
        if (sync) await sync.remove([RESUME_SYNC_KEY]).catch(() => {});
        lastSyncFlushAt = 0;
      } else if (settings.syncEnabled === false) {
        if (sync) await sync.remove([RESUME_SYNC_KEY]).catch(() => {});
        await persistMaps(keptLocal, {}, { forceSyncFlush: false, syncEnabled: false });
      } else {
        await persistMaps(keptLocal, keptSync, { forceSyncFlush: true, syncEnabled: true });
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
      const { localMap, syncMap } = await readMaps();
      let removed = 0;
      const nextLocal = {};
      for (const [id, raw] of Object.entries(localMap)) {
        const rec = normalizeVideoRecord(raw, id);
        if (!rec) continue;
        if (rec.bookmarks.length > 0) {
          removed += rec.bookmarks.length;
          nextLocal[id] = { ...rec, bookmarks: [] };
        } else {
          nextLocal[id] = rec;
        }
      }
      if (removed > 0) {
        await persistMaps(nextLocal, syncMap, { forceSyncFlush: false, syncEnabled: false });
      }
      Logger.info('ResumeStore', 'Cleared all bookmarks', { removed });
      return removed;
    });
  },

  async clearAllRecords() {
    return enqueueWrite(async () => {
      const { local, sync } = getStorageRoots();
      if (local)
        await local.remove([RESUME_STORAGE_KEY, RESUME_CHANNEL_SPEEDS_KEY]).catch(() => {});
      if (sync) await sync.remove([RESUME_SYNC_KEY]).catch(() => {});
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

  _resetInternalForTests() {
    writeQueue = Promise.resolve();
    lastSyncFlushAt = 0;
  },
};

if (typeof window !== 'undefined') {
  window.YouSub = window.YouSub || {};
  window.YouSub.PlaybackResumeStore = PlaybackResumeStore;
}
