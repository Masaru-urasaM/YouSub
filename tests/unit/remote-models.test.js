import { jest, describe, test, expect, beforeEach } from '@jest/globals';
import { REMOTE_MODELS_CACHE_KEY, REMOTE_MODELS_TTL_MS } from '../../src/shared/constants.js';
import {
  loadCachedRemoteModels,
  isRemoteModelsStale,
  syncRemoteModelsCatalog,
  _resetRemoteModelsSyncForTests,
} from '../../src/shared/remote-models.js';

describe('Remote 24h Models Sync Module', () => {
  beforeEach(() => {
    chrome.storage.local.store = {};
    _resetRemoteModelsSyncForTests();
  });

  test('isRemoteModelsStale returns true when missing or older than 24h TTL', () => {
    const now = 1_700_000_000_000;
    expect(isRemoteModelsStale(null, now)).toBe(true);
    expect(isRemoteModelsStale({}, now)).toBe(true);
    expect(isRemoteModelsStale({ fetchedAt: 0, modelsByProvider: { google: ['x'] } }, now)).toBe(
      true
    );
    expect(
      isRemoteModelsStale(
        { fetchedAt: now - REMOTE_MODELS_TTL_MS - 1, modelsByProvider: { google: ['x'] } },
        now
      )
    ).toBe(true);
    expect(
      isRemoteModelsStale(
        { fetchedAt: now - REMOTE_MODELS_TTL_MS + 5000, modelsByProvider: { google: ['x'] } },
        now
      )
    ).toBe(false);
  });

  test('syncRemoteModelsCatalog fetches /v1/config with credentials omit, deduplicates concurrent calls, caches for 24h, and skips fresh re-fetch', async () => {
    const mockFetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        version: 2,
        updated_at: '2026-11-27T00:00:26.099Z',
        model_provider_map: {
          Anthropic: [
            'claude-opus-5-5',
            'claude-sonnet-5.5',
            'claude-sonnet-5.5:batch',
            'claude-haiku-5-5',
          ],
          Google: ['gemini-2.5-flash', 'gemini-4-carbon'],
        },
      }),
    }));

    const [synced, concurrent] = await Promise.all([
      syncRemoteModelsCatalog({ fetchImpl: mockFetch }),
      syncRemoteModelsCatalog({ fetchImpl: mockFetch }),
    ]);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(concurrent).toBe(synced);
    expect(mockFetch.mock.calls[0][1].credentials).toBe('omit');
    expect(synced.modelsByProvider.anthropic).toEqual([
      'claude-opus-5-5',
      'claude-sonnet-5-5',
      'claude-haiku-5-5',
    ]);

    const stored = await loadCachedRemoteModels();
    expect(stored).not.toBeNull();
    expect(stored.modelsByProvider.google).toEqual(['gemini-2.5-flash', 'gemini-4-carbon']);

    // Second call within 24h returns cached entry without hitting network
    const second = await syncRemoteModelsCatalog({ fetchImpl: mockFetch });
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(second.updatedAt).toBe('2026-11-27T00:00:26.099Z');
  });

  test('syncRemoteModelsCatalog preserves existing cache cleanly on HTTP, invalid schema, missing fetch, or network failure', async () => {
    const seed = {
      version: 2,
      updatedAt: '2026-11-26T00:00:00.000Z',
      fetchedAt: 1000,
      modelsByProvider: { anthropic: ['claude-opus-5-5'] },
    };
    chrome.storage.local.store[REMOTE_MODELS_CACHE_KEY] = seed;

    const noFetchRes = await syncRemoteModelsCatalog({ fetchImpl: null, force: true });
    expect(noFetchRes).toEqual(seed);

    const failFetch = jest.fn(async () => ({ ok: false, status: 503 }));
    const res1 = await syncRemoteModelsCatalog({
      fetchImpl: failFetch,
      now: 1000 + REMOTE_MODELS_TTL_MS + 10,
    });
    expect(res1).toEqual(seed);

    const badSchemaFetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ unexpected: true }),
    }));
    const resSchema = await syncRemoteModelsCatalog({ fetchImpl: badSchemaFetch, force: true });
    expect(resSchema).toEqual(seed);

    const throwFetch = jest.fn(async () => {
      throw new Error('offline');
    });
    const res2 = await syncRemoteModelsCatalog({ fetchImpl: throwFetch, force: true });
    expect(res2).toEqual(seed);
  });
});
