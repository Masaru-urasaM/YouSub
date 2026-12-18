import { devLog, devWarn } from '../shared/constants.js';
import { DarkReaderShield } from './dark-reader-shield.js';

let container = null;
let translatedElement = null;
let originalElement = null;
let statusContainer = null;
let statusPortal = null;
let statusFullscreenListener = null;
let stagePillElement = null;
let stagePillTimer = null;
let spinnerElement = null;
let playerElement = null; // Cached reference to player
let storageListener = null; // Phase 53.1: Track listener for cleanup

let currentStyles = {}; // Track applied styles to avoid redundant updates
let _translationInProgress = false;
let stagePillEnabled = true;

let handles = {};
let playerObserver = null;
let playerClassObserver = null;
let observedBarElement = null;
let currentLayout = null;
let isDragging = false;
let pendingStatusQueue = [];
let pendingCreateTimer = null;

// How long the stage pill stays on screen after a terminal stage. The pill is not
// interactive (pointer-events: none), so an ERROR pill must never stay forever; the
// accompanying toast carries the Retry / dismiss controls.
const STAGE_PILL_COMPLETE_HIDE_MS = 2500;
const STAGE_PILL_ERROR_HIDE_MS = 8000;

const LAYOUT_MIN_WIDTH = 200;
const LAYOUT_MIN_HEIGHT = 40;
const BAR_SAFE_MARGIN_PX = 10;
const DEFAULT_CUSTOM_WIDTH_PCT = 86;
const DEFAULT_SHORTS_WIDTH_PCT = 92;
const ALLOWED_STATUS_TAGS = new Set(['strong', 'b', 'em', 'i', 'small', 'span', 'a', 'br']);

/**
 * Determine whether status toasts should render in a top-level fixed portal
 * (`#yousub-status-portal`) instead of inside `#yousub-overlay`.
 * On YouTube Mobile (`m.youtube.com`) and coarse-pointer touch viewports,
 * `#player-control-container` sits in a higher sibling stacking context above
 * `#movie_player`, blocking taps on any button mounted inside `#yousub-overlay`.
 * @param {object} [opts]
 * @returns {boolean}
 */
export function shouldUseStatusPortal(opts = {}) {
  if (typeof window === 'undefined' && !opts.hostname) return false;

  const host = String(
    opts.hostname ?? (typeof window !== 'undefined' ? window.location?.hostname : '') ?? ''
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

function getStatusPortalHost() {
  if (typeof document === 'undefined') return null;
  return (
    document.fullscreenElement ||
    document.webkitFullscreenElement ||
    document.body ||
    document.documentElement
  );
}

function syncStatusPortalHost() {
  if (!statusPortal) return;
  const host = getStatusPortalHost();
  if (host && statusPortal.parentNode !== host) {
    host.appendChild(statusPortal);
    DarkReaderShield.refresh();
  }
}

function ensureStatusPortal() {
  if (statusPortal) {
    syncStatusPortalHost();
    return statusPortal;
  }
  const host = getStatusPortalHost();
  if (!host) return null;

  statusPortal = document.createElement('div');
  statusPortal.id = 'yousub-status-portal';
  host.appendChild(statusPortal);
  DarkReaderShield.attach(statusPortal, { syncTheme: false });

  if (!statusFullscreenListener && typeof document !== 'undefined') {
    statusFullscreenListener = () => syncStatusPortalHost();
    document.addEventListener('fullscreenchange', statusFullscreenListener);
    document.addEventListener('webkitfullscreenchange', statusFullscreenListener);
  }
  return statusPortal;
}

function decodeBasicHtmlEntities(str) {
  if (!str || !str.includes('&')) return str;
  return str
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/gi, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

/**
 * Populate a status message container using pure DOM node construction (zero innerHTML).
 * Safely renders plain strings as well as YouSub's internal status formatting tags
 * (<strong>, <small>, <br>, <span>, <a data-action="open-settings">) so CSP Trusted Types
 * and Firefox Xray wrappers can never block or throw on toast notifications.
 * @param {HTMLElement} rootEl
 * @param {unknown} rawMessage
 */
function appendSafeStatusMarkup(rootEl, rawMessage) {
  if (!rootEl) return;
  rootEl.replaceChildren();
  const markup =
    rawMessage === null || rawMessage === undefined
      ? ''
      : typeof rawMessage === 'string'
        ? rawMessage
        : typeof rawMessage === 'object' && typeof rawMessage.wrapped === 'string'
          ? rawMessage.wrapped
          : String(rawMessage);
  if (!markup) return;
  if (!markup.includes('<') && !markup.includes('&')) {
    rootEl.textContent = markup;
    return;
  }

  const stack = [rootEl];
  const tagRe = /<(\/?)([a-zA-Z0-9]+)((?:\s+[^>]*?)?)\s*(\/?)>/g;
  let lastIndex = 0;
  let match;

  const currentParent = () => stack[stack.length - 1];
  const pushText = (rawText) => {
    if (!rawText) return;
    currentParent().appendChild(document.createTextNode(decodeBasicHtmlEntities(rawText)));
  };

  while ((match = tagRe.exec(markup)) !== null) {
    if (match.index > lastIndex) {
      pushText(markup.slice(lastIndex, match.index));
    }
    lastIndex = tagRe.lastIndex;

    const isClosing = match[1] === '/';
    const tagName = match[2].toLowerCase();
    const attrChunk = match[3] || '';
    const isSelfClosing = match[4] === '/' || tagName === 'br';

    if (!ALLOWED_STATUS_TAGS.has(tagName)) {
      continue;
    }

    if (isClosing) {
      for (let i = stack.length - 1; i >= 1; i--) {
        if (stack[i].tagName.toLowerCase() === tagName) {
          stack.length = i;
          break;
        }
      }
      continue;
    }

    const el = document.createElement(tagName);
    if (attrChunk) {
      const classMatch = attrChunk.match(/\bclass\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
      if (classMatch) {
        const cls = (classMatch[1] ?? classMatch[2] ?? '').trim();
        if (cls) el.className = cls;
      }
      const actionMatch = attrChunk.match(/\bdata-action\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
      if (actionMatch) {
        const act = (actionMatch[1] ?? actionMatch[2] ?? '').trim();
        if (act === 'open-settings') {
          el.setAttribute('data-action', 'open-settings');
        }
      }
    }
    currentParent().appendChild(el);
    if (!isSelfClosing) {
      stack.push(el);
    }
  }

  if (lastIndex < markup.length) {
    pushText(markup.slice(lastIndex));
  }
}

function isShortsPath() {
  return typeof window !== 'undefined' && window.location.pathname.startsWith('/shorts/');
}

function getDefaultCustomWidthPct() {
  return isShortsPath() ? DEFAULT_SHORTS_WIDTH_PCT : DEFAULT_CUSTOM_WIDTH_PCT;
}

function roundPct(val) {
  return Math.round((Number(val) || 0) * 100) / 100;
}

/**
 * Flatten ragged mid-sentence line breaks into spaces so subtitles fill horizontal
 * width cleanly instead of stacking 3-5 narrow lines, while keeping intentional
 * speaker/sound cue breaks ("- ...", "[...]").
 * @param {string} text
 * @returns {string}
 */
function normalizeSubtitleDisplayText(text) {
  if (!text || typeof text !== 'string') return '';
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/\n+(?!\s*[-—•[])/g, ' ')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

function getPlayerSize(el) {
  if (!el) return { width: 0, height: 0 };
  const rect = typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null;
  return {
    width: el.clientWidth || rect?.width || 0,
    height: el.clientHeight || rect?.height || 0,
  };
}

function clampPosition(left, top, width, height, playerW, playerH) {
  return {
    left: Math.max(0, Math.min(left, playerW - width)),
    top: Math.max(0, Math.min(top, playerH - height)),
  };
}

function clampRect(left, top, width, height, playerW, playerH) {
  width = Math.min(Math.max(width, LAYOUT_MIN_WIDTH), playerW);
  height = Math.min(Math.max(height, LAYOUT_MIN_HEIGHT), playerH);
  left = Math.max(0, Math.min(left, playerW - width));
  top = Math.max(0, Math.min(top, playerH - height));
  return { left, top, width, height };
}

const MOBILE_CONTROL_BAR_SELECTORS = [
  '#player-control-overlay:not([aria-hidden="true"]) .player-controls-bottom',
  '.ytm-custom-control .player-controls-bottom',
  '.player-controls-bottom',
];

function findBottomControlBar() {
  if (!playerElement) return null;
  const desktopBar = playerElement.querySelector('.ytp-chrome-bottom');
  if (desktopBar) return desktopBar;

  for (let i = 0; i < MOBILE_CONTROL_BAR_SELECTORS.length; i++) {
    const sel = MOBILE_CONTROL_BAR_SELECTORS[i];
    const mobileBar = playerElement.querySelector(sel) || document.querySelector(sel);
    if (!mobileBar) continue;
    if (
      typeof mobileBar.closest === 'function' &&
      mobileBar.closest('#player-control-overlay[aria-hidden="true"]')
    ) {
      continue;
    }
    return mobileBar;
  }
  return null;
}

function measureControlBarClearance() {
  if (!playerElement || isDragging) return 0;

  const controlsHidden =
    playerElement.classList.contains('ytp-autohide') ||
    playerElement.classList.contains('ytp-autohide-active') ||
    playerElement.classList.contains('ytp-hide-controls');
  if (controlsHidden) return 0;

  const chromeBottom = findBottomControlBar();
  if (!chromeBottom) return 0;

  if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    const cs = window.getComputedStyle(chromeBottom);
    if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) {
      return 0;
    }
  }

  const pRect = playerElement.getBoundingClientRect();
  const bRect = chromeBottom.getBoundingClientRect();
  const playerHeight = pRect.height || playerElement.clientHeight || 0;
  const playerBottom = pRect.bottom ?? (pRect.top || 0) + playerHeight;
  if (!playerHeight || !bRect.height || bRect.height <= 0) return 0;

  const rawClearance = playerBottom - bRect.top;
  if (rawClearance <= 0 || rawClearance >= playerHeight * 0.45) return 0;

  return Math.ceil(rawClearance + BAR_SAFE_MARGIN_PX);
}

function updateBarClearance() {
  if (!container || !playerElement) return;
  const chromeBottom = findBottomControlBar();
  if (chromeBottom && chromeBottom !== observedBarElement && playerObserver) {
    observedBarElement = chromeBottom;
    playerObserver.observe(chromeBottom);
  }
  const clearancePx = measureControlBarClearance();
  container.style.setProperty('--yousub-bar-clearance', `${clearancePx}px`);
}

function syncOverlayBounds() {
  if (!container || !playerElement || isDragging) return;
  const { width: pw, height: ph } = getPlayerSize(playerElement);
  if (!pw || !ph) return;

  const ch = container.offsetHeight || 0;
  const maxBottomPx = Math.max(0, ph - ch);
  container.style.setProperty('--yousub-max-bottom', `${Math.round(maxBottomPx)}px`);

  if (currentLayout && currentLayout.customMode && typeof currentLayout.leftPct === 'number') {
    const minWidthPct = (Math.min(LAYOUT_MIN_WIDTH, pw) / pw) * 100;
    const widthPct = roundPct(
      Math.max(minWidthPct, Math.min(currentLayout.widthPct ?? getDefaultCustomWidthPct(), 100))
    );
    const leftPct = roundPct(Math.max(0, Math.min(currentLayout.leftPct, 100 - widthPct)));
    container.style.width = widthPct + '%';
    container.style.left = leftPct + '%';
  }
}

function applyLayoutStyles() {
  if (!container || !currentLayout || !currentLayout.customMode) return;
  container.classList.add('yousub-custom-position');
  container.style.left = currentLayout.leftPct + '%';
  container.style.top = 'auto';
  container.style.width = currentLayout.widthPct + '%';
  container.style.maxWidth = '100%';
  container.style.bottom = '';
  container.style.minHeight = '';
  container.style.setProperty('--yousub-custom-bottom', currentLayout.bottomPct + '%');
}

function normalizeLayout(raw, pw, ph, curH = 0) {
  if (!raw || !raw.customMode) {
    return {
      customMode: false,
      leftPct: null,
      widthPct: null,
      bottomPct: null,
    };
  }
  if (
    typeof raw.leftPct === 'number' &&
    typeof raw.widthPct === 'number' &&
    typeof raw.bottomPct === 'number'
  ) {
    const widthPct = Math.max(5, Math.min(raw.widthPct, 100));
    const leftPct = Math.max(0, Math.min(raw.leftPct, 100 - widthPct));
    const bottomPct = Math.max(0, Math.min(raw.bottomPct, 100));
    return {
      customMode: true,
      leftPct,
      widthPct,
      bottomPct,
    };
  }
  if (typeof raw.centerXPct === 'number' && typeof raw.bottomPct === 'number') {
    const widthPct = Math.max(
      5,
      Math.min(raw.maxWidthPct ?? raw.widthPct ?? getDefaultCustomWidthPct(), 100)
    );
    const leftPct = Math.max(0, Math.min(raw.centerXPct - widthPct / 2, 100 - widthPct));
    const bottomPct = Math.max(0, Math.min(raw.bottomPct, 100));
    return {
      customMode: true,
      leftPct,
      widthPct,
      bottomPct,
    };
  }
  // Migrate legacy { leftPct, topPct, widthPct } to bottom-anchored left + width layout
  const widthPct = Math.max(
    5,
    Math.min(raw.widthPct || raw.maxWidthPct || getDefaultCustomWidthPct(), 100)
  );
  const leftPct = Math.max(0, Math.min(raw.leftPct ?? 50 - widthPct / 2, 100 - widthPct));
  const heightPct = ph > 0 && curH > 0 ? (curH / ph) * 100 : 12;
  const bottomPct = Math.max(0, 100 - (raw.topPct ?? 70) - heightPct);
  return {
    customMode: true,
    leftPct,
    widthPct,
    bottomPct,
  };
}

function enterCustomMode({ useDefaultWidth = false } = {}) {
  if (!container || !playerElement) return;
  const playerRect = playerElement.getBoundingClientRect();
  const containerRect = container.getBoundingClientRect();
  const pw = playerRect.width || playerElement.clientWidth;
  const ph = playerRect.height || playerElement.clientHeight;
  if (!pw || !ph) return;

  const rawWidthPct = (Math.max(containerRect.width, LAYOUT_MIN_WIDTH) / pw) * 100;
  const widthPct = Math.min(
    100,
    useDefaultWidth ? Math.max(rawWidthPct, getDefaultCustomWidthPct()) : rawWidthPct
  );
  const centerXPct = ((containerRect.left - playerRect.left + containerRect.width / 2) / pw) * 100;
  const rawLeftPct = useDefaultWidth
    ? centerXPct - widthPct / 2
    : ((containerRect.left - playerRect.left) / pw) * 100;
  const leftPct = Math.max(0, Math.min(rawLeftPct, 100 - widthPct));

  const playerBottom = playerRect.bottom ?? playerRect.top + ph;
  const containerBottom = containerRect.bottom ?? containerRect.top + containerRect.height;
  const bottomPx = Math.max(0, playerBottom - containerBottom);

  currentLayout = {
    customMode: true,
    leftPct: roundPct(leftPct),
    widthPct: roundPct(widthPct),
    bottomPct: roundPct((bottomPx / ph) * 100),
  };

  applyLayoutStyles();
}

function exitCustomMode() {
  if (!container) return;
  container.classList.remove('yousub-custom-position', 'yousub-resizing');
  container.style.left = '';
  container.style.top = '';
  container.style.width = '';
  container.style.maxWidth = '';
  container.style.minHeight = '';
  container.style.bottom = '';
  container.style.removeProperty('--yousub-custom-bottom');
  container.style.removeProperty('--yousub-max-bottom');
  currentLayout = {
    customMode: false,
    leftPct: null,
    widthPct: null,
    bottomPct: null,
  };
  updateBarClearance();
  syncOverlayBounds();
}

function applyLayout() {
  if (!container || !playerElement || !currentLayout || !currentLayout.customMode) return;
  applyLayoutStyles();
  reclampToPlayer();
  updateBarClearance();
}

function reclampToPlayer() {
  if (!container || !playerElement || !currentLayout || !currentLayout.customMode) return;
  const { width: pw, height: ph } = getPlayerSize(playerElement);
  if (!pw || !ph) return;

  const minWidthPct = (Math.min(LAYOUT_MIN_WIDTH, pw) / pw) * 100;
  const widthPct = roundPct(
    Math.min(Math.max(currentLayout.widthPct ?? getDefaultCustomWidthPct(), minWidthPct), 100)
  );
  currentLayout.widthPct = widthPct;
  currentLayout.leftPct = roundPct(
    Math.max(0, Math.min(currentLayout.leftPct ?? 0, 100 - widthPct))
  );

  const ch = container.offsetHeight || LAYOUT_MIN_HEIGHT;
  const maxBottomPct = Math.max(0, ((ph - Math.min(ch, ph)) / ph) * 100);
  currentLayout.bottomPct = roundPct(
    Math.max(0, Math.min(currentLayout.bottomPct ?? 0, maxBottomPct))
  );

  applyLayoutStyles();
  syncOverlayBounds();
}

function loadLayout() {
  const key = isShortsPath() ? 'shorts' : 'regular';
  chrome.storage.local.get(['yousub_overlay_layout']).then((res) => {
    const layouts = res.yousub_overlay_layout || {};
    const layout = layouts[key];
    if (layout && layout.customMode) {
      const { width: pw, height: ph } = getPlayerSize(playerElement);
      const curH = container ? container.offsetHeight : 0;
      currentLayout = normalizeLayout(layout, pw, ph, curH);
      applyLayout();
    } else {
      currentLayout = {
        customMode: false,
        leftPct: null,
        widthPct: null,
        bottomPct: null,
      };
      updateBarClearance();
      syncOverlayBounds();
    }
  });
}

function saveLayout() {
  const key = isShortsPath() ? 'shorts' : 'regular';
  chrome.storage.local.get(['yousub_overlay_layout']).then((res) => {
    const layouts = res.yousub_overlay_layout || {};
    layouts[key] = { ...currentLayout };
    chrome.storage.local.set({ yousub_overlay_layout: layouts });
  });
}

function attachMoveHandler(handleEl) {
  handleEl.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    handleEl.setPointerCapture(e.pointerId);

    const playerRect = playerElement.getBoundingClientRect();
    const pw = playerRect.width || playerElement.clientWidth;
    const ph = playerRect.height || playerElement.clientHeight;
    if (!currentLayout || !currentLayout.customMode) {
      enterCustomMode({ useDefaultWidth: true });
    }
    const containerRect = container.getBoundingClientRect();
    const curW =
      pw && currentLayout.widthPct
        ? (currentLayout.widthPct / 100) * pw
        : container.offsetWidth || containerRect.width;
    const curH = container.offsetHeight || containerRect.height;
    const startLeftPx = pw
      ? (currentLayout.leftPct / 100) * pw
      : containerRect.left - playerRect.left;
    const offsetX = e.clientX - (playerRect.left + startLeftPx);
    const offsetY = e.clientY - containerRect.top;

    isDragging = true;
    container.classList.add('yousub-dragging');
    updateBarClearance();

    const onMove = (ev) => {
      if (!pw || !ph) return;
      const newLeft = ev.clientX - playerRect.left - offsetX;
      const newTop = ev.clientY - playerRect.top - offsetY;
      const clamped = clampPosition(newLeft, newTop, curW, curH, pw, ph);

      const leftPct = roundPct((clamped.left / pw) * 100);
      const bottomPx = Math.max(0, ph - (clamped.top + curH));
      const bottomPct = roundPct((bottomPx / ph) * 100);

      currentLayout.leftPct = leftPct;
      currentLayout.bottomPct = bottomPct;
      container.style.left = leftPct + '%';
      container.style.setProperty('--yousub-custom-bottom', bottomPct + '%');
    };

    const onUp = (ev) => {
      handleEl.releasePointerCapture(ev.pointerId);
      handleEl.removeEventListener('pointermove', onMove);
      handleEl.removeEventListener('pointerup', onUp);
      handleEl.removeEventListener('pointercancel', onUp);
      isDragging = false;
      container.classList.remove('yousub-dragging');
      updateBarClearance();
      syncOverlayBounds();
      saveLayout();
    };

    handleEl.addEventListener('pointermove', onMove);
    handleEl.addEventListener('pointerup', onUp);
    handleEl.addEventListener('pointercancel', onUp);
  });
}

function attachResizeHandler(handleEl, corner) {
  handleEl.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    handleEl.setPointerCapture(e.pointerId);

    const playerRect = playerElement.getBoundingClientRect();
    const startRect = container.getBoundingClientRect();
    const pw = playerRect.width || playerElement.clientWidth;
    const ph = playerRect.height || playerElement.clientHeight;
    const startX = e.clientX;
    const startY = e.clientY;
    const startLeft = startRect.left - playerRect.left;
    const startTop = startRect.top - playerRect.top;
    const startWidth = startRect.width;
    const startHeight = startRect.height;

    if (!currentLayout || !currentLayout.customMode) {
      enterCustomMode({ useDefaultWidth: false });
    }
    const baseBottomPct = currentLayout.bottomPct ?? 0;

    isDragging = true;
    container.classList.add('yousub-dragging', 'yousub-resizing');
    updateBarClearance();

    const onMove = (ev) => {
      if (!pw || !ph) return;
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      const minW = Math.min(LAYOUT_MIN_WIDTH, pw);

      let newLeft = startLeft;
      let newWidth = startWidth;
      const rightEdge = Math.min(pw, startLeft + startWidth);

      if (corner.includes('w')) {
        newWidth = Math.max(minW, Math.min(rightEdge, startWidth - dx));
        newLeft = rightEdge - newWidth;
      } else if (corner.includes('e')) {
        newLeft = Math.max(0, startLeft);
        newWidth = Math.max(minW, Math.min(pw - newLeft, startWidth + dx));
      }

      const clampedRect = clampRect(newLeft, startTop, newWidth, startHeight, pw, ph);
      const leftPct = roundPct((clampedRect.left / pw) * 100);
      const widthPct = roundPct((clampedRect.width / pw) * 100);

      let bottomPct = baseBottomPct;
      if (corner.includes('s')) {
        const minTop = startTop + LAYOUT_MIN_HEIGHT;
        const newBottomEdge = Math.max(minTop, Math.min(ph, startTop + startHeight + dy));
        bottomPct = roundPct((Math.max(0, ph - newBottomEdge) / ph) * 100);
      }

      container.style.left = leftPct + '%';
      container.style.width = widthPct + '%';
      container.style.maxWidth = '100%';
      container.style.setProperty('--yousub-custom-bottom', bottomPct + '%');

      currentLayout.leftPct = leftPct;
      currentLayout.widthPct = widthPct;
      currentLayout.bottomPct = bottomPct;
    };

    const onUp = (ev) => {
      handleEl.releasePointerCapture(ev.pointerId);
      handleEl.removeEventListener('pointermove', onMove);
      handleEl.removeEventListener('pointerup', onUp);
      handleEl.removeEventListener('pointercancel', onUp);
      isDragging = false;
      container.classList.remove('yousub-dragging', 'yousub-resizing');
      updateBarClearance();
      syncOverlayBounds();
      saveLayout();
    };

    handleEl.addEventListener('pointermove', onMove);
    handleEl.addEventListener('pointerup', onUp);
    handleEl.addEventListener('pointercancel', onUp);
  });
}

function attachResetHandler(handleEl) {
  handleEl.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    Overlay.resetLayout();
  });
}

function createHandles() {
  const types = ['nw', 'ne', 'sw', 'se', 'w', 'e', 'move', 'reset'];
  types.forEach((type) => {
    const el = document.createElement('div');
    el.className = 'yousub-handle yousub-handle-' + type;
    container.appendChild(el);
    handles[type] = el;
  });

  ['nw', 'ne', 'sw', 'se', 'w', 'e'].forEach((edge) => {
    attachResizeHandler(handles[edge], edge);
  });
  attachMoveHandler(handles.move);
  attachResetHandler(handles.reset);
}

function setupPlayerObserver() {
  if (playerObserver) playerObserver.disconnect();
  observedBarElement = null;
  playerObserver = new ResizeObserver(() => {
    if (currentLayout && currentLayout.customMode) {
      reclampToPlayer();
    } else {
      syncOverlayBounds();
    }
    updateBarClearance();
  });
  playerObserver.observe(playerElement);

  const chromeBottom = findBottomControlBar();
  if (chromeBottom) {
    observedBarElement = chromeBottom;
    playerObserver.observe(chromeBottom);
  }

  if (typeof MutationObserver !== 'undefined') {
    if (playerClassObserver) playerClassObserver.disconnect();
    playerClassObserver = new MutationObserver(() => {
      updateBarClearance();
    });
    playerClassObserver.observe(playerElement, {
      attributes: true,
      attributeFilter: ['class'],
    });
  }

  updateBarClearance();
}

function findPlayerElement(isShorts) {
  if (isShorts) {
    // Phase 50.5 + 2026 Shorts DOM: #shorts-player persists even when [is-active] is absent
    return (
      document.querySelector('ytd-reel-video-renderer[is-active] .html5-video-player') ||
      document.getElementById('shorts-player') ||
      document.querySelector('ytd-shorts .html5-video-player') ||
      document.querySelector('.ytd-reel-video-renderer[is-active] .html5-video-player')
    );
  }
  return (
    document.getElementById('movie_player') ||
    document.querySelector('#player-container-id .html5-video-player') ||
    document.querySelector('ytm-player .html5-video-player') ||
    document.querySelector('.html5-video-player') ||
    document.querySelector('#ytd-player .html5-video-player') ||
    document.getElementById('player-container-id') ||
    document.querySelector('ytm-player')
  );
}

function readDroppedSubtitleFile(file) {
  if (!file) return Promise.reject(new Error('No file selected'));
  const MAX_SUBTITLE_FILE_BYTES = 5 * 1024 * 1024;
  if (file.size > MAX_SUBTITLE_FILE_BYTES) {
    return Promise.reject(new Error('Subtitle file exceeds 5 MB limit'));
  }
  if (typeof file.text === 'function') {
    return file.text();
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(reader.error || new Error('Failed to read file'));
    reader.readAsText(file);
  });
}

function createOverlay() {
  if (container) return; // Already created

  const isShorts = window.location.pathname.startsWith('/shorts/');
  playerElement = findPlayerElement(isShorts);

  if (!playerElement) {
    devWarn('[YouSub] Overlay: Player container not found. Retrying in 500ms...');
    if (!pendingCreateTimer) {
      pendingCreateTimer = setTimeout(() => {
        pendingCreateTimer = null;
        createOverlay();
      }, 500);
    }
    return;
  }
  if (pendingCreateTimer) {
    clearTimeout(pendingCreateTimer);
    pendingCreateTimer = null;
  }

  container = document.createElement('div');
  container.id = 'yousub-overlay';
  if (isShorts) container.classList.add('yousub-shorts');

  // Compact Sparrow-inspired pipeline stage pill (Phase 80d)
  stagePillElement = document.createElement('div');
  stagePillElement.id = 'yousub-stage-pill';
  stagePillElement.className = 'yousub-stage-pill hidden';
  stagePillElement.setAttribute('aria-live', 'polite');
  container.appendChild(stagePillElement);

  // Status messages container (top of overlay)
  statusContainer = document.createElement('div');
  statusContainer.id = 'yousub-status-container';
  container.appendChild(statusContainer);

  // Main translated line
  translatedElement = document.createElement('div');
  translatedElement.id = 'yousub-text-translated';
  translatedElement.className = 'yousub-text-line';

  // Original source line
  originalElement = document.createElement('div');
  originalElement.id = 'yousub-text-original';
  originalElement.className = 'yousub-text-line hidden';

  // Spinner (Loading indicator)
  spinnerElement = document.createElement('div');
  spinnerElement.id = 'yousub-spinner';
  spinnerElement.className = 'hidden';
  container.appendChild(spinnerElement);

  container.appendChild(translatedElement);
  container.appendChild(originalElement);
  playerElement.appendChild(container);
  DarkReaderShield.attach(container, { syncTheme: false });

  // Initial style application
  Overlay.refreshStyles();

  // Phase 53.1: Store listener reference for cleanup in destroy()
  storageListener = (changes, area) => {
    if (area === 'local' && changes.yousub_appearance) {
      Overlay.applyStyles(changes.yousub_appearance.newValue);
    }
  };
  chrome.storage.onChanged.addListener(storageListener);

  createHandles();
  loadLayout();
  setupPlayerObserver();

  devLog('[YouSub] Overlay: Dynamic overlay created (ESM).');

  if (pendingStatusQueue.length > 0) {
    const queued = pendingStatusQueue.splice(0, pendingStatusQueue.length);
    for (const item of queued) {
      Overlay.showStatus(item.message, item.type, item.duration, item.options);
    }
  }
}

export const Overlay = {
  init: function () {
    createOverlay();
  },

  show: function () {
    // Phase 52.2: Verify playerElement is still valid before showing
    if (container && playerElement) {
      const isShorts = window.location.pathname.startsWith('/shorts/');
      const activeReel = isShorts
        ? document.querySelector('ytd-reel-video-renderer[is-active]')
        : null;
      const expectedPlayer = findPlayerElement(isShorts);
      const isStale =
        !playerElement.isConnected ||
        (expectedPlayer && expectedPlayer !== playerElement) ||
        (activeReel && !activeReel.contains(playerElement));
      if (isStale) {
        this.destroy();
      }
    }
    createOverlay();
    if (container) {
      container.classList.add('yousub-visible');
      updateBarClearance();
      syncOverlayBounds();
    }
  },

  hide: function () {
    if (container && !isDragging) {
      if (translatedElement) translatedElement.textContent = '';
      if (originalElement) originalElement.classList.add('hidden');
      const hasStatus = statusContainer && statusContainer.children.length > 0;
      const hasPill = stagePillElement && !stagePillElement.classList.contains('hidden');
      if (!hasStatus && !hasPill) {
        container.classList.remove('yousub-visible');
      }
    }
  },

  clearStatus: function (statusId) {
    const hosts = [statusContainer, statusPortal].filter(Boolean);
    if (hosts.length === 0) return;
    for (const host of hosts) {
      if (statusId) {
        const target = host.querySelector(`[data-status-id="${statusId}"]`);
        if (target && target.parentNode) target.parentNode.removeChild(target);
      } else {
        host.textContent = '';
      }
    }
    if (
      container &&
      !isDragging &&
      (!statusContainer || statusContainer.children.length === 0) &&
      (!translatedElement || !translatedElement.textContent) &&
      !_translationInProgress
    ) {
      container.classList.remove('yousub-visible');
    }
  },

  setLoading: function (isLoading) {
    createOverlay();
    if (!container || !spinnerElement) return;
    _translationInProgress = isLoading;

    if (isLoading) {
      container.classList.add('yousub-loading');
      spinnerElement.classList.remove('hidden');
      if (translatedElement) translatedElement.classList.add('yousub-dimmed');
      if (originalElement) originalElement.classList.add('yousub-dimmed');
    } else {
      container.classList.remove('yousub-loading');
      spinnerElement.classList.add('hidden');
      if (translatedElement) translatedElement.classList.remove('yousub-dimmed');
      if (originalElement) originalElement.classList.remove('yousub-dimmed');
    }
  },

  /**
   * Display a status message on the overlay.
   * @param {string} message Text/HTML to show (sanitized via TrustedTypes).
   * @param {string} type 'info', 'success', 'warning', 'error'.
   * @param {number} [duration=4000] Timeout in ms; <= 0 stays sticky until dismissed.
   * @param {Object} [options] Optional interactive controls (dismissible, onImportSubtitleFile,
   *   actions, id). `onDismiss()` runs once when the user taps ✕ (not on the auto timeout),
   *   for example to clear the stage pill that belongs to the same error.
   */
  showStatus: function (message, type, duration, options = {}) {
    const usePortal = shouldUseStatusPortal();
    let targetHost = null;
    if (usePortal) {
      targetHost = ensureStatusPortal();
    } else {
      this.init();
      targetHost = statusContainer;
    }

    if (!targetHost) {
      if (pendingStatusQueue.length >= 3) pendingStatusQueue.shift();
      pendingStatusQueue.push({ message, type, duration, options });
      return;
    }

    if (!usePortal) {
      this.show(); // Ensure overlay is visible if showing status inside player overlay
    }

    if (options.id) {
      for (const host of [statusContainer, statusPortal]) {
        if (!host) continue;
        const existing = host.querySelector(`[data-status-id="${options.id}"]`);
        if (existing && existing.parentNode) {
          existing.parentNode.removeChild(existing);
        }
      }
    }

    const msgEl = document.createElement('div');
    // Phase 55: Whitelist valid status types
    const validTypes = ['info', 'success', 'warning', 'error'];
    const safeType = validTypes.includes(type) ? type : 'info';
    msgEl.className = 'yousub-status-msg yousub-status-' + safeType;
    if (options.id) msgEl.setAttribute('data-status-id', options.id);

    const removeMsg = () => {
      if (msgEl.parentNode) {
        msgEl.parentNode.removeChild(msgEl);
      }
      if (
        !usePortal &&
        container &&
        !isDragging &&
        statusContainer &&
        statusContainer.children.length === 0 &&
        (!translatedElement || !translatedElement.textContent) &&
        !_translationInProgress
      ) {
        container.classList.remove('yousub-visible');
      }
    };

    const bodyEl = document.createElement('div');
    bodyEl.className = 'yousub-status-body';
    appendSafeStatusMarkup(bodyEl, message);
    msgEl.appendChild(bodyEl);

    // Enable click handling for specialized actions (e.g. Open Settings)
    const actionLink = bodyEl.querySelector('[data-action="open-settings"]');
    if (actionLink) {
      actionLink.style.cursor = 'pointer';
      actionLink.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        chrome.runtime.sendMessage({ type: 'YOUSUB_OPEN_SETTINGS' });
      });
    }

    const effectiveDuration = duration === undefined || duration === null ? 4000 : duration;

    if (options.dismissible || effectiveDuration <= 0) {
      msgEl.classList.add('yousub-status-dismissible');
      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'yousub-status-close';
      closeBtn.setAttribute('aria-label', 'Dismiss');
      closeBtn.textContent = '✕';
      closeBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        removeMsg();
        if (typeof options.onDismiss === 'function') {
          try {
            options.onDismiss();
          } catch (err) {
            devWarn('[YouSub] Overlay: onDismiss handler failed:', err);
          }
        }
      });
      msgEl.appendChild(closeBtn);
    }

    const hasActions =
      typeof options.onImportSubtitleFile === 'function' ||
      (Array.isArray(options.actions) && options.actions.length > 0);
    if (hasActions) {
      const actionsRow = document.createElement('div');
      actionsRow.className = 'yousub-status-actions';

      if (typeof options.onImportSubtitleFile === 'function') {
        msgEl.classList.add('yousub-status-interactive');
        const fileInput = document.createElement('input');
        fileInput.type = 'file';
        fileInput.accept = '.srt,.vtt,text/vtt,application/x-subrip';
        fileInput.className = 'yousub-file-input-hidden';
        fileInput.addEventListener('click', (e) => e.stopPropagation());
        fileInput.addEventListener('change', async (e) => {
          e.stopPropagation();
          const file = fileInput.files && fileInput.files[0];
          fileInput.value = '';
          if (!file) return;
          try {
            const text = await readDroppedSubtitleFile(file);
            options.onImportSubtitleFile(text, file.name, removeMsg);
          } catch (err) {
            Overlay.showStatus(err.message || 'Failed to read subtitle file', 'error', 4000);
          }
        });

        const importBtn = document.createElement('button');
        importBtn.type = 'button';
        importBtn.className = 'yousub-status-btn';
        importBtn.textContent = options.importLabel || 'Import .srt / .vtt';
        importBtn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          fileInput.click();
        });

        actionsRow.appendChild(importBtn);
        actionsRow.appendChild(fileInput);

        msgEl.addEventListener('dragover', (e) => {
          e.preventDefault();
          e.stopPropagation();
          msgEl.classList.add('yousub-drop-active');
        });
        msgEl.addEventListener('dragleave', (e) => {
          e.preventDefault();
          e.stopPropagation();
          msgEl.classList.remove('yousub-drop-active');
        });
        msgEl.addEventListener('drop', async (e) => {
          e.preventDefault();
          e.stopPropagation();
          msgEl.classList.remove('yousub-drop-active');
          const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
          if (!file) return;
          try {
            const text = await readDroppedSubtitleFile(file);
            options.onImportSubtitleFile(text, file.name, removeMsg);
          } catch (err) {
            Overlay.showStatus(err.message || 'Failed to read subtitle file', 'error', 4000);
          }
        });
      }

      if (Array.isArray(options.actions)) {
        for (const action of options.actions) {
          if (!action || typeof action.onClick !== 'function') continue;
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'yousub-status-btn';
          btn.textContent = action.label || 'Action';
          btn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            action.onClick(removeMsg);
          });
          actionsRow.appendChild(btn);
        }
      }

      msgEl.appendChild(actionsRow);
    }

    if (hasActions || options.dismissible || effectiveDuration <= 0 || Boolean(actionLink)) {
      ['click', 'pointerdown', 'mousedown', 'touchstart', 'touchend'].forEach((evtName) => {
        msgEl.addEventListener(evtName, (e) => e.stopPropagation());
      });
    }

    targetHost.appendChild(msgEl);
    if (!usePortal) {
      syncOverlayBounds();
    }

    if (effectiveDuration > 0) {
      setTimeout(removeMsg, effectiveDuration);
    }
  },

  /**
   * @param {string} translated
   * @param {string} original
   * @param {boolean} isDualMode
   * @param {boolean} [isTranslated] If true, show at full opacity even during loading
   */
  renderSubtitles: function (translated, original, isDualMode, isTranslated) {
    createOverlay();
    if (!translatedElement || !originalElement) return;

    // Use textContent for safety and performance (Phase 50.1.3)
    translatedElement.textContent = normalizeSubtitleDisplayText(translated);

    const normalizedOrig = normalizeSubtitleDisplayText(original);
    if (isDualMode && normalizedOrig) {
      originalElement.textContent = normalizedOrig;
      originalElement.classList.remove('hidden');
    } else {
      originalElement.classList.add('hidden');
    }

    if (isTranslated) {
      translatedElement.classList.remove('yousub-dimmed');
      originalElement.classList.remove('yousub-dimmed');
      if (spinnerElement) spinnerElement.classList.add('hidden');
    } else if (_translationInProgress) {
      translatedElement.classList.add('yousub-dimmed');
      originalElement.classList.add('yousub-dimmed');
      if (spinnerElement) spinnerElement.classList.remove('hidden');
    }

    syncOverlayBounds();
  },

  /**
   * Fetches current style preference and applies it.
   */
  refreshStyles: function () {
    chrome.storage.local.get(['yousub_appearance']).then((res) => {
      if (res.yousub_appearance) {
        this.applyStyles(res.yousub_appearance);
      }
    });
  },

  /**
   * Updates the DOM styles directly.
   */
  applyStyles: function (styles) {
    if (!container || !translatedElement || !styles) return;

    if (styles.fontSize !== undefined && currentStyles.fontSize !== styles.fontSize) {
      translatedElement.style.fontSize = styles.fontSize + 'em';
      originalElement.style.fontSize = styles.fontSize * 0.7 + 'em';
      currentStyles.fontSize = styles.fontSize;
    }

    if (styles.fontColor !== undefined && currentStyles.fontColor !== styles.fontColor) {
      container.style.setProperty('--yousub-font-color', styles.fontColor);
      currentStyles.fontColor = styles.fontColor;
    }

    if (styles.bgOpacity !== undefined && currentStyles.bgOpacity !== styles.bgOpacity) {
      const opacity = styles.bgOpacity || 0;
      container.style.backgroundColor = 'rgba(0, 0, 0, ' + opacity + ')';
      currentStyles.bgOpacity = styles.bgOpacity;
    }

    if (styles.posBottom !== undefined && currentStyles.posBottom !== styles.posBottom) {
      container.style.setProperty('--yousub-pos-bottom', styles.posBottom + 'px');
      currentStyles.posBottom = styles.posBottom;
    }

    if (styles.showStagePill !== undefined) {
      const enabled = styles.showStagePill !== false;
      if (currentStyles.showStagePill !== enabled) {
        currentStyles.showStagePill = enabled;
        stagePillEnabled = enabled;
        if (!enabled) {
          this.clearStagePill();
        }
      }
    }

    syncOverlayBounds();
  },

  setText: function (text) {
    this.renderSubtitles(text, '', false);
  },

  resetLayout: function () {
    if (container) {
      exitCustomMode();
      saveLayout();
    } else {
      const key = isShortsPath() ? 'shorts' : 'regular';
      chrome.storage.local.get(['yousub_overlay_layout']).then((res) => {
        const layouts = res.yousub_overlay_layout || {};
        layouts[key] = { customMode: false };
        chrome.storage.local.set({ yousub_overlay_layout: layouts });
      });
    }
  },

  setTouchHandlesVisible: function (visible) {
    const show = Boolean(visible);
    if (show) {
      this.show();
    }
    if (!container) return false;
    container.classList.toggle('yousub-touch-handles', show);
    return container.classList.contains('yousub-touch-handles');
  },

  areTouchHandlesVisible: function () {
    return Boolean(container && container.classList.contains('yousub-touch-handles'));
  },

  /**
   * Update the compact Sparrow-style on-player stage pill with Past / Present / Future chips.
   * @param {Object|null} snapshot Telemetry snapshot from PipelineTelemetry
   */
  updateStagePill: function (snapshot) {
    if (!snapshot || !stagePillEnabled) return;
    createOverlay();
    if (!stagePillElement || !stagePillEnabled) return;

    if (stagePillTimer) {
      clearTimeout(stagePillTimer);
      stagePillTimer = null;
    }

    const STAGE_LABELS = {
      IDLE: 'Preparing...',
      EXTRACT: 'Scanning subtitles...',
      COALESCE: 'Merging cues...',
      ROUTE: 'Translating...',
      VERIFY: 'Verifying...',
      SYNC_CACHE: 'Syncing...',
    };

    const batches = Array.isArray(snapshot.batches) ? snapshot.batches : [];
    const totalBatches = batches.length || snapshot.metrics?.batchCount || 0;
    const rawCount = snapshot.coalescer?.rawCount || 0;
    const coalCount = snapshot.coalescer?.coalescedCount || 0;

    // Past chip
    let pastText = 'Extract ✓';
    if (snapshot.mode === 'cache') {
      const cacheCount = snapshot.sink?.totalCues || coalCount || 0;
      pastText = cacheCount > 0 ? `Cache ✓ ${cacheCount} cues` : 'Cache ✓';
    } else if (snapshot.stage === 'ERROR' && rawCount === 0 && coalCount === 0) {
      // Nothing was extracted, so the failure happened at the extraction step.
      pastText = 'Extract ✗';
    } else if (snapshot.stage === 'EXTRACT' || snapshot.stage === 'IDLE') {
      pastText = snapshot.mode === 'gemini-video' ? 'Gemini AI' : 'Subtitles';
    } else if (rawCount > 0 && coalCount > 0 && rawCount !== coalCount) {
      pastText = `Extract ✓ ${rawCount}→${coalCount} cues`;
    } else if (coalCount > 0) {
      pastText = `Extract ✓ ${coalCount} cues`;
    }

    // Present chip
    const inFlight = batches.find((b) => b.status === 'IN_FLIGHT');
    const modelStr = snapshot.router?.activeModel || snapshot.router?.activeProvider || '';
    let presentText = STAGE_LABELS[snapshot.stage] || 'Translating...';
    let presentCls = 'yousub-pill-chip yousub-pill-present';

    if (snapshot.stage === 'ERROR') {
      presentText = snapshot.error?.failureReason || 'Error';
      presentCls = 'yousub-pill-chip yousub-pill-error';
    } else if (snapshot.stage === 'COMPLETE') {
      presentText = `Synced ${snapshot.sink?.syncedCues || coalCount || 0} cues`;
      presentCls = 'yousub-pill-chip yousub-pill-past';
    } else if (inFlight) {
      const bLabel = `#${(inFlight.batchIndex ?? 0) + 1}${totalBatches ? `/${totalBatches}` : ''}`;
      const seekTag = inFlight.isSeekTarget ? ' ⚡Seek' : '';
      presentText = `${modelStr ? `${modelStr} · ` : ''}${bLabel}${seekTag}`;
    } else if (modelStr && snapshot.stage === 'ROUTE') {
      presentText = `${modelStr} · Translating...`;
    }

    // Future chip (hidden when there is nothing upcoming). An ERROR pill has no future
    // chip: the pill cannot be tapped, so a "Retry" label here was a dead end on touch
    // devices. Retry / dismiss live in the error toast instead.
    const prefetch = batches.find((b) => b.status === 'PREFETCH');
    const nextPending = prefetch || batches.find((b) => b.status === 'PENDING');
    let futureText = '';
    if (snapshot.stage === 'COMPLETE') {
      if (snapshot.sink?.cached) futureText = 'Cached ✓';
    } else if (snapshot.stage === 'ERROR') {
      futureText = '';
    } else if (nextPending) {
      futureText = `Next #${(nextPending.batchIndex ?? 0) + 1}`;
    } else if (totalBatches > 1 && inFlight && (inFlight.batchIndex ?? 0) + 1 < totalBatches) {
      futureText = `Next #${(inFlight.batchIndex ?? 0) + 2}`;
    } else if (inFlight) {
      futureText = 'Finalizing';
    }

    stagePillElement.textContent = '';

    const pastEl = document.createElement('span');
    pastEl.className = 'yousub-pill-chip yousub-pill-past';
    pastEl.textContent = pastText;

    const arrow1 = document.createElement('span');
    arrow1.className = 'yousub-pill-arrow';
    arrow1.textContent = '→';

    const presEl = document.createElement('span');
    presEl.className = presentCls;
    presEl.textContent = presentText;

    stagePillElement.appendChild(pastEl);
    stagePillElement.appendChild(arrow1);
    stagePillElement.appendChild(presEl);

    if (futureText) {
      const arrow2 = document.createElement('span');
      arrow2.className = 'yousub-pill-arrow';
      arrow2.textContent = '→';

      const futEl = document.createElement('span');
      futEl.className = 'yousub-pill-chip yousub-pill-future';
      futEl.textContent = futureText;

      stagePillElement.appendChild(arrow2);
      stagePillElement.appendChild(futEl);
    }

    stagePillElement.classList.remove('hidden');
    this.show();

    const hideAfterMs =
      snapshot.stage === 'COMPLETE'
        ? STAGE_PILL_COMPLETE_HIDE_MS
        : snapshot.stage === 'ERROR'
          ? STAGE_PILL_ERROR_HIDE_MS
          : 0;
    if (hideAfterMs > 0) {
      stagePillTimer = setTimeout(() => {
        stagePillTimer = null;
        this.clearStagePill();
      }, hideAfterMs);
    }
  },

  clearStagePill: function () {
    if (stagePillTimer) {
      clearTimeout(stagePillTimer);
      stagePillTimer = null;
    }
    if (stagePillElement) {
      stagePillElement.classList.add('hidden');
      stagePillElement.textContent = '';
    }
    if (
      container &&
      !isDragging &&
      (!statusContainer || statusContainer.children.length === 0) &&
      (!translatedElement || !translatedElement.textContent) &&
      !_translationInProgress
    ) {
      container.classList.remove('yousub-visible');
    }
  },

  destroy: function () {
    if (stagePillTimer) {
      clearTimeout(stagePillTimer);
      stagePillTimer = null;
    }
    if (playerObserver) {
      playerObserver.disconnect();
      playerObserver = null;
    }
    if (playerClassObserver) {
      playerClassObserver.disconnect();
      playerClassObserver = null;
    }
    observedBarElement = null;
    // Phase 53.1: Remove storage listener to prevent accumulation
    if (storageListener) {
      chrome.storage.onChanged.removeListener(storageListener);
      storageListener = null;
    }
    if (container) {
      DarkReaderShield.detach(container);
      if (container.parentNode) {
        container.parentNode.removeChild(container);
      }
    }
    if (statusFullscreenListener && typeof document !== 'undefined') {
      document.removeEventListener('fullscreenchange', statusFullscreenListener);
      document.removeEventListener('webkitfullscreenchange', statusFullscreenListener);
      statusFullscreenListener = null;
    }
    if (statusPortal) {
      DarkReaderShield.detach(statusPortal);
      if (statusPortal.parentNode) {
        statusPortal.parentNode.removeChild(statusPortal);
      }
      statusPortal = null;
    }
    container = null;
    translatedElement = null;
    originalElement = null;
    statusContainer = null;
    stagePillElement = null;
    spinnerElement = null;
    playerElement = null;
    handles = {};
    isDragging = false;
    currentLayout = null;
    currentStyles = {};
    _translationInProgress = false;
    stagePillEnabled = true;
    pendingStatusQueue = [];
    if (pendingCreateTimer) {
      clearTimeout(pendingCreateTimer);
      pendingCreateTimer = null;
    }
    devLog('[YouSub] Overlay: Destroyed.');
  },
};

// Compatibility for legacy global access
if (typeof window !== 'undefined') {
  window.YouSub = window.YouSub || {};
  window.YouSub.Overlay = Overlay;
}
