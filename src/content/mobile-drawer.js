import '../shared/libs/browser-polyfill.js';
import {
  RESUME_SETTINGS_KEY,
  RESUME_STORAGE_KEY,
  RESUME_VIDEO_KEY_PREFIX,
  RESUME_INDEX_KEY,
  RESUME_SYNC_KEY,
  FEATURE_TOGGLES_KEY,
  TRANSLATION_SOURCE_MODE_KEY,
  HIDE_SHORTS_KEY,
  SHORTS_QUALITY_KEY,
  SHORTS_QUALITY_OPTIONS,
  PANEL_ORDER_DRAWER_KEY,
} from '../shared/constants.js';
import { DEFAULT_FEATURE_TOGGLES, normalizeFeatureToggles } from '../shared/feature-toggles.js';
import { YOUSUB_PROVIDERS } from '../shared/providers-registry.js';
import {
  PlaybackResumeStore,
  buildResumeTimelineModel,
  populateResumeTimelineDom,
  formatTimestamp,
} from '../shared/playback-resume-store.js';
import { createIcon } from '../shared/ui-icons.js';
import { initSectionReorder } from '../shared/section-reorder.js';
import { DarkReaderShield } from './dark-reader-shield.js';
import { ShortsController, getWatchFallbackUrl } from './shorts-controller.js';
import { Overlay } from './overlay.js';
import { PlaybackResume } from './playback-resume.js';

export const MOBILE_FAB_POS_KEY = 'yousub_mobile_fab_pos';
const FAB_DIM_DELAY_MS = 3500;
const DRAWER_LIVE_SYNC_MS = 1500;
const FAB_MIN_TOP_PCT = 12;
const FAB_MAX_TOP_PCT = 82;
const DEFAULT_FAB_TOP_PCT = 62;
const DRAG_THRESHOLD_PX = 8;

const DRAWER_DEFAULT_SECTION_ORDER = ['subs', 'shorts', 'resume', 'tools', 'recent'];

const DEFAULT_APPEARANCE = {
  fontSize: 1.5,
  fontColor: '#ffffff',
  bgOpacity: 0.25,
  posBottom: 20,
  uiTheme: 'dark',
};

function msg(key, fallback, substitutions) {
  try {
    if (typeof browser !== 'undefined' && browser.i18n?.getMessage) {
      return browser.i18n.getMessage(key, substitutions) || fallback;
    }
  } catch {
    /* ignore outside extension runtime */
  }
  return fallback;
}

function makeEl(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (typeof text === 'string') el.textContent = text;
  return el;
}

function isShortsPath() {
  return typeof window !== 'undefined' && window.location.pathname.startsWith('/shorts/');
}

function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

function getStorageApi() {
  if (typeof browser !== 'undefined' && browser.storage?.local) return browser.storage;
  if (typeof chrome !== 'undefined' && chrome.storage?.local) return chrome.storage;
  return null;
}

function hasActiveGeminiKey(keys) {
  if (!Array.isArray(keys)) return false;
  return keys.some((k) => {
    if (!k || k.disabled) return false;
    const apiKey = String(k.apiKey || '').trim();
    if (!apiKey) return false;
    if (k.provider === 'google') return true;
    if (k.provider === 'auto') {
      return YOUSUB_PROVIDERS.detectProviderFromKey(apiKey) === 'google';
    }
    return false;
  });
}

function buildSwitch(id, checked, ariaLabel) {
  const wrap = makeEl('label', 'ys-switch ys-switch-sm');
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.id = id;
  input.checked = Boolean(checked);
  if (ariaLabel) input.setAttribute('aria-label', ariaLabel);
  const track = makeEl('span', 'ys-switch-track');
  wrap.appendChild(input);
  wrap.appendChild(track);
  return { wrap, input };
}

function createSectionShell({ id, sectionKey, iconName, titleText, extraRightEl = null }) {
  const card = makeEl('section', 'ys-section-card yousub-drawer-card');
  if (id) card.id = id;
  card.dataset.ysSection = sectionKey;

  const header = makeEl('div', 'ys-section-header');
  header.tabIndex = 0;

  const left = makeEl('div', 'ys-section-header-left');
  const iconSlot = makeEl('span', 'ys-section-icon');
  iconSlot.appendChild(createIcon(iconName, { size: 15 }));
  const titleEl = makeEl('span', 'ys-section-title yousub-drawer-section-title', titleText);
  left.appendChild(iconSlot);
  left.appendChild(titleEl);

  const right = makeEl('div', 'ys-section-header-right');
  if (extraRightEl) right.appendChild(extraRightEl);
  const collapseBtn = makeEl('button', 'ys-collapse-btn');
  collapseBtn.type = 'button';
  collapseBtn.dataset.ysCollapseToggle = 'true';
  collapseBtn.setAttribute('aria-expanded', 'true');
  collapseBtn.setAttribute('aria-label', `Toggle ${titleText}`);
  collapseBtn.appendChild(createIcon('chevronDown', { size: 15 }));
  right.appendChild(collapseBtn);

  header.appendChild(left);
  header.appendChild(right);

  const body = makeEl('div', 'ys-section-body');
  card.appendChild(header);
  card.appendChild(body);

  return { card, header, titleEl, right, body };
}

/**
 * Determine whether the floating pill should be displayed on the current environment.
 * Auto-enables on mobile/touch YouTube viewports, and respects desktop opt-in.
 * @param {object} [opts]
 * @returns {boolean}
 */
export function shouldShowMobileFab(opts = {}) {
  if (opts.showDesktopFab === true) return true;

  const host = String(
    opts.hostname ?? (typeof window !== 'undefined' ? window.location.hostname : '') ?? ''
  ).toLowerCase();
  if (host.startsWith('m.')) return true;

  const mm =
    opts.matchMedia ??
    (typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia.bind(window)
      : null);
  if (mm) {
    try {
      if (mm('(hover: none) and (pointer: coarse)')?.matches) return true;
    } catch {
      /* ignore invalid media query in mocked globals */
    }
  }

  const touchPoints =
    opts.maxTouchPoints ??
    (typeof navigator !== 'undefined' ? Number(navigator.maxTouchPoints) || 0 : 0);
  const width =
    opts.innerWidth ?? (typeof window !== 'undefined' ? Number(window.innerWidth) || 0 : 0);
  return touchPoints > 0 && width > 0 && width <= 900;
}

let callbacks = {};
let addons = new Map();

let activeVideoId = null;
let isTranslationActive = false;
let isDualMode = false;
let currentTargetLang = 'vi';
let currentSourceMode = 'auto';
let geminiKeyAvailable = false;
let currentHideShorts = false;
let currentShortsQuality = 'auto';
let currentResumeEnabled = true;
let currentAppearance = { ...DEFAULT_APPEARANCE };
let currentFeatureToggles = { ...DEFAULT_FEATURE_TOGGLES };
let fabTopPct = DEFAULT_FAB_TOP_PCT;
let sessionHidden = false;
let isDrawerOpen = false;
let badgeText = '';

let rootEl = null;
let fabBtn = null;
let badgeEl = null;
let backdropEl = null;
let drawerEl = null;
let drawerRefs = null;
let reorderController = null;
let dimTimer = null;
let openLiveTimer = null;
let lastPointerHandledAt = 0;

let storageListener = null;
let fullscreenListener = null;
let resizeListener = null;
let keydownListener = null;

let renderGen = 0;
let lastBookmarksSig = '';
let lastRecentsSig = '';
let lastToolsSig = '';
let lastResumeCurrentTimeSec = 0;

function isSelectFocusedInDrawer() {
  if (typeof document === 'undefined' || !drawerEl) return false;
  const active = document.activeElement;
  return Boolean(active && drawerEl.contains(active) && active.tagName === 'SELECT');
}

function clearDimTimer() {
  if (dimTimer) {
    clearTimeout(dimTimer);
    dimTimer = null;
  }
}

function clearOpenLiveTimer() {
  if (openLiveTimer) {
    clearInterval(openLiveTimer);
    openLiveTimer = null;
  }
}

function startOpenLiveTimer() {
  clearOpenLiveTimer();
  openLiveTimer = setInterval(() => {
    if (!isDrawerOpen || !drawerEl) {
      clearOpenLiveTimer();
      return;
    }
    if (isSelectFocusedInDrawer()) return;
    syncDrawerContent().catch(() => {});
  }, DRAWER_LIVE_SYNC_MS);
  if (openLiveTimer && typeof openLiveTimer.unref === 'function') {
    openLiveTimer.unref();
  }
}

function scheduleFabDim() {
  clearDimTimer();
  if (!fabBtn || isDrawerOpen) return;
  fabBtn.classList.remove('yousub-fab-dimmed');
  dimTimer = setTimeout(() => {
    dimTimer = null;
    if (fabBtn && !isDrawerOpen) {
      fabBtn.classList.add('yousub-fab-dimmed');
    }
  }, FAB_DIM_DELAY_MS);
}

function getMountHost() {
  if (typeof document === 'undefined') return null;
  return (
    document.fullscreenElement ||
    document.webkitFullscreenElement ||
    document.body ||
    document.documentElement
  );
}

function syncMountHost() {
  if (!rootEl) return;
  const host = getMountHost();
  if (host && rootEl.parentNode !== host) {
    host.appendChild(rootEl);
    DarkReaderShield.refresh();
  }
}

function updateFabVisualState() {
  if (!fabBtn) return;
  fabBtn.classList.toggle('yousub-fab-active', Boolean(isTranslationActive));
  fabBtn.style.top = `${clamp(fabTopPct, FAB_MIN_TOP_PCT, FAB_MAX_TOP_PCT)}%`;
  if (badgeEl) {
    badgeEl.textContent = badgeText || '';
    badgeEl.classList.toggle('hidden', !badgeText);
  }
}

async function updateAppearancePatch(patch) {
  const storage = getStorageApi();
  let existing = { ...DEFAULT_APPEARANCE };
  if (storage) {
    try {
      const res = await storage.local.get(['yousub_appearance']);
      if (res?.yousub_appearance) {
        existing = { ...existing, ...res.yousub_appearance };
      }
    } catch {
      /* keep local fallback */
    }
  }
  const next = { ...existing, ...patch };
  currentAppearance = next;
  if (storage) {
    await Promise.resolve(storage.local.set({ yousub_appearance: next })).catch(() => {});
  }
  if (typeof Overlay?.applyStyles === 'function') {
    Overlay.applyStyles(next);
  }
  return next;
}

function saveFabPosition(topPct) {
  const safeTop = Math.round(clamp(topPct, FAB_MIN_TOP_PCT, FAB_MAX_TOP_PCT) * 10) / 10;
  fabTopPct = safeTop;
  const storage = getStorageApi();
  if (storage) {
    Promise.resolve(storage.local.set({ [MOBILE_FAB_POS_KEY]: { topPct: safeTop } })).catch(
      () => {}
    );
  }
}

function stopTouchThrough(el) {
  if (!el) return;
  ['click', 'pointerdown', 'touchstart'].forEach((evt) => {
    el.addEventListener(evt, (e) => e.stopPropagation());
  });
}

function navigateToVideo(videoId, timeSec) {
  if (!videoId || typeof window === 'undefined') return;
  const safeSec = Math.max(0, Math.floor(Number(timeSec) || 0));
  const suffix = safeSec > 0 ? `&t=${safeSec}s` : '';
  const url = `${window.location.origin}/watch?v=${encodeURIComponent(videoId)}${suffix}`;
  window.location.assign(url);
}

function openSettingsPage() {
  if (typeof callbacks.onOpenSettings === 'function') {
    callbacks.onOpenSettings();
    return;
  }
  try {
    if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
      chrome.runtime.sendMessage({ type: 'YOUSUB_OPEN_SETTINGS' });
    }
  } catch {
    /* ignore */
  }
}

/**
 * Mount the Drawer's persistent section cards ONCE per drawer lifecycle.
 * Subsequent updates patch nodes in place so 3s playback ticks never wipe focus,
 * scroll offset, range slider drags, or active 2s reorder drags.
 */
function mountDrawerStructure() {
  if (!drawerEl || drawerRefs) return;
  drawerEl.replaceChildren();
  lastBookmarksSig = '';
  lastRecentsSig = '';
  lastToolsSig = '';

  drawerEl.appendChild(makeEl('div', 'yousub-drawer-grab'));

  // Sticky Header
  const header = makeEl('div', 'yousub-drawer-header');
  header.appendChild(makeEl('h3', 'yousub-drawer-title', 'YouSub'));
  const hdrActions = makeEl('div', 'yousub-drawer-header-actions');

  const resetOrderBtn = makeEl('button', 'ys-icon-btn yousub-drawer-icon-btn');
  resetOrderBtn.type = 'button';
  resetOrderBtn.id = 'ys-drawer-reset-order-btn';
  resetOrderBtn.setAttribute('aria-label', msg('popupResetOrderTitle', 'Reset section order'));
  resetOrderBtn.title = msg('popupResetOrderTitle', 'Reset section order');
  resetOrderBtn.appendChild(createIcon('rotateCcw', { size: 15 }));

  const settingsIconBtn = makeEl('button', 'ys-icon-btn yousub-drawer-icon-btn');
  settingsIconBtn.type = 'button';
  settingsIconBtn.id = 'ys-drawer-settings-btn';
  settingsIconBtn.setAttribute('aria-label', msg('popupSettingsBtn', 'Settings'));
  settingsIconBtn.title = msg('popupSettingsBtn', 'Settings');
  settingsIconBtn.appendChild(createIcon('settings', { size: 16 }));
  settingsIconBtn.addEventListener('click', () => openSettingsPage());

  const closeBtn = makeEl('button', 'ys-icon-btn yousub-drawer-icon-btn');
  closeBtn.type = 'button';
  closeBtn.id = 'ys-drawer-close-btn';
  closeBtn.setAttribute('aria-label', msg('mobileDrawerClose', 'Close controls'));
  closeBtn.appendChild(createIcon('close', { size: 16 }));
  closeBtn.addEventListener('click', () => MobileDrawer.close());

  hdrActions.appendChild(resetOrderBtn);
  hdrActions.appendChild(settingsIconBtn);
  hdrActions.appendChild(closeBtn);
  header.appendChild(hdrActions);
  drawerEl.appendChild(header);

  const sectionsHost = makeEl('div', 'yousub-drawer-sections');
  sectionsHost.id = 'ys-drawer-sections-host';

  // --- Card 1: Subtitles ---
  const subsShell = createSectionShell({
    id: 'ys-drawer-subs',
    sectionKey: 'subs',
    iconName: 'translate',
    titleText: msg('mobileDrawerSubtitlesTitle', 'Subtitles'),
  });

  const translateBtn = makeEl('button', 'ys-btn ys-btn-primary yousub-drawer-primary-btn', '');
  translateBtn.type = 'button';
  translateBtn.id = 'ys-drawer-translate-btn';
  translateBtn.addEventListener('click', () => {
    const nextState = !isTranslationActive;
    isTranslationActive = nextState;
    updateFabVisualState();
    if (typeof callbacks.onToggleTranslation === 'function') {
      if (currentSourceMode === 'ai_video') {
        callbacks.onToggleTranslation(nextState, currentTargetLang, activeVideoId, 'ai_video');
      } else {
        callbacks.onToggleTranslation(nextState, currentTargetLang, activeVideoId);
      }
    }
    syncSubtitleSection();
  });
  subsShell.body.appendChild(translateBtn);

  const rowModeLang = makeEl('div', 'yousub-drawer-row');
  const dualBtn = makeEl('button', 'yousub-drawer-btn', '');
  dualBtn.type = 'button';
  dualBtn.id = 'ys-drawer-dual-btn';
  dualBtn.addEventListener('click', () => {
    isDualMode = !isDualMode;
    const storage = getStorageApi();
    if (storage) {
      Promise.resolve(storage.local.set({ yousub_dual_mode: isDualMode })).catch(() => {});
    }
    if (typeof callbacks.onToggleDualMode === 'function') {
      callbacks.onToggleDualMode(isDualMode);
    }
    syncSubtitleSection();
  });

  const langSelect = makeEl('select', 'ys-select yousub-drawer-select');
  langSelect.id = 'ys-drawer-lang-select';
  langSelect.setAttribute('aria-label', msg('optionsTargetLanguage', 'Target Language'));
  YOUSUB_PROVIDERS.languages
    .filter((l) => l.code !== 'auto')
    .forEach((l) => {
      const opt = document.createElement('option');
      opt.value = l.code;
      opt.textContent = l.name;
      langSelect.appendChild(opt);
    });
  langSelect.addEventListener('change', () => {
    currentTargetLang = langSelect.value;
    const storage = getStorageApi();
    if (storage) {
      Promise.resolve(storage.local.set({ targetLang: currentTargetLang })).catch(() => {});
    }
    if (typeof callbacks.onChangeTargetLang === 'function') {
      callbacks.onChangeTargetLang(currentTargetLang);
    }
    syncSubtitleSection();
  });

  rowModeLang.appendChild(dualBtn);
  rowModeLang.appendChild(langSelect);
  subsShell.body.appendChild(rowModeLang);

  // Source Mode Selector row — 1-tap Light-DOM segmented chips (bypasses GeckoView native <select> prompt IPC)
  const sourceRow = makeEl('div', 'yousub-drawer-row');
  sourceRow.appendChild(makeEl('span', 'yousub-drawer-label', msg('popupFieldSource', 'Source')));
  const sourceChipsGroup = makeEl('div', 'yousub-drawer-source-chips');
  sourceChipsGroup.id = 'ys-drawer-source-chips';
  sourceChipsGroup.setAttribute('role', 'group');
  sourceChipsGroup.setAttribute('aria-label', msg('popupSourceAriaLabel', 'Translation Source'));
  const sourceChipBtns = new Map();
  [
    {
      val: 'auto',
      text: 'Auto',
      title: msg('sourceModeAuto', 'Auto (Transcript → AI)'),
    },
    {
      val: 'transcript_only',
      text: 'Transcript',
      title: msg('sourceModeTranscriptOnly', 'Transcript only'),
    },
    {
      val: 'ai_video',
      text: 'AI Video',
      title: msg('sourceModeAiVideo', 'AI Audio/Video (this video)'),
    },
  ].forEach(({ val, text, title }) => {
    const chipBtn = makeEl('button', 'yousub-drawer-source-chip', text);
    chipBtn.type = 'button';
    chipBtn.dataset.sourceMode = val;
    chipBtn.title = title;
    chipBtn.setAttribute('aria-pressed', 'false');
    chipBtn.addEventListener('click', () => {
      if (val === 'ai_video' && !geminiKeyAvailable) {
        syncSubtitleSection();
        return;
      }
      if (currentSourceMode === val) return;
      currentSourceMode = val;
      if (val === 'auto' || val === 'transcript_only') {
        const storage = getStorageApi();
        if (storage) {
          Promise.resolve(storage.local.set({ [TRANSLATION_SOURCE_MODE_KEY]: val })).catch(
            () => {}
          );
        }
      }
      if (typeof callbacks.onChangeSourceMode === 'function') {
        callbacks.onChangeSourceMode(val);
      }
      syncSubtitleSection();
    });
    sourceChipsGroup.appendChild(chipBtn);
    sourceChipBtns.set(val, chipBtn);
  });
  sourceRow.appendChild(sourceChipsGroup);
  subsShell.body.appendChild(sourceRow);

  // Font size row
  const fontRow = makeEl('div', 'yousub-drawer-row');
  fontRow.appendChild(makeEl('span', 'yousub-drawer-label', msg('optionsFontSize', 'Font Size')));
  const fontControls = makeEl('div', 'yousub-drawer-chips');
  const fontDec = makeEl('button', 'yousub-drawer-btn', 'A-');
  fontDec.type = 'button';
  fontDec.id = 'ys-drawer-font-dec';
  const fontBadge = makeEl('span', 'yousub-drawer-btn yousub-drawer-metric', '1.5em');
  fontBadge.id = 'ys-drawer-font-val';
  const fontInc = makeEl('button', 'yousub-drawer-btn', 'A+');
  fontInc.type = 'button';
  fontInc.id = 'ys-drawer-font-inc';

  fontDec.addEventListener('click', async () => {
    const curSize = Number(currentAppearance.fontSize) || 1.5;
    const nextSize = Math.round(clamp(curSize - 0.1, 1.0, 3.0) * 10) / 10;
    await updateAppearancePatch({ fontSize: nextSize });
    syncSubtitleSection();
  });
  fontInc.addEventListener('click', async () => {
    const curSize = Number(currentAppearance.fontSize) || 1.5;
    const nextSize = Math.round(clamp(curSize + 0.1, 1.0, 3.0) * 10) / 10;
    await updateAppearancePatch({ fontSize: nextSize });
    syncSubtitleSection();
  });

  fontControls.appendChild(fontDec);
  fontControls.appendChild(fontBadge);
  fontControls.appendChild(fontInc);
  fontRow.appendChild(fontControls);
  subsShell.body.appendChild(fontRow);

  // Position & drag handles row
  const posRow = makeEl('div', 'yousub-drawer-row');
  posRow.appendChild(
    makeEl('span', 'yousub-drawer-label', msg('mobileDrawerPosition', 'Position'))
  );
  const posSlider = document.createElement('input');
  posSlider.type = 'range';
  posSlider.id = 'ys-drawer-pos-slider';
  posSlider.className = 'yousub-drawer-range';
  posSlider.min = '20';
  posSlider.max = '400';
  posSlider.step = '10';
  posSlider.value = String(clamp(Number(currentAppearance.posBottom) || 20, 20, 400));
  posSlider.addEventListener('input', () => {
    updateAppearancePatch({ posBottom: parseInt(posSlider.value, 10) }).catch(() => {});
  });
  posRow.appendChild(posSlider);

  const dragToggleBtn = makeEl(
    'button',
    'yousub-drawer-btn',
    msg('mobileDrawerDragHandles', 'Drag Handles')
  );
  dragToggleBtn.type = 'button';
  dragToggleBtn.id = 'ys-drawer-touch-handles-btn';
  dragToggleBtn.addEventListener('click', () => {
    if (typeof Overlay?.setTouchHandlesVisible === 'function') {
      Overlay.setTouchHandlesVisible(!Overlay.areTouchHandlesVisible());
    }
    syncSubtitleSection();
  });

  const resetPosBtn = makeEl(
    'button',
    'yousub-drawer-btn',
    msg('mobileDrawerResetPos', 'Reset Position')
  );
  resetPosBtn.type = 'button';
  resetPosBtn.id = 'ys-drawer-reset-layout-btn';
  resetPosBtn.addEventListener('click', () => {
    if (typeof Overlay?.resetLayout === 'function') {
      Overlay.resetLayout();
    }
    if (typeof Overlay?.setTouchHandlesVisible === 'function') {
      Overlay.setTouchHandlesVisible(false);
    }
    updateAppearancePatch({ posBottom: DEFAULT_APPEARANCE.posBottom }).catch(() => {});
    syncSubtitleSection();
  });

  posRow.appendChild(dragToggleBtn);
  posRow.appendChild(resetPosBtn);
  subsShell.body.appendChild(posRow);

  // --- Card 2: YouTube Shorts (Phase 94/97) ---
  const shortsShell = createSectionShell({
    id: 'ys-drawer-shorts',
    sectionKey: 'shorts',
    iconName: 'shorts',
    titleText: msg('popupSectionShorts', 'YouTube Shorts'),
  });

  const hideShortsRow = makeEl('div', 'yousub-drawer-row');
  const hideShortsLabel = makeEl(
    'label',
    'yousub-drawer-label',
    msg('shortsHideAllLabel', 'Hide All Shorts')
  );
  hideShortsLabel.setAttribute('for', 'ys-drawer-hide-shorts-toggle');
  const hideShortsSwitch = buildSwitch(
    'ys-drawer-hide-shorts-toggle',
    currentHideShorts,
    msg('shortsHideAllLabel', 'Hide All Shorts')
  );
  hideShortsSwitch.input.addEventListener('change', () => {
    currentHideShorts = Boolean(hideShortsSwitch.input.checked);
    const storage = getStorageApi();
    if (storage) {
      Promise.resolve(storage.local.set({ [HIDE_SHORTS_KEY]: currentHideShorts })).catch(() => {});
    }
    if (typeof ShortsController?.setHideShorts === 'function') {
      ShortsController.setHideShorts(currentHideShorts);
    }
  });
  hideShortsRow.appendChild(hideShortsLabel);
  hideShortsRow.appendChild(hideShortsSwitch.wrap);
  shortsShell.body.appendChild(hideShortsRow);

  const shortsQualityRow = makeEl('div', 'yousub-drawer-row');
  shortsQualityRow.appendChild(
    makeEl('span', 'yousub-drawer-label', msg('shortsQualityLabel', 'Shorts Quality'))
  );
  const shortsQualitySelect = makeEl('select', 'ys-select yousub-drawer-select');
  shortsQualitySelect.id = 'ys-drawer-shorts-quality-select';
  shortsQualitySelect.setAttribute('aria-label', msg('shortsQualityLabel', 'Shorts Quality'));
  SHORTS_QUALITY_OPTIONS.forEach((optCfg) => {
    const opt = document.createElement('option');
    opt.value = optCfg.id;
    opt.textContent = optCfg.label;
    shortsQualitySelect.appendChild(opt);
  });
  shortsQualitySelect.addEventListener('change', () => {
    currentShortsQuality = shortsQualitySelect.value || 'auto';
    const storage = getStorageApi();
    if (storage) {
      Promise.resolve(storage.local.set({ [SHORTS_QUALITY_KEY]: currentShortsQuality })).catch(
        () => {}
      );
    }
    if (typeof ShortsController?.applyQuality === 'function') {
      ShortsController.applyQuality(currentShortsQuality, { persist: true }).catch(() => {});
    }
  });
  shortsQualityRow.appendChild(shortsQualitySelect);
  shortsShell.body.appendChild(shortsQualityRow);

  const openWatchBtn = makeEl(
    'button',
    'ys-btn ys-btn-sm yousub-drawer-watch-btn hidden',
    msg('shortsOpenAsWatchBtn', 'Open as standard video (/watch)')
  );
  openWatchBtn.type = 'button';
  openWatchBtn.id = 'ys-drawer-shorts-open-watch-btn';
  openWatchBtn.addEventListener('click', () => {
    if (!activeVideoId) return;
    const url = getWatchFallbackUrl(activeVideoId, lastResumeCurrentTimeSec);
    if (url && typeof window !== 'undefined') {
      window.location.assign(url);
    }
  });
  shortsShell.body.appendChild(openWatchBtn);

  // --- Card 3: Playback Resume ---
  const resumeToggleBtn = makeEl('button', 'yousub-drawer-btn', 'Auto: ON');
  resumeToggleBtn.type = 'button';
  resumeToggleBtn.id = 'ys-drawer-resume-toggle';
  resumeToggleBtn.addEventListener('click', async () => {
    currentResumeEnabled = !currentResumeEnabled;
    await PlaybackResumeStore.saveSettings({ enabled: currentResumeEnabled });
    syncDrawerContent().catch(() => {});
  });

  const resumeShell = createSectionShell({
    id: 'ys-drawer-resume',
    sectionKey: 'resume',
    iconName: 'bookmark',
    titleText: msg('popupResumeTitle', 'Playback Resume'),
    extraRightEl: resumeToggleBtn,
  });

  const bookmarkControlsHost = makeEl('div', 'yousub-drawer-row yousub-drawer-bookmark-row');
  const speedRow = makeEl('div', 'yousub-drawer-chips hidden');
  const timelineSlot = makeEl('div', 'yousub-drawer-slot');
  const bookmarksSlot = makeEl('div', 'yousub-drawer-slot');
  resumeShell.body.appendChild(bookmarkControlsHost);
  resumeShell.body.appendChild(speedRow);
  resumeShell.body.appendChild(timelineSlot);
  resumeShell.body.appendChild(bookmarksSlot);

  // --- Card 4: Listening Tools (Addons: Sleep Timer & A-B Loop) ---
  const toolsShell = createSectionShell({
    id: 'ys-drawer-tools',
    sectionKey: 'tools',
    iconName: 'clock',
    titleText: msg('popupSectionTools', 'Listening Tools'),
  });
  const addonHost = makeEl('div', 'yousub-drawer-row');
  addonHost.id = 'ys-drawer-addons';
  toolsShell.body.appendChild(addonHost);

  // --- Card 5: Recent Videos ---
  const recentCountBadge = makeEl('span', 'ys-badge', '0');
  const recentShell = createSectionShell({
    id: 'ys-drawer-recent',
    sectionKey: 'recent',
    iconName: 'history',
    titleText: msg('popupResumeRecentTitle', 'Recent Audio / Videos'),
    extraRightEl: recentCountBadge,
  });
  const recentListHost = makeEl('div', 'yousub-drawer-recent-list');
  recentShell.body.appendChild(recentListHost);

  sectionsHost.appendChild(subsShell.card);
  sectionsHost.appendChild(shortsShell.card);
  sectionsHost.appendChild(resumeShell.card);
  sectionsHost.appendChild(toolsShell.card);
  sectionsHost.appendChild(recentShell.card);
  drawerEl.appendChild(sectionsHost);

  // Footer
  const footer = makeEl('div', 'yousub-drawer-footer');
  const hideBtn = makeEl(
    'button',
    'yousub-drawer-btn',
    msg('mobileDrawerHidePill', 'Hide Floating Pill')
  );
  hideBtn.type = 'button';
  hideBtn.id = 'ys-drawer-hide-fab-btn';
  hideBtn.addEventListener('click', () => {
    sessionHidden = true;
    MobileDrawer.close();
    teardownDom();
  });

  const fullOptBtn = makeEl(
    'button',
    'yousub-drawer-btn',
    msg('mobileDrawerOpenOptions', 'Full Settings')
  );
  fullOptBtn.type = 'button';
  fullOptBtn.id = 'ys-drawer-footer-settings-btn';
  fullOptBtn.addEventListener('click', () => openSettingsPage());

  footer.appendChild(hideBtn);
  footer.appendChild(fullOptBtn);
  drawerEl.appendChild(footer);

  reorderController = initSectionReorder(sectionsHost, {
    surfaceId: 'drawer',
    storageKey: PANEL_ORDER_DRAWER_KEY,
    defaultOrder: DRAWER_DEFAULT_SECTION_ORDER,
  });
  resetOrderBtn.addEventListener('click', () => {
    reorderController?.resetOrder().catch(() => {});
  });

  drawerRefs = {
    sectionsHost,
    translateBtn,
    dualBtn,
    langSelect,
    sourceRow,
    sourceChipsGroup,
    sourceChipBtns,
    fontBadge,
    posSlider,
    dragToggleBtn,
    shortsCard: shortsShell.card,
    hideShortsInput: hideShortsSwitch.input,
    shortsQualitySelect,
    openWatchBtn,
    resumeToggleBtn,
    bookmarkControlsHost,
    speedRow,
    timelineSlot,
    bookmarksSlot,
    toolsCard: toolsShell.card,
    addonHost,
    recentCard: recentShell.card,
    recentCountBadge,
    recentListHost,
  };
}

function syncSubtitleSection() {
  if (!drawerRefs) return;
  const langObj = YOUSUB_PROVIDERS.languages.find((l) => l.code === currentTargetLang);
  const langName = langObj ? langObj.name : currentTargetLang.toUpperCase();

  const nextActive = Boolean(isTranslationActive);
  if (drawerRefs.translateBtn.classList.contains('yousub-btn-active') !== nextActive) {
    drawerRefs.translateBtn.classList.toggle('yousub-btn-active', nextActive);
  }
  const nextTranslateText = nextActive
    ? msg('mobileDrawerStopTranslation', 'Stop Subtitles')
    : msg('popupTranslateTo', `Translate to ${langName}`, [langName.toUpperCase()]);
  if (drawerRefs.translateBtn.textContent !== nextTranslateText) {
    drawerRefs.translateBtn.textContent = nextTranslateText;
  }

  const nextDual = Boolean(isDualMode);
  if (drawerRefs.dualBtn.classList.contains('yousub-btn-on') !== nextDual) {
    drawerRefs.dualBtn.classList.toggle('yousub-btn-on', nextDual);
  }
  const nextDualPressed = nextDual ? 'true' : 'false';
  if (drawerRefs.dualBtn.getAttribute('aria-pressed') !== nextDualPressed) {
    drawerRefs.dualBtn.setAttribute('aria-pressed', nextDualPressed);
  }
  const nextDualText = `${msg('popupDualSubtitles', 'Dual Subtitles')}: ${nextDual ? 'ON' : 'OFF'}`;
  if (drawerRefs.dualBtn.textContent !== nextDualText) {
    drawerRefs.dualBtn.textContent = nextDualText;
  }

  if (
    document.activeElement !== drawerRefs.langSelect &&
    drawerRefs.langSelect.value !== currentTargetLang
  ) {
    drawerRefs.langSelect.value = currentTargetLang;
  }

  const hideSourceRow = currentFeatureToggles.popupSourceSelector === false;
  if (drawerRefs.sourceRow.classList.contains('hidden') !== hideSourceRow) {
    drawerRefs.sourceRow.classList.toggle('hidden', hideSourceRow);
  }
  for (const [val, btn] of drawerRefs.sourceChipBtns.entries()) {
    const isSelected = currentSourceMode === val;
    if (btn.classList.contains('yousub-btn-on') !== isSelected) {
      btn.classList.toggle('yousub-btn-on', isSelected);
    }
    const nextPressed = isSelected ? 'true' : 'false';
    if (btn.getAttribute('aria-pressed') !== nextPressed) {
      btn.setAttribute('aria-pressed', nextPressed);
    }
    if (val === 'ai_video') {
      const nextDisabled = !geminiKeyAvailable;
      if (btn.disabled !== nextDisabled) {
        btn.disabled = nextDisabled;
      }
      const nextAriaDisabled = nextDisabled ? 'true' : 'false';
      if (btn.getAttribute('aria-disabled') !== nextAriaDisabled) {
        btn.setAttribute('aria-disabled', nextAriaDisabled);
      }
      const nextTitle = geminiKeyAvailable
        ? msg('sourceModeAiVideo', 'AI Audio/Video (this video)')
        : msg('sourceModeAiVideoNeedsKey', 'AI Audio/Video (Gemini key required)');
      if (btn.title !== nextTitle) {
        btn.title = nextTitle;
      }
    }
  }

  const fontVal = Number(currentAppearance.fontSize) || 1.5;
  const nextFontText = `${fontVal.toFixed(1)}em`;
  if (drawerRefs.fontBadge.textContent !== nextFontText) {
    drawerRefs.fontBadge.textContent = nextFontText;
  }

  const nextPosVal = String(clamp(Number(currentAppearance.posBottom) || 20, 20, 400));
  if (
    document.activeElement !== drawerRefs.posSlider &&
    drawerRefs.posSlider.value !== nextPosVal
  ) {
    drawerRefs.posSlider.value = nextPosVal;
  }

  const handlesVisible =
    typeof Overlay?.areTouchHandlesVisible === 'function'
      ? Boolean(Overlay.areTouchHandlesVisible())
      : false;
  if (drawerRefs.dragToggleBtn.classList.contains('yousub-btn-on') !== handlesVisible) {
    drawerRefs.dragToggleBtn.classList.toggle('yousub-btn-on', handlesVisible);
  }
}

function syncShortsSection() {
  if (!drawerRefs) return;
  const hideShortsCard = currentFeatureToggles.shortsControls === false;
  if (drawerRefs.shortsCard.classList.contains('hidden') !== hideShortsCard) {
    drawerRefs.shortsCard.classList.toggle('hidden', hideShortsCard);
  }
  const nextHideShorts = Boolean(currentHideShorts);
  if (drawerRefs.hideShortsInput.checked !== nextHideShorts) {
    drawerRefs.hideShortsInput.checked = nextHideShorts;
  }
  if (
    document.activeElement !== drawerRefs.shortsQualitySelect &&
    drawerRefs.shortsQualitySelect.value !== currentShortsQuality
  ) {
    drawerRefs.shortsQualitySelect.value = currentShortsQuality;
  }
  const hideOpenWatch = !(isShortsPath() && Boolean(activeVideoId));
  if (drawerRefs.openWatchBtn.classList.contains('hidden') !== hideOpenWatch) {
    drawerRefs.openWatchBtn.classList.toggle('hidden', hideOpenWatch);
  }
}

function ensureBookmarkControlsMounted(showBookmarks) {
  if (!drawerRefs) return;
  const host = drawerRefs.bookmarkControlsHost;
  if (!showBookmarks) {
    if (host.children.length > 0) host.replaceChildren();
    host.classList.add('hidden');
    return;
  }
  host.classList.remove('hidden');
  // Never recreate the input/button if already mounted so user typing & focus survive 3s ticks!
  if (host.querySelector('#ys-drawer-bookmark-btn')) return;

  const noteInput = document.createElement('input');
  noteInput.type = 'text';
  noteInput.id = 'ys-drawer-bookmark-note';
  noteInput.className = 'ys-input yousub-drawer-note-input';
  noteInput.maxLength = 80;
  noteInput.placeholder = msg('popupResumeBookmarkNotePlaceholder', 'Note (optional)...');

  const bookmarkBtn = makeEl(
    'button',
    'yousub-drawer-btn yousub-pill-primary',
    msg('popupResumeBookmarkBtn', '+ Bookmark')
  );
  bookmarkBtn.type = 'button';
  bookmarkBtn.id = 'ys-drawer-bookmark-btn';
  bookmarkBtn.addEventListener('click', async () => {
    const customNote = (noteInput.value || '').trim();
    await PlaybackResume.addCurrentBookmark(customNote);
    noteInput.value = '';
    syncDrawerContent().catch(() => {});
  });

  host.appendChild(noteInput);
  host.appendChild(bookmarkBtn);
}

function syncResumeSection(resumeState) {
  if (!drawerRefs) return;
  currentResumeEnabled = resumeState?.settings?.enabled !== false;
  const record = resumeState?.record || null;
  lastResumeCurrentTimeSec = Number(resumeState?.currentTimeSec) || 0;

  drawerRefs.resumeToggleBtn.classList.toggle('yousub-btn-on', currentResumeEnabled);
  drawerRefs.resumeToggleBtn.textContent = currentResumeEnabled ? 'Auto: ON' : 'Auto: OFF';

  const onWatch = !isShortsPath() && Boolean(activeVideoId);
  const showBookmarks = onWatch && currentFeatureToggles.resumeBookmarks !== false;
  ensureBookmarkControlsMounted(showBookmarks);

  if (onWatch && resumeState?.playbackRate && Math.abs(resumeState.playbackRate - 1) >= 0.01) {
    drawerRefs.speedRow.textContent = `${msg('popupResumeSpeedLabel', 'Speed')}: ${resumeState.playbackRate}x`;
    drawerRefs.speedRow.classList.remove('hidden');
  } else {
    drawerRefs.speedRow.classList.add('hidden');
  }

  // Linear Timeline
  if (onWatch) {
    const timelineModel = buildResumeTimelineModel(record, {
      currentTimeSec: resumeState?.currentTimeSec || 0,
      durationSec: resumeState?.durationSec || 0,
      includeQuickJumps: currentFeatureToggles.resumeQuickJumps !== false,
      includeCheckpoints: currentFeatureToggles.resumeCheckpoints !== false,
      msgFn: msg,
    });
    if (timelineModel.nodes.length > 0) {
      let tlWrap = drawerRefs.timelineSlot.querySelector('#ys-drawer-timeline');
      let tlTrack;
      let tlTree;
      let tlSpan;
      if (!tlWrap) {
        tlWrap = makeEl('div', 'yousub-drawer-timeline');
        tlWrap.id = 'ys-drawer-timeline';
        const tlHdr = makeEl('div', 'yousub-drawer-tl-header');
        tlHdr.appendChild(
          makeEl(
            'span',
            'yousub-drawer-section-title',
            msg('popupResumeTimelineLabel', 'Playback Timeline')
          )
        );
        tlSpan = makeEl('span', 'yousub-drawer-tl-span');
        tlHdr.appendChild(tlSpan);
        tlTrack = makeEl('div', 'yousub-tl-track');
        tlTrack.id = 'ys-drawer-timeline-track';
        tlTree = makeEl('div', 'yousub-tl-tree');
        tlTree.id = 'ys-drawer-timeline-tree';
        tlWrap.appendChild(tlHdr);
        tlWrap.appendChild(tlTrack);
        tlWrap.appendChild(tlTree);
        drawerRefs.timelineSlot.replaceChildren(tlWrap);
      } else {
        tlSpan = tlWrap.querySelector('.yousub-drawer-tl-span');
        tlTrack = tlWrap.querySelector('#ys-drawer-timeline-track');
        tlTree = tlWrap.querySelector('#ys-drawer-timeline-tree');
      }
      populateResumeTimelineDom(document, {
        trackEl: tlTrack,
        treeEl: tlTree,
        spanEl: tlSpan,
        model: timelineModel,
        prefix: 'yousub-tl',
        onSeek: async (node) => {
          await PlaybackResume.seekTo(node.timeSec, {
            allowResetToZero: Boolean(node.allowResetToZero),
          });
          syncDrawerContent().catch(() => {});
        },
      });
    } else if (drawerRefs.timelineSlot.children.length > 0) {
      drawerRefs.timelineSlot.replaceChildren();
    }
  } else if (drawerRefs.timelineSlot.children.length > 0) {
    drawerRefs.timelineSlot.replaceChildren();
  }

  // Bookmarks chips — only rebuild when signature changes so active inline rename isn't disrupted!
  const bookmarks =
    onWatch && showBookmarks && Array.isArray(record?.bookmarks) ? record.bookmarks : [];
  if (bookmarks.length === 0) {
    if (drawerRefs.bookmarksSlot.children.length > 0) {
      drawerRefs.bookmarksSlot.replaceChildren();
    }
    lastBookmarksSig = '';
    return;
  }

  const nextSig = bookmarks.map((b) => `${b.id}:${b.timeSec}:${b.label || ''}`).join('|');
  if (
    nextSig === lastBookmarksSig &&
    drawerRefs.bookmarksSlot.querySelector('#ys-drawer-bookmarks')
  ) {
    return;
  }
  lastBookmarksSig = nextSig;

  const bmRow = makeEl('div', 'yousub-drawer-chips');
  bmRow.id = 'ys-drawer-bookmarks';
  bookmarks.forEach((bm) => {
    const chip = makeEl('span', 'yousub-drawer-bookmark-chip');
    const jumpBtn = makeEl(
      'button',
      'yousub-drawer-bookmark-jump',
      `${formatTimestamp(bm.timeSec)} ${bm.label || ''}`.trim()
    );
    jumpBtn.type = 'button';
    jumpBtn.addEventListener('click', async () => {
      await PlaybackResume.seekTo(bm.timeSec);
      syncDrawerContent().catch(() => {});
    });

    const editBtn = makeEl('button', 'yousub-drawer-bookmark-jump');
    editBtn.type = 'button';
    editBtn.setAttribute('aria-label', `Edit bookmark ${bm.label || ''}`.trim());
    editBtn.appendChild(createIcon('edit', { size: 12 }));
    editBtn.addEventListener('click', () => {
      const inp = document.createElement('input');
      inp.type = 'text';
      inp.className = 'ys-input yousub-drawer-select';
      inp.maxLength = 80;
      inp.value = bm.label || '';
      const saveEdit = async () => {
        await PlaybackResumeStore.updateBookmarkLabel(activeVideoId, bm.id, inp.value);
        lastBookmarksSig = '';
        syncDrawerContent().catch(() => {});
      };
      inp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') saveEdit();
      });
      const saveBtn = makeEl('button', 'yousub-drawer-bookmark-jump');
      saveBtn.type = 'button';
      saveBtn.setAttribute('aria-label', 'Save bookmark');
      saveBtn.appendChild(createIcon('check', { size: 12 }));
      saveBtn.addEventListener('click', saveEdit);
      chip.replaceChildren(inp, saveBtn);
      inp.focus();
    });

    const delBtn = makeEl('button', 'yousub-drawer-bookmark-del');
    delBtn.type = 'button';
    delBtn.setAttribute('aria-label', `Remove bookmark ${bm.label || ''}`.trim());
    delBtn.appendChild(createIcon('close', { size: 12 }));
    delBtn.addEventListener('click', async () => {
      await PlaybackResumeStore.removeBookmark(activeVideoId, bm.id);
      lastBookmarksSig = '';
      syncDrawerContent().catch(() => {});
    });

    chip.appendChild(jumpBtn);
    chip.appendChild(editBtn);
    chip.appendChild(delBtn);
    bmRow.appendChild(chip);
  });
  drawerRefs.bookmarksSlot.replaceChildren(bmRow);
}

function buildToolsSignature() {
  const sleep =
    typeof PlaybackResume?.getSleepTimerState === 'function'
      ? PlaybackResume.getSleepTimerState()
      : null;
  const loop =
    typeof PlaybackResume?.getLoopState === 'function' ? PlaybackResume.getLoopState() : null;
  return [
    activeVideoId || '',
    isShortsPath() ? '1' : '0',
    Array.from(addons.keys()).join(','),
    currentFeatureToggles.resumeSleepTimer === false ? '0' : '1',
    currentFeatureToggles.resumeAbLoop === false ? '0' : '1',
    sleep ? `${sleep.active ? 1 : 0}:${sleep.badgeText || ''}:${sleep.totalSec || 0}` : '',
    loop ? `${loop.active ? 1 : 0}:${loop.pointA ?? ''}:${loop.pointB ?? ''}` : '',
  ].join('|');
}

async function syncToolsSection(record, myRenderGen, targetDrawer) {
  if (!drawerRefs) return;
  const host = drawerRefs.addonHost;
  if (addons.size === 0) {
    if (host.children.length > 0) host.replaceChildren();
    if (!drawerRefs.toolsCard.classList.contains('hidden')) {
      drawerRefs.toolsCard.classList.add('hidden');
    }
    lastToolsSig = '';
    return;
  }
  const nextSig = buildToolsSignature();
  if (nextSig === lastToolsSig) {
    return;
  }
  lastToolsSig = nextSig;
  host.replaceChildren();
  for (const renderFn of addons.values()) {
    try {
      await Promise.resolve(
        renderFn(host, {
          videoId: activeVideoId,
          record,
          featureToggles: { ...currentFeatureToggles },
          refresh: () => {
            lastToolsSig = '';
            syncDrawerContent().catch(() => {});
          },
        })
      );
    } catch {
      /* isolate addon errors */
    }
    if (myRenderGen !== renderGen || drawerEl !== targetDrawer || !isDrawerOpen) return;
  }
  const shouldHide = host.children.length === 0;
  if (drawerRefs.toolsCard.classList.contains('hidden') !== shouldHide) {
    drawerRefs.toolsCard.classList.toggle('hidden', shouldHide);
  }
}

async function syncRecentsSection(myRenderGen, targetDrawer) {
  if (!drawerRefs) return;
  if (currentFeatureToggles.resumeRecentHistory === false) {
    drawerRefs.recentCard.classList.add('hidden');
    if (drawerRefs.recentListHost.children.length > 0) {
      drawerRefs.recentListHost.replaceChildren();
    }
    lastRecentsSig = '';
    return;
  }

  drawerRefs.recentCard.classList.remove('hidden');
  const recents = await PlaybackResumeStore.listRecentVideos(6);
  if (myRenderGen !== renderGen || drawerEl !== targetDrawer || !isDrawerOpen) return;

  drawerRefs.recentCountBadge.textContent = String(recents.length);
  const sig = recents
    .map(
      (r) => `${r.videoId}:${Math.floor(r.lastTimeSec || r.furthestTimeSec || 0)}:${r.title || ''}`
    )
    .join('|');
  if (sig === lastRecentsSig && drawerRefs.recentListHost.children.length > 0) {
    return;
  }
  lastRecentsSig = sig;
  drawerRefs.recentListHost.replaceChildren();

  if (recents.length === 0) {
    drawerRefs.recentListHost.appendChild(
      makeEl(
        'div',
        'yousub-drawer-empty',
        msg('popupResumeNoRecent', 'No saved playback positions yet.')
      )
    );
    return;
  }

  recents.forEach((rec) => {
    const row = makeEl('div', 'yousub-drawer-recent-row');
    const mainBtn = makeEl('button', 'yousub-drawer-recent-main');
    mainBtn.type = 'button';
    mainBtn.appendChild(makeEl('div', 'yousub-drawer-recent-title', rec.title || rec.videoId));
    const curSec = Math.floor(Number(rec.lastTimeSec || rec.furthestTimeSec) || 0);
    const durSec = Math.floor(Number(rec.durationSec) || 0);
    mainBtn.appendChild(
      makeEl(
        'div',
        'yousub-drawer-recent-meta',
        durSec > 0
          ? `${formatTimestamp(curSec)} / ${formatTimestamp(durSec)}`
          : formatTimestamp(curSec)
      )
    );
    if (durSec > 0) {
      const bar = makeEl('div', 'yousub-drawer-progress');
      const fill = makeEl('div', 'yousub-drawer-progress-fill');
      fill.style.width = `${clamp(Math.round((curSec / durSec) * 100), 0, 100)}%`;
      bar.appendChild(fill);
      mainBtn.appendChild(bar);
    }
    mainBtn.addEventListener('click', () => {
      if (rec.videoId === activeVideoId) {
        PlaybackResume.seekTo(curSec).then(() => syncDrawerContent().catch(() => {}));
      } else {
        navigateToVideo(rec.videoId, curSec);
      }
    });

    const delBtn = makeEl('button', 'yousub-drawer-bookmark-del');
    delBtn.type = 'button';
    delBtn.setAttribute('aria-label', `Remove ${rec.title || rec.videoId}`);
    delBtn.appendChild(createIcon('close', { size: 13 }));
    delBtn.addEventListener('click', async () => {
      await PlaybackResumeStore.clearVideoRecord(rec.videoId);
      lastRecentsSig = '';
      syncDrawerContent().catch(() => {});
    });

    row.appendChild(mainBtn);
    row.appendChild(delBtn);
    drawerRefs.recentListHost.appendChild(row);
  });
}

async function syncDrawerContent() {
  if (!drawerEl || !isDrawerOpen) return;
  if (reorderController?.isDragging?.()) return;
  if (!drawerRefs) mountDrawerStructure();

  const myRenderGen = ++renderGen;
  const targetDrawer = drawerEl;

  const storage = getStorageApi();
  const [resumeState, freshRes] = await Promise.all([
    Promise.resolve(PlaybackResume?.getCurrentState?.()).catch(() => null),
    storage?.local?.get
      ? Promise.resolve(
          storage.local.get([
            FEATURE_TOGGLES_KEY,
            HIDE_SHORTS_KEY,
            SHORTS_QUALITY_KEY,
            'yousub_api_keys',
          ])
        ).catch(() => null)
      : Promise.resolve(null),
  ]);
  if (myRenderGen !== renderGen || drawerEl !== targetDrawer || !isDrawerOpen) return;

  if (freshRes) {
    if (FEATURE_TOGGLES_KEY in freshRes) {
      currentFeatureToggles = normalizeFeatureToggles(freshRes[FEATURE_TOGGLES_KEY]);
    }
    if (HIDE_SHORTS_KEY in freshRes) {
      currentHideShorts = Boolean(freshRes[HIDE_SHORTS_KEY]);
    }
    if (SHORTS_QUALITY_KEY in freshRes) {
      currentShortsQuality = freshRes[SHORTS_QUALITY_KEY] || 'auto';
    }
    if ('yousub_api_keys' in freshRes) {
      geminiKeyAvailable = hasActiveGeminiKey(freshRes.yousub_api_keys);
    }
  }

  syncSubtitleSection();
  syncShortsSection();
  syncResumeSection(resumeState);
  await syncToolsSection(resumeState?.record || null, myRenderGen, targetDrawer);
  if (myRenderGen !== renderGen || drawerEl !== targetDrawer || !isDrawerOpen) return;
  await syncRecentsSection(myRenderGen, targetDrawer);
}

function attachFabPointerHandlers(btn) {
  let dragStartY = 0;
  let dragStartTopPct = fabTopPct;
  let moved = false;
  let activePointerId = null;

  btn.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
    clearDimTimer();
    btn.classList.remove('yousub-fab-dimmed');
    dragStartY = Number(e.clientY) || 0;
    dragStartTopPct = fabTopPct;
    moved = false;
    activePointerId = e.pointerId ?? null;
    if (activePointerId !== null && typeof btn.setPointerCapture === 'function') {
      try {
        btn.setPointerCapture(activePointerId);
      } catch {
        /* ignore in jsdom */
      }
    }
  });

  btn.addEventListener('pointermove', (e) => {
    if (activePointerId === null && e.buttons === 0) return;
    const dy = (Number(e.clientY) || 0) - dragStartY;
    if (!moved && Math.abs(dy) < DRAG_THRESHOLD_PX) return;
    moved = true;
    e.preventDefault();
    e.stopPropagation();
    const vh = (typeof window !== 'undefined' ? window.innerHeight : 0) || 800;
    fabTopPct = clamp(dragStartTopPct + (dy / vh) * 100, FAB_MIN_TOP_PCT, FAB_MAX_TOP_PCT);
    btn.style.top = `${fabTopPct}%`;
  });

  const endPointer = (e) => {
    e.stopPropagation();
    if (activePointerId !== null && typeof btn.releasePointerCapture === 'function') {
      try {
        btn.releasePointerCapture(activePointerId);
      } catch {
        /* ignore */
      }
    }
    activePointerId = null;
    lastPointerHandledAt = Date.now();
    if (moved) {
      moved = false;
      saveFabPosition(fabTopPct);
      scheduleFabDim();
      return;
    }
    MobileDrawer.toggle();
  };

  btn.addEventListener('pointerup', endPointer);
  btn.addEventListener('pointercancel', endPointer);

  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (Date.now() - lastPointerHandledAt < 350) return;
    MobileDrawer.toggle();
  });
}

function mountDom() {
  if (rootEl || typeof document === 'undefined') return;
  const host = getMountHost();
  if (!host) return;

  rootEl = document.createElement('div');
  rootEl.id = 'yousub-mobile-fab-root';

  fabBtn = makeEl('button', '');
  fabBtn.type = 'button';
  fabBtn.id = 'yousub-mobile-fab';
  fabBtn.setAttribute('aria-label', msg('mobileDrawerOpen', 'Open YouSub controls'));

  const dot = makeEl('span', 'yousub-fab-dot');
  const label = makeEl('span', 'yousub-fab-label', 'YS');
  badgeEl = makeEl('span', 'yousub-fab-badge hidden', '');
  fabBtn.appendChild(dot);
  fabBtn.appendChild(label);
  fabBtn.appendChild(badgeEl);
  attachFabPointerHandlers(fabBtn);

  backdropEl = makeEl('div', 'hidden');
  backdropEl.id = 'yousub-mobile-backdrop';
  backdropEl.addEventListener('click', (e) => {
    e.stopPropagation();
    MobileDrawer.close();
  });

  drawerEl = makeEl('div', 'hidden');
  drawerEl.id = 'yousub-mobile-drawer';
  drawerEl.setAttribute('role', 'dialog');
  drawerEl.setAttribute('aria-modal', 'true');
  drawerEl.setAttribute('aria-label', msg('mobileDrawerAriaLabel', 'YouSub Mobile Controls'));
  stopTouchThrough(drawerEl);

  rootEl.appendChild(backdropEl);
  rootEl.appendChild(drawerEl);
  rootEl.appendChild(fabBtn);
  host.appendChild(rootEl);

  DarkReaderShield.attach(rootEl, {
    syncTheme: true,
    uiTheme: currentAppearance?.uiTheme || 'dark',
  });

  updateFabVisualState();
  scheduleFabDim();
}

function teardownDom() {
  clearDimTimer();
  clearOpenLiveTimer();
  isDrawerOpen = false;
  if (reorderController) {
    reorderController.destroy();
    reorderController = null;
  }
  if (rootEl) {
    DarkReaderShield.detach(rootEl);
    if (rootEl.parentNode) {
      rootEl.parentNode.removeChild(rootEl);
    }
  }
  rootEl = null;
  fabBtn = null;
  badgeEl = null;
  backdropEl = null;
  drawerEl = null;
  drawerRefs = null;
  lastBookmarksSig = '';
  lastRecentsSig = '';
  lastToolsSig = '';
}

function evaluateVisibility() {
  if (!activeVideoId || sessionHidden) {
    teardownDom();
    return false;
  }
  const visible = shouldShowMobileFab({
    showDesktopFab: Boolean(currentAppearance?.showDesktopFab),
  });
  if (visible) {
    mountDom();
  } else {
    teardownDom();
  }
  return visible;
}

function detachListeners() {
  const storage = getStorageApi();
  if (storageListener && storage?.onChanged?.removeListener) {
    try {
      storage.onChanged.removeListener(storageListener);
    } catch {
      /* ignore */
    }
  }
  storageListener = null;

  if (fullscreenListener && typeof document !== 'undefined') {
    document.removeEventListener('fullscreenchange', fullscreenListener);
    document.removeEventListener('webkitfullscreenchange', fullscreenListener);
  }
  fullscreenListener = null;

  if (resizeListener && typeof window !== 'undefined') {
    window.removeEventListener('resize', resizeListener);
  }
  resizeListener = null;

  if (keydownListener && typeof document !== 'undefined') {
    document.removeEventListener('keydown', keydownListener);
  }
  keydownListener = null;
}

export const MobileDrawer = {
  init(cb = {}) {
    callbacks = { ...cb };
  },

  async onEnter(videoId) {
    this.onLeave();
    if (!videoId) return;

    activeVideoId = videoId;
    const storage = getStorageApi();
    if (storage) {
      try {
        const res = await storage.local.get([
          'yousub_appearance',
          'targetLang',
          'yousub_dual_mode',
          'yousub_api_keys',
          TRANSLATION_SOURCE_MODE_KEY,
          HIDE_SHORTS_KEY,
          SHORTS_QUALITY_KEY,
          FEATURE_TOGGLES_KEY,
          MOBILE_FAB_POS_KEY,
        ]);
        if (activeVideoId !== videoId) return;
        currentAppearance = { ...DEFAULT_APPEARANCE, ...(res?.yousub_appearance || {}) };
        currentTargetLang = res?.targetLang || 'vi';
        isDualMode = Boolean(res?.yousub_dual_mode);
        geminiKeyAvailable = hasActiveGeminiKey(res?.yousub_api_keys);
        currentSourceMode =
          res?.[TRANSLATION_SOURCE_MODE_KEY] === 'transcript_only' ? 'transcript_only' : 'auto';
        currentHideShorts = Boolean(res?.[HIDE_SHORTS_KEY]);
        currentShortsQuality = res?.[SHORTS_QUALITY_KEY] || 'auto';
        currentFeatureToggles = normalizeFeatureToggles(res?.[FEATURE_TOGGLES_KEY]);
        if (typeof res?.[MOBILE_FAB_POS_KEY]?.topPct === 'number') {
          fabTopPct = clamp(res[MOBILE_FAB_POS_KEY].topPct, FAB_MIN_TOP_PCT, FAB_MAX_TOP_PCT);
        }
      } catch {
        /* keep defaults */
      }
    }

    if (typeof callbacks.getTranslationState === 'function') {
      const st = callbacks.getTranslationState();
      if (st) {
        isTranslationActive = Boolean(st.isTranslationActive);
        if (typeof st.isDualMode === 'boolean') isDualMode = st.isDualMode;
        if (st.sourceMode) currentSourceMode = st.sourceMode;
      }
    }

    evaluateVisibility();

    storageListener = (changes, area) => {
      if (area !== 'local' && area !== 'sync') return;
      if (changes.yousub_appearance?.newValue) {
        currentAppearance = { ...DEFAULT_APPEARANCE, ...changes.yousub_appearance.newValue };
        DarkReaderShield.setUiTheme(currentAppearance.uiTheme || 'dark');
        evaluateVisibility();
      }
      if (changes.targetLang?.newValue) {
        currentTargetLang = changes.targetLang.newValue;
      }
      if (changes.yousub_dual_mode !== undefined) {
        isDualMode = Boolean(changes.yousub_dual_mode.newValue);
      }
      if (changes.yousub_api_keys) {
        geminiKeyAvailable = hasActiveGeminiKey(changes.yousub_api_keys.newValue);
      }
      if (TRANSLATION_SOURCE_MODE_KEY in changes && currentSourceMode !== 'ai_video') {
        currentSourceMode =
          changes[TRANSLATION_SOURCE_MODE_KEY].newValue === 'transcript_only'
            ? 'transcript_only'
            : 'auto';
      }
      if (HIDE_SHORTS_KEY in changes) {
        currentHideShorts = Boolean(changes[HIDE_SHORTS_KEY].newValue);
      }
      if (SHORTS_QUALITY_KEY in changes) {
        currentShortsQuality = changes[SHORTS_QUALITY_KEY].newValue || 'auto';
      }
      if (FEATURE_TOGGLES_KEY in changes) {
        currentFeatureToggles = normalizeFeatureToggles(changes[FEATURE_TOGGLES_KEY].newValue);
      }
      const activeVideoKey = activeVideoId ? `${RESUME_VIDEO_KEY_PREFIX}${activeVideoId}` : null;
      const relevantResume =
        RESUME_INDEX_KEY in changes ||
        RESUME_STORAGE_KEY in changes ||
        RESUME_SYNC_KEY in changes ||
        RESUME_SETTINGS_KEY in changes ||
        FEATURE_TOGGLES_KEY in changes ||
        (activeVideoKey ? activeVideoKey in changes : false);
      if (
        isDrawerOpen &&
        (changes.yousub_appearance ||
          changes.targetLang ||
          changes.yousub_dual_mode ||
          changes.yousub_api_keys ||
          TRANSLATION_SOURCE_MODE_KEY in changes ||
          HIDE_SHORTS_KEY in changes ||
          SHORTS_QUALITY_KEY in changes ||
          relevantResume)
      ) {
        syncDrawerContent().catch(() => {});
      }
    };
    if (storage?.onChanged?.addListener) {
      storage.onChanged.addListener(storageListener);
    }

    fullscreenListener = () => syncMountHost();
    if (typeof document !== 'undefined') {
      document.addEventListener('fullscreenchange', fullscreenListener);
      document.addEventListener('webkitfullscreenchange', fullscreenListener);
    }

    resizeListener = () => evaluateVisibility();
    if (typeof window !== 'undefined') {
      window.addEventListener('resize', resizeListener);
    }

    keydownListener = (e) => {
      if (e.key === 'Escape' && isDrawerOpen) {
        MobileDrawer.close();
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('keydown', keydownListener);
    }
  },

  onLeave() {
    renderGen++;
    activeVideoId = null;
    detachListeners();
    teardownDom();
  },

  destroy() {
    this.onLeave();
    callbacks = {};
    addons = new Map();
    sessionHidden = false;
    isTranslationActive = false;
    isDualMode = false;
    currentTargetLang = 'vi';
    currentSourceMode = 'auto';
    geminiKeyAvailable = false;
    currentHideShorts = false;
    currentShortsQuality = 'auto';
    currentResumeEnabled = true;
    currentAppearance = { ...DEFAULT_APPEARANCE };
    currentFeatureToggles = { ...DEFAULT_FEATURE_TOGGLES };
    fabTopPct = DEFAULT_FAB_TOP_PCT;
    badgeText = '';
    lastPointerHandledAt = 0;
  },

  open() {
    if (!rootEl) mountDom();
    if (!drawerEl || !backdropEl) return;
    isDrawerOpen = true;
    clearDimTimer();
    if (fabBtn) fabBtn.classList.remove('yousub-fab-dimmed');
    backdropEl.classList.remove('hidden');
    drawerEl.classList.remove('hidden');
    mountDrawerStructure();
    syncDrawerContent().catch(() => {});
    startOpenLiveTimer();
  },

  close() {
    isDrawerOpen = false;
    clearOpenLiveTimer();
    if (backdropEl) backdropEl.classList.add('hidden');
    if (drawerEl) drawerEl.classList.add('hidden');
    scheduleFabDim();
  },

  toggle() {
    if (isDrawerOpen) {
      this.close();
    } else {
      this.open();
    }
  },

  setTranslationActive(active) {
    isTranslationActive = Boolean(active);
    updateFabVisualState();
    if (isDrawerOpen) syncSubtitleSection();
  },

  setDualMode(dual) {
    isDualMode = Boolean(dual);
    if (isDrawerOpen) syncSubtitleSection();
  },

  setSourceMode(mode) {
    if (mode === 'auto' || mode === 'transcript_only' || mode === 'ai_video') {
      currentSourceMode = mode;
      if (isDrawerOpen) syncSubtitleSection();
    }
  },

  setBadgeText(text) {
    badgeText = text ? String(text) : '';
    updateFabVisualState();
  },

  refresh() {
    if (isDrawerOpen) syncDrawerContent().catch(() => {});
  },

  registerAddon(key, renderFn) {
    if (!key || typeof renderFn !== 'function') return;
    addons.set(key, renderFn);
    lastToolsSig = '';
    if (isDrawerOpen) syncDrawerContent().catch(() => {});
  },

  isOpen() {
    return isDrawerOpen;
  },

  isVisible() {
    return Boolean(rootEl && fabBtn);
  },
};

if (typeof window !== 'undefined') {
  window.YouSub = window.YouSub || {};
  window.YouSub.MobileDrawer = MobileDrawer;
}
