import { MODEL_ROTATION_STATE_KEY } from '../shared/constants.js';
import { YOUSUB_PROVIDERS } from '../shared/providers-registry.js';
import { applyI18n } from '../shared/i18n.js';
import {
  clearKeyRotationState,
  formatRemainingDuration,
  getRotationKeyFingerprint,
  resolveKeyRotationSnapshot,
  resolveProviderAndPrimaryModel,
} from '../shared/model-rotation-state.js';

/**
 * Helper to remove non-printable and zero-width characters from API keys.
 */
export const sanitizeKey = (key) => {
  if (!key) return '';
  // eslint-disable-next-line no-control-regex -- intentional: strips control/zero-width chars
  return key.replace(/[\u0000-\u001F\u007F-\u009F\u200B-\u200D\uFEFF\u00A0]/g, '').trim();
};

export function buildQuotaDisplay(response, providerId) {
  const parts = [];

  if (response.usage?.totalTokens) {
    parts.push(`Test: ${response.usage.totalTokens} tok`);
  }

  const rl = response.rateLimit;
  if (rl?.limitTokens) {
    const rem = rl.remainingTokens ?? 0;
    const lim = rl.limitTokens;
    const pct = Math.round((rem / lim) * 100);
    const cls = pct < 3 ? 'quota-danger' : pct < 10 ? 'quota-warn' : '';
    const wrap = cls ? `<span class="${cls}">` : '<span>';
    parts.push(
      `${wrap}Remaining: ${rem.toLocaleString()}/${lim.toLocaleString()} tok/min (${pct}%)</span>`
    );
  }

  if (rl?.limitRequests) {
    const remR = rl.remainingRequests ?? 0;
    parts.push(`Requests: ${remR.toLocaleString()}/${rl.limitRequests.toLocaleString()}/min`);
  }

  if (providerId === 'anthropic' && rl?.inputTokensLimit) {
    const inRem = rl.inputTokensRemaining ?? 0;
    const outRem = rl.outputTokensRemaining ?? 0;
    parts.push(
      `In: ${inRem.toLocaleString()}/${rl.inputTokensLimit.toLocaleString()} · Out: ${outRem.toLocaleString()}/${rl.outputTokensLimit.toLocaleString()}`
    );
  }

  const q = response.quota;
  if (q) {
    const sym = q.currency === 'USD' ? '$' : q.currency === 'CNY' ? '¥' : `${q.currency} `;
    if (q.credits.used != null && q.credits.limit != null) {
      const pct = Math.round((q.credits.used / q.credits.limit) * 100);
      const cls = pct > 90 ? 'quota-danger' : pct > 80 ? 'quota-warn' : '';
      const wrap = cls ? `<span class="${cls}">` : '<span>';
      parts.push(
        `${wrap}Credits: ${sym}${q.credits.used.toFixed(2)}/${sym}${q.credits.limit.toFixed(2)} used (${pct}%)</span>`
      );
    } else if (q.credits.used != null && q.credits.limit == null) {
      parts.push(`Used: ${sym}${q.credits.used.toFixed(2)} (free tier)`);
    } else if (q.credits.remaining != null) {
      const cls = q.credits.remaining <= 0 ? 'quota-danger' : '';
      const wrap = cls ? `<span class="${cls}">` : '<span>';
      parts.push(`${wrap}Balance: ${sym}${q.credits.remaining.toFixed(2)} remaining</span>`);
    }
  }

  if (parts.length === 0) return '';

  if (providerId === 'ollama' && parts.length === 1) {
    parts.push('Local model');
  }

  return parts.join(' · ');
}

export function applyRowStatusText(statusText, keyData, i18n, resetClass = false) {
  if (!statusText) return;
  if (resetClass) statusText.className = 'status-text';

  if (keyData.status === 'ok') {
    statusText.classList.add('ok');
    statusText.textContent = keyData.statusMessage ? `OK (${keyData.statusMessage})` : 'OK';
  } else if (keyData.status === 'failed') {
    statusText.classList.add('failed', 'pulse-red');
    statusText.textContent = keyData.statusMessage ? `Failed: ${keyData.statusMessage}` : 'Failed';
  } else {
    statusText.classList.add('untested');
    statusText.textContent = i18n('optionsRowNotTested', '-- Not tested --');
  }
}

export function applyRowHealthBadge(
  healthIndicator,
  healthStatsText,
  stats,
  hideWhenEmpty = false
) {
  if (!healthIndicator) return;
  if (stats && stats.successCount + stats.failCount > 0) {
    healthIndicator.classList.remove('hidden');
    const total = stats.successCount + stats.failCount;
    const rate = Math.round((stats.successCount / total) * 100);
    const speed = Math.round(stats.avgTime || 0);

    healthStatsText.textContent = `Success: ${rate}% • ${speed}ms`;
    healthIndicator.className = 'health-indicator';

    if (Date.now() < (stats.circuitBreakerUntil || 0)) {
      healthIndicator.classList.add('broken');
      healthStatsText.textContent = `BROKEN (Cooldown until ${new Date(stats.circuitBreakerUntil).toLocaleTimeString()})`;
    } else if (rate > 90) {
      healthIndicator.classList.add('good');
    } else if (rate > 60) {
      healthIndicator.classList.add('fair');
    } else {
      healthIndicator.classList.add('poor');
    }
  } else if (hideWhenEmpty) {
    healthIndicator.classList.add('hidden');
  }
}

/**
 * Render the read-only Active Model status box directly below the Model input box.
 */
export function applyRowActiveModelBox(
  activeModelBox,
  keyData,
  { rotationEnabled = false, rotationStateMap = {}, i18n = (_k, fb) => fb } = {}
) {
  if (!activeModelBox) return;
  if (!rotationEnabled || !keyData) {
    activeModelBox.classList.add('hidden');
    activeModelBox.classList.remove('is-primary', 'is-rotated', 'is-exhausted');
    return;
  }

  const { primaryModel } = resolveProviderAndPrimaryModel(
    keyData.provider,
    keyData.apiKey,
    keyData.model
  );
  const fp = getRotationKeyFingerprint(keyData.provider, keyData.apiKey);
  const entry = fp ? rotationStateMap?.[fp] : null;
  const snapshot = resolveKeyRotationSnapshot(entry, primaryModel);

  const valEl = activeModelBox.querySelector('.active-model-value');
  const metaEl = activeModelBox.querySelector('.active-model-meta');

  activeModelBox.classList.remove('hidden', 'is-primary', 'is-rotated', 'is-exhausted');

  if (snapshot.isRotated) {
    activeModelBox.classList.add('is-rotated');
    if (valEl) valEl.textContent = snapshot.activeModel;
    if (metaEl) {
      metaEl.textContent = `${i18n('optionsRowActiveFallback', 'Rotated')} · ${i18n('optionsRowActiveResetsIn', 'Resets in')} ${formatRemainingDuration(snapshot.remainingMs)}`;
    }
  } else if (snapshot.primaryLocked) {
    activeModelBox.classList.add('is-exhausted');
    if (valEl) valEl.textContent = primaryModel;
    if (metaEl) {
      metaEl.textContent = `${i18n('optionsRowActiveQuotaLocked', 'Quota locked')} · ${i18n('optionsRowActiveResetsIn', 'Resets in')} ${formatRemainingDuration(snapshot.remainingMs)}`;
    }
  } else {
    activeModelBox.classList.add('is-primary');
    if (valEl) valEl.textContent = primaryModel || 'auto';
    if (metaEl) metaEl.textContent = `(${i18n('optionsRowActivePrimary', 'Primary')})`;
  }
}

export function renderSingleRow(keyData, index, healthStats = {}, ctx) {
  const {
    template,
    getApiKeys,
    getCustomModels,
    getHiddenModels,
    getRemoteModels,
    isRotationEnabled,
    getRotationStateMap,
    noKeysAlert,
    showModal,
    notifyStatus,
    debouncedSave,
    rerenderKeys,
    i18n,
  } = ctx;

  const clone = template.content.cloneNode(true);
  const rowDev = clone.querySelector('.api-key-row');
  const title = clone.querySelector('.row-title');
  const deleteBtn = clone.querySelector('.delete-row-btn');
  const disableBtn = clone.querySelector('.toggle-disable-row-btn');
  const resetBtn = clone.querySelector('.reset-row-btn');
  const providerSelect = clone.querySelector('.provider-select');
  const modelCombobox = clone.querySelector('.model-combobox');
  const modelInput = clone.querySelector('.model-select');
  const modelDropdownBtn = clone.querySelector('.model-dropdown-btn');
  const modelDropdownMenu = clone.querySelector('.model-dropdown-menu');
  const activeModelBox = clone.querySelector('.active-model-box');
  const deleteCustomBtn = clone.querySelector('.delete-custom-model-btn');
  const apiKeyInput = clone.querySelector('.api-key-input');
  const visibilityBtn = clone.querySelector('.toggle-visibility-btn');
  const testBtn = clone.querySelector('.test-key-btn');
  const statusText = clone.querySelector('.status-text');
  const healthIndicator = clone.querySelector('.health-indicator');
  const healthStatsText = clone.querySelector('.health-stats');
  const connectOllamaBtn = clone.querySelector('.connect-ollama-btn');
  const fetchOllamaBtn = clone.querySelector('.fetch-ollama-models-btn');

  applyI18n(clone);

  const isPrimary = index === 0;
  rowDev.setAttribute('data-index', index);
  title.textContent = isPrimary
    ? i18n('optionsRowPrimaryKey', 'Primary Key:')
    : i18n('optionsRowBackupKey', `Backup Key ${index}:`).replace('{index}', index);

  const syncDisabledUI = () => {
    if (keyData.disabled) {
      rowDev.style.opacity = '0.5';
      disableBtn.textContent = i18n('optionsRowEnable', 'Enable');
    } else {
      rowDev.style.opacity = '1';
      disableBtn.textContent = i18n('optionsRowDisable', 'Disable');
    }
  };
  syncDisabledUI();

  disableBtn.addEventListener('click', () => {
    keyData.disabled = !keyData.disabled;
    syncDisabledUI();
    debouncedSave();
  });

  resetBtn.addEventListener('click', () => {
    browser.storage.local
      .get(['yousub_health_stats', MODEL_ROTATION_STATE_KEY])
      .then(async (res) => {
        const stats = res.yousub_health_stats || {};
        const rotMap = res[MODEL_ROTATION_STATE_KEY] || {};
        const cleanKey = sanitizeKey(keyData.apiKey);
        const keyHash = `${keyData.provider}_${cleanKey.slice(-6)}`;
        const fp = getRotationKeyFingerprint(keyData.provider, keyData.apiKey);
        const hasStats = Boolean(stats[keyHash]);
        const hasRotation = Boolean(fp && rotMap[fp]);

        if (hasStats || hasRotation) {
          if (hasStats) {
            delete stats[keyHash];
            await browser.storage.local.set({ yousub_health_stats: stats });
          }
          if (hasRotation) {
            await clearKeyRotationState(keyData.provider, keyData.apiKey);
          }
          keyData.status = 'untested';
          keyData.statusMessage = '';
          debouncedSave();
          const refreshed = await browser.storage.local.get([
            'yousub_health_stats',
            MODEL_ROTATION_STATE_KEY,
          ]);
          rerenderKeys(
            refreshed.yousub_health_stats || {},
            refreshed[MODEL_ROTATION_STATE_KEY] || {}
          );
        } else {
          const msg = 'This key is already completely clean. No stats to reset.';
          statusText.className = 'status-text';
          statusText.textContent = msg;
          if (typeof notifyStatus === 'function') notifyStatus(msg);
        }
      });
  });

  if (!isPrimary) {
    deleteBtn.classList.remove('hidden');
    deleteBtn.addEventListener('click', () => {
      showModal(
        'Remove Backup Key',
        `Are you sure you want to remove Backup Key ${index}? This action cannot be undone.`,
        () => {
          getApiKeys().splice(index, 1);
          debouncedSave();
          rerenderKeys();
        }
      );
    });
  }

  const cleanKeyForRow = sanitizeKey(keyData.apiKey);
  const keyHash = `${keyData.provider}_${cleanKeyForRow.slice(-6)}`;
  applyRowHealthBadge(healthIndicator, healthStatsText, healthStats[keyHash], false);

  providerSelect.innerHTML = `<option value="auto">-- Auto-Detect --</option>`;
  YOUSUB_PROVIDERS.providers.forEach((p) => {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = p.name;
    providerSelect.appendChild(opt);
  });
  providerSelect.value = keyData.provider || 'auto';

  let availableOptions = [];
  let filteredOptions = [];
  let highlightedIdx = -1;
  let filterByTypedQuery = false;

  const resolveDropdownProvider = () => {
    const rawProv = providerSelect.value || 'auto';
    if (rawProv !== 'auto') return rawProv;
    const clean = sanitizeKey(keyData.apiKey);
    if (clean) {
      const detected = YOUSUB_PROVIDERS.detectProviderFromKey(clean);
      if (detected) return detected;
    }
    return 'auto';
  };

  const buildModelOptionsList = () => {
    const effectiveProv = resolveDropdownProvider();
    const remoteMap = typeof getRemoteModels === 'function' ? getRemoteModels() : null;
    const customMap = typeof getCustomModels === 'function' ? getCustomModels() : {};
    const hiddenMap = typeof getHiddenModels === 'function' ? getHiddenModels() : {};
    const items = [{ id: 'auto', label: 'Auto-Select Best Model', providerId: '' }];
    const seen = new Set(['auto']);

    if (effectiveProv === 'ollama') {
      const hidden = hiddenMap.ollama || [];
      const ollamaModels = keyData.ollamaModels || [];
      if (ollamaModels.length > 0) {
        ollamaModels.forEach((m) => {
          if (m?.name && !hidden.includes(m.name) && !seen.has(m.name)) {
            seen.add(m.name);
            items.push({ id: m.name, label: 'Local', providerId: 'ollama' });
          }
        });
      } else {
        YOUSUB_PROVIDERS.getCatalogModelsForProvider('ollama', remoteMap).forEach((m) => {
          if (!hidden.includes(m.id) && !seen.has(m.id)) {
            seen.add(m.id);
            items.push({ id: m.id, label: m.name !== m.id ? m.name : 'Local', providerId: '' });
          }
        });
      }
      (customMap.ollama || []).forEach((cm) => {
        if (cm && !hidden.includes(cm) && !seen.has(cm)) {
          seen.add(cm);
          items.push({ id: cm, label: 'Custom', providerId: 'ollama' });
        }
      });
      return items;
    }

    if (effectiveProv !== 'auto') {
      const provObj = YOUSUB_PROVIDERS.getProvider(effectiveProv);
      const defaultId = provObj?.defaultModel || '';
      const hidden = hiddenMap[effectiveProv] || [];
      const catalog = YOUSUB_PROVIDERS.getCatalogModelsForProvider(effectiveProv, remoteMap);

      catalog.forEach((m) => {
        if (!hidden.includes(m.id) && !seen.has(m.id)) {
          seen.add(m.id);
          let label = m.name && m.name !== m.id ? m.name : '';
          if (m.id === defaultId) {
            label = label ? `${label} · Default` : 'Default';
          }
          items.push({ id: m.id, label, providerId: effectiveProv });
        }
      });

      (customMap[effectiveProv] || []).forEach((cm) => {
        if (cm && !hidden.includes(cm) && !seen.has(cm)) {
          seen.add(cm);
          items.push({ id: cm, label: 'Custom', providerId: effectiveProv });
        }
      });
      return items;
    }

    // When Provider is still "-- Auto-Detect --" without a key, surface top models across providers
    YOUSUB_PROVIDERS.providers.forEach((p) => {
      if (p.id === 'ollama') return;
      const hidden = hiddenMap[p.id] || [];
      const topModels = YOUSUB_PROVIDERS.getCatalogModelsForProvider(p.id, remoteMap).slice(0, 6);
      topModels.forEach((m) => {
        const compositeKey = `${p.id}:${m.id}`;
        if (!hidden.includes(m.id) && !seen.has(compositeKey)) {
          seen.add(compositeKey);
          items.push({ id: m.id, label: p.name, providerId: p.id });
        }
      });
    });

    return items;
  };

  const renderDropdownMenu = () => {
    if (!modelDropdownMenu) return;
    modelDropdownMenu.replaceChildren();

    const rawVal = (modelInput.value || '').trim();
    const query = filterByTypedQuery && rawVal && rawVal !== 'auto' ? rawVal.toLowerCase() : '';

    filteredOptions = query
      ? availableOptions.filter(
          (opt) =>
            opt.id.toLowerCase().includes(query) ||
            (opt.label && opt.label.toLowerCase().includes(query))
        )
      : [...availableOptions];

    if (
      rawVal &&
      rawVal !== 'auto' &&
      !filteredOptions.some((opt) => opt.id.toLowerCase() === rawVal.toLowerCase())
    ) {
      filteredOptions.unshift({
        id: rawVal,
        label: 'Use custom model ID',
        providerId: '',
        isCustomTyped: true,
      });
    }

    if (filteredOptions.length === 0) {
      const emptyEl = document.createElement('div');
      emptyEl.className = 'model-dropdown-empty';
      emptyEl.textContent = 'No matching models — press Enter to use custom ID';
      modelDropdownMenu.appendChild(emptyEl);
      highlightedIdx = -1;
      return;
    }

    if (highlightedIdx < 0 || highlightedIdx >= filteredOptions.length) {
      const currentIdx = filteredOptions.findIndex((o) => o.id === (modelInput.value || 'auto'));
      highlightedIdx = currentIdx >= 0 ? currentIdx : 0;
    }

    filteredOptions.forEach((opt, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'model-dropdown-item';
      btn.setAttribute('role', 'option');
      const isSelected = opt.id === (modelInput.value || 'auto');
      btn.setAttribute('aria-selected', isSelected ? 'true' : 'false');
      if (isSelected) btn.classList.add('is-selected');
      if (idx === highlightedIdx) btn.classList.add('is-highlighted');

      const idSpan = document.createElement('span');
      idSpan.className = 'model-dropdown-id';
      idSpan.textContent = opt.id;
      btn.appendChild(idSpan);

      if (opt.label) {
        const labelSpan = document.createElement('span');
        labelSpan.className = 'model-dropdown-label';
        labelSpan.textContent = opt.label;
        btn.appendChild(labelSpan);
      }

      btn.addEventListener('mousedown', (e) => {
        // Prevent input blur before selection commits
        e.preventDefault();
      });
      btn.addEventListener('click', () => {
        selectDropdownOption(opt);
      });

      modelDropdownMenu.appendChild(btn);
    });
  };

  const isDropdownOpen = () =>
    Boolean(modelDropdownMenu && !modelDropdownMenu.classList.contains('hidden'));

  const openDropdown = ({ filterMode = false } = {}) => {
    if (!modelDropdownMenu) return;
    filterByTypedQuery = filterMode;
    availableOptions = buildModelOptionsList();
    if (!filterMode) {
      highlightedIdx = -1;
    }
    renderDropdownMenu();
    modelDropdownMenu.classList.remove('hidden');
    if (modelDropdownBtn) modelDropdownBtn.setAttribute('aria-expanded', 'true');
    const selectedEl =
      modelDropdownMenu.querySelector('.model-dropdown-item.is-highlighted') ||
      modelDropdownMenu.querySelector('.model-dropdown-item.is-selected');
    if (selectedEl && typeof selectedEl.scrollIntoView === 'function') {
      selectedEl.scrollIntoView({ block: 'nearest' });
    }
  };

  const closeDropdown = () => {
    if (!modelDropdownMenu) return;
    modelDropdownMenu.classList.add('hidden');
    if (modelDropdownBtn) modelDropdownBtn.setAttribute('aria-expanded', 'false');
    filterByTypedQuery = false;
  };

  const selectDropdownOption = (opt) => {
    if (!opt) return;
    const prevProvider = keyData.provider;
    if (providerSelect.value === 'auto' && opt.providerId && opt.providerId !== 'auto') {
      providerSelect.value = opt.providerId;
      keyData.provider = opt.providerId;
      updateOllamaUI();
    }
    keyData.model = opt.id;
    keyData._dirtyInput = true;
    modelInput.value = opt.id;
    populateModels();
    checkCustomModelStatus();
    if (prevProvider && prevProvider !== keyData.provider) {
      clearKeyRotationState(prevProvider, keyData.apiKey).catch(() => {});
    }
    clearKeyRotationState(keyData.provider, keyData.apiKey).catch(() => {});
    refreshActiveModel();
    closeDropdown();
    debouncedSave();
  };

  const populateModels = () => {
    availableOptions = buildModelOptionsList();
    if (isDropdownOpen()) {
      renderDropdownMenu();
    }
  };

  rowDev._refreshModelsCatalog = populateModels;

  const checkCustomModelStatus = () => {
    const val = modelInput.value;
    if (val && val !== 'auto' && val.trim().length > 0) {
      deleteCustomBtn.classList.remove('hidden');
    } else {
      deleteCustomBtn.classList.add('hidden');
    }
  };

  const updateOllamaUI = () => {
    const isOllama = providerSelect.value === 'ollama';
    if (isOllama) {
      apiKeyInput.closest('.api-key-input-group').classList.add('hidden');
      connectOllamaBtn.classList.remove('hidden');
      fetchOllamaBtn.classList.remove('hidden');

      browser.permissions.contains({ origins: ['http://localhost/*'] }).then((result) => {
        if (result) {
          connectOllamaBtn.textContent = 'Connected to Localhost';
          connectOllamaBtn.disabled = true;
          connectOllamaBtn.classList.add('ok');
        } else {
          connectOllamaBtn.textContent = 'Connect Ollama';
          connectOllamaBtn.disabled = false;
          connectOllamaBtn.classList.remove('ok');
        }
      });
    } else {
      apiKeyInput.closest('.api-key-input-group').classList.remove('hidden');
      connectOllamaBtn.classList.add('hidden');
      fetchOllamaBtn.classList.add('hidden');
    }
  };

  const refreshActiveModel = () => {
    applyRowActiveModelBox(activeModelBox, keyData, {
      rotationEnabled: typeof isRotationEnabled === 'function' ? isRotationEnabled() : false,
      rotationStateMap: typeof getRotationStateMap === 'function' ? getRotationStateMap() : {},
      i18n,
    });
  };

  updateOllamaUI();
  populateModels();
  modelInput.value = keyData.model || 'auto';
  checkCustomModelStatus();
  refreshActiveModel();

  providerSelect.addEventListener('change', (e) => {
    const prevProvider = keyData.provider;
    keyData.provider = e.target.value;
    keyData._dirtyInput = true;
    updateOllamaUI();
    keyData.model = 'auto';
    modelInput.value = 'auto';
    populateModels();
    closeDropdown();
    checkCustomModelStatus();
    if (prevProvider && prevProvider !== keyData.provider) {
      clearKeyRotationState(prevProvider, keyData.apiKey).catch(() => {});
    }
    clearKeyRotationState(keyData.provider, keyData.apiKey).catch(() => {});
    refreshActiveModel();
    debouncedSave();
  });

  if (modelDropdownBtn) {
    modelDropdownBtn.addEventListener('mousedown', (e) => {
      e.preventDefault();
    });
    modelDropdownBtn.addEventListener('click', () => {
      if (isDropdownOpen()) {
        closeDropdown();
      } else {
        modelInput.focus();
        openDropdown({ filterMode: false });
      }
    });
  }

  modelInput.addEventListener('focus', () => {
    openDropdown({ filterMode: false });
  });

  modelInput.addEventListener('click', () => {
    if (!isDropdownOpen()) {
      openDropdown({ filterMode: false });
    }
  });

  modelInput.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!isDropdownOpen()) {
        openDropdown({ filterMode: false });
        return;
      }
      if (filteredOptions.length > 0) {
        highlightedIdx = (highlightedIdx + 1) % filteredOptions.length;
        renderDropdownMenu();
        const hi = modelDropdownMenu?.querySelector('.model-dropdown-item.is-highlighted');
        hi?.scrollIntoView?.({ block: 'nearest' });
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (!isDropdownOpen()) {
        openDropdown({ filterMode: false });
        return;
      }
      if (filteredOptions.length > 0) {
        highlightedIdx = (highlightedIdx - 1 + filteredOptions.length) % filteredOptions.length;
        renderDropdownMenu();
        const hi = modelDropdownMenu?.querySelector('.model-dropdown-item.is-highlighted');
        hi?.scrollIntoView?.({ block: 'nearest' });
      }
    } else if (e.key === 'Enter' && isDropdownOpen()) {
      if (highlightedIdx >= 0 && highlightedIdx < filteredOptions.length) {
        e.preventDefault();
        selectDropdownOption(filteredOptions[highlightedIdx]);
      } else {
        closeDropdown();
      }
    } else if (e.key === 'Escape') {
      if (isDropdownOpen()) {
        e.preventDefault();
        closeDropdown();
      }
    }
  });

  if (modelCombobox) {
    modelCombobox.addEventListener('focusout', (e) => {
      if (!modelCombobox.contains(e.relatedTarget)) {
        closeDropdown();
      }
    });
  }

  modelInput.addEventListener('input', (e) => {
    keyData.model = e.target.value;
    keyData._dirtyInput = true;
    checkCustomModelStatus();
    if (document.activeElement === modelInput) {
      highlightedIdx = 0;
      openDropdown({ filterMode: true });
    }
    clearKeyRotationState(keyData.provider, keyData.apiKey).catch(() => {});
    refreshActiveModel();
    debouncedSave();
  });

  connectOllamaBtn.addEventListener('click', () => {
    Promise.resolve(browser.permissions.request({ origins: ['http://localhost/*'] }))
      .then((granted) => {
        if (granted) {
          updateOllamaUI();
          const msg = 'Permission granted! YouSub can now connect to your local Ollama instance.';
          statusText.className = 'status-text ok';
          statusText.textContent = msg;
          if (typeof notifyStatus === 'function') notifyStatus(msg);
        }
      })
      .catch(() => {});
  });

  fetchOllamaBtn.addEventListener('click', () => {
    fetchOllamaBtn.textContent = 'Fetching...';
    browser.runtime
      .sendMessage({
        type: 'YOUSUB_FETCH_OLLAMA_MODELS',
        endpoint: 'http://localhost:11434/api/tags',
      })
      .then((res) => {
        fetchOllamaBtn.textContent = 'Refresh Models';
        if (res && res.success && res.models) {
          keyData.ollamaModels = res.models;
          populateModels();
          debouncedSave();
          const msg = `Successfully found ${res.models.length} local models!`;
          statusText.className = 'status-text ok';
          statusText.textContent = msg;
          if (typeof notifyStatus === 'function') notifyStatus(msg);
        } else {
          const msg =
            'Failed to reach Ollama. Make sure Ollama is running at http://localhost:11434';
          statusText.className = 'status-text failed';
          statusText.textContent = msg;
          if (typeof notifyStatus === 'function') notifyStatus(msg);
        }
      })
      .catch((err) => {
        fetchOllamaBtn.textContent = 'Refresh Models';
        const msg = 'Error: ' + err.message;
        statusText.className = 'status-text failed';
        statusText.textContent = msg;
        if (typeof notifyStatus === 'function') notifyStatus(msg);
      });
  });

  deleteCustomBtn.addEventListener('click', () => {
    const provId = providerSelect.value;
    const val = modelInput.value;
    if (provId === 'auto' || val === 'auto') return;

    showModal('Delete Custom Model', `Are you sure you want to delete the model '${val}'?`, () => {
      const customModelsRegistry = getCustomModels();
      const hiddenModelsRegistry = getHiddenModels();

      if (customModelsRegistry[provId]) {
        customModelsRegistry[provId] = customModelsRegistry[provId].filter((m) => m !== val);
      }

      const remoteMap = typeof getRemoteModels === 'function' ? getRemoteModels() : null;
      const models = YOUSUB_PROVIDERS.getCatalogModelsForProvider(provId, remoteMap);
      const isBuiltin = models.some((m) => m.id === val);
      if (isBuiltin) {
        if (!hiddenModelsRegistry[provId]) hiddenModelsRegistry[provId] = [];
        if (!hiddenModelsRegistry[provId].includes(val)) {
          hiddenModelsRegistry[provId].push(val);
        }
      }

      keyData.model = 'auto';
      modelInput.value = 'auto';
      populateModels();
      checkCustomModelStatus();
      debouncedSave();
    });
  });

  apiKeyInput.value = keyData.apiKey || '';
  apiKeyInput.addEventListener('input', (e) => {
    keyData.apiKey = e.target.value.trim();
    keyData._dirtyInput = true;
    if (providerSelect.value === 'auto' && keyData.apiKey.length > 3) {
      const detected = YOUSUB_PROVIDERS.detectProviderFromKey(keyData.apiKey);
      if (detected) {
        providerSelect.value = detected;
        keyData.provider = detected;
        populateModels();
      }
    }
    refreshActiveModel();
    debouncedSave();
    const hasKeys = getApiKeys().some((k) => k.apiKey && k.apiKey.length > 0);
    noKeysAlert.classList.toggle('hidden', hasKeys);
  });

  visibilityBtn.addEventListener('click', () => {
    if (apiKeyInput.type === 'password') {
      apiKeyInput.type = 'text';
      visibilityBtn.textContent = i18n('optionsRowHide', 'Hide');
    } else {
      apiKeyInput.type = 'password';
      visibilityBtn.textContent = i18n('optionsRowShow', 'Show');
    }
  });

  testBtn.addEventListener('click', () => {
    if (!keyData.apiKey) {
      statusText.className = 'status-text failed';
      statusText.textContent = 'Failed: Empty API Key';
      keyData.status = 'failed';
      keyData.statusMessage = 'Empty key';
      debouncedSave();
      return;
    }

    testBtn.textContent = 'Testing...';
    testBtn.disabled = true;
    statusText.className = 'status-text';
    statusText.textContent = 'Testing connection...';

    browser.runtime
      .sendMessage({
        type: 'YOUSUB_TEST_API_KEY',
        provider: keyData.provider,
        model: keyData.model,
        apiKey: keyData.apiKey,
      })
      .then((response) => {
        if (response) {
          if (response.success) {
            statusText.classList.add('ok');
            const dateStr = new Date().toISOString().split('T')[0];
            statusText.textContent = `OK (tested ${dateStr})`;
            keyData.status = 'ok';
            keyData.statusMessage = `Tested ${dateStr}`;

            let existingQuota = rowDev.querySelector('.quota-detail');
            if (!existingQuota) {
              existingQuota = document.createElement('span');
              existingQuota.className = 'quota-detail';
              statusText.parentNode.appendChild(existingQuota);
            }
            const resolvedProvider =
              keyData.provider === 'auto'
                ? YOUSUB_PROVIDERS.detectProviderFromKey(keyData.apiKey) || 'unknown'
                : keyData.provider;
            existingQuota.innerHTML = buildQuotaDisplay(response, resolvedProvider);

            const provId = keyData.provider === 'auto' ? resolvedProvider : keyData.provider;
            const currentModel = keyData.model;
            if (
              provId &&
              provId !== 'auto' &&
              provId !== 'unknown' &&
              currentModel &&
              currentModel !== 'auto'
            ) {
              const remoteMap = typeof getRemoteModels === 'function' ? getRemoteModels() : null;
              const catalogModels = YOUSUB_PROVIDERS.getCatalogModelsForProvider(provId, remoteMap);
              const isKnown = catalogModels.some((m) => m.id === currentModel);
              if (!isKnown) {
                const customModelsRegistry = getCustomModels();
                if (!customModelsRegistry[provId]) customModelsRegistry[provId] = [];
                if (!customModelsRegistry[provId].includes(currentModel)) {
                  customModelsRegistry[provId].push(currentModel);
                  populateModels();
                  checkCustomModelStatus();
                }
              }
            }
          } else {
            statusText.classList.add('failed');
            statusText.textContent = `Failed: ${response.message}`;
            keyData.status = 'failed';
            keyData.statusMessage = response.message;
          }
        }
        keyData.testedAt = Date.now();
        testBtn.textContent = 'Test';
        testBtn.disabled = false;
        debouncedSave();
      })
      .catch(() => {
        statusText.classList.add('failed');
        statusText.textContent = 'Failed: Extension error';
        keyData.status = 'failed';
        testBtn.textContent = 'Test';
        testBtn.disabled = false;
      });
  });

  applyRowStatusText(statusText, keyData, i18n, false);

  return clone;
}
