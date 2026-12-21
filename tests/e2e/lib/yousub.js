// High-level driver for YouSub inside one Firefox (desktop or Android) over RDP.
// Every RDP operation opens a short-lived connection: page navigations replace targets
// and the MV3 event page stops when idle, so fresh lookups are the reliable choice.
import { withRdp } from './rdp-client.js';
import { sleep, waitFor } from './wait.js';
import { cssRectToScreen, findUiNode } from './ui-geometry.js';
import {
  pageLocate,
  pagePlay,
  pageReadyProbe,
  pageStateProbe,
  pageTagVideos,
  pageMarkToasts,
} from './page-scripts.js';

export const ADDON_ID = 'yousub@xinh.tools';
export const PIPELINE_ERROR_TOASTS = ['no-subtitles', 'translation-failed', 'pipeline-error'];
const PIPELINE_TERMINAL_STAGES = ['COMPLETE', 'ERROR'];

/** The page shows that the pipeline ended: a "Synced N cues" pill or a new error toast. */
export function pipelineEndedOnPage(state) {
  if (!state) return false;
  return (
    /Synced \d+ cues/.test((state.pill && state.pill.text) || '') ||
    (state.toasts || []).some((t) => PIPELINE_ERROR_TOASTS.includes(t.id) && !t.seen)
  );
}

/**
 * D19: the COMPLETE pill hides itself 2.5 s after it appears, and a translation loaded
 * from cache completes about 0.6 s after the page starts, so a poll can miss the pill.
 * The telemetry snapshot stays: a COMPLETE or ERROR snapshot written after `after` (the
 * snapshot time read before the run started; device clock) also ends the wait.
 */
export function isNewTerminalSnapshot(snapshot, after) {
  return Boolean(
    snapshot &&
    PIPELINE_TERMINAL_STAGES.includes(snapshot.stage) &&
    Number(snapshot.updatedAt) > Number(after || 0)
  );
}

/** The fields of a telemetry snapshot the harness uses, from the copy written last. */
export function summarizeSnapshot(local, session) {
  const pick = [local, session]
    .filter((s) => s && typeof s === 'object')
    .sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0))[0];
  if (!pick) return null;
  return {
    stage: pick.stage || null,
    mode: pick.mode || null,
    updatedAt: Number(pick.updatedAt) || 0,
    cues:
      (pick.sink && pick.sink.syncedCues) || (pick.coalescer && pick.coalescer.coalescedCount) || 0,
    failureReason: (pick.error && pick.error.failureReason) || null,
  };
}
const BACKGROUND_PAGE = /_generated_background_page\.html/;

export const isFollowEntry = (e) =>
  e.tag === 'SyncEngine' && /Bound video element was replaced/.test(e.msg);

/**
 * Native prompts that Firefox for Android or Android can put over the page. A page-level
 * hit test cannot see them, and a tap aimed at the page lands on them, so each one is
 * declined with the answer that changes nothing.
 */
export const NATIVE_PROMPTS = [
  {
    id: 'firefox-notifications',
    title: /Notifications help you stay safer/i,
    decline: /^Not now$/i,
  },
  // Android's role dialog; "Cancel" keeps the current default browser.
  { id: 'default-browser', title: /as your default browser/i, decline: /^Cancel$/i },
  // Android's notification permission for Firefox.
  {
    id: 'android-notification-permission',
    title: /send you notifications\?/i,
    decline: /^Don.t allow$/i,
  },
  // Firefox Translations offers to translate the page (YouTube pages in another language).
  { id: 'firefox-translations', title: /^Translate this page\?$/i, decline: /^Not now$/i },
];

/**
 * Ids of the known native prompts in a uiautomator dump (nothing is tapped).
 * @param {Array<object>} nodes
 */
export function findNativePrompts(nodes) {
  return NATIVE_PROMPTS.filter((p) => findUiNode(nodes, p.title)).map((p) => p.id);
}

/**
 * Decline every known native prompt on screen. Returns the ids of the declined prompts.
 * @param {{uiNodes: () => Array<object>, tap: (x: number, y: number) => void}} adb
 * @param {{log: (level: string, tag: string, msg: string, fields?: object) => void}} report
 * @param {Array<object>} [nodes] - a uiautomator dump already taken
 */
export function declineNativePrompts(adb, report, nodes = adb.uiNodes()) {
  const declined = [];
  for (const prompt of NATIVE_PROMPTS) {
    if (!findUiNode(nodes, prompt.title)) continue;
    const button = findUiNode(nodes, prompt.decline);
    if (!button || !button.center) {
      report.log('WARN', 'Native', `Prompt "${prompt.id}" is on screen without a decline button`);
      continue;
    }
    adb.tap(button.center.x, button.center.y);
    report.log('INFO', 'Native', 'Declined a native prompt over the page', {
      prompt: prompt.id,
      button: button.text,
    });
    declined.push(prompt.id);
  }
  return declined;
}

/**
 * The extension's developer log puts the first 50 characters of a translated line in
 * `[BATCH_RESULT] ... sample=<text>`. Saved session logs keep only the length, so no
 * subtitle text reaches disk. Returns a copy; other entries come back unchanged.
 * @param {{msg?: unknown}} entry
 */
export function stripSubtitleText(entry) {
  if (!entry || typeof entry.msg !== 'string') return entry;
  const match = entry.msg.match(/\bsample=([\s\S]*)$/);
  if (!match) return entry;
  const removed = `sample=<subtitle text removed: ${match[1].length} chars>`;
  return { ...entry, msg: entry.msg.slice(0, match.index) + removed };
}

/**
 * D19: the last load of a watch page in the session log: when YouSub entered it (device
 * clock, ms) and whether its auto-start found the cache and started the pipeline.
 * @param {Array<object>} entries session-log entries
 * @param {string} videoId
 */
export function lastPageLoad(entries, videoId) {
  const list = entries || [];
  const ofVideo = (e) => e && e.videoId === videoId;
  let start = list.length - 1;
  while (start >= 0) {
    const e = list[start];
    if (ofVideo(e) && e.tag === 'AutoStart' && e.msg === 'Watch page entered') break;
    start -= 1;
  }
  if (start < 0) return null;
  const rest = list.slice(start);
  const has = (tag, msg) => rest.some((e) => ofVideo(e) && e.tag === tag && e.msg === msg);
  return {
    enteredAt: Date.parse(list[start].ts) || 0,
    cacheHit: has('AutoStart', 'Cached translation found; starting the pipeline'),
    pipelineStarted: has('Pipeline', 'Subtitle pipeline started'),
  };
}

/**
 * D19: the auto-start steps of one page load from the extension session log, in order,
 * with times relative to the first step. The steps carry flags and sizes, no text.
 * @param {Array<object>} entries session-log entries of that page load
 */
export function autoStartTrail(entries) {
  const steps = (entries || []).filter(
    (e) =>
      e &&
      (e.tag === 'AutoStart' ||
        e.tag === 'VideoBinder' ||
        (e.tag === 'Pipeline' && e.msg === 'Subtitle pipeline started'))
  );
  if (!steps.length) return [];
  const t0 = Date.parse(steps[0].ts);
  return steps.map(({ ts, level, tag, msg, videoId: _videoId, ...data }) => ({
    atMs: Number.isFinite(t0) ? Date.parse(ts) - t0 : null,
    level,
    tag,
    msg,
    ...data,
  }));
}

/**
 * A temporary add-on shares its ID, and with it the storage, with a YouSub installed from
 * addons.mozilla.org: a run would overwrite that copy's settings and remove its API keys.
 * Returns why the run must stop, or null. Unknown install state counts as installed.
 */
export function installedCopyProblem(addons) {
  const copy = (addons || []).find((a) => a && a.id === ADDON_ID);
  if (!copy || copy.temporarilyInstalled === true) return null;
  return (
    'YouSub is already installed in this Firefox (not as a temporary add-on). A temporary copy ' +
    'has the same ID and would overwrite its settings and remove its API keys. Use a Firefox ' +
    'without YouSub, for example Firefox Beta or Nightly (--package org.mozilla.firefox_beta ' +
    'or --package org.mozilla.fenix).'
  );
}

/**
 * After a run, its test keys are removed only from the copy this run installed. When the
 * install was refused (a YouSub installed for real) or never happened, the add-on storage
 * belongs to the user and is left alone.
 */
export function shouldRemoveTestKeys({ driver, addonInstalled, keepKeys }) {
  return Boolean(driver) && addonInstalled === true && !keepKeys;
}

export class YouSubDriver {
  /**
   * @param {object} options
   * @param {number} options.port - local RDP port
   * @param {'android'|'desktop'} options.platform
   * @param {import('./report.js').RunReport} options.report
   * @param {import('./adb.js').Adb|null} [options.adb]
   * @param {{valid: object[], invalid: object[]}} options.keys - storage-ready key records
   */
  constructor({ port, platform, report, adb = null, keys }) {
    this.port = port;
    this.platform = platform;
    this.report = report;
    this.adb = adb;
    this.keys = keys;
  }

  get host() {
    return this.platform === 'android' ? 'https://m.youtube.com' : 'https://www.youtube.com';
  }

  watchUrl(videoId) {
    return `${this.host}/watch?v=${encodeURIComponent(videoId)}`;
  }

  // ---------------------------------------------------------------- browser and add-on

  async browserInfo() {
    return withRdp(this.port, async (rdp) => {
      const root = await rdp.request('root', 'getRoot');
      const desc = root.deviceActor
        ? await rdp.request(root.deviceActor, 'getDescription').catch(() => null)
        : null;
      const d = desc && desc.value ? desc.value : {};
      return { name: d.name || d.brandName || null, version: d.version || null, os: d.os || null };
    });
  }

  async installAddon(addonPath) {
    const reply = await withRdp(this.port, async (rdp) => {
      const root = await rdp.request('root', 'getRoot');
      const { addons } = await rdp.request('root', 'listAddons', { iconDataURL: false });
      const problem = installedCopyProblem(addons);
      if (problem) throw new Error(problem);
      return rdp.request(root.addonsActor, 'installTemporaryAddon', { addonPath });
    });
    const id = reply.addon && reply.addon.id;
    if (id !== ADDON_ID) throw new Error(`Installed add-on id is ${id}, expected ${ADDON_ID}`);
    this.report.log('INFO', 'Setup', 'Installed YouSub as a temporary add-on', { addonPath });
    if (this.platform === 'android') await this.dismissAddonSheet();
  }

  /** Firefox for Android shows a native "added" sheet after an install; close it. */
  async dismissAddonSheet() {
    await sleep(1500);
    const nodes = this.adb.uiNodes();
    const mention = findUiNode(nodes, /YouSub/);
    const button = findUiNode(nodes, /^(OK|Okay|Got it)$/i);
    if (mention && button && button.center) {
      this.adb.tap(button.center.x, button.center.y);
      this.report.log('INFO', 'Setup', 'Closed the native add-on sheet', {
        sheetText: mention.text.slice(0, 80),
        button: button.text,
      });
      await sleep(800);
    }
  }

  /** Reload the add-on: starts its event page and clears storage.session (fresh logs). */
  async reloadAddon() {
    await withRdp(this.port, async (rdp) => {
      const addon = await this.findAddon(rdp);
      await rdp.request(addon.actor, 'reload');
    });
    await this.bgEval('"ready"', { wakeTimeoutMs: 20000 });
  }

  async findAddon(rdp) {
    await rdp.request('root', 'getRoot');
    const { addons } = await rdp.request('root', 'listAddons', { iconDataURL: false });
    const addon = addons.find((a) => a.id === ADDON_ID);
    if (!addon) throw new Error('YouSub is not installed in this Firefox');
    return addon;
  }

  /**
   * Evaluate in the add-on's background page. An idle event page is not running; the
   * content script wakes it whenever it messages the background, so this polls until the
   * page is up (it never reloads the add-on by itself: that would clear storage.session).
   */
  async bgEval(expression, { timeoutMs = 30000, wakeTimeoutMs = 25000 } = {}) {
    const deadline = Date.now() + wakeTimeoutMs;
    for (;;) {
      const outcome = await withRdp(this.port, async (rdp) => {
        const addon = await this.findAddon(rdp);
        let target = null;
        const seen = new Promise((resolve) => {
          const off = rdp.onEvent((packet) => {
            if (
              packet.type === 'target-available-form' &&
              BACKGROUND_PAGE.test((packet.target && packet.target.url) || '')
            ) {
              target = packet.target;
              off();
              resolve();
            }
          });
        });
        const watcher = await rdp.request(addon.actor, 'getWatcher', {
          isServerTargetSwitchingEnabled: true,
          isPopupDebuggingEnabled: false,
        });
        await rdp.request(watcher.actor, 'watchTargets', { targetType: 'frame' });
        const graceMs = addon.backgroundScriptStatus === 'STOPPED' ? 800 : 5000;
        await Promise.race([seen, sleep(graceMs)]);
        if (!target) return { running: false, status: addon.backgroundScriptStatus };
        return {
          running: true,
          value: await rdp.evaluate(target.consoleActor, expression, { timeoutMs }),
        };
      });
      if (outcome.running) return outcome.value;
      if (Date.now() > deadline) {
        throw new Error(
          `YouSub background page not running (status ${outcome.status}) after ${wakeTimeoutMs} ms`
        );
      }
      await sleep(1500);
    }
  }

  async bgJson(expression, options) {
    return JSON.parse(await this.bgEval(`(async () => JSON.stringify(${expression}))()`, options));
  }

  storageSet(values) {
    // The expression carries key material: it is never logged.
    return this.bgEval(
      `(async () => { await browser.storage.local.set(${JSON.stringify(values)}); return 'ok'; })()`
    );
  }

  storageRemove(keys) {
    return this.bgEval(
      `(async () => { await browser.storage.local.remove(${JSON.stringify(keys)}); return 'ok'; })()`
    );
  }

  storageGet(keys) {
    return this.bgJson(`await browser.storage.local.get(${JSON.stringify(keys)})`);
  }

  async videoCacheKeys(videoId) {
    const all = await this.bgJson('Object.keys(await browser.storage.local.get(null))');
    return all.filter((k) => k.startsWith(`yousub_vcache_${videoId}_`));
  }

  async clearVideoCache(videoId) {
    const keys = await this.videoCacheKeys(videoId);
    if (keys.length) await this.storageRemove(keys);
    return keys.length;
  }

  /** The extension's own JSONL session log (storage.session). */
  async readSessionLogs(options) {
    const raw = await this.bgEval(
      `(async () => { const s = await browser.storage.session.get('yousub_session_logs'); return JSON.stringify(s.yousub_session_logs || []); })()`,
      options
    );
    const parsed = JSON.parse(raw);
    const lines = Array.isArray(parsed) ? parsed : String(parsed).split('\n');
    return lines
      .map((line) => {
        if (line && typeof line === 'object') return line;
        try {
          return JSON.parse(line);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  }

  /** Wait until at least `minCount` session-log entries match (the logger flushes every ~10-15 s). */
  waitForLog(predicate, { minCount = 1, timeoutMs = 40000, description = 'log entry' } = {}) {
    return waitFor(
      async () => (await this.readSessionLogs()).filter(predicate),
      (entries) => entries.length >= minCount,
      { timeoutMs, intervalMs: 2500, description }
    );
  }

  // ---------------------------------------------------------------- page

  async tabEval(expression, { timeoutMs = 20000 } = {}) {
    return withRdp(this.port, async (rdp) => {
      await rdp.request('root', 'getRoot');
      const { tabs } = await rdp.request('root', 'listTabs');
      const tab = tabs.find((t) => String(t.url).includes('youtube.com')) || tabs[0];
      if (!tab) throw new Error('No browser tab is available');
      const { frame } = await rdp.request(tab.actor, 'getTarget');
      return rdp.evaluate(frame.consoleActor, expression, { timeoutMs });
    });
  }

  async pageCall(fn, arg) {
    const source = `(${fn.toString()})(${arg === undefined ? '' : JSON.stringify(arg)})`;
    return JSON.parse(await this.tabEval(source));
  }

  probe() {
    return this.pageCall(pageStateProbe);
  }

  waitForState(accept, { timeoutMs = 30000, intervalMs = 1000, description = 'page state' } = {}) {
    return waitFor(() => this.probe(), accept, { timeoutMs, intervalMs, description });
  }

  /**
   * Wait for the pipeline to end: COMPLETE ("Synced N cues") or a pipeline error toast. With
   * `videoId`, a COMPLETE or ERROR telemetry snapshot newer than `after` also counts (D19).
   */
  waitForPipelineEnd({ timeoutMs = 120000, videoId = null, after = 0 } = {}) {
    return waitFor(
      async () => {
        const state = await this.probe();
        if (!videoId || pipelineEndedOnPage(state)) return state;
        // The pill may have hidden itself already (D19): ask the telemetry snapshot too.
        // A short wake timeout: an idle event page must not stall the poll.
        const pipeline = await this.pipelineSnapshot(videoId, { wakeTimeoutMs: 3000 }).catch(
          () => null
        );
        return { ...state, pipeline };
      },
      (s) => pipelineEndedOnPage(s) || isNewTerminalSnapshot(s.pipeline, after),
      { timeoutMs, intervalMs: 1000, description: 'the subtitle pipeline to finish' }
    );
  }

  /** The video's pipeline telemetry snapshot (storage.local or .session, whichever is newer). */
  async pipelineSnapshot(videoId, options) {
    const key = JSON.stringify(`yousub_pipeline_${videoId}`);
    const [local, session] = await this.bgJson(
      `await Promise.all([browser.storage.local.get(${key}).then((r) => r[${key}] || null), ` +
        `browser.storage.session ? browser.storage.session.get(${key}).then((r) => r[${key}] || null) : null])`,
      options
    );
    return summarizeSnapshot(local, session);
  }

  async hasYouTubeTab() {
    return withRdp(this.port, async (rdp) => {
      await rdp.request('root', 'getRoot');
      const { tabs } = await rdp.request('root', 'listTabs');
      return tabs.some((t) => String(t.url).includes('youtube.com'));
    });
  }

  async navigate(videoId) {
    const url = this.watchUrl(videoId);
    // The reply can be lost when the page unloads mid-evaluation; the wait below decides.
    await this.tabEval(`location.href = ${JSON.stringify(url)}; 'navigating'`).catch(() => {});
    await sleep(1500);
    const state = await waitFor(
      () => this.pageCall(pageReadyProbe, videoId),
      (s) => s.onVideo && s.ready === 'complete' && s.yousub && s.video,
      { timeoutMs: 45000, description: `${url} to load with YouSub injected` }
    );
    if (this.platform === 'android' && !state.visible) {
      throw new Error('The YouTube tab is not the visible tab; taps would land elsewhere');
    }
    this.report.log('INFO', 'Page', 'Watch page loaded', { videoId, host: this.host });
    if (this.platform === 'android' && declineNativePrompts(this.adb, this.report).length) {
      await sleep(1000);
    }
    return state;
  }

  tagVideos(tag) {
    return this.pageCall(pageTagVideos, tag);
  }

  /** Mark the toasts on screen now as stale (see pageMarkToasts). */
  markToasts() {
    return this.pageCall(pageMarkToasts);
  }

  async screenshot(name) {
    if (!this.adb) return null;
    try {
      const file = this.adb.screenshot(this.report.artifactPath(`${name}.png`));
      this.report.log('DEBUG', 'Artifact', 'Screenshot saved', { file });
      return file;
    } catch (error) {
      this.report.log('WARN', 'Artifact', `Screenshot failed: ${error.message}`);
      return null;
    }
  }

  /**
   * Tap (Android: real touch through adb) or click (desktop: the element found by
   * elementFromPoint) the element matching selector/text. The hit test is recorded as an
   * assertion: an element that is visible but covered or not hit-testable fails here.
   */
  async tap(selector, text, label) {
    const desktop = this.platform !== 'android';
    const loc = await this.pageCall(pageLocate, { selector, text, click: desktop });
    if (!loc.found || !loc.visible) {
      throw new Error(`${label}: no visible element for ${selector}${text ? ` "${text}"` : ''}`);
    }
    this.report.check(`${label} is hit-testable at its center`, loc.hitIsTarget, {
      expected: loc.target,
      actual: loc.hit,
    });
    if (!loc.hitIsTarget) throw new Error(`${label}: covered by ${loc.hit}`);
    if (desktop) {
      this.report.log('INFO', 'Input', `Clicked ${label}`, { target: loc.target });
      return;
    }
    const point = cssRectToScreen(loc.rect, loc.view);
    this.adb.tap(point.x, point.y);
    this.report.log('INFO', 'Input', `Tapped ${label}`, {
      target: loc.target,
      x: point.x,
      y: point.y,
    });
  }

  // ---------------------------------------------------------------- YouSub actions

  async openDrawer() {
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      if ((await this.probe()).drawerOpen) return;
      // The first touch on a dimmed FAB may only wake it.
      await this.tap('#yousub-mobile-fab', undefined, 'YouSub FAB');
      try {
        await this.waitForState((s) => s.drawerOpen === true, {
          timeoutMs: 2500,
          intervalMs: 500,
          description: 'the drawer to open',
        });
        return;
      } catch {
        // A native prompt that appeared after the page loaded can take the tap.
        if (this.platform === 'android') declineNativePrompts(this.adb, this.report);
      }
    }
    throw new Error('The YouSub drawer did not open after 3 taps on the FAB');
  }

  /** Start translation the way a user does: drawer button on Android, message on desktop. */
  async startTranslation(videoId) {
    if (this.platform !== 'android') return this.startTranslationByMessage(videoId);
    await this.openDrawer();
    const before = await this.probe();
    if (before.translateActive) {
      throw new Error('Translate is already active; the scenario expected it to be off');
    }
    await this.tap('#ys-drawer-translate-btn', undefined, 'drawer Translate button');
    await this.waitForState((s) => s.translateActive === true, {
      timeoutMs: 8000,
      intervalMs: 500,
      description: 'the Translate button to become active',
    });
    await this.tap('#ys-drawer-close-btn', undefined, 'drawer close button');
    await this.waitForState((s) => s.drawerOpen === false, {
      timeoutMs: 5000,
      intervalMs: 500,
      description: 'the drawer to close',
    });
  }

  /**
   * The message the popup sends; also restarts a finished pipeline.
   * Right after a cold page load the content script may not be listening yet (or its
   * page-enter step may still reset the overlay), so a message can be lost. With
   * `confirm`, the message is re-sent until the pipeline visibly starts; a re-send is
   * harmless because every start supersedes the previous run.
   */
  async startTranslationByMessage(videoId, targetLang = 'ja', { confirm = true } = {}) {
    const message = JSON.stringify({ type: 'YOUSUB_START_TRANSLATION', videoId, targetLang });
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      const result = await this.bgJson(
        `await (async () => { const tabs = await browser.tabs.query({ url: '*://*.youtube.com/*' }); if (!tabs.length) return { delivered: false, error: 'no YouTube tab' }; try { await browser.tabs.sendMessage(tabs[0].id, ${message}); return { delivered: true }; } catch (e) { return { delivered: false, error: String((e && e.message) || e) }; } })()`
      );
      this.report.log('INFO', 'Input', 'Sent YOUSUB_START_TRANSLATION', {
        videoId,
        targetLang,
        attempt,
        ...result,
      });
      if (!result.delivered) {
        await sleep(1500);
        continue;
      }
      if (!confirm) return;
      try {
        await this.waitForState((s) => Boolean((s.pill && s.pill.text) || s.toasts.length), {
          timeoutMs: 10000,
          intervalMs: 500,
          description: 'the pipeline to start',
        });
        return;
      } catch {
        /* not started yet: send again */
      }
    }
    throw new Error('YOUSUB_START_TRANSLATION did not start the pipeline after 4 attempts');
  }

  async ensurePlaying() {
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const state = await this.probe();
      if (state.video && !state.video.paused) return state;
      if (this.platform === 'android') {
        await this.tap('#movie_player', undefined, 'player (play)');
      } else {
        await this.pageCall(pagePlay);
      }
      try {
        return await this.waitForState((s) => s.video && !s.video.paused, {
          timeoutMs: 6000,
          intervalMs: 500,
          description: 'the video to play',
        });
      } catch {
        /* try again */
      }
    }
    throw new Error('The video did not start playing');
  }
}
