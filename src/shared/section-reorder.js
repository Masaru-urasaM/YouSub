/**
 * section-reorder.js — 2-Second Press-and-Hold Drag-and-Drop + Collapsible Section Engine (Phase 95).
 *
 * Designed for Popup & Mobile In-Page Drawer so users never trigger accidental drags
 * while scrolling or tapping buttons:
 *   - Hold on section card/header for 2,000ms to enter reorder mode
 *   - Subtle progress bar reveals after 180ms and fills smoothly to 2,000ms
 *   - Moving > 8px (scrolling) or releasing before 2,000ms cancels silently
 *   - Full keyboard support: Alt+ArrowUp / Alt+ArrowDown on section headers
 *   - Persists per-surface order and collapsed state in chrome.storage.local
 */

import './libs/browser-polyfill.js';
import { PANEL_COLLAPSED_KEY } from './constants.js';

export const HOLD_DELAY_MS = 2000;
export const PROGRESS_SHOW_DELAY_MS = 180;
export const MOVE_CANCEL_PX = 8;

const INTERACTIVE_SELECTOR =
  'button, input, select, textarea, a, label, [data-no-drag], .ys-switch';

function getStorageLocal() {
  if (typeof browser !== 'undefined' && browser.storage?.local) return browser.storage.local;
  if (typeof chrome !== 'undefined' && chrome.storage?.local) return chrome.storage.local;
  return null;
}

export function normalizeSectionOrder(savedOrder, defaultOrder) {
  const defaults = Array.isArray(defaultOrder) ? defaultOrder.filter(Boolean) : [];
  if (!Array.isArray(savedOrder) || savedOrder.length === 0) return [...defaults];
  const validSet = new Set(defaults);
  const seen = new Set();
  const out = [];
  for (const id of savedOrder) {
    if (validSet.has(id) && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  for (const id of defaults) {
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

export async function loadSectionOrder(storageKey, defaultOrder) {
  const storage = getStorageLocal();
  if (!storage || !storageKey) return [...defaultOrder];
  try {
    const res = await storage.get([storageKey]);
    return normalizeSectionOrder(res?.[storageKey], defaultOrder);
  } catch {
    return [...defaultOrder];
  }
}

export async function saveSectionOrder(storageKey, order, defaultOrder) {
  const normalized = normalizeSectionOrder(order, defaultOrder);
  const storage = getStorageLocal();
  if (storage && storageKey) {
    try {
      await storage.set({ [storageKey]: normalized });
    } catch {
      /* ignore */
    }
  }
  return normalized;
}

export async function resetSectionOrder(storageKey, defaultOrder) {
  const storage = getStorageLocal();
  if (storage && storageKey) {
    try {
      await storage.remove([storageKey]);
    } catch {
      /* ignore */
    }
  }
  return [...defaultOrder];
}

export async function loadCollapsedMap(surfaceId) {
  const storage = getStorageLocal();
  if (!storage || !surfaceId) return {};
  try {
    const res = await storage.get([PANEL_COLLAPSED_KEY]);
    const map = res?.[PANEL_COLLAPSED_KEY]?.[surfaceId];
    return map && typeof map === 'object' ? { ...map } : {};
  } catch {
    return {};
  }
}

export async function saveCollapsedState(surfaceId, sectionId, isCollapsed) {
  const storage = getStorageLocal();
  if (!storage || !surfaceId || !sectionId) return {};
  try {
    const res = await storage.get([PANEL_COLLAPSED_KEY]);
    const all =
      res?.[PANEL_COLLAPSED_KEY] && typeof res[PANEL_COLLAPSED_KEY] === 'object'
        ? { ...res[PANEL_COLLAPSED_KEY] }
        : {};
    const nextSurface =
      all[surfaceId] && typeof all[surfaceId] === 'object' ? { ...all[surfaceId] } : {};
    nextSurface[sectionId] = Boolean(isCollapsed);
    all[surfaceId] = nextSurface;
    await storage.set({ [PANEL_COLLAPSED_KEY]: all });
    return nextSurface;
  } catch {
    return {};
  }
}

export function applySectionOrder(containerEl, order) {
  if (!containerEl || !Array.isArray(order)) return;
  const byId = new Map();
  const sections = containerEl.querySelectorAll(':scope > [data-ys-section]');
  for (let i = 0; i < sections.length; i++) {
    const el = sections[i];
    const id = el.dataset.ysSection;
    if (id) byId.set(id, el);
  }
  for (const id of order) {
    const el = byId.get(id);
    if (el) containerEl.appendChild(el);
  }
}

function getCurrentDomOrder(containerEl) {
  const sections = containerEl.querySelectorAll(':scope > [data-ys-section]');
  const ids = [];
  for (let i = 0; i < sections.length; i++) {
    const id = sections[i].dataset.ysSection;
    if (id) ids.push(id);
  }
  return ids;
}

function isInteractiveTarget(target, stopAtEl) {
  if (!target || typeof target.closest !== 'function') return false;
  const hit = target.closest(INTERACTIVE_SELECTOR);
  if (!hit) return false;
  if (stopAtEl && hit === stopAtEl) return false;
  return !stopAtEl || stopAtEl.contains(hit);
}

function ensureHoldProgressBar(sectionEl) {
  let bar = sectionEl.querySelector(':scope > .ys-hold-progress');
  if (!bar) {
    bar = sectionEl.ownerDocument.createElement('div');
    bar.className = 'ys-hold-progress';
    bar.setAttribute('aria-hidden', 'true');
    sectionEl.prepend(bar);
  }
  return bar;
}

/**
 * Initialize 2s press-and-hold drag-and-drop + keyboard reorder + collapse persistence.
 * @param {HTMLElement} containerEl
 * @param {{
 *   surfaceId: string,
 *   storageKey: string,
 *   defaultOrder: string[],
 *   defaultCollapsed?: Record<string, boolean>,
 *   onOrderChange?: (order: string[]) => void,
 *   onCollapseChange?: (sectionId: string, collapsed: boolean) => void,
 * }} opts
 */
export function initSectionReorder(
  containerEl,
  {
    surfaceId,
    storageKey,
    defaultOrder = [],
    defaultCollapsed = {},
    onOrderChange = null,
    onCollapseChange = null,
  } = {}
) {
  if (!containerEl) return null;

  let currentOrder = [...defaultOrder];
  let collapsedState = { ...defaultCollapsed };

  let armingSection = null;
  let draggingSection = null;
  let placeholderEl = null;
  let activePointerId = null;
  let startX = 0;
  let startY = 0;
  let progressTimer = null;
  let holdTimer = null;

  function clearArmTimers() {
    if (progressTimer) {
      clearTimeout(progressTimer);
      progressTimer = null;
    }
    if (holdTimer) {
      clearTimeout(holdTimer);
      holdTimer = null;
    }
    if (armingSection) {
      armingSection.classList.remove('ys-hold-arming');
      armingSection = null;
    }
  }

  function applyCollapsedDom() {
    const sections = containerEl.querySelectorAll(':scope > [data-ys-section]');
    for (let i = 0; i < sections.length; i++) {
      const sec = sections[i];
      const id = sec.dataset.ysSection;
      const collapsed = Boolean(collapsedState[id]);
      sec.classList.toggle('is-collapsed', collapsed);
      const toggleBtn = sec.querySelector('[data-ys-collapse-toggle]');
      if (toggleBtn) {
        toggleBtn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
      }
    }
  }

  function commitOrderFromDom() {
    currentOrder = normalizeSectionOrder(getCurrentDomOrder(containerEl), defaultOrder);
    saveSectionOrder(storageKey, currentOrder, defaultOrder).catch(() => {});
    if (typeof onOrderChange === 'function') {
      onOrderChange([...currentOrder]);
    }
    return currentOrder;
  }

  function beginDrag(sectionEl, pointerId) {
    clearArmTimers();
    draggingSection = sectionEl;
    activePointerId = pointerId;
    sectionEl.classList.add('ys-section-dragging');

    try {
      if (typeof sectionEl.setPointerCapture === 'function' && pointerId != null) {
        sectionEl.setPointerCapture(pointerId);
      }
    } catch {
      /* jsdom or synthetic events may not support capture */
    }
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate(15);
      }
    } catch {
      /* ignore */
    }

    placeholderEl = sectionEl.ownerDocument.createElement('div');
    placeholderEl.className = 'ys-section-placeholder';
    const rect = sectionEl.getBoundingClientRect?.();
    placeholderEl.style.height = `${Math.max(44, Math.round(rect?.height || 56))}px`;
    containerEl.insertBefore(placeholderEl, sectionEl.nextSibling);
  }

  function updateDragPosition(clientY) {
    if (!draggingSection || !placeholderEl) return;
    const siblings = Array.from(containerEl.querySelectorAll(':scope > [data-ys-section]')).filter(
      (el) =>
        el !== draggingSection &&
        !el.classList.contains('hidden') &&
        !el.classList.contains('feature-hidden')
    );

    let inserted = false;
    for (const sib of siblings) {
      const rect = sib.getBoundingClientRect?.();
      if (!rect) continue;
      const midY = rect.top + rect.height / 2;
      if (clientY < midY) {
        containerEl.insertBefore(placeholderEl, sib);
        inserted = true;
        break;
      }
    }
    if (!inserted) {
      containerEl.appendChild(placeholderEl);
    }

    // Gentle container edge auto-scroll when dragging near top/bottom
    const containerRect = containerEl.getBoundingClientRect?.();
    if (containerRect && containerRect.height > 0 && typeof containerEl.scrollTop === 'number') {
      if (clientY < containerRect.top + 36) {
        containerEl.scrollTop = Math.max(0, containerEl.scrollTop - 16);
      } else if (clientY > containerRect.bottom - 36) {
        containerEl.scrollTop += 16;
      }
    }
  }

  function finishDrag(commit = true) {
    clearArmTimers();
    if (!draggingSection) {
      activePointerId = null;
      return;
    }
    const sec = draggingSection;
    draggingSection = null;
    sec.classList.remove('ys-section-dragging');
    try {
      if (typeof sec.releasePointerCapture === 'function' && activePointerId != null) {
        sec.releasePointerCapture(activePointerId);
      }
    } catch {
      /* ignore */
    }
    activePointerId = null;

    if (placeholderEl && placeholderEl.parentNode === containerEl) {
      if (commit) {
        containerEl.insertBefore(sec, placeholderEl);
      }
      placeholderEl.remove();
    }
    placeholderEl = null;

    if (commit) {
      commitOrderFromDom();
    }
  }

  function onPointerDown(e) {
    if (e.button !== undefined && e.button !== 0) return;
    const sectionEl = e.target?.closest?.('[data-ys-section]');
    if (!sectionEl || sectionEl.parentElement !== containerEl) return;
    if (isInteractiveTarget(e.target, sectionEl)) return;

    clearArmTimers();
    armingSection = sectionEl;
    activePointerId = e.pointerId ?? null;
    startX = Number(e.clientX) || 0;
    startY = Number(e.clientY) || 0;
    ensureHoldProgressBar(sectionEl);

    progressTimer = setTimeout(() => {
      progressTimer = null;
      if (armingSection === sectionEl) {
        sectionEl.classList.add('ys-hold-arming');
      }
    }, PROGRESS_SHOW_DELAY_MS);

    holdTimer = setTimeout(() => {
      holdTimer = null;
      if (armingSection === sectionEl) {
        beginDrag(sectionEl, activePointerId);
      }
    }, HOLD_DELAY_MS);
  }

  function onPointerMove(e) {
    if (draggingSection) {
      updateDragPosition(Number(e.clientY) || 0);
      return;
    }
    if (!armingSection) return;
    const dx = (Number(e.clientX) || 0) - startX;
    const dy = (Number(e.clientY) || 0) - startY;
    if (Math.hypot(dx, dy) > MOVE_CANCEL_PX) {
      clearArmTimers();
      activePointerId = null;
    }
  }

  function onPointerUp() {
    if (draggingSection) {
      finishDrag(true);
    } else {
      clearArmTimers();
      activePointerId = null;
    }
  }

  function onPointerCancel() {
    if (draggingSection) {
      finishDrag(false);
    } else {
      clearArmTimers();
      activePointerId = null;
    }
  }

  function onWheel() {
    if (armingSection && !draggingSection) {
      clearArmTimers();
      activePointerId = null;
    }
  }

  function moveSectionByDelta(sectionId, delta) {
    const idx = currentOrder.indexOf(sectionId);
    if (idx === -1) return false;
    const targetIdx = idx + delta;
    if (targetIdx < 0 || targetIdx >= currentOrder.length) return false;
    const next = [...currentOrder];
    const [moved] = next.splice(idx, 1);
    next.splice(targetIdx, 0, moved);
    currentOrder = next;
    applySectionOrder(containerEl, currentOrder);
    saveSectionOrder(storageKey, currentOrder, defaultOrder).catch(() => {});
    if (typeof onOrderChange === 'function') {
      onOrderChange([...currentOrder]);
    }
    return true;
  }

  function onKeyDown(e) {
    if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    const sectionEl = e.target?.closest?.('[data-ys-section]');
    if (!sectionEl || sectionEl.parentElement !== containerEl) return;
    const id = sectionEl.dataset.ysSection;
    if (!id) return;
    e.preventDefault();
    const delta = e.key === 'ArrowUp' ? -1 : 1;
    if (moveSectionByDelta(id, delta)) {
      const focusTarget = e.target;
      if (focusTarget && typeof focusTarget.focus === 'function') {
        focusTarget.focus();
      }
    }
  }

  function onClick(e) {
    const toggleBtn = e.target?.closest?.('[data-ys-collapse-toggle]');
    if (!toggleBtn || !containerEl.contains(toggleBtn)) return;
    const sectionEl = toggleBtn.closest('[data-ys-section]');
    if (!sectionEl || sectionEl.parentElement !== containerEl) return;
    const id = sectionEl.dataset.ysSection;
    if (!id) return;
    const nextCollapsed = !sectionEl.classList.contains('is-collapsed');
    collapsedState[id] = nextCollapsed;
    sectionEl.classList.toggle('is-collapsed', nextCollapsed);
    toggleBtn.setAttribute('aria-expanded', nextCollapsed ? 'false' : 'true');
    saveCollapsedState(surfaceId, id, nextCollapsed).catch(() => {});
    if (typeof onCollapseChange === 'function') {
      onCollapseChange(id, nextCollapsed);
    }
  }

  const doc = containerEl.ownerDocument || document;
  containerEl.addEventListener('pointerdown', onPointerDown);
  containerEl.addEventListener('keydown', onKeyDown);
  containerEl.addEventListener('click', onClick);
  containerEl.addEventListener('wheel', onWheel, { passive: true });
  doc.addEventListener('pointermove', onPointerMove);
  doc.addEventListener('pointerup', onPointerUp);
  doc.addEventListener('pointercancel', onPointerCancel);

  // Apply persisted order & collapsed state asynchronously on init
  const ready = Promise.all([
    loadSectionOrder(storageKey, defaultOrder),
    loadCollapsedMap(surfaceId),
  ]).then(([order, savedCollapsed]) => {
    currentOrder = order;
    collapsedState = { ...defaultCollapsed, ...savedCollapsed };
    applySectionOrder(containerEl, currentOrder);
    applyCollapsedDom();
    return { order: [...currentOrder], collapsed: { ...collapsedState } };
  });

  return {
    ready,
    getOrder: () => [...currentOrder],
    isDragging: () => Boolean(draggingSection),
    moveSection: (sectionId, delta) => moveSectionByDelta(sectionId, delta),
    setCollapsed: (sectionId, collapsed) => {
      collapsedState[sectionId] = Boolean(collapsed);
      applyCollapsedDom();
      return saveCollapsedState(surfaceId, sectionId, Boolean(collapsed));
    },
    async resetOrder() {
      currentOrder = await resetSectionOrder(storageKey, defaultOrder);
      applySectionOrder(containerEl, currentOrder);
      if (typeof onOrderChange === 'function') {
        onOrderChange([...currentOrder]);
      }
      return [...currentOrder];
    },
    destroy() {
      finishDrag(false);
      containerEl.removeEventListener('pointerdown', onPointerDown);
      containerEl.removeEventListener('keydown', onKeyDown);
      containerEl.removeEventListener('click', onClick);
      containerEl.removeEventListener('wheel', onWheel);
      doc.removeEventListener('pointermove', onPointerMove);
      doc.removeEventListener('pointerup', onPointerUp);
      doc.removeEventListener('pointercancel', onPointerCancel);
    },
  };
}
