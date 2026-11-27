import { Logger } from '../shared/logger.js';
import { Constants } from '../shared/constants.js';
import { applyI18n } from '../shared/i18n.js';
import { createIcon } from '../shared/ui-icons.js';
import { getConfirmModalEls, showConfirmModal } from './options-modal.js';
import { initTranslationTab } from './tab-translation.js';
import { initFeaturesTab } from './tab-features.js';
import { initAppearanceTab } from './tab-appearance.js';
import { initResumeTab } from './tab-resume.js';
import { initBookmarksTab } from './tab-bookmarks.js';

function i18n(key, fallback) {
  try {
    const msg = browser.i18n && browser.i18n.getMessage(key);
    if (msg) return msg;
  } catch {
    /* i18n unavailable */
  }
  return fallback;
}

let saveTimeout = null;

const tabBtns = document.querySelectorAll('.tab-btn');
const tabPanes = document.querySelectorAll('.tab-pane');
const saveStatus = document.getElementById('save-status');
const resetBtn = document.getElementById('reset-btn');
const exportLogsBtn = document.getElementById('export-logs-btn');
const openInspectorBtn = document.getElementById('open-inspector-btn');

function applyUiTheme(appearance) {
  const theme = appearance?.uiTheme;
  const resolved = theme === 'light' || theme === 'system' || theme === 'dark' ? theme : 'dark';
  document.documentElement.setAttribute('data-ys-theme', resolved);
}

function hydrateIcons() {
  document.querySelectorAll('[data-ys-icon]').forEach((slot) => {
    const name = slot.getAttribute('data-ys-icon');
    const size = parseInt(slot.getAttribute('data-ys-icon-size') || '16', 10) || 16;
    if (name) {
      slot.replaceChildren(createIcon(name, { size }));
    }
  });
}

function init() {
  applyI18n(document);
  hydrateIcons();
  setVersionStrings();
  setupTabs();

  initTranslationTab(showSaveIndicator);
  initFeaturesTab(showSaveIndicator);
  initAppearanceTab(showSaveIndicator);
  initResumeTab(showSaveIndicator, i18n);
  initBookmarksTab(i18n, showSaveIndicator);
  loadUiTheme();

  attachGlobalEventListeners();
}

function loadUiTheme() {
  if (typeof browser === 'undefined' || !browser.storage?.local) return;
  Promise.resolve(browser.storage.local.get(['yousub_appearance']))
    .then((res) => applyUiTheme(res?.yousub_appearance))
    .catch(() => {});

  if (browser.storage.onChanged?.addListener) {
    browser.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes?.yousub_appearance) {
        applyUiTheme(changes.yousub_appearance.newValue);
      }
    });
  }
}

function setVersionStrings() {
  const badge = document.getElementById('version-badge');
  if (badge) badge.textContent = `v${Constants.VERSION}`;
  const aboutVersion = document.getElementById('about-version');
  if (aboutVersion) aboutVersion.textContent = `Version ${Constants.VERSION}`;
}

function activateTab(btn) {
  tabBtns.forEach((b) => {
    b.classList.remove('active');
    b.setAttribute('aria-selected', 'false');
    b.setAttribute('tabindex', '-1');
  });
  tabPanes.forEach((p) => p.classList.remove('active'));

  btn.classList.add('active');
  btn.setAttribute('aria-selected', 'true');
  btn.setAttribute('tabindex', '0');
  const targetId = btn.getAttribute('data-target');
  const pane = document.getElementById(targetId);
  if (pane) pane.classList.add('active');
}

function setupTabs() {
  tabBtns.forEach((btn, index) => {
    btn.addEventListener('click', () => activateTab(btn));

    // ARIA tab pattern: ArrowUp/ArrowDown/ArrowLeft/ArrowRight move focus & activate
    btn.addEventListener('keydown', (e) => {
      if (
        e.key !== 'ArrowRight' &&
        e.key !== 'ArrowLeft' &&
        e.key !== 'ArrowDown' &&
        e.key !== 'ArrowUp'
      ) {
        return;
      }
      e.preventDefault();
      const dir = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1;
      const next = tabBtns[(index + dir + tabBtns.length) % tabBtns.length];
      activateTab(next);
      next.focus();
    });
  });
}

export function showSaveIndicator(customMessage) {
  if (!saveStatus) return;
  saveStatus.textContent =
    typeof customMessage === 'string' && customMessage.trim()
      ? customMessage
      : i18n('optionsSaved', 'Saved');
  saveStatus.classList.add('show-saved');

  if (saveTimeout) clearTimeout(saveTimeout);

  saveTimeout = setTimeout(() => {
    saveStatus.textContent = i18n('optionsSavedAuto', 'All changes saved automatically.');
    saveStatus.classList.remove('show-saved');
  }, 2000);
}

function attachGlobalEventListeners() {
  if (resetBtn) {
    const modalEls = getConfirmModalEls();
    resetBtn.addEventListener('click', () => {
      showConfirmModal(
        modalEls,
        i18n('optionsResetConfirmTitle', 'Reset All Settings'),
        i18n(
          'optionsResetConfirmMsg',
          'Are you sure you want to clear ALL settings? This cannot be undone.'
        ),
        () => {
          browser.storage.local.clear().then(() => {
            browser.storage.local.set({ targetLang: 'vi' }).then(() => {
              location.reload();
            });
          });
        }
      );
    });
  }

  if (exportLogsBtn) {
    exportLogsBtn.addEventListener('click', exportLogs);
  }

  if (openInspectorBtn) {
    openInspectorBtn.addEventListener('click', () => {
      if (browser.tabs?.create && browser.runtime?.getURL) {
        browser.tabs.create({ url: browser.runtime.getURL('src/debug/debug.html') });
      }
    });
  }
}

async function exportLogs() {
  saveStatus.textContent = 'Exporting logs...';

  try {
    const count = await Logger.export();
    if (count === null) {
      saveStatus.textContent = 'No logs to export.';
    } else {
      saveStatus.textContent = `Exported ${count} log entries.`;
      setTimeout(() => showSaveIndicator(), 2000);
    }
  } catch (e) {
    Logger.error('Options', 'Export failed', { error: e.message });
    saveStatus.textContent = 'Failed to export logs.';
  }
}

document.addEventListener('DOMContentLoaded', init);
