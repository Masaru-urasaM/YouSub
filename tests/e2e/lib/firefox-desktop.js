// Headless desktop Firefox in a throwaway profile, for the desktop E2E run.
// The profile lives under tmp/e2e/ (gitignored), is created fresh for every run and is
// deleted afterwards; the developer's own Firefox profile and windows are never touched.
// Only processes whose command line contains this run's profile folder are stopped.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { sleep } from './wait.js';
import { RdpClient } from './rdp-client.js';

// Automation profile prefs (the same kind of prefs web-ext and Selenium set): remote
// debugging on without a prompt, telemetry and studies off, first-run pages and notices
// off, media allowed to autoplay so the player starts without a click.
const PROFILE_PREFS = {
  'devtools.debugger.remote-enabled': true,
  'devtools.chrome.enabled': true,
  'devtools.debugger.prompt-connection': false,
  'datareporting.healthreport.uploadEnabled': false,
  'datareporting.policy.dataSubmissionEnabled': false,
  'toolkit.telemetry.enabled': false,
  'toolkit.telemetry.unified': false,
  'toolkit.telemetry.archive.enabled': false,
  'app.shield.optoutstudies.enabled': false,
  'app.normandy.enabled': false,
  'browser.discovery.enabled': false,
  'browser.newtabpage.activity-stream.feeds.telemetry': false,
  'browser.newtabpage.activity-stream.telemetry': false,
  'browser.aboutwelcome.enabled': false,
  'browser.startup.homepage_override.mstone': 'ignore',
  'startup.homepage_welcome_url': '',
  'startup.homepage_welcome_url.additional': '',
  'browser.startup.firstrunSkipsHomepage': true,
  'datareporting.policy.firstRunURL': '',
  'termsofuse.bypassNotification': true,
  'browser.shell.checkDefaultBrowser': false,
  'browser.tabs.warnOnClose': false,
  'media.autoplay.default': 0,
  'media.autoplay.blocking_policy': 0,
};

export function resolveFirefoxPath(explicit) {
  const candidates = [
    explicit,
    process.env.FIREFOX_BIN,
    process.platform === 'win32' && 'C:\\Program Files\\Mozilla Firefox\\firefox.exe',
    process.platform === 'win32' && 'C:\\Program Files (x86)\\Mozilla Firefox\\firefox.exe',
    process.platform === 'darwin' && '/Applications/Firefox.app/Contents/MacOS/firefox',
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(p)) || 'firefox';
}

export function firefoxVersion(firefoxPath) {
  const out = spawnSync(firefoxPath, ['--version'], { encoding: 'utf8', windowsHide: true });
  return String(out.stdout || '').trim() || null;
}

function writeUserJs(profileDir) {
  const lines = Object.entries(PROFILE_PREFS).map(
    ([key, value]) => `user_pref(${JSON.stringify(key)}, ${JSON.stringify(value)});`
  );
  fs.writeFileSync(path.join(profileDir, 'user.js'), `${lines.join('\n')}\n`, 'utf8');
}

/**
 * Start headless Firefox with a fresh profile and wait until its debugger port accepts
 * connections.
 * @returns {Promise<{stop: () => Promise<void>, profileDir: string, pid: number}>}
 */
export async function launchDesktopFirefox({ firefoxPath, profileDir, port, timeoutMs = 45000 }) {
  fs.rmSync(profileDir, { recursive: true, force: true });
  fs.mkdirSync(profileDir, { recursive: true });
  writeUserJs(profileDir);
  const args = ['-headless', '-no-remote', '-profile', profileDir];
  // Windows: keep the launcher process alive until the browser exits, so the spawned PID
  // owns the whole process tree.
  if (process.platform === 'win32') args.push('-wait-for-browser');
  args.push('-start-debugger-server', String(port), 'about:blank');
  const child = spawn(firefoxPath, args, {
    stdio: 'ignore',
    windowsHide: true,
    detached: process.platform !== 'win32',
  });
  child.unref();

  const stop = async () => {
    stopProfileProcesses(profileDir, child.pid);
    for (let attempt = 0; attempt < 10; attempt += 1) {
      try {
        fs.rmSync(profileDir, { recursive: true, force: true });
        return;
      } catch {
        await sleep(500); // Windows keeps file locks for a moment after the process exits
      }
    }
  };

  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const client = new RdpClient({ port });
    try {
      await client.connect({ timeoutMs: 2000 });
      client.close();
      return { stop, profileDir, pid: child.pid };
    } catch {
      client.close();
      if (Date.now() > deadline) {
        await stop();
        throw new Error(`Desktop Firefox did not open debugger port ${port} in ${timeoutMs} ms`);
      }
      await sleep(500);
    }
  }
}

function stopProfileProcesses(profileDir, pid) {
  if (process.platform === 'win32') {
    if (pid) spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true });
    // The Windows launcher can hand off to a child process; stop anything still running
    // with this run's profile folder on its command line (and nothing else).
    const script =
      'Get-CimInstance Win32_Process -Filter "Name=\'firefox.exe\'" | ' +
      'Where-Object { $_.CommandLine -and $_.CommandLine.Contains($env:YOUSUB_E2E_PROFILE) } | ' +
      'ForEach-Object { taskkill /PID $_.ProcessId /T /F | Out-Null }';
    spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], {
      env: { ...process.env, YOUSUB_E2E_PROFILE: profileDir },
      windowsHide: true,
    });
    return;
  }
  try {
    if (pid) process.kill(-pid, 'SIGTERM');
  } catch {
    /* already gone */
  }
  spawnSync('pkill', ['-f', profileDir]);
}
