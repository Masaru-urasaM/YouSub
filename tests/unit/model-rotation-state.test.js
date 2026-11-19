import { jest, describe, test, expect, beforeEach } from '@jest/globals';
import { MODEL_ROTATION_STATE_KEY, QUOTA_ROTATION_LOCK_MS } from '../../src/shared/constants.js';
import {
  clearKeyRotationState,
  formatRemainingDuration,
  getRotationKeyFingerprint,
  isDailyQuotaExhausted,
  loadRotationStateMap,
  recordQuotaExhaustion,
  recordRotationActiveModel,
  resolveKeyRotationSnapshot,
  resolveProviderAndPrimaryModel,
  syncRotationStatesForKeys,
  _resetRotationQueueForTests,
} from '../../src/shared/model-rotation-state.js';

describe('model-rotation-state 24h sticky quota tracking', () => {
  beforeEach(async () => {
    jest.clearAllMocks();
    _resetRotationQueueForTests();
    await chrome.storage.local.clear();
  });

  test('resolveProviderAndPrimaryModel & getRotationKeyFingerprint stay consistent across auto vs explicit provider', () => {
    const fpAuto = getRotationKeyFingerprint('auto', 'AIzaSyTestKey12345');
    const fpExplicit = getRotationKeyFingerprint('google', 'AIzaSyTestKey12345');
    expect(fpAuto).toBe(fpExplicit);
    expect(fpAuto).toMatch(/^google_2345_/);

    // Keys sharing the same last 4 chars still produce unique fingerprints
    const fpSameSuffix = getRotationKeyFingerprint('google', 'AIzaSyAnotherKey2345');
    expect(fpSameSuffix).not.toBe(fpAuto);

    expect(resolveProviderAndPrimaryModel('auto', 'gsk_demo', 'auto')).toEqual({
      effectiveProvider: 'groq',
      primaryModel: 'openai/gpt-oss-120b',
      cleanKey: 'gsk_demo',
    });
  });

  test('isDailyQuotaExhausted distinguishes transient RPM/TPM limits from daily/credit exhaustion', () => {
    // Transient 429 RPM/TPM limits do NOT lock for 24h
    expect(
      isDailyQuotaExhausted({
        statusCode: 429,
        message: 'Rate limit exceeded: try again in 12s (TPM)',
        retryAfterMs: 12000,
        consecutive429: 1,
      })
    ).toBe(false);

    // Daily quota / RPD / RESOURCE_EXHAUSTED / credits / repeated 429s DO lock 24h
    expect(
      isDailyQuotaExhausted({
        statusCode: 429,
        message: 'Quota exceeded for quota metric Requests per day (RPD)',
      })
    ).toBe(true);
    expect(
      isDailyQuotaExhausted({
        statusCode: 429,
        message: 'RESOURCE_EXHAUSTED: exceeded your current quota',
      })
    ).toBe(true);
    expect(
      isDailyQuotaExhausted({
        statusCode: 429,
        message: 'Rate limited',
        retryAfterMs: 3600000,
      })
    ).toBe(true);
    expect(
      isDailyQuotaExhausted({
        statusCode: 429,
        message: 'Rate limit exceeded',
        consecutive429: 3,
      })
    ).toBe(true);
    expect(
      isDailyQuotaExhausted({
        statusCode: 402,
        message: 'Insufficient balance',
      })
    ).toBe(true);
    expect(
      isDailyQuotaExhausted({
        statusCode: 403,
        message: 'API key credits exhausted',
      })
    ).toBe(true);
  });

  test('formatRemainingDuration formats hours and minutes cleanly', () => {
    expect(formatRemainingDuration(0)).toBe('0m');
    expect(formatRemainingDuration(15 * 60 * 1000)).toBe('15m');
    expect(formatRemainingDuration(24 * 60 * 60 * 1000)).toBe('24h');
    expect(formatRemainingDuration((23 * 60 + 45) * 60 * 1000)).toBe('23h 45m');
  });

  test('persists 24h lock, sticks to rotated fallback model, auto-resets after 24h, and honors manual clear/primary change', async () => {
    const t0 = 1_700_000_000_000;
    await recordQuotaExhaustion('google', 'AIzaKeyOne', 'gemini-2.5-flash', 'gemini-2.5-flash', {
      reason: 'Requests per day exceeded',
      now: t0,
    });
    await recordRotationActiveModel(
      'google',
      'AIzaKeyOne',
      'gemini-2.5-flash',
      'gemini-2.0-flash-lite',
      { now: t0 + 1000 }
    );

    const map = await loadRotationStateMap();
    const fp = getRotationKeyFingerprint('google', 'AIzaKeyOne');
    expect(map[fp]).toBeDefined();

    // Still locked at +23h -> sticky fallback remains active
    const midSnap = resolveKeyRotationSnapshot(
      map[fp],
      'gemini-2.5-flash',
      t0 + 23 * 60 * 60 * 1000
    );
    expect(midSnap.isRotated).toBe(true);
    expect(midSnap.activeModel).toBe('gemini-2.0-flash-lite');
    expect(midSnap.remainingMs).toBe(60 * 60 * 1000);

    // Changing primary model resets stale rotation immediately
    const changedPrimary = resolveKeyRotationSnapshot(map[fp], 'gemini-2.5-pro', t0 + 60 * 1000);
    expect(changedPrimary.isRotated).toBe(false);
    expect(changedPrimary.activeModel).toBe('gemini-2.5-pro');
    expect(changedPrimary.changed).toBe(true);

    // Passing 24h expires lock and resets back to primaryModel
    const expiredMap = await syncRotationStatesForKeys(
      [{ provider: 'google', apiKey: 'AIzaKeyOne', resolvedPrimaryModel: 'gemini-2.5-flash' }],
      t0 + QUOTA_ROTATION_LOCK_MS + 1000
    );
    expect(expiredMap[fp]).toBeUndefined();
    expect(chrome.storage.local.store[MODEL_ROTATION_STATE_KEY][fp]).toBeUndefined();

    // Manual clear removes active lock immediately
    await recordQuotaExhaustion('google', 'AIzaKeyOne', 'gemini-2.5-flash', 'gemini-2.5-flash', {
      reason: 'Daily quota',
      now: t0,
    });
    await clearKeyRotationState('google', 'AIzaKeyOne');
    const afterClear = await loadRotationStateMap();
    expect(afterClear[fp]).toBeUndefined();
  });
});
