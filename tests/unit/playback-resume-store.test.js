import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';
import { TextEncoder } from 'util';

const mockLogger = {
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
  trace: jest.fn(),
};

jest.unstable_mockModule('../../src/shared/logger.js', () => ({
  Logger: mockLogger,
}));

const {
  RESUME_STORAGE_KEY,
  RESUME_VIDEO_KEY_PREFIX,
  RESUME_INDEX_KEY,
  RESUME_SYNC_KEY,
  RESUME_SETTINGS_KEY,
  DEFAULT_RESUME_SETTINGS,
} = await import('../../src/shared/constants.js');

const {
  PlaybackResumeStore,
  buildResumeTimelineModel,
  formatTimestamp,
  normalizeVideoRecord,
  mergeRecords,
  resolveResumeTarget,
  pruneRecordsMap,
  buildCompactSyncMap,
  resumeVideoKey,
  MAX_LOCAL_VIDEOS,
  MAX_SYNC_VIDEOS,
  MAX_CHECKPOINTS,
  MAX_BOOKMARKS_PER_VIDEO,
} = await import('../../src/shared/playback-resume-store.js');

describe('PlaybackResumeStore (Phase 82)', () => {
  beforeEach(() => {
    chrome.storage.local.store = {};
    chrome.storage.sync.store = {};
    PlaybackResumeStore._resetInternalForTests();
    jest.clearAllMocks();
  });

  afterEach(() => {
    jest.useRealTimers();
    PlaybackResumeStore._resetInternalForTests();
  });

  describe('formatTimestamp', () => {
    test('formats seconds into M:SS and H:MM:SS cleanly and clamps invalid inputs', () => {
      expect(formatTimestamp(0)).toBe('0:00');
      expect(formatTimestamp(-15)).toBe('0:00');
      expect(formatTimestamp(NaN)).toBe('0:00');
      expect(formatTimestamp(125)).toBe('2:05');
      expect(formatTimestamp(3665)).toBe('1:01:05');
      expect(formatTimestamp(51907.9)).toBe('14:25:07');
    });
  });

  describe('normalizeVideoRecord & mergeRecords', () => {
    test('normalizes both full local records and compact sync records', () => {
      expect(normalizeVideoRecord(null, 'v1')).toBeNull();
      expect(normalizeVideoRecord({}, '')).toBeNull();

      const fromCompact = normalizeVideoRecord(
        { t: 1200, f: 1500, i: 1100, ia: 5000, d: 7200, u: 9000, n: 'Audiobook Ch1' },
        'vidCompact'
      );
      expect(fromCompact).toEqual({
        videoId: 'vidCompact',
        title: 'Audiobook Ch1',
        channelName: '',
        playbackRate: null,
        durationSec: 7200,
        lastTimeSec: 1200,
        furthestTimeSec: 1500,
        lastInteractionTimeSec: 1100,
        lastInteractionAt: 5000,
        checkpoints: [],
        bookmarks: [],
        updatedAt: 9000,
        createdAt: 9000,
      });
    });

    test('mergeRecords combines local and sync records preserving furthest, newest active time, and unioned bookmarks/checkpoints', () => {
      const localRec = {
        videoId: 'v1',
        title: 'Story Part 1',
        durationSec: 10000,
        lastTimeSec: 3600,
        furthestTimeSec: 7200,
        lastInteractionTimeSec: 3500,
        lastInteractionAt: 2000,
        checkpoints: [{ timeSec: 1800, savedAt: 1000 }],
        bookmarks: [{ id: 'b1', timeSec: 1200, label: 'Ch2', createdAt: 900 }],
        updatedAt: 2500,
        createdAt: 500,
      };
      const syncRec = {
        t: 5400,
        f: 5400,
        i: 5300,
        ia: 4000,
        d: 10000,
        u: 4500,
        n: 'Story Part 1',
        bookmarks: [{ id: 'b2', timeSec: 4000, label: 'Ch5', createdAt: 4100 }],
      };

      const merged = mergeRecords(localRec, syncRec);
      expect(merged.lastTimeSec).toBe(5400); // newer updatedAt from sync
      expect(merged.furthestTimeSec).toBe(7200); // max furthest from local
      expect(merged.lastInteractionTimeSec).toBe(5300); // newer lastInteractionAt
      expect(merged.checkpoints).toHaveLength(1);
      expect(merged.bookmarks.map((b) => b.id)).toEqual(['b1', 'b2']);
    });
  });

  describe('resolveResumeTarget conflict resolution', () => {
    test('skips videos shorter than minDurationSec', () => {
      const res = resolveResumeTarget({
        localRecord: { videoId: 'short1', lastTimeSec: 30, updatedAt: 1000 },
        durationSec: 45,
        minDurationSec: 60,
      });
      expect(res.shouldResume).toBe(false);
      expect(res.source).toBe('none');
    });

    test('Case A: uses YouTube account startSeconds when ahead of local by > 15s (Chrome <-> Firefox sync)', () => {
      const res = resolveResumeTarget({
        localRecord: { videoId: 'v1', lastTimeSec: 3600, furthestTimeSec: 3600, updatedAt: 1000 },
        accountStartSec: 7200,
        durationSec: 36000,
        rewindSec: 3,
      });
      expect(res.shouldResume).toBe(true);
      expect(res.source).toBe('youtube-account');
      expect(res.rawTargetSec).toBe(7200);
      expect(res.targetSec).toBe(7197);
    });

    test('Case B: auto-resumes to furthestTimeSec while surfacing lastSec, lastInteractionSec, and furthestSec alternatives', () => {
      const res = resolveResumeTarget({
        localRecord: {
          videoId: 'v1',
          lastTimeSec: 14250,
          furthestTimeSec: 18000,
          lastInteractionTimeSec: 12000,
          updatedAt: 2000,
        },
        accountStartSec: 0,
        durationSec: 36000,
        rewindSec: 3,
      });
      expect(res.shouldResume).toBe(true);
      expect(res.source).toBe('local');
      expect(res.rawTargetSec).toBe(18000);
      expect(res.targetSec).toBe(17997);
      expect(res.alternatives.lastSec).toBe(14250);
      expect(res.alternatives.lastInteractionSec).toBe(12000);
      expect(res.alternatives.furthestSec).toBe(18000);
    });

    test('Case C: uses YouTube account startSeconds on a fresh device with no local/sync record', () => {
      const res = resolveResumeTarget({
        accountStartSec: 500,
        durationSec: 7200,
        rewindSec: 3,
      });
      expect(res.shouldResume).toBe(true);
      expect(res.source).toBe('youtube-account');
      expect(res.targetSec).toBe(497);
      expect(res.alternatives.furthestSec).toBe(500);
    });

    test('Case D: returns shouldResume=false when neither local nor YouTube account has >= 5s progress', () => {
      const res = resolveResumeTarget({
        localRecord: { videoId: 'v1', lastTimeSec: 2, updatedAt: 100 },
        accountStartSec: 4,
        durationSec: 3600,
      });
      expect(res.shouldResume).toBe(false);
      expect(res.source).toBe('none');
    });

    test('always surfaces Last and Furthest even when matching resumed point, hiding Last Active only when uninteracted', () => {
      const resWithInteraction = resolveResumeTarget({
        localRecord: {
          videoId: 'sleep1',
          lastTimeSec: 20000,
          furthestTimeSec: 20000,
          lastInteractionTimeSec: 10000,
          lastInteractionAt: 100,
          updatedAt: 5000,
        },
        durationSec: 36000,
      });
      expect(resWithInteraction.shouldResume).toBe(true);
      expect(resWithInteraction.alternatives.lastSec).toBe(20000);
      expect(resWithInteraction.alternatives.furthestSec).toBe(20000);
      expect(resWithInteraction.alternatives.lastInteractionSec).toBe(10000);

      const resNoInteraction = resolveResumeTarget({
        localRecord: {
          videoId: 'passive1',
          lastTimeSec: 36,
          furthestTimeSec: 36,
          lastInteractionTimeSec: 0,
          updatedAt: 5000,
        },
        durationSec: 1800,
      });
      expect(resNoInteraction.shouldResume).toBe(true);
      expect(resNoInteraction.targetSec).toBe(33);
      expect(resNoInteraction.alternatives.lastSec).toBe(36);
      expect(resNoInteraction.alternatives.furthestSec).toBe(36);
      expect(resNoInteraction.alternatives.lastInteractionSec).toBeNull();
    });

    test('clamps rawTargetSec near end of video so player does not fire ended immediately', () => {
      const res = resolveResumeTarget({
        localRecord: { videoId: 'end1', lastTimeSec: 999, updatedAt: 100 },
        durationSec: 1000,
        rewindSec: 5,
      });
      expect(res.shouldResume).toBe(true);
      expect(res.rawTargetSec).toBe(995);
      expect(res.targetSec).toBe(990);
    });
  });

  describe('updateProgress & safety guards', () => {
    test('anti-zero-overwrite lock blocks <5s overwrites when saved position >= 15s unless allowResetToZero=true', async () => {
      await PlaybackResumeStore.updateProgress('vLock', {
        currentTimeSec: 5400,
        durationSec: 36000,
        title: 'Long Audiobook',
        isUserInteraction: true,
      });

      const blocked = await PlaybackResumeStore.updateProgress('vLock', {
        currentTimeSec: 1.5,
        durationSec: 36000,
      });
      expect(blocked.lastTimeSec).toBe(5400);
      expect(mockLogger.debug).toHaveBeenCalledWith(
        'ResumeStore',
        expect.stringContaining('ANTI_ZERO_LOCK'),
        expect.objectContaining({ videoId: 'vLock', preservedSec: 5400 })
      );

      const reset = await PlaybackResumeStore.updateProgress('vLock', {
        currentTimeSec: 0,
        durationSec: 36000,
        allowResetToZero: true,
      });
      expect(reset.lastTimeSec).toBe(0);
      expect(reset.furthestTimeSec).toBe(5400); // high-water mark stays safe
    });

    test('tracks lastInteractionTimeSec only on real user interaction and maintains rolling 10m checkpoints capped at MAX_CHECKPOINTS', async () => {
      let nowMs = 100000;
      const dateSpy = jest.spyOn(Date, 'now').mockImplementation(() => nowMs);

      await PlaybackResumeStore.updateProgress('vSleep', {
        currentTimeSec: 120,
        durationSec: 50000,
        isUserInteraction: true,
      });

      // Verify 10m (600s) checkpoint interval creates snapshots beyond 10m and caps cleanly at MAX_CHECKPOINTS
      for (let i = 1; i <= 20; i++) {
        nowMs += 700000;
        await PlaybackResumeStore.updateProgress('vSleep', {
          currentTimeSec: 120 + i * 700,
          durationSec: 50000,
          isUserInteraction: false,
        });
      }

      const { localRecord } = await PlaybackResumeStore.getVideoRecord('vSleep');
      expect(localRecord.lastTimeSec).toBe(14120);
      expect(localRecord.lastInteractionTimeSec).toBe(120); // stayed at real interaction point!
      expect(localRecord.checkpoints).toHaveLength(MAX_CHECKPOINTS);

      dateSpy.mockRestore();
    });
  });

  describe('LRU pruning, storage.sync quota safety, bookmarks & settings', () => {
    test('pruneRecordsMap keeps most recent MAX_LOCAL_VIDEOS entries', () => {
      const map = {};
      for (let i = 0; i < MAX_LOCAL_VIDEOS + 25; i++) {
        map[`v_${i}`] = { videoId: `v_${i}`, lastTimeSec: 100, updatedAt: i };
      }
      const pruned = pruneRecordsMap(map, MAX_LOCAL_VIDEOS);
      expect(Object.keys(pruned)).toHaveLength(MAX_LOCAL_VIDEOS);
      expect(pruned.v_0).toBeUndefined();
      expect(pruned[`v_${MAX_LOCAL_VIDEOS + 24}`]).toBeDefined();
    });

    test('pruneRecordsMap keeps bookmarked videos in a separate quota pool', () => {
      const map = {};
      // Old bookmarked videos (updatedAt 0..4) + many newer plain-history videos
      for (let i = 0; i < 5; i++) {
        map[`bm_${i}`] = {
          videoId: `bm_${i}`,
          updatedAt: i,
          bookmarks: [{ id: `b${i}`, timeSec: 10, label: 'x', createdAt: i }],
        };
      }
      for (let i = 0; i < 20; i++) {
        map[`h_${i}`] = { videoId: `h_${i}`, lastTimeSec: 100, updatedAt: 100 + i };
      }
      const pruned = pruneRecordsMap(map, 10, 3);
      const ids = Object.keys(pruned);
      expect(ids.filter((id) => id.startsWith('h_'))).toHaveLength(10);
      expect(ids.filter((id) => id.startsWith('bm_')).sort()).toEqual(['bm_2', 'bm_3', 'bm_4']);
      expect(pruned.h_0).toBeUndefined();
      expect(pruned.h_19).toBeDefined();
    });

    test('persist honours historyLimit / bookmarkedLimit settings and sanitizes invalid values', async () => {
      await PlaybackResumeStore.saveSettings({ historyLimit: 100, bookmarkedLimit: 9999 });
      const s = await PlaybackResumeStore.getSettings();
      expect(s.historyLimit).toBe(100);
      expect(s.bookmarkedLimit).toBe(DEFAULT_RESUME_SETTINGS.bookmarkedLimit);

      const seed = {};
      seed.bm_old = {
        videoId: 'bm_old',
        updatedAt: 1,
        bookmarks: [{ id: 'b1', timeSec: 5, label: 'keep', createdAt: 1 }],
      };
      for (let i = 0; i < 120; i++) {
        seed[`h_${i}`] = { videoId: `h_${i}`, lastTimeSec: 100, updatedAt: 1000 + i };
      }
      chrome.storage.local.store[RESUME_STORAGE_KEY] = seed;
      await PlaybackResumeStore.updateProgress('h_new', { currentTimeSec: 200, durationSec: 3600 });

      // Legacy monolithic map migrated & removed; split pool limits enforced on per-video keys
      expect(chrome.storage.local.store[RESUME_STORAGE_KEY]).toBeUndefined();
      const idxEntries = chrome.storage.local.store[RESUME_INDEX_KEY].entries;
      expect(idxEntries.bm_old).toBeDefined();
      expect(chrome.storage.local.store[resumeVideoKey('bm_old')]).toBeDefined();
      expect(Object.keys(idxEntries).filter((id) => id.startsWith('h_'))).toHaveLength(100);
      expect(chrome.storage.local.store[resumeVideoKey('h_new')]).toBeDefined();
      expect(chrome.storage.local.store[resumeVideoKey('h_0')]).toBeUndefined();
    });

    test('buildCompactSyncMap caps entries at MAX_SYNC_VIDEOS and stays under byte limit', () => {
      const map = {};
      for (let i = 0; i < 80; i++) {
        map[`vid_${i}`] = {
          videoId: `vid_${i}`,
          title: 'Very Long Audiobook Title That Exceeds Fifty Characters Easily',
          lastTimeSec: 1000 + i,
          furthestTimeSec: 2000 + i,
          lastInteractionTimeSec: 900 + i,
          lastInteractionAt: i,
          durationSec: 50000,
          updatedAt: i * 10,
        };
      }
      const compact = buildCompactSyncMap(map, MAX_SYNC_VIDEOS);
      expect(Object.keys(compact).length).toBeLessThanOrEqual(MAX_SYNC_VIDEOS);
      expect(new TextEncoder().encode(JSON.stringify(compact)).length).toBeLessThanOrEqual(7500);
    });

    test('throttles storage.sync flushes to 60s unless forceSyncFlush=true and preserves other-device sync entries', async () => {
      let nowMs = 1000000;
      const dateSpy = jest.spyOn(Date, 'now').mockImplementation(() => nowMs);

      // Seed an entry written by another device in storage.sync
      chrome.storage.sync.store[RESUME_SYNC_KEY] = {
        otherDeviceVid: { t: 999, f: 999, i: 999, ia: 500, d: 5000, u: 500000, n: 'Other' },
      };

      // First throttled write -> sync fires because lastSyncFlushAt === 0
      await PlaybackResumeStore.updateProgress('vSync1', {
        currentTimeSec: 120,
        durationSec: 3600,
      });
      expect(chrome.storage.sync.set).toHaveBeenCalledTimes(1);
      expect(chrome.storage.sync.store[RESUME_SYNC_KEY].otherDeviceVid).toBeDefined();

      // Within 60s without force -> local per-video key updates, sync skipped
      nowMs += 5000;
      await PlaybackResumeStore.updateProgress('vSync1', {
        currentTimeSec: 125,
        durationSec: 3600,
      });
      expect(chrome.storage.sync.set).toHaveBeenCalledTimes(1);
      expect(chrome.storage.local.store[resumeVideoKey('vSync1')].lastTimeSec).toBe(125);

      // Force flush (e.g., pause/pagehide) -> sync fires immediately
      await PlaybackResumeStore.updateProgress('vSync1', {
        currentTimeSec: 130,
        durationSec: 3600,
        forceSyncFlush: true,
      });
      expect(chrome.storage.sync.set).toHaveBeenCalledTimes(2);

      dateSpy.mockRestore();
    });

    test('supports addBookmark, removeBookmark, listRecentVideos, clearVideoRecord, and clearAllRecords', async () => {
      const rec1 = await PlaybackResumeStore.addBookmark('bmVid', {
        timeSec: 300,
        label: 'Chapter 1',
        title: 'Book',
        durationSec: 3600,
      });
      expect(rec1.bookmarks).toHaveLength(1);
      expect(rec1.bookmarks[0].label).toBe('Chapter 1');

      const bmId = rec1.bookmarks[0].id;
      const rec2 = await PlaybackResumeStore.removeBookmark('bmVid', bmId);
      expect(rec2.bookmarks).toHaveLength(0);

      for (let i = 0; i < MAX_BOOKMARKS_PER_VIDEO + 3; i++) {
        await PlaybackResumeStore.addBookmark('bmCap', { timeSec: 100 + i * 10 });
      }
      const { mergedRecord } = await PlaybackResumeStore.getVideoRecord('bmCap');
      expect(mergedRecord.bookmarks).toHaveLength(MAX_BOOKMARKS_PER_VIDEO);

      const recent = await PlaybackResumeStore.listRecentVideos(10);
      expect(recent.length).toBeGreaterThanOrEqual(2);

      await PlaybackResumeStore.clearVideoRecord('bmVid');
      const cleared = await PlaybackResumeStore.getVideoRecord('bmVid');
      expect(cleared.mergedRecord).toBeNull();

      await PlaybackResumeStore.clearAllRecords();
      expect(await PlaybackResumeStore.listRecentVideos()).toEqual([]);
    });

    test('clearHistoryRecords keeps bookmarked videos and clearAllBookmarks preserves watch positions', async () => {
      await PlaybackResumeStore.updateProgress('v_plain', {
        title: 'Plain video',
        currentTimeSec: 240,
        durationSec: 1200,
        forceSyncFlush: true,
      });
      await PlaybackResumeStore.updateProgress('v_bm', {
        title: 'Bookmarked video',
        currentTimeSec: 600,
        durationSec: 3600,
        forceSyncFlush: true,
      });
      await PlaybackResumeStore.addBookmark('v_bm', { timeSec: 600, label: 'Keep me' });

      // Clear plain watch history only -> bookmarked video remains in local & sync
      const removedHist = await PlaybackResumeStore.clearHistoryRecords();
      expect(removedHist).toBe(1);
      expect((await PlaybackResumeStore.getVideoRecord('v_plain')).mergedRecord).toBeNull();
      const bmStill = (await PlaybackResumeStore.getVideoRecord('v_bm')).mergedRecord;
      expect(bmStill).not.toBeNull();
      expect(bmStill.bookmarks).toHaveLength(1);
      expect(chrome.storage.sync.store[RESUME_SYNC_KEY].v_plain).toBeUndefined();
      expect(chrome.storage.sync.store[RESUME_SYNC_KEY].v_bm).toBeDefined();

      // Re-add plain video, then clearAllBookmarks -> keeps playback positions, removes bookmarks
      await PlaybackResumeStore.updateProgress('v_plain2', {
        title: 'Plain 2',
        currentTimeSec: 180,
        durationSec: 900,
      });
      const removedBm = await PlaybackResumeStore.clearAllBookmarks();
      expect(removedBm).toBe(1);
      expect(await PlaybackResumeStore.listBookmarkedVideos()).toEqual([]);
      const vBmAfter = (await PlaybackResumeStore.getVideoRecord('v_bm')).mergedRecord;
      expect(vBmAfter.lastTimeSec).toBe(600);
      expect(vBmAfter.bookmarks).toEqual([]);

      // Clear history when only plain records exist -> wipes local index, per-video keys & sync maps completely
      await PlaybackResumeStore.saveSettings({ syncEnabled: false });
      const removedFinal = await PlaybackResumeStore.clearHistoryRecords();
      expect(removedFinal).toBe(2);
      expect(chrome.storage.local.store[RESUME_STORAGE_KEY]).toBeUndefined();
      expect(chrome.storage.local.store[RESUME_INDEX_KEY]).toBeUndefined();
      expect(chrome.storage.local.store[resumeVideoKey('v_bm')]).toBeUndefined();
      expect(chrome.storage.local.store[resumeVideoKey('v_plain2')]).toBeUndefined();
      expect(chrome.storage.sync.store[RESUME_SYNC_KEY]).toBeUndefined();
    });

    test('getSettings and saveSettings merge defaults safely and handle storage failures gracefully', async () => {
      expect(await PlaybackResumeStore.getSettings()).toEqual(DEFAULT_RESUME_SETTINGS);

      const saved = await PlaybackResumeStore.saveSettings({
        enabled: false,
        rewindSec: 5,
        minDurationSec: 180,
      });
      expect(saved).toEqual({
        ...DEFAULT_RESUME_SETTINGS,
        enabled: false,
        rewindSec: 5,
        minDurationSec: 180,
      });
      expect(chrome.storage.local.store[RESUME_SETTINGS_KEY]).toEqual(saved);

      // Graceful degradation when storage.sync throws
      chrome.storage.sync.set.mockRejectedValueOnce(new Error('QUOTA_BYTES'));
      await expect(
        PlaybackResumeStore.updateProgress('vSafe', {
          currentTimeSec: 200,
          durationSec: 3600,
          forceSyncFlush: true,
        })
      ).resolves.toMatchObject({ videoId: 'vSafe', lastTimeSec: 200 });
      expect(mockLogger.warn).toHaveBeenCalled();
    });

    test('handles empty IDs, read failures, sync-only record clearing, and tight byte limits gracefully', async () => {
      expect(await PlaybackResumeStore.getVideoRecord('')).toEqual({
        localRecord: null,
        syncRecord: null,
        mergedRecord: null,
      });
      expect(await PlaybackResumeStore.updateProgress('', { currentTimeSec: 100 })).toBeNull();
      expect(await PlaybackResumeStore.addBookmark('', { timeSec: 50 })).toBeNull();
      expect(await PlaybackResumeStore.removeBookmark('', 'b1')).toBeNull();

      // Sync-only deletion removes videoId cleanly without throwing
      chrome.storage.sync.store[RESUME_SYNC_KEY] = {
        syncOnly1: { t: 400, f: 400, i: 400, ia: 10, d: 1000, u: 100, n: 'Sync Only' },
      };
      await PlaybackResumeStore.clearVideoRecord('syncOnly1');
      expect(chrome.storage.sync.store[RESUME_SYNC_KEY].syncOnly1).toBeUndefined();

      // Storage read errors degrade safely
      chrome.storage.local.get.mockRejectedValueOnce(new Error('local read err'));
      chrome.storage.sync.get.mockRejectedValueOnce(new Error('sync read err'));
      const fallbackRec = await PlaybackResumeStore.getVideoRecord('anyVid');
      expect(fallbackRec.mergedRecord).toBeNull();
      expect(mockLogger.warn).toHaveBeenCalled();

      chrome.storage.local.get.mockRejectedValueOnce(new Error('settings err'));
      expect(await PlaybackResumeStore.getSettings()).toEqual(DEFAULT_RESUME_SETTINGS);

      // UTF-8 heavy titles trigger byte-budget eviction cleanly
      const bigMap = {};
      for (let i = 0; i < 40; i++) {
        bigMap[`utf8_${i}`] = {
          videoId: `utf8_${i}`,
          title: '日本語タイトル'.repeat(12),
          lastTimeSec: 100 + i,
          furthestTimeSec: 100 + i,
          lastInteractionTimeSec: 100,
          lastInteractionAt: 10,
          durationSec: 5000,
          updatedAt: 1000 + i,
        };
      }
      const compactUtf8 = buildCompactSyncMap(bigMap, 40);
      expect(new TextEncoder().encode(JSON.stringify(compactUtf8)).length).toBeLessThanOrEqual(
        7500
      );
    });

    test('supports updateBookmarkLabel, legacy numeric bookmark normalization, and per-video/channel playback speed memory (Phase 88)', async () => {
      const legacyRec = await PlaybackResumeStore.updateProgress('legacyNumBm', {
        currentTimeSec: 200,
        durationSec: 3600,
      });
      expect(legacyRec.videoId).toBe('legacyNumBm');

      // Update bookmark label inline
      const withBm = await PlaybackResumeStore.addBookmark('bmRename1', {
        timeSec: 500,
        label: '',
        channelName: 'Deep Audio',
        durationSec: 3600,
      });
      const bmId = withBm.bookmarks[0].id;
      const renamed = await PlaybackResumeStore.updateBookmarkLabel('bmRename1', bmId, 'Chapter 5');
      expect(renamed.bookmarks[0].label).toBe('Chapter 5');

      // Save playback speed per video + channel, then resolve for same video and new video on same channel
      await PlaybackResumeStore.savePlaybackSpeed('bmRename1', 1.35, {
        channelName: 'Deep Audio',
        title: 'Part 1',
      });
      expect(await PlaybackResumeStore.resolvePreferredSpeed('bmRename1', 'Deep Audio')).toBe(1.35);
      expect(await PlaybackResumeStore.resolvePreferredSpeed('newPart2', 'deep audio')).toBe(1.35);
      expect(
        await PlaybackResumeStore.resolvePreferredSpeed('otherVid', 'Other Channel')
      ).toBeNull();
    });

    test('buildResumeTimelineModel orders Start, Checkpoints, Active, Last, Furthest chronologically and respects live fallback + toggles', () => {
      const model = buildResumeTimelineModel(
        {
          durationSec: 7200,
          lastTimeSec: 2700,
          lastInteractionTimeSec: 2100,
          furthestTimeSec: 5400,
          checkpoints: [{ timeSec: 1800 }, { timeSec: 3600 }],
        },
        { includeQuickJumps: true, includeCheckpoints: true }
      );

      expect(model.totalDurationSec).toBe(7200);
      expect(model.currentPct).toBe(38);
      expect(model.watchedPct).toBe(75);
      expect(model.nodes.map((n) => ({ kind: n.kind, timeSec: n.timeSec, pct: n.pct }))).toEqual([
        { kind: 'start', timeSec: 0, pct: 0 },
        { kind: 'checkpoint', timeSec: 1800, pct: 25 },
        { kind: 'active', timeSec: 2100, pct: 29 },
        { kind: 'last', timeSec: 2700, pct: 38 },
        { kind: 'checkpoint', timeSec: 3600, pct: 50 },
        { kind: 'furthest', timeSec: 5400, pct: 75 },
      ]);

      // Live currentTimeSec fallback when record hasn't flushed yet
      const liveFallback = buildResumeTimelineModel(null, {
        currentTimeSec: 95,
        durationSec: 600,
        includeQuickJumps: true,
        includeCheckpoints: false,
      });
      expect(liveFallback.nodes.map((n) => n.kind)).toEqual(['start', 'last']);
      expect(liveFallback.nodes[1].label).toBe('Current');

      // Checkpoints only (when quick-jumps disabled)
      const cpOnly = buildResumeTimelineModel(
        { durationSec: 3600, lastTimeSec: 1200, checkpoints: [{ timeSec: 1800 }] },
        { includeQuickJumps: false, includeCheckpoints: true }
      );
      expect(cpOnly.nodes.map((n) => n.kind)).toEqual(['checkpoint']);

      // Both disabled -> empty
      const none = buildResumeTimelineModel(
        { durationSec: 3600, lastTimeSec: 1200, checkpoints: [{ timeSec: 1800 }] },
        { includeQuickJumps: false, includeCheckpoints: false }
      );
      expect(none.nodes).toEqual([]);

      // Brand-new video at 0:02 (< 5s) with known duration renders Start + Current immediately
      const earlyOpen = buildResumeTimelineModel(null, {
        currentTimeSec: 2,
        durationSec: 10722,
        includeQuickJumps: true,
        includeCheckpoints: true,
      });
      expect(earlyOpen.totalDurationSec).toBe(10722);
      expect(earlyOpen.nodes.map((n) => ({ kind: n.kind, timeSec: n.timeSec }))).toEqual([
        { kind: 'start', timeSec: 0 },
        { kind: 'last', timeSec: 2 },
      ]);

      // Live playhead ahead of stale savedLastSec (e.g. while Auto: OFF) advances timeline dynamically
      const liveAhead = buildResumeTimelineModel(
        { durationSec: 10722, lastTimeSec: 3874, furthestTimeSec: 3874 },
        { currentTimeSec: 7384, durationSec: 10722, includeQuickJumps: true }
      );
      expect(liveAhead.currentPct).toBe(69);
      expect(liveAhead.watchedPct).toBe(69);
      expect(liveAhead.nodes.find((n) => n.kind === 'last').timeSec).toBe(7384);
    });
  });

  describe('Per-video storage architecture, lossless migration & context guard (Phase 92)', () => {
    test('migrates legacy yousub_playback_resume_v1 losslessly into per-video keys + index, merging overlapping v2 entries', async () => {
      chrome.storage.local.store = {
        [RESUME_STORAGE_KEY]: {
          vOld: {
            videoId: 'vOld',
            title: 'Legacy Audiobook',
            channelName: 'Storyteller',
            durationSec: 14400,
            lastTimeSec: 3600,
            furthestTimeSec: 7200,
            updatedAt: 5000,
            bookmarks: [{ id: 'bm_legacy', timeSec: 1800, label: 'Ch3', createdAt: 4000 }],
          },
          vOverlap: {
            videoId: 'vOverlap',
            title: 'Overlap Book',
            durationSec: 7200,
            lastTimeSec: 1000,
            furthestTimeSec: 4000,
            updatedAt: 2000,
            bookmarks: [{ id: 'bm_v1', timeSec: 900, label: 'From V1', createdAt: 1500 }],
          },
        },
        [RESUME_INDEX_KEY]: {
          v: 2,
          entries: {
            vOverlap: { u: 9000, d: 7200, l: 2500, f: 2500, b: 1, t: 'Overlap Book', c: '' },
          },
        },
        [`${RESUME_VIDEO_KEY_PREFIX}vOverlap`]: {
          videoId: 'vOverlap',
          title: 'Overlap Book',
          durationSec: 7200,
          lastTimeSec: 2500,
          furthestTimeSec: 2500,
          updatedAt: 9000,
          bookmarks: [{ id: 'bm_v2', timeSec: 2100, label: 'From V2', createdAt: 8500 }],
        },
      };

      const migrated = await PlaybackResumeStore.ensureMigrated();
      expect(migrated).toBe(true);
      expect(chrome.storage.local.store[RESUME_STORAGE_KEY]).toBeUndefined();
      expect(chrome.storage.local.store[RESUME_INDEX_KEY].v).toBe(2);
      expect(chrome.storage.local.store[RESUME_INDEX_KEY].entries.vOld.b).toBe(1);
      expect(chrome.storage.local.store[RESUME_INDEX_KEY].entries.vOverlap.b).toBe(2);

      const { mergedRecord: recOld } = await PlaybackResumeStore.getVideoRecord('vOld');
      expect(recOld.lastTimeSec).toBe(3600);
      expect(recOld.furthestTimeSec).toBe(7200);
      expect(recOld.bookmarks[0].label).toBe('Ch3');

      const { mergedRecord: recOverlap } = await PlaybackResumeStore.getVideoRecord('vOverlap');
      expect(recOverlap.lastTimeSec).toBe(2500); // newer v2 preserved
      expect(recOverlap.furthestTimeSec).toBe(4000); // higher v1 furthest preserved
      expect(recOverlap.bookmarks.map((b) => b.id).sort()).toEqual(['bm_v1', 'bm_v2']);

      // Idempotent second call returns false
      expect(await PlaybackResumeStore.ensureMigrated()).toBe(false);
    });

    test('routine 3s updateProgress writes ONLY yousub_resume_v_<id> without rewriting yousub_resume_index', async () => {
      // Initial entry registers the video in RESUME_INDEX_KEY
      await PlaybackResumeStore.updateProgress('vTick', {
        currentTimeSec: 120,
        durationSec: 3600,
        title: 'Podcast Ep 1',
        channelName: 'Tech Cast',
        forceSyncFlush: false,
      });
      expect(chrome.storage.local.store[RESUME_INDEX_KEY].entries.vTick).toBeDefined();

      chrome.storage.local.set.mockClear();

      // Routine 3s tick with unchanged title/channel/duration/bookmarks & forceSyncFlush=false
      await PlaybackResumeStore.updateProgress('vTick', {
        currentTimeSec: 123,
        durationSec: 3600,
        title: 'Podcast Ep 1',
        channelName: 'Tech Cast',
        forceSyncFlush: false,
      });

      expect(chrome.storage.local.set).toHaveBeenCalledTimes(1);
      const writtenPayload = chrome.storage.local.set.mock.calls[0][0];
      expect(Object.keys(writtenPayload)).toEqual([`${RESUME_VIDEO_KEY_PREFIX}vTick`]);
      expect(writtenPayload[`${RESUME_VIDEO_KEY_PREFIX}vTick`].lastTimeSec).toBe(123);

      // Explicit pause/pagehide flush (forceSyncFlush=true) updates both per-video key and index
      chrome.storage.local.set.mockClear();
      await PlaybackResumeStore.updateProgress('vTick', {
        currentTimeSec: 130,
        durationSec: 3600,
        title: 'Podcast Ep 1',
        channelName: 'Tech Cast',
        forceSyncFlush: true,
      });
      const flushPayload = chrome.storage.local.set.mock.calls[0][0];
      expect(Object.keys(flushPayload).sort()).toEqual(
        [RESUME_INDEX_KEY, `${RESUME_VIDEO_KEY_PREFIX}vTick`].sort()
      );
      expect(flushPayload[RESUME_INDEX_KEY].entries.vTick.l).toBe(130);
    });

    test('concurrent updateProgress calls on two distinct videoIds write disjoint keys without overwriting each other', async () => {
      await PlaybackResumeStore.updateProgress('tabA', {
        currentTimeSec: 100,
        durationSec: 3600,
        title: 'Video A',
      });
      await PlaybackResumeStore.updateProgress('tabB', {
        currentTimeSec: 200,
        durationSec: 3600,
        title: 'Video B',
      });

      await Promise.all([
        PlaybackResumeStore.updateProgress('tabA', {
          currentTimeSec: 115,
          durationSec: 3600,
          title: 'Video A',
        }),
        PlaybackResumeStore.updateProgress('tabB', {
          currentTimeSec: 245,
          durationSec: 3600,
          title: 'Video B',
        }),
      ]);

      expect(chrome.storage.local.store[`${RESUME_VIDEO_KEY_PREFIX}tabA`].lastTimeSec).toBe(115);
      expect(chrome.storage.local.store[`${RESUME_VIDEO_KEY_PREFIX}tabB`].lastTimeSec).toBe(245);
    });

    test('suppresses WARN logging and signals invalidation when extension context is invalidated', async () => {
      const origId = chrome.runtime.id;
      chrome.runtime.id = undefined;
      try {
        await expect(
          PlaybackResumeStore.updateProgress('vDead', { currentTimeSec: 50, durationSec: 600 })
        ).rejects.toThrow(/Extension context invalidated/i);
        expect(await PlaybackResumeStore.getSettings()).toEqual(DEFAULT_RESUME_SETTINGS);
        expect(mockLogger.warn).not.toHaveBeenCalled();
      } finally {
        chrome.runtime.id = origId;
      }
    });

    test('never deadlocks writeQueue when storage.sync hangs indefinitely on Firefox Android (Bugzilla 1625257)', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date(500000));

      const origSyncSet = chrome.storage.sync.set;
      const origSyncGet = chrome.storage.sync.get;
      // Simulate GeckoView Android hung storage.sync promises that never settle
      chrome.storage.sync.set = jest.fn(() => new Promise(() => {}));
      chrome.storage.sync.get = jest.fn(() => new Promise(() => {}));

      try {
        const firstWritePromise = PlaybackResumeStore.updateProgress('vAndroidHang', {
          currentTimeSec: 3874,
          durationSec: 10722,
          title: 'Audiobook Ep 1',
          forceSyncFlush: true,
        });

        // Advance past readSyncMap 2500ms timeout (flushSyncFromIndex is then skipped via backoff)
        await jest.advanceTimersByTimeAsync(2600);
        const firstRec = await firstWritePromise;
        expect(firstRec.lastTimeSec).toBe(3874);
        expect(firstRec.furthestTimeSec).toBe(3874);
        expect(chrome.storage.local.store[resumeVideoKey('vAndroidHang')].lastTimeSec).toBe(3874);

        // Subsequent progress writes and reads complete immediately during sync backoff without hanging!
        const secondRec = await PlaybackResumeStore.updateProgress('vAndroidHang', {
          currentTimeSec: 7384,
          durationSec: 10722,
          title: 'Audiobook Ep 1',
          forceSyncFlush: true,
        });
        expect(secondRec.lastTimeSec).toBe(7384);
        expect(secondRec.furthestTimeSec).toBe(7384);

        const { mergedRecord } = await PlaybackResumeStore.getVideoRecord('vAndroidHang');
        expect(mergedRecord.lastTimeSec).toBe(7384);
        expect(mergedRecord.furthestTimeSec).toBe(7384);
      } finally {
        chrome.storage.sync.set = origSyncSet;
        chrome.storage.sync.get = origSyncGet;
        jest.useRealTimers();
      }
    });
  });
});
