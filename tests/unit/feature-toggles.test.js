import { describe, test, expect, beforeEach } from '@jest/globals';
import {
  DEFAULT_FEATURE_TOGGLES,
  ESSENTIAL_FEATURE_PRESET,
  normalizeFeatureToggles,
  loadFeatureToggles,
  saveFeatureToggles,
} from '../../src/shared/feature-toggles.js';
import { FEATURE_TOGGLES_KEY } from '../../src/shared/constants.js';

describe('feature-toggles.js UI control visibility flags', () => {
  beforeEach(() => {
    chrome.storage.local.store = {};
  });

  test('normalizeFeatureToggles returns all defaults for invalid input and merges booleans only', () => {
    expect(normalizeFeatureToggles(null)).toEqual(DEFAULT_FEATURE_TOGGLES);
    expect(
      normalizeFeatureToggles({
        popupDebugBtn: false,
        resumeAbLoop: false,
        popupStyleSelector: 'bad',
        unknownKey: false,
      })
    ).toEqual({
      ...DEFAULT_FEATURE_TOGGLES,
      popupDebugBtn: false,
      resumeAbLoop: false,
    });
  });

  test('loadFeatureToggles and saveFeatureToggles persist cleanly into storage.local', async () => {
    expect(await loadFeatureToggles()).toEqual(DEFAULT_FEATURE_TOGGLES);

    const saved = await saveFeatureToggles({ resumeAbLoop: false, popupPipelineVisualizer: false });
    expect(saved.resumeAbLoop).toBe(false);
    expect(saved.popupPipelineVisualizer).toBe(false);
    expect(saved.resumeSleepTimer).toBe(true);
    expect(saved.popupSourceSelector).toBe(true);
    expect(saved.shortsControls).toBe(true);
    expect(chrome.storage.local.store[FEATURE_TOGGLES_KEY]).toEqual(saved);

    const presetApplied = await saveFeatureToggles({ ...ESSENTIAL_FEATURE_PRESET });
    expect(presetApplied).toEqual(ESSENTIAL_FEATURE_PRESET);

    // Fallback gracefully if storage.get rejects
    const origGet = chrome.storage.local.get;
    chrome.storage.local.get = async () => {
      throw new Error('storage read error');
    };
    expect(await loadFeatureToggles()).toEqual(DEFAULT_FEATURE_TOGGLES);
    chrome.storage.local.get = origGet;
  });
});
