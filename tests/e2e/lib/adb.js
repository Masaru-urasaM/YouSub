// adb wrapper bound to ONE device serial. Every call passes `-s <serial>`; this module
// never runs `adb kill-server`, `forward --remove-all` or anything that could disturb
// other emulators or phones attached to the same machine.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseUiNodes } from './ui-geometry.js';

export function resolveAdbPath() {
  const exe = process.platform === 'win32' ? 'adb.exe' : 'adb';
  const candidates = [
    process.env.ADB_PATH,
    process.env.ANDROID_HOME && path.join(process.env.ANDROID_HOME, 'platform-tools', exe),
    process.env.ANDROID_SDK_ROOT && path.join(process.env.ANDROID_SDK_ROOT, 'platform-tools', exe),
    process.env.LOCALAPPDATA &&
      path.join(process.env.LOCALAPPDATA, 'Android', 'Sdk', 'platform-tools', exe),
    process.env.HOME && path.join(process.env.HOME, 'Android', 'Sdk', 'platform-tools', exe),
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(p)) || 'adb';
}

export class Adb {
  constructor(serial, { adbPath = resolveAdbPath(), firefoxPackage = 'org.mozilla.firefox' } = {}) {
    if (!serial) throw new Error('An explicit device serial is required (--serial).');
    this.serial = serial;
    this.adbPath = adbPath;
    this.firefoxPackage = firefoxPackage;
  }

  run(args, { binary = false, timeoutMs = 60000, allowFail = false } = {}) {
    const result = spawnSync(this.adbPath, ['-s', this.serial, ...args], {
      encoding: binary ? 'buffer' : 'utf8',
      timeout: timeoutMs,
      maxBuffer: 64 * 1024 * 1024,
      windowsHide: true,
    });
    if (result.error) throw new Error(`adb ${args[0]} failed: ${result.error.message}`);
    if (result.status !== 0 && !allowFail) {
      const stderr = binary ? result.stderr.toString('utf8') : result.stderr;
      throw new Error(`adb ${args.join(' ')} exited ${result.status}: ${String(stderr).trim()}`);
    }
    return result.stdout;
  }

  shell(command, options) {
    return this.run(['shell', command], options);
  }

  state() {
    return String(this.run(['get-state'], { allowFail: true })).trim();
  }

  avdName() {
    if (!this.serial.startsWith('emulator-')) return null;
    const out = String(this.run(['emu', 'avd', 'name'], { allowFail: true }));
    return out.split(/\r?\n/)[0].trim() || null;
  }

  firefoxVersion() {
    const out = String(this.shell(`dumpsys package ${this.firefoxPackage}`, { allowFail: true }));
    const match = out.match(/versionName=(\S+)/);
    return match ? match[1] : null;
  }

  isFirefoxRunning() {
    return String(this.shell(`pidof ${this.firefoxPackage}`, { allowFail: true })).trim() !== '';
  }

  isFirefoxInFront() {
    const out = String(this.shell('dumpsys activity activities', { allowFail: true }));
    const match = out.match(/topResumedActivity=ActivityRecord\{\S+ \S+ ([^/\s]+)\//);
    return Boolean(match && match[1] === this.firefoxPackage);
  }

  /** Resume Firefox like a launcher tap (keeps its current tab). */
  bringFirefoxToFront() {
    this.shell(`monkey -p ${this.firefoxPackage} -c android.intent.category.LAUNCHER 1`, {
      allowFail: true,
    });
  }

  /** Turn the screen on if it went to sleep (no-op when it is on). */
  wakeScreen() {
    this.shell('input keyevent KEYCODE_WAKEUP', { allowFail: true });
  }

  /** Open a URL in Firefox (also brings Firefox to the foreground). */
  openUrl(url) {
    this.shell(`am start -a android.intent.action.VIEW -d '${url}' ${this.firefoxPackage}`);
  }

  /** Stop the test Firefox (only the package this run was given). */
  forceStopFirefox() {
    this.shell(`am force-stop ${this.firefoxPackage}`, { allowFail: true });
  }

  debuggerSocketName() {
    return `${this.firefoxPackage}/firefox-debugger-socket`;
  }

  hasDebuggerSocket() {
    const out = String(this.shell('cat /proc/net/unix', { allowFail: true }));
    return out.includes(this.debuggerSocketName());
  }

  forward(port) {
    this.run(['forward', `tcp:${port}`, `localabstract:${this.debuggerSocketName()}`]);
  }

  removeForward(port) {
    this.run(['forward', '--remove', `tcp:${port}`], { allowFail: true });
  }

  pushDir(localDir, remoteDir) {
    this.shell(`rm -rf '${remoteDir}'`, { allowFail: true });
    this.run(['push', localDir, remoteDir], { timeoutMs: 180000 });
    this.shell(`chmod -R a+rX '${remoteDir}'`, { allowFail: true });
  }

  tap(x, y) {
    this.shell(`input tap ${Math.round(x)} ${Math.round(y)}`);
  }

  screenshot(file) {
    const png = this.run(['exec-out', 'screencap', '-p'], { binary: true });
    fs.writeFileSync(file, png);
    return file;
  }

  /** Native UI nodes on screen (Firefox chrome, Android sheets), via uiautomator. */
  uiNodes() {
    const remote = '/sdcard/yousub-e2e-ui.xml';
    this.shell(`uiautomator dump ${remote}`, { allowFail: true, timeoutMs: 30000 });
    const xml = String(this.run(['exec-out', 'cat', remote], { allowFail: true }));
    return parseUiNodes(xml);
  }
}
