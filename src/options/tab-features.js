import '../shared/libs/browser-polyfill.js';
import { FEATURE_TOGGLES_KEY } from '../shared/constants.js';
import {
  DEFAULT_FEATURE_TOGGLES,
  ESSENTIAL_FEATURE_PRESET,
  normalizeFeatureToggles,
  saveFeatureToggles,
} from '../shared/feature-toggles.js';

const FEATURE_CHECKBOX_MAP = Object.freeze({
  'feat-popup-style-selector': 'popupStyleSelector',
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

/**
 * Initialize the Features & Panel Controls tab inside options.html.
 * Persists UI feature toggles immediately and reflects state on adjacent cropped previews.
 * @param {() => void} saveIndicatorCallback
 */
export function initFeaturesTab(saveIndicatorCallback) {
  const hasFeatureDom = Object.keys(FEATURE_CHECKBOX_MAP).some((id) =>
    Boolean(document.getElementById(id))
  );
  if (!hasFeatureDom) return null;

  let currentToggles = { ...DEFAULT_FEATURE_TOGGLES };

  const loadAll = async () => {
    try {
      const res = await browser.storage.local.get([FEATURE_TOGGLES_KEY, 'yousub_appearance']);
      currentToggles = normalizeFeatureToggles(res?.[FEATURE_TOGGLES_KEY]);
      applyTogglesToDom(currentToggles);
      syncAppearanceToggleVisuals(res?.yousub_appearance || {});
    } catch {
      applyTogglesToDom(currentToggles);
    }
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

  // Bind visual disabled-state mirroring for Player/Overlay appearance toggles moved into Features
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

  const onStorageChanged = (changes, area) => {
    if (area !== 'local' || !changes) return;
    if (FEATURE_TOGGLES_KEY in changes) {
      currentToggles = normalizeFeatureToggles(changes[FEATURE_TOGGLES_KEY].newValue);
      applyTogglesToDom(currentToggles);
    }
    if ('yousub_appearance' in changes) {
      syncAppearanceToggleVisuals(changes.yousub_appearance.newValue || {});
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
