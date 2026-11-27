import '../shared/libs/browser-polyfill.js';
import {
  FEATURE_TOGGLES_KEY,
  PANEL_ORDER_POPUP_KEY,
  PANEL_ORDER_DRAWER_KEY,
} from '../shared/constants.js';
import {
  DEFAULT_FEATURE_TOGGLES,
  ESSENTIAL_FEATURE_PRESET,
  normalizeFeatureToggles,
  saveFeatureToggles,
} from '../shared/feature-toggles.js';
import { createIcon } from '../shared/ui-icons.js';
import {
  loadSectionOrder,
  saveSectionOrder,
  resetSectionOrder,
} from '../shared/section-reorder.js';

const FEATURE_CHECKBOX_MAP = Object.freeze({
  'feat-popup-source-selector': 'popupSourceSelector',
  'feat-popup-style-selector': 'popupStyleSelector',
  'feat-shorts-controls': 'shortsControls',
  'feat-popup-clear-cache': 'popupClearCacheBtn',
  'feat-popup-debug': 'popupDebugBtn',
  'feat-popup-pipeline': 'popupPipelineVisualizer',
  'feat-popup-stats': 'popupExecutionStats',
  'feat-resume-quick-jumps': 'resumeQuickJumps',
  'feat-resume-bookmarks': 'resumeBookmarks',
  'feat-resume-checkpoints': 'resumeCheckpoints',
  'feat-resume-ab-loop': 'resumeAbLoop',
  'feat-resume-sleep-timer': 'resumeSleepTimer',
  'feat-resume-recent-history': 'resumeRecentHistory',
});

const POPUP_SECTIONS = Object.freeze([
  { id: 'translation', label: 'Subtitles & Translation' },
  { id: 'shorts', label: 'YouTube Shorts' },
  { id: 'resume', label: 'Playback & Timeline' },
  { id: 'tools', label: 'Listening Tools' },
  { id: 'recent', label: 'Recent Audio / Videos' },
  { id: 'diagnostics', label: 'Pipeline & Diagnostics' },
]);

const DRAWER_SECTIONS = Object.freeze([
  { id: 'subs', label: 'Subtitles & Appearance' },
  { id: 'shorts', label: 'YouTube Shorts' },
  { id: 'resume', label: 'Playback & Timeline' },
  { id: 'tools', label: 'Listening Tools' },
  { id: 'recent', label: 'Recent Audio / Videos' },
]);

function updateCardVisualState(cardName, enabled) {
  const card = document.querySelector(`[data-feature-card="${cardName}"]`);
  if (!card) return;
  card.classList.toggle('is-disabled', !enabled);
}

function syncAppearanceToggleVisuals(appearance = {}) {
  const stagePillOn = appearance?.showStagePill !== false;
  const desktopFabOn = Boolean(appearance?.showDesktopFab);
  updateCardVisualState('showStagePill', stagePillOn);
  updateCardVisualState('showDesktopFab', desktopFabOn);
}

function applyTogglesToDom(toggles) {
  for (const [domId, key] of Object.entries(FEATURE_CHECKBOX_MAP)) {
    const input = document.getElementById(domId);
    const val = toggles[key] !== false;
    if (input) input.checked = val;
    updateCardVisualState(key, val);
  }
}

function renderOrderList(listEl, order, metaList, onMove) {
  if (!listEl) return;
  const labelMap = new Map(metaList.map((m) => [m.id, m.label]));
  listEl.replaceChildren();
  order.forEach((secId, idx) => {
    const row = document.createElement('div');
    row.className = 'order-row';
    row.dataset.sectionId = secId;

    const label = document.createElement('span');
    label.className = 'order-row-label';
    label.textContent = `${idx + 1}. ${labelMap.get(secId) || secId}`;

    const actions = document.createElement('div');
    actions.className = 'order-row-actions';

    const upBtn = document.createElement('button');
    upBtn.type = 'button';
    upBtn.className = 'ys-icon-btn order-move-btn';
    upBtn.disabled = idx === 0;
    upBtn.setAttribute('aria-label', `Move ${labelMap.get(secId) || secId} up`);
    upBtn.appendChild(createIcon('arrowUp', { size: 13 }));
    upBtn.addEventListener('click', () => onMove(idx, -1));

    const downBtn = document.createElement('button');
    downBtn.type = 'button';
    downBtn.className = 'ys-icon-btn order-move-btn';
    downBtn.disabled = idx === order.length - 1;
    downBtn.setAttribute('aria-label', `Move ${labelMap.get(secId) || secId} down`);
    downBtn.appendChild(createIcon('arrowDown', { size: 13 }));
    downBtn.addEventListener('click', () => onMove(idx, 1));

    actions.append(upBtn, downBtn);
    row.append(label, actions);
    listEl.appendChild(row);
  });
}

export function initFeaturesTab(saveIndicatorCallback) {
  const hasFeatureDom = Object.keys(FEATURE_CHECKBOX_MAP).some((id) =>
    Boolean(document.getElementById(id))
  );
  if (!hasFeatureDom) return null;

  let currentToggles = { ...DEFAULT_FEATURE_TOGGLES };
  const popupOrderList = document.getElementById('popup-order-list');
  const drawerOrderList = document.getElementById('drawer-order-list');
  const resetPopupOrderBtn = document.getElementById('reset-popup-order-btn');
  const resetDrawerOrderBtn = document.getElementById('reset-drawer-order-btn');

  const popupDefaults = POPUP_SECTIONS.map((s) => s.id);
  const drawerDefaults = DRAWER_SECTIONS.map((s) => s.id);
  let popupOrder = [...popupDefaults];
  let drawerOrder = [...drawerDefaults];

  async function syncOrderLists() {
    popupOrder = await loadSectionOrder(PANEL_ORDER_POPUP_KEY, popupDefaults);
    drawerOrder = await loadSectionOrder(PANEL_ORDER_DRAWER_KEY, drawerDefaults);
    renderOrderList(popupOrderList, popupOrder, POPUP_SECTIONS, async (idx, delta) => {
      const target = idx + delta;
      if (target < 0 || target >= popupOrder.length) return;
      const next = [...popupOrder];
      const [item] = next.splice(idx, 1);
      next.splice(target, 0, item);
      popupOrder = await saveSectionOrder(PANEL_ORDER_POPUP_KEY, next, popupDefaults);
      await syncOrderLists();
      if (typeof saveIndicatorCallback === 'function') saveIndicatorCallback();
    });
    renderOrderList(drawerOrderList, drawerOrder, DRAWER_SECTIONS, async (idx, delta) => {
      const target = idx + delta;
      if (target < 0 || target >= drawerOrder.length) return;
      const next = [...drawerOrder];
      const [item] = next.splice(idx, 1);
      next.splice(target, 0, item);
      drawerOrder = await saveSectionOrder(PANEL_ORDER_DRAWER_KEY, next, drawerDefaults);
      await syncOrderLists();
      if (typeof saveIndicatorCallback === 'function') saveIndicatorCallback();
    });
  }

  const loadAll = async () => {
    try {
      const res = await browser.storage.local.get([FEATURE_TOGGLES_KEY, 'yousub_appearance']);
      currentToggles = normalizeFeatureToggles(res?.[FEATURE_TOGGLES_KEY]);
      applyTogglesToDom(currentToggles);
      syncAppearanceToggleVisuals(res?.yousub_appearance || {});
    } catch {
      applyTogglesToDom(currentToggles);
    }
    await syncOrderLists();
  };

  for (const [domId, key] of Object.entries(FEATURE_CHECKBOX_MAP)) {
    const input = document.getElementById(domId);
    if (!input) continue;
    input.addEventListener('change', async () => {
      const enabled = Boolean(input.checked);
      updateCardVisualState(key, enabled);
      currentToggles = await saveFeatureToggles({ [key]: enabled });
      if (typeof saveIndicatorCallback === 'function') saveIndicatorCallback();
    });
  }

  const stagePillInput = document.getElementById('show-stage-pill');
  if (stagePillInput) {
    stagePillInput.addEventListener('change', () => {
      updateCardVisualState('showStagePill', Boolean(stagePillInput.checked));
    });
  }
  const desktopFabInput = document.getElementById('show-desktop-fab');
  if (desktopFabInput) {
    desktopFabInput.addEventListener('change', () => {
      updateCardVisualState('showDesktopFab', Boolean(desktopFabInput.checked));
    });
  }

  const enableAllBtn = document.getElementById('features-enable-all-btn');
  if (enableAllBtn) {
    enableAllBtn.addEventListener('click', async () => {
      currentToggles = await saveFeatureToggles({ ...DEFAULT_FEATURE_TOGGLES });
      applyTogglesToDom(currentToggles);
      if (typeof saveIndicatorCallback === 'function') saveIndicatorCallback();
    });
  }

  const essentialsBtn = document.getElementById('features-essentials-btn');
  if (essentialsBtn) {
    essentialsBtn.addEventListener('click', async () => {
      currentToggles = await saveFeatureToggles({ ...ESSENTIAL_FEATURE_PRESET });
      applyTogglesToDom(currentToggles);
      if (typeof saveIndicatorCallback === 'function') saveIndicatorCallback();
    });
  }

  if (resetPopupOrderBtn) {
    resetPopupOrderBtn.addEventListener('click', async () => {
      popupOrder = await resetSectionOrder(PANEL_ORDER_POPUP_KEY, popupDefaults);
      await syncOrderLists();
      if (typeof saveIndicatorCallback === 'function') saveIndicatorCallback();
    });
  }

  if (resetDrawerOrderBtn) {
    resetDrawerOrderBtn.addEventListener('click', async () => {
      drawerOrder = await resetSectionOrder(PANEL_ORDER_DRAWER_KEY, drawerDefaults);
      await syncOrderLists();
      if (typeof saveIndicatorCallback === 'function') saveIndicatorCallback();
    });
  }

  const onStorageChanged = (changes, area) => {
    if (area !== 'local' || !changes) return;
    if (FEATURE_TOGGLES_KEY in changes) {
      currentToggles = normalizeFeatureToggles(changes[FEATURE_TOGGLES_KEY].newValue);
      applyTogglesToDom(currentToggles);
    }
    if ('yousub_appearance' in changes) {
      syncAppearanceToggleVisuals(changes.yousub_appearance.newValue || {});
    }
    if (PANEL_ORDER_POPUP_KEY in changes || PANEL_ORDER_DRAWER_KEY in changes) {
      syncOrderLists().catch(() => {});
    }
  };

  if (browser.storage?.onChanged?.addListener) {
    browser.storage.onChanged.addListener(onStorageChanged);
  }

  loadAll().catch(() => {});

  return {
    reload: loadAll,
    destroy() {
      if (browser.storage?.onChanged?.removeListener) {
        try {
          browser.storage.onChanged.removeListener(onStorageChanged);
        } catch {
          /* ignore */
        }
      }
    },
  };
}
