// E2E scenarios for hotfix v0.3.2 (H1-H4). Each scenario starts from a reloaded add-on
// (fresh event page, empty session log) and a freshly loaded watch page, so it can run
// alone. Order still matters for one thing: autostart-from-cache reuses the cached
// translation that translate-and-render produces.
import { sleep, WaitTimeoutError } from './lib/wait.js';
import {
  PIPELINE_ERROR_TOASTS,
  autoStartTrail,
  isFollowEntry,
  lastPageLoad,
  pipelineEndedOnPage,
} from './lib/yousub.js';

const isExtractorMiss = (e) => e.tag === 'Extractor' && (e.level === 'WARN' || e.level === 'ERROR');
const syncedCues = (state) => {
  const match = ((state.pill && state.pill.text) || '').match(/Synced (\d+) cues/);
  return match ? Number(match[1]) : 0;
};
/** How the end was seen: the pill (or an error toast), or the telemetry snapshot (D19). */
const endedVia = (end) => (pipelineEndedOnPage(end) ? 'pill' : 'telemetry');
/** Cues of a COMPLETE run, from the pill or, when the pill had hidden, from the snapshot. */
const endCues = (end) =>
  endedVia(end) === 'pill'
    ? syncedCues(end)
    : end.pipeline && end.pipeline.stage === 'COMPLETE'
      ? end.pipeline.cues
      : 0;

/**
 * The video's snapshot time before a run, so only that run's terminal snapshot ends the
 * wait. Unreadable: Infinity, which leaves the pill as the only signal.
 */
async function snapshotTime({ driver, report }, videoId) {
  try {
    const snapshot = await driver.pipelineSnapshot(videoId);
    return snapshot ? snapshot.updatedAt : 0;
  } catch (e) {
    report.log(
      'WARN',
      'D19',
      `Telemetry snapshot not read; the pill is the only end signal: ${e.message}`
    );
    return Number.POSITIVE_INFINITY;
  }
}

const toastById = (state, id) => state.toasts.find((t) => t.id === id) || null;

/** A toast with this id that was not on screen before the last markToasts(). */
const freshToast = (state, id) => state.toasts.find((t) => t.id === id && !t.seen);

async function prepare({ driver }, { enabled, keys = 'valid', clearCacheFor = [] }) {
  await driver.reloadAddon();
  await driver.storageSet({
    yousub_api_keys: driver.keys[keys],
    yousub_translation_enabled: enabled,
    targetLang: 'ja',
    yousub_onboarding_dismissed: true,
  });
  await driver.storageRemove(['yousub_source_mode', 'yousub_autostart_video']);
  for (const videoId of clearCacheFor) await driver.clearVideoCache(videoId);
}

/** H1: the transcript request uses the WEB client and succeeds. */
async function checkExtractorDiagnostics({ driver, report, platform }) {
  const entries = await driver.waitForLog(
    (e) => e.tag === 'Extractor' && e.msg === 'Transcript extracted',
    { description: 'the Extractor "Transcript extracted" log entry' }
  );
  const ex = entries[entries.length - 1].extractor || {};
  const call = (ex.calls || [])[0] || {};
  const pageClient = platform === 'android' ? 'MWEB' : 'WEB';
  report.check('page InnerTube client matches the host', ex.pageClient === pageClient, {
    expected: pageClient,
    actual: ex.pageClient,
  });
  report.check('transcript requested with the WEB client (H1)', ex.transcriptClient === 'WEB', {
    expected: 'WEB',
    actual: ex.transcriptClient,
  });
  report.check('extraction strategy is innertube', ex.strategy === 'innertube', {
    expected: 'innertube',
    actual: ex.strategy,
  });
  report.check(
    'get_panel answered HTTP 200',
    call.endpoint === 'get_panel' && call.status === 200,
    {
      expected: 'get_panel 200',
      actual: `${call.endpoint} ${call.status}`,
    }
  );
  report.check('extracted entries > 0', entries[entries.length - 1].entries > 0, {
    expected: '> 0',
    actual: entries[entries.length - 1].entries,
  });
}

/** H4: subtitles follow a replaced <video>; nothing is adopted when nothing was replaced. */
async function checkVideoFollow({ driver, report, platform }, state) {
  const replaced = Boolean(state.video) && state.video.tag !== 'bound';
  report.log('INFO', 'H4', replaced ? 'The player replaced its <video>' : 'Same <video> element', {
    videos: state.videos,
  });
  if (replaced) {
    const follows = await driver.waitForLog(isFollowEntry, {
      description: 'the SyncEngine follow entry',
    });
    report.check('SyncEngine followed the replaced <video> (H4)', follows.length >= 1, {
      expected: '>= 1 follow entry',
      actual: follows.length,
    });
    return;
  }
  if (platform === 'android') {
    report.log('WARN', 'H4', 'No placeholder swap happened on this load: H4 path not exercised');
  }
  await sleep(16000); // let the content-script logger flush (10-15 s cadence)
  const follows = (await driver.readSessionLogs()).filter(isFollowEntry);
  report.check('no SyncEngine follow while the element was not replaced', follows.length === 0, {
    expected: 0,
    actual: follows.length,
  });
}

// A pre-roll ad can play first. No line may be drawn over it (D10, Decision 41), and only a
// line seen on the main video proves that the translation renders.
const AD_ALLOWANCE_MS = 120000;

async function playAndExpectSubtitles(ctx, name) {
  const { driver, report } = ctx;
  const started = await driver.ensurePlaying();
  if (started.ad) await driver.screenshot(`${name}-ad`);
  // YouSub reacts to an ad with the next timeupdate (up to 250 ms), so the first probe of an
  // ad may still see the old line; `settled` counts the probes after it.
  const ad = { probes: 0, settled: 0, firstTime: null, maxTranslatedChars: 0 };
  let adBefore = false;
  let lastMainTime = null; // video time at the previous probe that showed the main video playing
  const state = await driver.waitForState(
    (s) => {
      const playing = Boolean(s.video) && !s.video.paused;
      if (s.ad) {
        ad.probes += 1;
        if (ad.firstTime === null) ad.firstTime = s.video ? s.video.time : null;
        if (adBefore) {
          ad.settled += 1;
          ad.maxTranslatedChars = Math.max(ad.maxTranslatedChars, s.translatedChars);
        }
        adBefore = true;
        lastMainTime = null;
        return false;
      }
      adBefore = false;
      if (!playing) {
        lastMainTime = null;
        return false;
      }
      // Two probes in a row without the ad flag and with the time moving on: the main video
      // really plays (the ad-showing class can flicker while the player switches).
      const confirmed = lastMainTime !== null && s.video.time > lastMainTime;
      lastMainTime = s.video.time;
      return confirmed && s.translatedChars > 0;
    },
    {
      timeoutMs: 40000 + AD_ALLOWANCE_MS,
      description: 'a translated subtitle line while the main video (not an ad) plays',
    }
  );
  if (ad.settled > 0) {
    report.check('no subtitle line is drawn over an ad (D10)', ad.maxTranslatedChars === 0, {
      expected: '0 characters while the player shows an ad',
      actual: { chars: ad.maxTranslatedChars, adProbes: ad.probes, adFirstTime: ad.firstTime },
    });
  } else {
    report.log('INFO', 'D10', 'No ad seen long enough to check on this load', {
      adProbes: ad.probes,
    });
  }
  report.check(
    'translated subtitle renders while the main video plays (no ad)',
    state.translatedChars > 0 && !state.ad,
    {
      expected: '> 0 characters, ad: false',
      actual: { chars: state.translatedChars, ad: state.ad },
    }
  );
  report.log('INFO', 'Playback', 'Playback state', {
    time: state.video.time,
    ad: state.ad,
    adProbesBefore: ad.probes,
    videos: state.videos,
  });
  await driver.screenshot(`${name}-playing`);
  await checkVideoFollow(ctx, state);
}

export const SCENARIOS = [
  {
    id: 'translate-and-render',
    title: 'Translate a captioned video before the first play, then play (H1, H4)',
    async run(ctx) {
      const { driver, report, videos } = ctx;
      await prepare(ctx, { enabled: false, clearCacheFor: [videos.captioned] });
      await driver.navigate(videos.captioned);
      await driver.screenshot('translate-and-render-loaded');
      const after = await snapshotTime(ctx, videos.captioned);
      await driver.startTranslation(videos.captioned);
      const end = await driver.waitForPipelineEnd({ videoId: videos.captioned, after });
      // SyncEngine is bound by now: only a <video> replaced after this point must be followed.
      await driver.tagVideos('bound');
      report.check('pipeline reached COMPLETE', endCues(end) > 0, {
        expected: 'Synced N cues (N > 0)',
        actual: { via: endedVia(end), pill: end.pill && end.pill.text, pipeline: end.pipeline },
      });
      report.check(
        'no pipeline error toast',
        !end.toasts.some((t) => PIPELINE_ERROR_TOASTS.includes(t.id)),
        {
          expected: [],
          actual: end.toasts.map((t) => t.id || t.type),
        }
      );
      await checkExtractorDiagnostics(ctx);
      await playAndExpectSubtitles(ctx, 'translate-and-render');
    },
  },
  {
    id: 'autostart-from-cache',
    title: 'Translation already on: the pipeline auto-starts from cache, then play (H4)',
    async run(ctx) {
      const { driver, report, videos, platform } = ctx;
      await prepare(ctx, { enabled: true });
      if (!(await driver.videoCacheKeys(videos.captioned)).length) {
        report.skip(
          'no cached translation for the captioned video (run translate-and-render first)'
        );
        return;
      }
      // D19: the auto-start steps of this page load, read from the session log. On a
      // failure they must be read early: the idle event page stops about 30 s after the
      // last message, and the harness can only read the log through it.
      const logOffset = (await driver.readSessionLogs()).length;
      const after = await snapshotTime(ctx, videos.captioned);
      const readRunLogs = async () =>
        (await driver.readSessionLogs({ wakeTimeoutMs: 8000 })).slice(logOffset);
      const readTrail = async () => {
        try {
          return autoStartTrail(await readRunLogs());
        } catch (e) {
          return { unreadable: e.message };
        }
      };
      await driver.navigate(videos.captioned);
      let end;
      try {
        end = await driver.waitForPipelineEnd({
          timeoutMs: 25000,
          videoId: videos.captioned,
          after,
        });
      } catch (e) {
        if (!(e instanceof WaitTimeoutError)) throw e;
        report.log('WARN', 'D19', 'Auto-start has not finished 25 s after the page loaded', {
          trail: await readTrail(),
        });
        end = await driver.waitForPipelineEnd({
          timeoutMs: 35000,
          videoId: videos.captioned,
          after,
        });
      }
      await driver.tagVideos('bound');
      report.log('INFO', 'D19', 'Pipeline end seen', {
        via: endedVia(end),
        pipeline: end.pipeline || null,
      });
      const fromCache =
        endedVia(end) === 'pill'
          ? /Cache ✓/.test((end.pill && end.pill.text) || '')
          : Boolean(end.pipeline && end.pipeline.mode === 'cache');
      report.check('auto-start loaded the cached translation', fromCache && endCues(end) > 0, {
        expected: 'Cache ✓ ... Synced N cues (the pill, or a new COMPLETE cache snapshot)',
        actual: { via: endedVia(end), pill: end.pill && end.pill.text, pipeline: end.pipeline },
      });
      if (platform === 'android') {
        report.log('INFO', 'H4', 'Pipeline finished before the first play', {
          pausedAtCompletion: end.video ? end.video.paused : null,
        });
      }
      await playAndExpectSubtitles(ctx, ctx.label || 'autostart-from-cache');
      // The content script relays its log every 5 s: by now this load's steps are in.
      const runLogs = await readRunLogs();
      const load = lastPageLoad(runLogs, videos.captioned);
      report.check(
        'auto-start found the cache and started the pipeline on this page load (D19)',
        Boolean(load && load.cacheHit && load.pipelineStarted),
        {
          expected: 'Watch page entered -> Cached translation found -> Subtitle pipeline started',
          actual: load,
        }
      );
      if (endedVia(end) === 'telemetry') {
        // Only this load may end the wait, not a page that was there before it.
        report.check(
          'the telemetry end was written by this page load (D19)',
          Boolean(load && end.pipeline.updatedAt >= load.enteredAt),
          {
            expected: `updatedAt >= ${load ? load.enteredAt : 'page entry'}`,
            actual: end.pipeline.updatedAt,
          }
        );
      }
      report.log('INFO', 'D19', 'Auto-start steps', { trail: autoStartTrail(runLogs) });
    },
  },
  {
    id: 'no-subtitles-retry-dismiss',
    title: 'Video without subtitles: toast Retry re-runs, close removes toast and pill (H1-H3)',
    async run(ctx) {
      const { driver, report, videos } = ctx;
      await prepare(ctx, { enabled: false });
      await driver.navigate(videos.captionless);
      await driver.startTranslation(videos.captionless);
      let state = await driver.waitForState((s) => Boolean(toastById(s, 'no-subtitles')), {
        timeoutMs: 60000,
        description: 'the no-subtitles toast',
      });
      const toast = toastById(state, 'no-subtitles');
      report.check('no-subtitles toast offers Retry', toast.buttons.includes('Retry'), {
        expected: 'Retry',
        actual: toast.buttons,
      });
      report.check('no-subtitles toast offers close (✕)', toast.buttons.includes('✕'), {
        expected: '✕',
        actual: toast.buttons,
      });
      // The pill learns about the ERROR stage through storage.onChanged, a moment after the
      // toast (which is shown synchronously), so wait for it instead of reading it now.
      const pillState = await driver
        .waitForState((s) => /Extract ✗/.test((s.pill && s.pill.text) || ''), {
          timeoutMs: 8000,
          intervalMs: 400,
          description: 'the stage pill to mark the failed extraction',
        })
        .catch((error) => error.lastValue || null);
      report.check(
        'stage pill marks the failed extraction',
        /Extract ✗/.test((pillState && pillState.pill && pillState.pill.text) || ''),
        { expected: 'Extract ✗', actual: pillState && pillState.pill && pillState.pill.text }
      );
      await driver.screenshot('no-subtitles-toast');
      state = await driver.waitForState((s) => s.pill && s.pill.hidden, {
        timeoutMs: 15000,
        description: 'the ERROR stage pill to auto-hide',
      });
      report.check(
        'ERROR pill auto-hides while the toast stays',
        Boolean(toastById(state, 'no-subtitles')),
        {
          expected: 'pill hidden, toast present',
          actual: {
            pillHidden: Boolean(state.pill && state.pill.hidden),
            toasts: state.toasts.map((t) => t.id || t.type),
          },
        }
      );
      const before = (
        await driver.waitForLog(isExtractorMiss, { description: 'an Extractor miss entry' })
      ).length;
      await driver.markToasts();
      await driver.tap(
        '[data-status-id="no-subtitles"] .yousub-status-btn',
        'Retry',
        'toast Retry'
      );
      const after = await driver.waitForLog(isExtractorMiss, {
        minCount: before + 1,
        timeoutMs: 45000,
        description: 'a new Extractor entry after Retry',
      });
      report.check('Retry re-ran the extraction', after.length > before, {
        expected: `> ${before}`,
        actual: after.length,
      });
      state = await driver.waitForState((s) => Boolean(freshToast(s, 'no-subtitles')), {
        timeoutMs: 30000,
        description: 'a new no-subtitles toast after Retry',
      });
      const pausedBefore = state.video ? state.video.paused : null;
      await driver.tap(
        '[data-status-id="no-subtitles"]:not([data-e2e-seen]) .yousub-status-close',
        undefined,
        'toast close (✕)'
      );
      state = await driver.waitForState((s) => !toastById(s, 'no-subtitles'), {
        timeoutMs: 5000,
        intervalMs: 500,
        description: 'the toast to close',
      });
      report.check('close removes the toast', !toastById(state, 'no-subtitles'), {
        expected: 'no no-subtitles toast',
        actual: state.toasts.map((t) => t.id || t.type),
      });
      report.check('close also hides the stage pill', !state.pill || state.pill.hidden, {
        expected: 'hidden',
        actual: state.pill,
      });
      report.check(
        'close leaves playback alone',
        (state.video ? state.video.paused : null) === pausedBefore,
        {
          expected: pausedBefore,
          actual: state.video ? state.video.paused : null,
        }
      );
      const stored = await driver.storageGet(['yousub_source_mode']);
      report.check(
        'source mode stays Auto (YouSub never clicks its own chips)',
        stored.yousub_source_mode === undefined || stored.yousub_source_mode === 'auto',
        {
          expected: 'unset or auto',
          actual: stored.yousub_source_mode,
        }
      );
    },
  },
  {
    id: 'invalid-key-retry-dismiss',
    title: 'Invalid API key: sticky failure toast, Retry after fixing the key, close (H2, H3)',
    async run(ctx) {
      const { driver, report, videos } = ctx;
      await prepare(ctx, { enabled: false, keys: 'invalid', clearCacheFor: [videos.captioned] });
      await driver.navigate(videos.captioned);
      // The session log keeps the whole browser session; count only this run's entries.
      const logOffset = (await driver.readSessionLogs()).length;
      await driver.startTranslation(videos.captioned);
      let state = await driver.waitForState((s) => Boolean(toastById(s, 'translation-failed')), {
        timeoutMs: 120000,
        description: 'the translation-failed toast',
      });
      const shownAt = Date.now();
      const toast = toastById(state, 'translation-failed');
      report.check('failure toast offers Retry', toast.buttons.includes('Retry'), {
        expected: 'Retry',
        actual: toast.buttons,
      });
      report.check('failure toast offers close (✕)', toast.buttons.includes('✕'), {
        expected: '✕',
        actual: toast.buttons,
      });
      await driver.screenshot('invalid-key-toast');
      // D18: the provider's 401 rejects the key for the rest of the run. Before the fix
      // one invalid Groq key was sent 27 requests (3 models x summary, batches, sweep).
      await sleep(6000); // the background flushes its log every 5 s
      const runLogs = (await driver.readSessionLogs()).slice(logOffset);
      const count = (re) => runLogs.filter((e) => e.tag === 'Translator' && re.test(e.msg)).length;
      const keyRun = {
        rejections: count(/for the rest of this run/),
        providerErrors: count(/ returned error: /),
        sweepRounds: count(/^\[SWEEP\] Round/),
      };
      report.log('INFO', 'D18', 'Requests for the invalid key in this run', keyRun);
      report.check(
        'the invalid key is rejected once and not retried (D18)',
        keyRun.rejections === 1 && keyRun.providerErrors <= 1 && keyRun.sweepRounds === 0,
        { expected: { rejections: 1, providerErrors: '<= 1', sweepRounds: 0 }, actual: keyRun }
      );
      // The user fixes the key in Settings while the toast is still up.
      await driver.storageSet({ yousub_api_keys: driver.keys.valid });
      await sleep(Math.max(0, 25000 - (Date.now() - shownAt)));
      state = await driver.probe();
      report.check(
        'failure toast is sticky (still shown after 25 s)',
        Boolean(toastById(state, 'translation-failed')),
        {
          expected: 'translation-failed toast present',
          actual: state.toasts.map((t) => t.id || t.type),
        }
      );
      report.check('ERROR pill auto-hid meanwhile', Boolean(state.pill && state.pill.hidden), {
        expected: 'hidden',
        actual: state.pill,
      });
      await driver.markToasts();
      const retryAfter = await snapshotTime(ctx, videos.captioned);
      await driver.tap(
        '[data-status-id="translation-failed"] .yousub-status-btn',
        'Retry',
        'toast Retry'
      );
      // The new run removes the old toast when it starts; only then can the end be judged.
      await driver.waitForState((s) => !s.toasts.some((t) => t.seen), {
        timeoutMs: 10000,
        intervalMs: 250,
        description: 'Retry to replace the failure toast',
      });
      const end = await driver.waitForPipelineEnd({ videoId: videos.captioned, after: retryAfter });
      report.check('Retry translated with the fixed key', endCues(end) > 0, {
        expected: 'Synced N cues',
        actual: {
          via: endedVia(end),
          pill: end.pill && end.pill.text,
          pipeline: end.pipeline,
          toasts: end.toasts.map((t) => t.id || t.type),
        },
      });

      // Second failure, dismissed with the close button.
      await driver.storageSet({ yousub_api_keys: driver.keys.invalid });
      await driver.clearVideoCache(videos.captioned);
      await driver.markToasts();
      await driver.startTranslationByMessage(videos.captioned, 'ja', { confirm: false });
      state = await driver.waitForState((s) => Boolean(freshToast(s, 'translation-failed')), {
        timeoutMs: 120000,
        description: 'a new translation-failed toast (second run)',
      });
      const pausedBefore = state.video ? state.video.paused : null;
      await driver.tap(
        '[data-status-id="translation-failed"]:not([data-e2e-seen]) .yousub-status-close',
        undefined,
        'toast close (✕)'
      );
      state = await driver.waitForState((s) => !toastById(s, 'translation-failed'), {
        timeoutMs: 5000,
        intervalMs: 500,
        description: 'the toast to close',
      });
      report.check('close removes the failure toast', !toastById(state, 'translation-failed'), {
        expected: 'no translation-failed toast',
        actual: state.toasts.map((t) => t.id || t.type),
      });
      report.check('close also hides the stage pill', !state.pill || state.pill.hidden, {
        expected: 'hidden',
        actual: state.pill,
      });
      report.check(
        'close leaves playback alone',
        (state.video ? state.video.paused : null) === pausedBefore,
        {
          expected: pausedBefore,
          actual: state.video ? state.video.paused : null,
        }
      );
    },
  },
];
