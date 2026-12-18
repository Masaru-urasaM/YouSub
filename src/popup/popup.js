import { YOUSUB_PROVIDERS } from '../shared/providers-registry.js';
import {
  TRANSLATION_STYLE_KEY,
  TRANSLATION_SOURCE_MODE_KEY,
  HIDE_SHORTS_KEY,
  SHORTS_QUALITY_KEY,
  SHORTS_QUALITY_OPTIONS,
  PANEL_ORDER_POPUP_KEY,
  USAGE_STATS_KEY,
  FEATURE_TOGGLES_KEY,
  devLog,
  devWarn,
} from '../shared/constants.js';
import { TRANSLATION_STYLE_PRESETS } from '../shared/video-context.js';
import { normalizeUsageStats } from '../shared/usage-stats.js';
import { DEFAULT_FEATURE_TOGGLES, normalizeFeatureToggles } from '../shared/feature-toggles.js';
import { applyI18n } from '../shared/i18n.js';
import { createIcon } from '../shared/ui-icons.js';
import { initSectionReorder } from '../shared/section-reorder.js';
import {
  PipelineTelemetry,
  PIPELINE_KEY_PREFIX,
  createInitialSnapshot,
} from '../shared/pipeline-telemetry.js';
import { PipelineFlowView } from './pipeline-flow-view.js';
import { PopupResumeView, parseWatchUrl } from './popup-resume-view.js';

const POPUP_DEFAULT_SECTION_ORDER = [
  'translation',
  'shorts',
  'resume',
  'tools',
  'recent',
  'diagnostics',
];

function i18n(key, fallback, substitutions) {
  try {
    const msg = browser.i18n && browser.i18n.getMessage(key, substitutions);
    if (msg) return msg;
  } catch {
    /* i18n unavailable */
  }
  return fallback;
}

function hydrateStaticIcons() {
  document.querySelectorAll('[data-ys-icon]').forEach((slot) => {
    const name = slot.getAttribute('data-ys-icon');
    if (name) {
      slot.replaceChildren(createIcon(name, { size: 15 }));
    }
  });
  document.querySelectorAll('.ys-collapse-btn').forEach((btn) => {
    btn.replaceChildren(createIcon('chevronDown', { size: 15 }));
  });
  const resetOrderBtn = document.getElementById('popup-reset-order-btn');
  if (resetOrderBtn) {
    resetOrderBtn.replaceChildren(createIcon('rotateCcw', { size: 15 }));
  }
  const openSettingsBtn = document.getElementById('open-settings-btn');
  if (openSettingsBtn) {
    openSettingsBtn.replaceChildren(createIcon('settings', { size: 16 }));
  }
}

function applyUiTheme(appearance) {
  const theme = appearance?.uiTheme;
  const resolved = theme === 'light' || theme === 'system' || theme === 'dark' ? theme : 'dark';
  document.documentElement.setAttribute('data-ys-theme', resolved);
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

document.addEventListener('DOMContentLoaded', function () {
  applyI18n(document);
  hydrateStaticIcons();

  const getSubBtn = document.getElementById('get-sub-btn');
  const clearPageCacheBtn = document.getElementById('clear-page-cache-btn');
  const openDebugBtn = document.getElementById('open-debug-btn');
  const openSettingsBtn = document.getElementById('open-settings-btn');
  const resetOrderBtn = document.getElementById('popup-reset-order-btn');

  const dualModeToggle = document.getElementById('dual-mode-toggle');
  const healthStatus = document.getElementById('health-status');
  const healthText = document.getElementById('health-text');
  const setupWizardBtn = document.getElementById('popup-setup-wizard-btn');
  const usageSavingsEl = document.getElementById('popup-usage-savings');
  const langSelector = document.getElementById('lang-selector');
  const sourceModeSelector = document.getElementById('source-mode-selector');
  const sourceModeRow = document.getElementById('source-mode-row');
  const sourceModeHint = document.getElementById('source-mode-hint');
  const styleSelector = document.getElementById('style-selector');
  const styleModeRow = document.getElementById('style-mode-row');

  // Shorts controls
  const shortsSection = document.getElementById('popup-shorts-section');
  const hideShortsToggle = document.getElementById('popup-hide-shorts-toggle');
  const shortsQualitySelect = document.getElementById('popup-shorts-quality');
  const shortsOpenWatchBtn = document.getElementById('popup-shorts-open-watch-btn');
  const shortsStatusBadge = document.getElementById('popup-shorts-status');

  // Diagnostics summary
  const diagSummaryEl = document.getElementById('popup-diag-summary');

  // Modal Elements
  const confirmModal = document.getElementById('confirm-modal');
  const modalTitle = document.getElementById('modal-title');
  const modalMessage = document.getElementById('modal-message');
  const modalCancelBtn = document.getElementById('modal-cancel-btn');
  const modalConfirmBtn = document.getElementById('modal-confirm-btn');

  const sectionsHost = document.getElementById('popup-sections-host');
  const reorderController = sectionsHost
    ? initSectionReorder(sectionsHost, {
        surfaceId: 'popup',
        storageKey: PANEL_ORDER_POPUP_KEY,
        defaultOrder: POPUP_DEFAULT_SECTION_ORDER,
        defaultCollapsed: { tools: true, diagnostics: true },
      })
    : null;

  if (resetOrderBtn && reorderController) {
    resetOrderBtn.addEventListener('click', () => {
      reorderController.resetOrder().catch(() => {});
    });
  }

  // Fail-safe timeout for "Checking APIs..."
  const healthTimeout = setTimeout(() => {
    if (healthText && healthText.textContent.includes('Checking')) {
      devWarn('[YouSub] Popup: Health check timed out. Showing fallback.');
      healthText.textContent = i18n('popupHealthReadyFallback', 'System Ready');
      healthStatus.className = 'health-indicator';
    }
  }, 2000);

  let currentLang = 'vi';
  let currentSourceMode = 'auto';
  let geminiAvailable = false;
  let activeVideoId = null;
  let activeTabInfo = { videoId: null, isWatch: false, isShorts: false };
  let activeTabObj = null;
  let currentToggles = { ...DEFAULT_FEATURE_TOGGLES };

  function syncUtilityButtonsRow() {
    const group = clearPageCacheBtn ? clearPageCacheBtn.closest('.button-group') : null;
    if (!group) return;
    const clearHidden =
      clearPageCacheBtn.classList.contains('hidden') ||
      clearPageCacheBtn.classList.contains('feature-hidden');
    const debugHidden = !openDebugBtn || openDebugBtn.classList.contains('feature-hidden');
    group.classList.toggle('feature-hidden', clearHidden && debugHidden);
  }

  function applyPopupFeatureToggles(rawToggles) {
    currentToggles = normalizeFeatureToggles(rawToggles);
    if (styleSelector) {
      styleSelector.classList.toggle('feature-hidden', !currentToggles.popupStyleSelector);
    }
    if (styleModeRow) {
      styleModeRow.classList.toggle('feature-hidden', !currentToggles.popupStyleSelector);
    }
    if (sourceModeSelector) {
      sourceModeSelector.classList.toggle('feature-hidden', !currentToggles.popupSourceSelector);
    }
    if (sourceModeRow) {
      sourceModeRow.classList.toggle('feature-hidden', !currentToggles.popupSourceSelector);
    }
    if (shortsSection) {
      shortsSection.classList.toggle('feature-hidden', !currentToggles.shortsControls);
    }
    if (clearPageCacheBtn) {
      clearPageCacheBtn.classList.toggle('feature-hidden', !currentToggles.popupClearCacheBtn);
    }
    if (openDebugBtn) {
      openDebugBtn.classList.toggle('feature-hidden', !currentToggles.popupDebugBtn);
    }
    syncUtilityButtonsRow();
    const vizEl = document.getElementById('pipeline-visualizer');
    if (vizEl) {
      vizEl.classList.toggle('feature-hidden', !currentToggles.popupPipelineVisualizer);
    }
    const statsEl = document.getElementById('execution-stats');
    if (statsEl) {
      statsEl.classList.toggle('feature-hidden', !currentToggles.popupExecutionStats);
    }
    if (usageSavingsEl) {
      usageSavingsEl.classList.toggle('feature-hidden', !currentToggles.popupExecutionStats);
    }
  }

  function updateSourceModeUI(mode) {
    const normalized =
      mode === 'transcript_only' || mode === 'ai_video' || mode === 'auto' ? mode : 'auto';
    currentSourceMode = normalized;
    if (sourceModeSelector) {
      if (sourceModeSelector.value !== normalized) {
        sourceModeSelector.value = normalized;
      }
      const aiOpt = sourceModeSelector.querySelector('option[value="ai_video"]');
      if (aiOpt) {
        const nextDisabled = !geminiAvailable;
        if (aiOpt.disabled !== nextDisabled) {
          aiOpt.disabled = nextDisabled;
        }
        const nextText = geminiAvailable
          ? i18n('sourceModeAiVideo', 'AI Audio/Video (this video)')
          : i18n('sourceModeAiVideoNeedsKey', 'AI Audio/Video (Gemini key required)');
        if (aiOpt.textContent !== nextText) {
          aiOpt.textContent = nextText;
        }
      }
    }
    if (sourceModeHint) {
      if (normalized === 'ai_video') {
        sourceModeHint.textContent = i18n(
          'sourceModeAiVideoHint',
          'Applies to this video only — resets automatically on next video.'
        );
        sourceModeHint.classList.remove('hidden');
      } else {
        sourceModeHint.textContent = '';
        sourceModeHint.classList.add('hidden');
      }
    }
  }

  function updateDiagnosticsSummary(snapshot) {
    if (!diagSummaryEl) return;
    diagSummaryEl.textContent = PipelineFlowView.formatCompactSummary(snapshot, i18n);
  }

  // Populate language selector (exclude 'auto')
  YOUSUB_PROVIDERS.languages
    .filter((l) => l.code !== 'auto')
    .forEach((l) => {
      const opt = document.createElement('option');
      opt.value = l.code;
      opt.textContent = l.name;
      langSelector.appendChild(opt);
    });

  langSelector.addEventListener('change', function () {
    const newLang = langSelector.value;
    currentLang = newLang;
    browser.storage.local.set({ targetLang: newLang });
    updateLanguageUI(newLang);
  });

  if (sourceModeSelector) {
    sourceModeSelector.addEventListener('change', function () {
      const nextMode = sourceModeSelector.value || 'auto';
      if (nextMode === 'ai_video' && !geminiAvailable) {
        updateSourceModeUI(currentSourceMode);
        return;
      }
      updateSourceModeUI(nextMode);
      if (nextMode === 'auto' || nextMode === 'transcript_only') {
        browser.storage.local.set({ [TRANSLATION_SOURCE_MODE_KEY]: nextMode });
      }
      sendMessageToActiveTab({
        type: 'YOUSUB_SET_SOURCE_MODE',
        sourceMode: nextMode,
      });
    });
  }

  if (styleSelector) {
    const styleLabelKeys = {
      auto: 'stylePresetAuto',
      natural: 'stylePresetNatural',
      technical: 'stylePresetTechnical',
      academic: 'stylePresetAcademic',
      anime: 'stylePresetAnime',
      custom: 'stylePresetCustom',
    };
    TRANSLATION_STYLE_PRESETS.forEach((p) => {
      const opt = document.createElement('option');
      opt.value = p.id;
      opt.textContent = i18n(styleLabelKeys[p.id] || '', p.name);
      styleSelector.appendChild(opt);
    });
    styleSelector.addEventListener('change', function () {
      browser.storage.local.set({ [TRANSLATION_STYLE_KEY]: styleSelector.value || 'auto' });
    });
  }

  // Populate Shorts quality selector
  if (shortsQualitySelect) {
    SHORTS_QUALITY_OPTIONS.forEach((optCfg) => {
      const opt = document.createElement('option');
      opt.value = optCfg.id;
      opt.textContent = optCfg.label;
      shortsQualitySelect.appendChild(opt);
    });
    shortsQualitySelect.addEventListener('change', function () {
      const quality = shortsQualitySelect.value || 'auto';
      browser.storage.local.set({ [SHORTS_QUALITY_KEY]: quality });
      if (activeTabInfo.isShorts) {
        sendMessageToActiveTab({ type: 'YOUSUB_SHORTS_SET_QUALITY', quality });
      }
    });
  }

  if (hideShortsToggle) {
    hideShortsToggle.addEventListener('change', function () {
      const hide = Boolean(hideShortsToggle.checked);
      browser.storage.local.set({ [HIDE_SHORTS_KEY]: hide });
      if (shortsStatusBadge) {
        shortsStatusBadge.textContent = hide ? i18n('shortsHiddenBadge', 'Hidden') : '';
        shortsStatusBadge.classList.toggle('hidden', !hide);
      }
    });
  }

  if (shortsOpenWatchBtn) {
    shortsOpenWatchBtn.addEventListener('click', function () {
      if (!activeTabInfo.isShorts || !activeTabInfo.videoId) return;
      let origin = 'https://www.youtube.com';
      try {
        if (activeTabObj?.url) origin = new URL(activeTabObj.url).origin;
      } catch {
        /* fallback */
      }
      const watchUrl = `${origin}/watch?v=${encodeURIComponent(activeTabInfo.videoId)}`;
      if (activeTabObj?.id != null && typeof browser.tabs.update === 'function') {
        Promise.resolve(browser.tabs.update(activeTabObj.id, { url: watchUrl })).catch(() => {
          browser.tabs.create({ url: watchUrl });
        });
      } else {
        browser.tabs.create({ url: watchUrl });
      }
    });
  }

  // Load and apply initial states
  browser.storage.local
    .get([
      'targetLang',
      'yousub_api_keys',
      'yousub_dual_mode',
      'yousub_translation_enabled',
      'yousub_appearance',
      TRANSLATION_STYLE_KEY,
      TRANSLATION_SOURCE_MODE_KEY,
      HIDE_SHORTS_KEY,
      SHORTS_QUALITY_KEY,
      USAGE_STATS_KEY,
      FEATURE_TOGGLES_KEY,
    ])
    .then(async function (res) {
      applyUiTheme(res.yousub_appearance);
      updateLanguageUI(res.targetLang);

      const apiKeys = res.yousub_api_keys || [];
      geminiAvailable = hasActiveGeminiKey(apiKeys);
      updateSourceModeUI(res[TRANSLATION_SOURCE_MODE_KEY] || 'auto');

      if (styleSelector) {
        styleSelector.value = res[TRANSLATION_STYLE_KEY] || 'auto';
      }
      if (hideShortsToggle) {
        const hideShorts = Boolean(res[HIDE_SHORTS_KEY]);
        hideShortsToggle.checked = hideShorts;
        if (shortsStatusBadge) {
          shortsStatusBadge.textContent = hideShorts ? i18n('shortsHiddenBadge', 'Hidden') : '';
          shortsStatusBadge.classList.toggle('hidden', !hideShorts);
        }
      }
      if (shortsQualitySelect) {
        shortsQualitySelect.value = res[SHORTS_QUALITY_KEY] || 'auto';
      }

      renderUsageSavingsLine(res[USAGE_STATS_KEY]);
      applyPopupFeatureToggles(res[FEATURE_TOGGLES_KEY]);
      dualModeToggle.checked = !!res.yousub_dual_mode;

      clearTimeout(healthTimeout);
      checkHealth(apiKeys);

      try {
        const tabs = await browser.tabs.query({ active: true, currentWindow: true });
        activeTabObj = tabs?.[0] || null;
        activeTabInfo = parseWatchUrl(activeTabObj?.url || '');
        const videoId = activeTabInfo.videoId;
        activeVideoId = videoId;

        if (shortsOpenWatchBtn) {
          shortsOpenWatchBtn.classList.toggle(
            'hidden',
            !(activeTabInfo.isShorts && activeTabInfo.videoId)
          );
        }

        PopupResumeView.init({ activeTab: activeTabObj, i18n }).catch((err) => {
          devWarn('[YouSub] Popup: Resume view init error:', err);
        });

        if (videoId) {
          clearPageCacheBtn.classList.remove('hidden');
          syncUtilityButtonsRow();
          loadExecutionStats(videoId);
          loadPipelineFlow(videoId);

          if (activeTabObj?.id != null) {
            browser.tabs
              .sendMessage(activeTabObj.id, { type: 'YOUSUB_GET_STATE' })
              .then((tabState) => {
                if (tabState) {
                  devLog('[YouSub] Popup: State received from Tab:', tabState);
                  if (tabState.isTranslationActive) getSubBtn.classList.add('active');
                  else getSubBtn.classList.remove('active');

                  dualModeToggle.checked = !!tabState.isDualMode;
                  if (typeof tabState.hasGeminiKey === 'boolean') {
                    geminiAvailable = tabState.hasGeminiKey;
                  }
                  if (tabState.sourceMode) {
                    updateSourceModeUI(tabState.sourceMode);
                  }
                }
              })
              .catch((err) => {
                devWarn(
                  '[YouSub] Popup: Could not get state from Tab (likely script not loaded).',
                  err
                );
              });
          }
        }
      } catch (e) {
        devWarn('[YouSub] Popup: Async initialization failed, falling back to safe UI.', e);
      }
    })
    .catch((err) => {
      devWarn('[YouSub] Popup: Failed to read initial storage.', err);
    });

  // Sync live storage changes in real-time
  browser.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.yousub_appearance) {
      applyUiTheme(changes.yousub_appearance.newValue);
    }
    if (area === 'local' && changes.targetLang) {
      updateLanguageUI(changes.targetLang.newValue);
    }
    if (area === 'local' && changes[TRANSLATION_STYLE_KEY] && styleSelector) {
      styleSelector.value = changes[TRANSLATION_STYLE_KEY].newValue || 'auto';
    }
    if (area === 'local' && changes[TRANSLATION_SOURCE_MODE_KEY]) {
      if (currentSourceMode !== 'ai_video') {
        updateSourceModeUI(changes[TRANSLATION_SOURCE_MODE_KEY].newValue || 'auto');
      }
    }
    if (area === 'local' && changes[HIDE_SHORTS_KEY] && hideShortsToggle) {
      const hide = Boolean(changes[HIDE_SHORTS_KEY].newValue);
      hideShortsToggle.checked = hide;
      if (shortsStatusBadge) {
        shortsStatusBadge.textContent = hide ? i18n('shortsHiddenBadge', 'Hidden') : '';
        shortsStatusBadge.classList.toggle('hidden', !hide);
      }
    }
    if (area === 'local' && changes[SHORTS_QUALITY_KEY] && shortsQualitySelect) {
      shortsQualitySelect.value = changes[SHORTS_QUALITY_KEY].newValue || 'auto';
    }
    if (area === 'local' && changes.yousub_api_keys) {
      geminiAvailable = hasActiveGeminiKey(changes.yousub_api_keys.newValue || []);
      updateSourceModeUI(currentSourceMode);
    }
    if (area === 'local' && changes[USAGE_STATS_KEY]) {
      renderUsageSavingsLine(changes[USAGE_STATS_KEY].newValue);
    }
    if (area === 'local' && changes[FEATURE_TOGGLES_KEY]) {
      applyPopupFeatureToggles(changes[FEATURE_TOGGLES_KEY].newValue);
    }
    if (!activeVideoId) return;
    const pipelineKey = `${PIPELINE_KEY_PREFIX}${activeVideoId}`;
    const statsKey = `yousub_stats_${activeVideoId}`;
    if (changes[pipelineKey]) {
      const snap = changes[pipelineKey].newValue || null;
      const container = document.getElementById('pipeline-visualizer');
      PipelineFlowView.renderPopupFlow(container, snap, i18n);
      updateDiagnosticsSummary(snap);
    }
    if (area === 'local' && changes[statsKey]) {
      loadExecutionStats(activeVideoId);
    }
  });

  function renderUsageSavingsLine(rawStats) {
    if (!usageSavingsEl) return;
    const stats = normalizeUsageStats(rawStats);
    if (stats.cacheHits <= 0 && stats.videosTranslated <= 0) {
      usageSavingsEl.classList.add('hidden');
      return;
    }
    const tmpl = i18n(
      'popupUsageSavingsSummary',
      '30d Cache: {hits} hits · ~{tokens} tokens saved'
    );
    usageSavingsEl.textContent = tmpl
      .replace('{hits}', stats.cacheHits.toLocaleString())
      .replace('{tokens}', stats.estimatedTokensSaved.toLocaleString());
    usageSavingsEl.classList.remove('hidden');
  }

  function updateLanguageUI(newLang) {
    currentLang = newLang || 'vi';
    if (langSelector.value !== currentLang) {
      langSelector.value = currentLang;
    }
    const langObj = YOUSUB_PROVIDERS.languages.find((l) => l.code === currentLang);
    const langName = langObj ? langObj.name.toUpperCase() : currentLang.toUpperCase();
    getSubBtn.textContent = i18n('popupTranslateTo', `Translate to ${langName}`, [langName]);
  }

  async function getCurrentVideoId() {
    try {
      const tabs = await browser.tabs.query({ active: true, currentWindow: true });
      if (tabs[0] && tabs[0].url) {
        return parseWatchUrl(tabs[0].url).videoId;
      }
    } catch {
      /* ignore */
    }
    return null;
  }

  function checkHealth(keys) {
    const hasKeys = keys.length > 0;
    const activeKeys = keys.filter((k) => k.apiKey && k.apiKey.trim() !== '' && !k.disabled);
    const allDisabled = hasKeys && activeKeys.length === 0;

    healthStatus.classList.remove('hidden');

    if (setupWizardBtn) {
      setupWizardBtn.classList.toggle('hidden', !(!hasKeys || allDisabled));
    }

    if (!hasKeys) {
      healthStatus.className = 'health-indicator health-error';
      healthText.textContent = i18n('popupHealthApiNotConfigured', 'API Not Configured');
      healthStatus.title = healthText.textContent;
      return;
    }

    if (allDisabled) {
      healthStatus.className = 'health-indicator health-error';
      healthText.textContent = i18n('popupHealthAllKeysDisabled', 'All API Keys Disabled');
      healthStatus.title = healthText.textContent;
      return;
    }

    healthStatus.className = 'health-indicator health-warning';
    healthText.textContent = i18n('popupHealthChecking', 'Checking APIs...');

    browser.runtime
      .sendMessage({ type: 'YOUSUB_GET_HEALTH_SUMMARY' })
      .then((res) => {
        if (res && res.success && res.summary) {
          const summary = res.summary;
          const healthy = summary.filter((s) => s.status === 'healthy');
          const broken = summary.filter((s) => s.status === 'broken');
          const poor = summary.filter((s) => s.status === 'poor');

          if (healthy.length > 0) {
            healthStatus.className = 'health-indicator';
            const onlineLabel = i18n('popupHealthOnlineSuffix', 'Online');
            const details = healthy.map((s) => {
              const p = YOUSUB_PROVIDERS.getProvider(s.provider);
              const resolvedId = YOUSUB_PROVIDERS.resolveModel(s.provider, s.model);
              const m = p
                ? p.models.find((mdl) => mdl.id === resolvedId) || { name: resolvedId }
                : { name: resolvedId };
              const pTag = p ? p.name.split(' ')[0] : s.provider;
              return `${pTag} ${m.name}`;
            });
            healthText.textContent =
              healthy.length === 1
                ? `${details[0]} (${onlineLabel})`
                : `${onlineLabel} · ${healthy.length} APIs`;
            healthStatus.title = details.join('\n');
          } else if (poor.length > 0) {
            healthStatus.className = 'health-indicator health-warning';
            healthText.textContent = i18n(
              'popupHealthDegradation',
              'Service Degradation (Poor Latency)'
            );
            healthStatus.title = healthText.textContent;
          } else if (broken.length > 0) {
            healthStatus.className = 'health-indicator health-error';
            healthText.textContent = i18n('popupHealthCircuitOpen', 'API Error (Circuit Open)');
            healthStatus.title = healthText.textContent;
          } else {
            healthStatus.className = 'health-indicator health-warning';
            healthText.textContent = i18n('popupHealthChecking', 'Checking APIs...');
          }
        }
      })
      .catch((err) => {
        console.error('[YouSub] Popup: Health check error', err);
        const onlineKeys = activeKeys.filter((k) => k.status === 'success' || !k.status);
        if (onlineKeys.length > 0) {
          healthStatus.className = 'health-indicator';
          healthText.textContent = 'Service Ready (Cache Mode)';
          healthStatus.title = healthText.textContent;
        }
      });
  }

  dualModeToggle.addEventListener('change', function () {
    const isEnabled = dualModeToggle.checked;
    browser.storage.local.set({ yousub_dual_mode: isEnabled });

    sendMessageToActiveTab({
      type: 'YOUSUB_TOGGLE_DUAL_MODE',
      enabled: isEnabled,
    });
  });

  openSettingsBtn.addEventListener('click', function () {
    browser.runtime.openOptionsPage();
  });

  if (setupWizardBtn) {
    setupWizardBtn.addEventListener('click', function () {
      browser.runtime.openOptionsPage();
    });
  }

  openDebugBtn.addEventListener('click', function () {
    browser.tabs.create({ url: browser.runtime.getURL('src/debug/debug.html') });
  });

  clearPageCacheBtn.addEventListener('click', async function () {
    const videoId = await getCurrentVideoId();
    if (!videoId) return;

    showConfirmModal(
      i18n('popupClearCacheConfirmTitle', 'Clear Cache'),
      i18n('popupClearCacheConfirmMessage', 'Delete translation cache for this video?'),
      () => {
        clearPageCacheBtn.disabled = true;
        clearPageCacheBtn.textContent = i18n('popupClearing', 'Clearing...');

        const resetClearBtn = () => {
          clearPageCacheBtn.disabled = false;
          clearPageCacheBtn.textContent = i18n('popupClearPageCache', 'Clear Page Cache');
        };
        const showClearError = () => {
          clearPageCacheBtn.textContent = i18n('popupErrorClearing', 'Error clearing');
          setTimeout(resetClearBtn, 2000);
        };

        browser.runtime
          .sendMessage({
            type: 'YOUSUB_CLEAR_VIDEO_CACHE',
            videoId,
          })
          .then((res) => {
            if (res && res.success) {
              clearPageCacheBtn.textContent = i18n('popupCacheCleared', 'Cache Cleared!');

              const statsContainer = document.getElementById('execution-stats');
              if (statsContainer) statsContainer.classList.add('hidden');
              const flowContainer = document.getElementById('pipeline-visualizer');
              if (flowContainer) flowContainer.classList.add('hidden');
              updateDiagnosticsSummary(null);
              Promise.resolve(browser.storage.local.remove(`yousub_stats_${videoId}`)).catch(
                () => {}
              );
              Promise.resolve(PipelineTelemetry.clear(videoId)).catch(() => {});

              setTimeout(resetClearBtn, 2000);

              getSubBtn.classList.remove('active');
              Promise.resolve(
                browser.storage.local.set({ yousub_translation_enabled: false })
              ).catch(() => {});
              sendMessageToActiveTab({
                type: 'YOUSUB_TOGGLE_TRANSLATION',
                enabled: false,
                targetLang: currentLang,
              });
            } else {
              showClearError();
            }
          })
          .catch(showClearError);
      }
    );
  });

  getSubBtn.addEventListener('click', function () {
    const wasActive = getSubBtn.classList.contains('active');
    const newState = !wasActive;

    if (newState) {
      getSubBtn.classList.add('active');
      const flowContainer = document.getElementById('pipeline-visualizer');
      if (flowContainer && activeVideoId && flowContainer.classList.contains('hidden')) {
        const initSnap = createInitialSnapshot(activeVideoId, {
          mode: currentSourceMode === 'ai_video' ? 'gemini-video' : 'transcript',
          stage: 'EXTRACT',
          extraction: {
            source: 'probing',
            sourceLang: 'auto',
            targetLang: currentLang,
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
        PipelineFlowView.renderPopupFlow(flowContainer, initSnap, i18n);
        updateDiagnosticsSummary(initSnap);
      }
    } else {
      getSubBtn.classList.remove('active');
    }

    browser.storage.local.set({ yousub_translation_enabled: newState });

    sendMessageToActiveTab({
      type: 'YOUSUB_TOGGLE_TRANSLATION',
      enabled: newState,
      targetLang: currentLang,
      ...(currentSourceMode === 'ai_video' ? { sourceMode: 'ai_video' } : {}),
      ...(activeVideoId ? { videoId: activeVideoId } : {}),
    });
  });

  function sendMessageToActiveTab(msg) {
    Promise.resolve(browser.tabs.query({ active: true, currentWindow: true }))
      .then(function (tabs) {
        if (!tabs || !tabs[0] || !tabs[0].url) return;
        const url = tabs[0].url;

        if (url.includes('youtube.com/watch') || url.includes('youtube.com/shorts/')) {
          Promise.resolve(browser.tabs.sendMessage(tabs[0].id, msg)).catch(() => {
            if (msg.type === 'YOUSUB_TOGGLE_TRANSLATION' && msg.enabled) {
              const targetVideoId = msg.videoId || activeVideoId;
              Promise.resolve(
                browser.storage.local.set({
                  yousub_translation_enabled: true,
                  ...(targetVideoId ? { yousub_autostart_video: targetVideoId } : {}),
                })
              )
                .then(() => {
                  if (typeof browser.tabs.reload === 'function') {
                    return Promise.resolve(browser.tabs.reload(tabs[0].id)).catch(() => {});
                  }
                })
                .catch(() => {});
            }
          });
        }
      })
      .catch(() => {});
  }

  function showConfirmModal(title, message, onConfirm) {
    if (!confirmModal) return;

    modalTitle.textContent = title;
    modalMessage.textContent = message;

    const opener = document.activeElement;

    const handleConfirm = () => {
      closeModal();
      onConfirm();
    };

    const handleCancel = () => {
      closeModal();
    };

    const handleKeydown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        handleCancel();
      }
    };

    const closeModal = () => {
      confirmModal.classList.add('hidden');
      modalConfirmBtn.removeEventListener('click', handleConfirm);
      modalCancelBtn.removeEventListener('click', handleCancel);
      confirmModal.removeEventListener('keydown', handleKeydown);
      if (opener && typeof opener.focus === 'function') opener.focus();
    };

    modalConfirmBtn.addEventListener('click', handleConfirm);
    modalCancelBtn.addEventListener('click', handleCancel);
    confirmModal.addEventListener('keydown', handleKeydown);

    confirmModal.onclick = (e) => {
      if (e.target === confirmModal) closeModal();
    };

    confirmModal.classList.remove('hidden');
    modalCancelBtn.focus();
  }

  async function loadPipelineFlow(videoId) {
    const flowContainer = document.getElementById('pipeline-visualizer');
    if (!flowContainer || !videoId) return;
    try {
      const snapshot = await PipelineTelemetry.getSnapshot(videoId);
      PipelineFlowView.renderPopupFlow(flowContainer, snapshot, i18n);
      updateDiagnosticsSummary(snapshot);
    } catch (e) {
      devWarn('[YouSub] Popup: Failed to load pipeline telemetry.', e);
    }
  }

  async function loadExecutionStats(videoId) {
    const statsContainer = document.getElementById('execution-stats');
    const statsTitle = document.getElementById('stats-title-text');
    const sourceBadge = document.getElementById('stats-source-badge');
    const modelName = document.getElementById('stats-model-name');
    const requestsVal = document.getElementById('stats-requests');
    const durationVal = document.getElementById('stats-duration');
    const inputTokensVal = document.getElementById('stats-input-tokens');
    const outputTokensVal = document.getElementById('stats-output-tokens');

    if (!statsContainer) return;

    let videoTitle = 'Last Execution';
    try {
      const tabs = await browser.tabs.query({ active: true, currentWindow: true });
      if (tabs[0] && tabs[0].title) {
        const rawTitle = tabs[0].title;
        videoTitle = `Last Execution: ${rawTitle.replace(/\s*-\s*YouTube$/, '')}`;
      }
    } catch (e) {
      devWarn('[YouSub] Popup: Could not fetch tab title.', e);
    }
    statsTitle.textContent = videoTitle;
    statsTitle.title = videoTitle;

    const key = `yousub_stats_${videoId}`;
    Promise.resolve(browser.storage.local.get([key]))
      .then((res) => {
        const stats = res[key];
        if (!stats) {
          statsContainer.classList.add('hidden');
          return;
        }

        statsContainer.classList.remove('hidden');

        if (stats.source === 'cache') {
          sourceBadge.textContent = i18n('popupStatsCache', 'Cache');
          sourceBadge.className = 'ys-badge stats-badge cache';
          modelName.textContent = i18n('popupStatsLoadedFromMemory', 'Loaded from memory');
          requestsVal.textContent = '--';
          durationVal.textContent = '--';
          inputTokensVal.textContent = '--';
          outputTokensVal.textContent = '--';
          if (diagSummaryEl && diagSummaryEl.textContent === 'Idle') {
            diagSummaryEl.textContent = i18n('popupDiagCached', 'Loaded from cache');
          }
        } else {
          sourceBadge.textContent = i18n('popupStatsApi', 'API');
          sourceBadge.className = 'ys-badge stats-badge';
          modelName.textContent = stats.model || i18n('popupStatsUnknownModel', 'Unknown model');

          requestsVal.textContent = stats.batchCount || '0';

          const seconds = (stats.durationMs / 1000).toFixed(1);
          durationVal.textContent = `${seconds}s`;

          inputTokensVal.textContent = (stats.promptTokens || 0).toLocaleString();
          outputTokensVal.textContent = (stats.completionTokens || 0).toLocaleString();
        }
      })
      .catch(() => {});
  }
});
