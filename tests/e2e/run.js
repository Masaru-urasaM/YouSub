#!/usr/bin/env node
// YouSub E2E runner: Firefox for Android (emulator or phone over adb) or headless desktop
// Firefox, driven over the Remote Debugging Protocol, against the packaged Firefox build
// and the live YouTube site, with live translation through the developer's own Groq keys.
//
//   npm run e2e:android -- --serial emulator-5556 [--avd yousub_fx_api35]
//   npm run e2e:desktop
//
// Setup, options and log layout: tests/e2e/README.md. Not part of `npm run verify`.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import AdmZip from 'adm-zip';
import { Adb } from './lib/adb.js';
import { launchDesktopFirefox, resolveFirefoxPath, firefoxVersion } from './lib/firefox-desktop.js';
import { RunReport } from './lib/report.js';
import { expandScenarioPlan, parseRepeatSpec } from './lib/run-plan.js';
import { describeSecret, parseEnvText } from './lib/secrets.js';
import { findUiNode } from './lib/ui-geometry.js';
import { sleep, waitFor } from './lib/wait.js';
import {
  YouSubDriver,
  declineNativePrompts,
  findNativePrompts,
  shouldRemoveTestKeys,
  stripSubtitleText,
} from './lib/yousub.js';
import { SCENARIOS } from './scenarios.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const REMOTE_BUILD_DIR = '/data/local/tmp/yousub-e2e-build';
const INVALID_GROQ_KEY = `gsk_e2e_deliberately_invalid_key_${'0'.repeat(24)}`;
const DEFAULT_VIDEOS = { captioned: 'v_qHWgmsPrw', captionless: 'jX6kn9_U8qk' };

function parseArgs(argv) {
  const args = { scenarios: null, provider: 'groq', keepKeys: false, list: false };
  for (let i = 0; i < argv.length; i += 1) {
    const name = argv[i];
    const value = () => {
      i += 1;
      if (i >= argv.length) throw new Error(`Missing value for ${name}`);
      return argv[i];
    };
    if (name === '--platform') args.platform = value();
    else if (name === '--serial') args.serial = value();
    else if (name === '--avd') args.avd = value();
    else if (name === '--package') args.firefoxPackage = value();
    else if (name === '--port') args.port = Number(value());
    else if (name === '--build') args.build = value();
    else if (name === '--scenario') args.scenarios = value().split(',').filter(Boolean);
    else if (name === '--provider') args.provider = value();
    else if (name === '--captioned') args.captioned = value();
    else if (name === '--captionless') args.captionless = value();
    else if (name === '--firefox') args.firefox = value();
    else if (name === '--repeat') args.repeat = parseRepeatSpec(value());
    else if (name === '--keep-keys') args.keepKeys = true;
    else if (name === '--list') args.list = true;
    else throw new Error(`Unknown option ${name} (see tests/e2e/README.md)`);
  }
  args.serial = args.serial || process.env.YOUSUB_E2E_SERIAL;
  if (!args.list && !['android', 'desktop'].includes(args.platform)) {
    throw new Error('--platform android|desktop is required');
  }
  if (args.platform === 'android' && !args.serial) {
    throw new Error('--serial <adb serial> is required for Android (no "first device" default)');
  }
  if (!['groq', 'anthropic'].includes(args.provider)) {
    throw new Error('--provider must be groq or anthropic');
  }
  args.port = args.port || (args.platform === 'android' ? 6100 : 6200);
  return args;
}

function loadKeys(provider, report) {
  const envPath = path.join(REPO_ROOT, '.env');
  const names = ['API_GROQ_1', 'API_GROQ_2', 'API_CLAUDE_1'];
  const env = fs.existsSync(envPath) ? parseEnvText(fs.readFileSync(envPath, 'utf8'), names) : {};
  for (const value of Object.values(env)) report.addSecret(value);
  report.log('INFO', 'Setup', 'Test keys from .env', {
    API_GROQ_1: describeSecret(env.API_GROQ_1),
    API_GROQ_2: describeSecret(env.API_GROQ_2),
    API_CLAUDE_1: describeSecret(env.API_CLAUDE_1),
    provider,
  });
  const record = (prov, model, apiKey) => ({
    provider: prov,
    model,
    apiKey,
    status: 'untested',
    statusMessage: '',
    testedAt: 0,
    disabled: false,
  });
  const valid =
    provider === 'anthropic'
      ? [env.API_CLAUDE_1].filter(Boolean).map((k) => record('anthropic', 'claude-haiku-5-5', k))
      : [env.API_GROQ_1, env.API_GROQ_2]
          .filter(Boolean)
          .map((k) => record('groq', 'openai/gpt-oss-120b', k));
  if (!valid.length) {
    throw new Error(
      provider === 'anthropic'
        ? 'API_CLAUDE_1 is missing from .env'
        : 'API_GROQ_1 / API_GROQ_2 are missing from .env'
    );
  }
  return { valid, invalid: [record('groq', 'openai/gpt-oss-120b', INVALID_GROQ_KEY)] };
}

function newestMtime(dir) {
  let newest = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    newest = Math.max(newest, entry.isDirectory() ? newestMtime(full) : fs.statSync(full).mtimeMs);
  }
  return newest;
}

function prepareBuild(buildArg, report) {
  const manifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'manifest.json'), 'utf8'));
  const source = buildArg
    ? path.resolve(buildArg)
    : path.join(REPO_ROOT, 'dist', `yousub-v${manifest.version}-firefox.zip`);
  if (!fs.existsSync(source)) {
    throw new Error(`Build not found: ${source} (run "npm run package" first)`);
  }
  let dir = source;
  if (fs.statSync(source).isFile()) {
    dir = path.join(REPO_ROOT, 'tmp', 'e2e', 'build-firefox');
    fs.rmSync(dir, { recursive: true, force: true });
    new AdmZip(source).extractAllTo(dir, true);
  }
  const built = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  const constants = path.join(dir, 'src', 'shared', 'constants.js');
  const storeBuild =
    fs.existsSync(constants) && fs.readFileSync(constants, 'utf8').includes('IS_PRODUCTION: true');
  const stale = newestMtime(path.join(REPO_ROOT, 'src')) > fs.statSync(source).mtimeMs;
  const info = {
    build: path.relative(REPO_ROOT, source).replace(/\\/g, '/'),
    buildVersion: built.version,
    storeBuild,
    buildStale: stale,
  };
  report.log(
    stale ? 'WARN' : 'INFO',
    'Setup',
    stale ? 'Build is OLDER than src/: run "npm run package"' : 'Build ready',
    info
  );
  return { dir, info };
}

async function setupAndroid(args, build, report) {
  const adb = new Adb(args.serial, { firefoxPackage: args.firefoxPackage });
  const state = adb.state();
  if (state !== 'device')
    throw new Error(`${args.serial} is not ready (adb get-state: ${state || 'none'})`);
  const avd = adb.avdName();
  if (args.avd && avd !== args.avd) {
    throw new Error(`${args.serial} runs AVD "${avd}", expected "${args.avd}": refusing to use it`);
  }
  const firefox = adb.firefoxVersion();
  if (!firefox)
    throw new Error(`${adb.firefoxPackage} is not installed on ${args.serial} (README: setup)`);
  adb.wakeScreen();
  const startedHere = !adb.isFirefoxRunning();
  if (startedHere) {
    adb.openUrl('https://m.youtube.com/');
    await sleep(8000);
  } else if (!adb.isFirefoxInFront()) {
    adb.bringFirefoxToFront();
    await sleep(3000);
  }
  const nodes = adb.uiNodes();
  if (findUiNode(nodes, /Terms of Use/i)) {
    throw new Error(
      'Firefox shows its first-run Terms of Use screen: finish it once by hand (README: setup)'
    );
  }
  // A prompt over Firefox (default browser, notifications) can keep its engine from starting.
  if (declineNativePrompts(adb, report, nodes).length) {
    await waitFor(
      async () => adb.hasDebuggerSocket(),
      (up) => up,
      { timeoutMs: 10000, description: 'the Firefox debugger socket' }
    ).catch(() => {});
  }
  const socketUp = (timeoutMs) =>
    waitFor(
      async () => adb.hasDebuggerSocket(),
      (up) => up,
      { timeoutMs, description: 'the Firefox debugger socket' }
    ).then(
      () => true,
      () => false
    );
  // The first start after an emulator boots can hang on a blank page with no engine and no
  // socket (a restart fixes it): restart a Firefox this run started.
  // Emulators only: on a phone a missing socket means the setting is off, and the package
  // may be the user's own Firefox, which must not be stopped.
  if (startedHere && avd && !(await socketUp(20000))) {
    report.log('WARN', 'Setup', 'Firefox started without its debugger socket; restarting it once');
    adb.forceStopFirefox();
    await sleep(2000);
    adb.openUrl('https://m.youtube.com/');
    await socketUp(30000);
  }
  if (!adb.hasDebuggerSocket()) {
    throw new Error(
      'Firefox remote debugging is off: Settings > Remote debugging via USB (README: setup)'
    );
  }
  adb.forward(args.port);
  adb.pushDir(build.dir, REMOTE_BUILD_DIR);
  report.log('INFO', 'Setup', 'Android device ready', { serial: args.serial, avd, firefox });
  return { adb, installPath: REMOTE_BUILD_DIR, environment: { device: args.serial, avd, firefox } };
}

async function setupDesktop(args, build, report) {
  const firefoxPath = resolveFirefoxPath(args.firefox);
  const profileDir = path.join(REPO_ROOT, 'tmp', 'e2e', `ff-profile-${report.runId}`);
  const firefox = await launchDesktopFirefox({ firefoxPath, profileDir, port: args.port });
  report.log('INFO', 'Setup', 'Headless desktop Firefox started with a temporary profile', {
    firefox: firefoxVersion(firefoxPath),
    port: args.port,
  });
  return { firefox, installPath: build.dir, environment: { firefox: firefoxVersion(firefoxPath) } };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.list) {
    for (const s of SCENARIOS) console.log(`${s.id}\t${s.title}`);
    return 0;
  }
  const selected = args.scenarios
    ? SCENARIOS.filter((s) => args.scenarios.includes(s.id))
    : SCENARIOS;
  if (!selected.length) throw new Error(`No scenario matches ${args.scenarios}`);
  const plan = expandScenarioPlan(selected, args.repeat || null);

  const report = new RunReport({ repoRoot: REPO_ROOT, platform: args.platform });
  const videos = {
    captioned: args.captioned || DEFAULT_VIDEOS.captioned,
    captionless: args.captionless || DEFAULT_VIDEOS.captionless,
  };
  const environment = {
    node: process.version,
    platform: args.platform,
    provider: args.provider,
    videos,
  };
  let setupError = null;
  let session = null;
  let driver = null;
  let addonInstalled = false;
  try {
    const keys = loadKeys(args.provider, report);
    const build = prepareBuild(args.build, report);
    Object.assign(environment, build.info);
    session =
      args.platform === 'android'
        ? await setupAndroid(args, build, report)
        : await setupDesktop(args, build, report);
    Object.assign(environment, session.environment);
    driver = new YouSubDriver({
      port: args.port,
      platform: args.platform,
      report,
      adb: session.adb,
      keys,
    });
    Object.assign(environment, { browser: await driver.browserInfo() });
    await driver.installAddon(session.installPath);
    addonInstalled = true;
    if (args.platform === 'android' && !(await driver.hasYouTubeTab())) {
      session.adb.openUrl('https://m.youtube.com/');
      await sleep(6000);
    }

    for (const { scenario, label } of plan) {
      report.startScenario(label, scenario.title);
      if (session.adb) session.adb.wakeScreen();
      let error = null;
      try {
        await scenario.run({ driver, report, platform: args.platform, videos, label });
      } catch (e) {
        error = e;
        await driver.screenshot(`${label}-failure`);
        try {
          report.log('ERROR', 'State', 'Page state at failure', { state: await driver.probe() });
        } catch {
          /* page not reachable */
        }
        if (session.adb) {
          // A native prompt is invisible to the page probe; name it (see the screenshot).
          const prompts = findNativePrompts(session.adb.uiNodes());
          report.log('ERROR', 'Native', 'Known native prompts on screen at failure', { prompts });
        }
      }
      try {
        const logs = await driver.readSessionLogs({ wakeTimeoutMs: 20000 });
        const file = report.writeJsonl(`${label}-yousub-logs.jsonl`, logs.map(stripSubtitleText));
        report.log('INFO', 'Artifact', 'Extension session log saved', {
          file,
          entries: logs.length,
        });
      } catch (e) {
        report.log('WARN', 'Artifact', `Extension session log not read: ${e.message}`);
      }
      report.endScenario(error);
    }
  } catch (e) {
    setupError = e;
    report.log('ERROR', 'Setup', e.message, {
      stack: String(e.stack || '')
        .split('\n')
        .slice(0, 4)
        .join(' | '),
    });
  } finally {
    if (session && session.adb) {
      if (shouldRemoveTestKeys({ driver, addonInstalled, keepKeys: args.keepKeys })) {
        try {
          await driver.storageRemove(['yousub_api_keys']).catch(async () => {
            await driver.reloadAddon(); // starts a stopped event page
            await driver.storageRemove(['yousub_api_keys']);
          });
          report.log('INFO', 'Cleanup', 'Removed the test API keys from YouSub storage');
        } catch (e) {
          report.log('WARN', 'Cleanup', `Could not remove the test API keys: ${e.message}`);
        }
      }
      session.adb.removeForward(args.port);
    }
    if (session && session.firefox) {
      await session.firefox.stop();
      report.log('INFO', 'Cleanup', 'Stopped desktop Firefox and deleted its temporary profile');
    }
  }
  const summary = report.finish({ environment, setupError });
  console.log(
    `E2E_SUMMARY ${JSON.stringify({
      status: summary.status,
      totals: summary.totals,
      runId: summary.runId,
      summary: 'logs/e2e-latest.json',
      events: summary.logs.events,
    })}`
  );
  if (setupError) return 2;
  return summary.status === 'failed' ? 1 : 0;
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(`[e2e] ${error.message}`);
    process.exit(2);
  }
);
