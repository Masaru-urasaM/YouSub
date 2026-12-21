/**
 * @jest-environment node
 */
import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createFrameParser, encodePacket } from '../e2e/lib/rdp-framing.js';
import { describeSecret, parseEnvText, redactSecrets } from '../e2e/lib/secrets.js';
import { cssRectToScreen, findUiNode, parseUiNodes } from '../e2e/lib/ui-geometry.js';
import { waitFor, WaitTimeoutError } from '../e2e/lib/wait.js';
import { RunReport, makeLogEntry, makeRunId, summarizeScenarios } from '../e2e/lib/report.js';
import {
  ADDON_ID,
  installedCopyProblem,
  shouldRemoveTestKeys,
  declineNativePrompts,
  findNativePrompts,
  stripSubtitleText,
  autoStartTrail,
  pipelineEndedOnPage,
  isNewTerminalSnapshot,
  summarizeSnapshot,
  lastPageLoad,
} from '../e2e/lib/yousub.js';
import { expandScenarioPlan, parseRepeatSpec, MAX_REPEAT } from '../e2e/lib/run-plan.js';

/**
 * Hotfix v0.3.2 (H5): pure helpers of the Firefox E2E harness (tests/e2e). The harness
 * itself drives a real browser and is not part of the Jest run; these tests pin the parts
 * that decide correctness offline: RDP framing, .env parsing and key redaction, tap
 * geometry, uiautomator parsing, polling, and the JSONL report format.
 */

describe('RDP framing', () => {
  test('encodePacket prefixes the UTF-8 byte length, not the character count', () => {
    const packet = { to: 'root', text: '日本' };
    const encoded = encodePacket(packet);
    const json = JSON.stringify(packet);
    expect(encoded).toBe(`${Buffer.byteLength(json, 'utf8')}:${json}`);
    expect(Buffer.byteLength(json, 'utf8')).toBeGreaterThan(json.length);
  });

  test('parses several packets from one chunk, in order', () => {
    const got = [];
    const push = createFrameParser((p) => got.push(p));
    push(encodePacket({ a: 1 }) + encodePacket({ b: 2 }) + encodePacket({ c: 3 }));
    expect(got).toEqual([{ a: 1 }, { b: 2 }, { c: 3 }]);
  });

  test('reassembles a packet split inside the header, the body and a multibyte character', () => {
    const got = [];
    const push = createFrameParser((p) => got.push(p));
    const wire = Buffer.from(encodePacket({ from: 'tab1', msg: 'ねこ' }) + encodePacket({ n: 2 }));
    const cuts = [1, 4, wire.indexOf(Buffer.from('ね')) + 1, wire.length - 3, wire.length];
    let start = 0;
    for (const end of cuts) {
      push(wire.subarray(start, end));
      start = end;
    }
    expect(got).toEqual([{ from: 'tab1', msg: 'ねこ' }, { n: 2 }]);
  });

  test('keeps waiting while a packet is incomplete', () => {
    const got = [];
    const push = createFrameParser((p) => got.push(p));
    push('10:{"x":');
    expect(got).toEqual([]);
    push('true}');
    expect(got).toEqual([{ x: true }]);
  });

  test('rejects a corrupt length header', () => {
    const push = createFrameParser(() => {});
    expect(() => push('bulk actor type 5:hello')).toThrow(/bad length header/);
  });
});

describe('.env parsing and redaction', () => {
  const ENV = [
    '# comment',
    'API_GROQ_1=gsk_aaaaaaaaaaaaaaaaaaaa1111',
    'export API_GROQ_2 = "gsk_bbbbbbbbbbbbbbbbbbbb2222"',
    "API_CLAUDE_1='sk-ant-cccccccccccccccc3333'",
    'OTHER_SECRET=do-not-read',
    'gsk_unnamed_line_must_be_ignored_0000000',
    'API_EMPTY=',
    'API_COMMENTED=value-x # trailing comment',
  ].join('\r\n');

  test('returns only the requested names, unquoted', () => {
    const env = parseEnvText(ENV, ['API_GROQ_1', 'API_GROQ_2', 'API_CLAUDE_1', 'API_EMPTY']);
    expect(env).toEqual({
      API_GROQ_1: 'gsk_aaaaaaaaaaaaaaaaaaaa1111',
      API_GROQ_2: 'gsk_bbbbbbbbbbbbbbbbbbbb2222',
      API_CLAUDE_1: 'sk-ant-cccccccccccccccc3333',
    });
  });

  test('strips an inline comment from an unquoted value', () => {
    expect(parseEnvText(ENV, ['API_COMMENTED'])).toEqual({ API_COMMENTED: 'value-x' });
  });

  test('masks known values with their length and any provider-shaped key', () => {
    const known = 'custom-secret-value-123';
    const text = redactSecrets(
      `a ${known} b gsk_zzzzzzzzzzzzzzzz c sk-ant-yyyyyyyyyyyy d AIzaSyA1234567890123456789012 e`,
      [known]
    );
    expect(text).not.toContain(known);
    expect(text).toContain(`<redacted:${known.length}>`);
    expect(text).not.toMatch(/gsk_z|sk-ant-y|AIzaSyA1/);
    expect(text).toContain('gsk_<redacted>');
  });

  test('serializes objects before redacting and leaves short strings alone', () => {
    const text = redactSecrets({ apiKey: 'gsk_qqqqqqqqqqqqqqqqqq', note: 'ok' }, ['short']);
    expect(JSON.parse(text)).toEqual({ apiKey: 'gsk_<redacted>', note: 'ok' });
  });

  test('describeSecret never reveals the value', () => {
    expect(describeSecret('gsk_abcdefgh')).toBe('present (12 chars)');
    expect(describeSecret(undefined)).toBe('missing');
    expect(describeSecret('')).toBe('missing');
  });
});

describe('tap geometry and uiautomator parsing', () => {
  test('cssRectToScreen adds the viewport offset and scales by devicePixelRatio', () => {
    const rect = { left: 100, top: 200, width: 40, height: 20 };
    expect(cssRectToScreen(rect, { dpr: 2, screenX: 0, screenY: 50 })).toEqual({ x: 240, y: 520 });
    expect(cssRectToScreen(rect, { dpr: 2.6087, screenX: 0, screenY: 116.53 })).toEqual({
      x: Math.round(120 * 2.6087),
      y: Math.round((210 + 116.53) * 2.6087),
    });
  });

  test('cssRectToScreen tolerates a missing view', () => {
    expect(cssRectToScreen({ left: 0, top: 0, width: 10, height: 10 }, null)).toEqual({
      x: 5,
      y: 5,
    });
  });

  const XML =
    '<?xml version="1.0"?><hierarchy rotation="0">' +
    '<node index="0" text="YouSub was added" resource-id="" class="android.widget.TextView" package="org.mozilla.firefox" content-desc="" clickable="false" bounds="[42,1900][1038,1990]" />' +
    '<node index="1" text="OK" resource-id="ok" class="android.widget.Button" package="org.mozilla.firefox" content-desc="" clickable="true" bounds="[860,2190][984,2274]" />' +
    '<node index="2" text="" resource-id="" class="android.view.View" package="org.mozilla.firefox" content-desc="Tom &amp; Jerry &#9733;" clickable="false" bounds="[0,0][10,10]" />' +
    '</hierarchy>';

  test('parseUiNodes reads text, description, clickability, bounds and center', () => {
    const nodes = parseUiNodes(XML);
    expect(nodes).toHaveLength(3);
    expect(nodes[1]).toMatchObject({
      text: 'OK',
      resourceId: 'ok',
      clickable: true,
      bounds: { x1: 860, y1: 2190, x2: 984, y2: 2274 },
      center: { x: 922, y: 2232 },
    });
    expect(nodes[2].desc).toBe('Tom & Jerry ★');
  });

  test('findUiNode matches text or description and honours the clickable filter', () => {
    const nodes = parseUiNodes(XML);
    expect(findUiNode(nodes, /YouSub/).text).toBe('YouSub was added');
    expect(findUiNode(nodes, /Jerry/).desc).toContain('Jerry');
    expect(findUiNode(nodes, /^OK$/, { clickable: true }).resourceId).toBe('ok');
    expect(findUiNode(nodes, /YouSub/, { clickable: true })).toBeNull();
    expect(parseUiNodes('')).toEqual([]);
  });
});

describe('waitFor', () => {
  test('resolves with the first accepted value', async () => {
    let n = 0;
    const value = await waitFor(
      async () => ++n,
      (v) => v >= 3,
      { timeoutMs: 2000, intervalMs: 5 }
    );
    expect(value).toBe(3);
  });

  test('retries a probe that throws', async () => {
    let n = 0;
    const value = await waitFor(
      async () => {
        n += 1;
        if (n < 3) throw new Error('target destroyed');
        return 'ok';
      },
      (v) => v === 'ok',
      { timeoutMs: 2000, intervalMs: 5 }
    );
    expect(value).toBe('ok');
  });

  test('times out with the last value and the last error', async () => {
    const error = await waitFor(
      async () => ({ pill: 'hidden' }),
      () => false,
      {
        timeoutMs: 40,
        intervalMs: 10,
        description: 'the toast',
      }
    ).catch((e) => e);
    expect(error).toBeInstanceOf(WaitTimeoutError);
    expect(error.message).toMatch(/waiting for the toast/);
    expect(error.lastValue).toEqual({ pill: 'hidden' });
    expect(error.lastError).toBeNull();
  });
});

describe('JSONL run report', () => {
  let root;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'yousub-e2e-report-'));
    jest.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => {
    console.log.mockRestore();
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('makeLogEntry keeps ts/level/tag/msg first and protects them from fields', () => {
    const now = new Date('2026-12-18T01:02:03.004Z');
    const entry = makeLogEntry(
      'INFO',
      'Assert',
      'PASS x',
      { msg: 'hijack', extra: 1, gone: undefined },
      now
    );
    expect(entry).toEqual({
      ts: '2026-12-18T01:02:03.004Z',
      level: 'INFO',
      tag: 'Assert',
      msg: 'PASS x',
      extra: 1,
    });
    expect(Object.keys(entry).slice(0, 4)).toEqual(['ts', 'level', 'tag', 'msg']);
  });

  test('makeRunId is sortable and names the platform', () => {
    expect(makeRunId('android', new Date('2026-12-18T10:15:00.123Z'))).toBe(
      '20261218-101500-android'
    );
  });

  test('summarizeScenarios: any failure fails the run, all skipped is skipped', () => {
    expect(
      summarizeScenarios([
        { status: 'passed', assertions: 2 },
        { status: 'failed', assertions: 1 },
      ])
    ).toEqual({
      status: 'failed',
      totals: { scenarios: 2, passed: 1, failed: 1, skipped: 0, assertions: 3 },
    });
    expect(summarizeScenarios([{ status: 'skipped', assertions: 0 }]).status).toBe('skipped');
    expect(
      summarizeScenarios([{ status: 'passed', assertions: 1 }, { status: 'skipped' }]).status
    ).toBe('passed');
  });

  test('records assertions, redacts secrets and writes the latest summary files', () => {
    const report = new RunReport({ repoRoot: root, platform: 'desktop', secrets: [] });
    report.addSecret('my-known-secret-0001');
    report.startScenario('demo', 'Demo scenario');
    expect(report.check('passes', true, { expected: 1, actual: 1 })).toBe(true);
    expect(
      report.check('fails', false, {
        expected: 'my-known-secret-0001',
        actual: 'gsk_abcdefghijklmnop',
      })
    ).toBe(false);
    report.endScenario();
    const summary = report.finish({ environment: { firefox: 'test' } });

    expect(summary.status).toBe('failed');
    expect(summary.totals).toEqual({
      scenarios: 1,
      passed: 0,
      failed: 1,
      skipped: 0,
      assertions: 2,
    });
    expect(summary.scenarios[0].failures[0]).toEqual({
      assertion: 'fails',
      expected: '<redacted:20>',
      actual: 'gsk_<redacted>',
    });

    const latest = fs.readFileSync(path.join(root, 'logs', 'e2e-latest.json'), 'utf8');
    const events = fs.readFileSync(path.join(root, 'logs', 'e2e-latest.jsonl'), 'utf8');
    for (const text of [latest, events]) {
      expect(text).not.toContain('my-known-secret-0001');
      expect(text).not.toMatch(/gsk_abcdef/);
    }
    const lines = events
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    for (const line of lines) {
      expect(Object.keys(line).slice(0, 4)).toEqual(['ts', 'level', 'tag', 'msg']);
    }
    expect(
      lines.some((l) => l.level === 'ERROR' && l.msg === 'FAIL fails' && l.scenario === 'demo')
    ).toBe(true);
  });

  test('an exception fails the scenario and keeps the last observed state', () => {
    const report = new RunReport({ repoRoot: root, platform: 'android' });
    report.startScenario('boom', 'Exception');
    const error = new WaitTimeoutError('the toast', 10, { toasts: [] }, null);
    report.endScenario(error);
    const summary = report.finish();
    expect(summary.scenarios[0].status).toBe('failed');
    expect(summary.scenarios[0].failures[0]).toMatchObject({
      error: 'Timed out after 10 ms waiting for the toast',
      lastValue: { toasts: [] },
    });
  });

  test('a skipped scenario without failures is reported as skipped', () => {
    const report = new RunReport({ repoRoot: root, platform: 'android' });
    report.startScenario('later', 'Needs cache');
    report.skip('no cache');
    report.endScenario();
    expect(report.finish().scenarios[0]).toMatchObject({
      status: 'skipped',
      skipReason: 'no cache',
    });
  });

  test('rotation keeps only the newest run folders', () => {
    const e2eDir = path.join(root, 'logs', 'e2e');
    fs.mkdirSync(e2eDir, { recursive: true });
    for (const name of [
      '20260101-000000-android',
      '20260102-000000-android',
      '20260103-000000-desktop',
    ]) {
      fs.mkdirSync(path.join(e2eDir, name));
    }
    const report = new RunReport({ repoRoot: root, platform: 'desktop', keepRuns: 2 });
    report.finish();
    const left = fs.readdirSync(e2eDir).sort();
    expect(left).toHaveLength(2);
    expect(left).toContain(report.runId);
    expect(left).not.toContain('20260101-000000-android');
  });
});

describe('installed-copy guard', () => {
  test('allows a Firefox without YouSub or with the temporary copy of an earlier run', () => {
    expect(installedCopyProblem([])).toBeNull();
    expect(
      installedCopyProblem([{ id: 'other@example.com', temporarilyInstalled: false }])
    ).toBeNull();
    expect(installedCopyProblem([{ id: ADDON_ID, temporarilyInstalled: true }])).toBeNull();
  });

  test('stops when YouSub is installed for real, or when the install state is unknown', () => {
    const installed = installedCopyProblem([{ id: ADDON_ID, temporarilyInstalled: false }]);
    expect(installed).toMatch(/already installed/);
    expect(installed).toMatch(/org\.mozilla\.firefox_beta/);
    expect(installedCopyProblem([{ id: ADDON_ID }])).toMatch(/already installed/);
  });

  test('removes test keys only from the copy this run installed', () => {
    const driver = {};
    // Install refused by the guard (or failed): the storage is the user's own YouSub.
    expect(shouldRemoveTestKeys({ driver, addonInstalled: false, keepKeys: false })).toBe(false);
    expect(shouldRemoveTestKeys({ driver: null, addonInstalled: false, keepKeys: false })).toBe(
      false
    );
    expect(shouldRemoveTestKeys({ driver, addonInstalled: true, keepKeys: true })).toBe(false);
    expect(shouldRemoveTestKeys({ driver, addonInstalled: true, keepKeys: false })).toBe(true);
  });
});

describe('session log content', () => {
  test('keeps only the length of the subtitle sample in a BATCH_RESULT entry', () => {
    const entry = {
      ts: '2026-12-21T01:55:40.000Z',
      level: 'TRACE',
      tag: 'Translator',
      msg: '[BATCH_RESULT] success=true, hadFallback=false, translatedCount=33, sample=Some line, with commas',
    };
    const stripped = stripSubtitleText(entry);
    expect(stripped).toEqual({
      ...entry,
      msg: '[BATCH_RESULT] success=true, hadFallback=false, translatedCount=33, sample=<subtitle text removed: 22 chars>',
    });
    expect(entry.msg).toContain('Some line'); // the input is not changed
  });

  test('leaves entries without a sample unchanged', () => {
    const plain = {
      ts: 't',
      level: 'INFO',
      tag: 'Extractor',
      msg: 'Transcript extracted',
      entries: 34,
    };
    expect(stripSubtitleText(plain)).toBe(plain);
    expect(stripSubtitleText({ ts: 't', msg: 'sample=' })).toEqual({
      ts: 't',
      msg: 'sample=<subtitle text removed: 0 chars>',
    });
    expect(stripSubtitleText(null)).toBeNull();
    expect(stripSubtitleText({ msg: 42 })).toEqual({ msg: 42 });
  });
});

describe('native prompts over the page', () => {
  const node = (text, x1, y1, x2, y2) => ({
    text,
    desc: '',
    clickable: true,
    center: { x: Math.round((x1 + x2) / 2), y: Math.round((y1 + y2) / 2) },
  });
  const fakeAdb = (nodes) => ({ uiNodes: jest.fn(() => nodes), tap: jest.fn() });
  const fakeReport = () => ({ log: jest.fn() });

  test('declines the Firefox notification invitation with Not now', () => {
    const adb = fakeAdb([
      node('Notifications help you stay safer with Firefox', 120, 600, 960, 800),
      node('Turn on notifications', 162, 1701, 918, 1807),
      node('Not now', 162, 1828, 918, 1934),
    ]);
    const report = fakeReport();
    expect(declineNativePrompts(adb, report)).toEqual(['firefox-notifications']);
    expect(adb.tap).toHaveBeenCalledTimes(1);
    expect(adb.tap).toHaveBeenCalledWith(540, 1881);
    expect(report.log).toHaveBeenCalledWith(
      'INFO',
      'Native',
      'Declined a native prompt over the page',
      {
        prompt: 'firefox-notifications',
        button: 'Not now',
      }
    );
  });

  test('declines the default-browser question with Cancel, never Set as default', () => {
    const adb = fakeAdb([
      node('Set Firefox as your default browser app?', 133, 922, 947, 1055),
      node('Cancel', 516, 1549, 690, 1691),
      node('Set as default', 690, 1549, 978, 1691),
    ]);
    expect(declineNativePrompts(adb, fakeReport())).toEqual(['default-browser']);
    expect(adb.tap).toHaveBeenCalledWith(603, 1620);
  });

  test('taps nothing when no known prompt is on screen, and warns when one has no decline button', () => {
    const quiet = fakeAdb([node('m.youtube.com/watch?v=abc', 0, 0, 10, 10)]);
    expect(declineNativePrompts(quiet, fakeReport())).toEqual([]);
    expect(quiet.tap).not.toHaveBeenCalled();

    const noButton = fakeAdb([node('Notifications help you stay safer', 0, 0, 10, 10)]);
    const report = fakeReport();
    expect(declineNativePrompts(noButton, report)).toEqual([]);
    expect(noButton.tap).not.toHaveBeenCalled();
    expect(report.log).toHaveBeenCalledWith(
      'WARN',
      'Native',
      'Prompt "firefox-notifications" is on screen without a decline button'
    );
  });

  test('declines the Android notification permission and the Firefox Translations sheet', () => {
    const permission = fakeAdb([
      node('Allow Firefox to send you notifications?', 70, 1040, 1010, 1170),
      node('Allow', 133, 1243, 947, 1390),
      node('Don’t allow', 133, 1400, 947, 1547),
    ]);
    expect(declineNativePrompts(permission, fakeReport())).toEqual([
      'android-notification-permission',
    ]);
    expect(permission.tap).toHaveBeenCalledWith(540, 1474);

    const translations = fakeAdb([
      node('Translate this page?', 42, 1460, 600, 1510),
      node('Translate', 42, 2011, 1038, 2117),
      node('Not now', 42, 2180, 1038, 2286),
    ]);
    expect(declineNativePrompts(translations, fakeReport())).toEqual(['firefox-translations']);
    expect(translations.tap).toHaveBeenCalledWith(540, 2233);
  });

  test('findNativePrompts names the prompts without tapping', () => {
    expect(findNativePrompts([node('Translate this page?', 0, 0, 10, 10)])).toEqual([
      'firefox-translations',
    ]);
    expect(findNativePrompts([node('Not now', 0, 0, 10, 10)])).toEqual([]);
  });

  test('uses a dump that was already taken', () => {
    const adb = fakeAdb([]);
    declineNativePrompts(adb, fakeReport(), [node('Not now', 0, 0, 10, 10)]);
    expect(adb.uiNodes).not.toHaveBeenCalled();
    expect(adb.tap).not.toHaveBeenCalled(); // a decline button alone is not a known prompt
  });
});

describe('run plan: --repeat (D19 measurement)', () => {
  const scenarios = [{ id: 'translate-and-render' }, { id: 'autostart-from-cache' }];

  test('parses <id>=<count> and rejects anything else', () => {
    expect(parseRepeatSpec('autostart-from-cache=10')).toEqual({
      id: 'autostart-from-cache',
      count: 10,
    });
    expect(() => parseRepeatSpec('autostart-from-cache')).toThrow('<scenario id>=<count>');
    expect(() => parseRepeatSpec('autostart-from-cache=0')).toThrow(`1-${MAX_REPEAT}`);
    expect(() => parseRepeatSpec(`autostart-from-cache=${MAX_REPEAT + 1}`)).toThrow(
      `1-${MAX_REPEAT}`
    );
  });

  test('repeats only the named scenario, in place, with distinct labels', () => {
    const plan = expandScenarioPlan(scenarios, { id: 'autostart-from-cache', count: 3 });
    expect(plan.map((p) => [p.scenario.id, p.label])).toEqual([
      ['translate-and-render', 'translate-and-render'],
      ['autostart-from-cache', 'autostart-from-cache'],
      ['autostart-from-cache', 'autostart-from-cache-r2'],
      ['autostart-from-cache', 'autostart-from-cache-r3'],
    ]);
  });

  test('without --repeat every scenario runs once; an unselected id is an error', () => {
    expect(expandScenarioPlan(scenarios).map((p) => p.label)).toEqual([
      'translate-and-render',
      'autostart-from-cache',
    ]);
    expect(() =>
      expandScenarioPlan(scenarios, { id: 'invalid-key-retry-dismiss', count: 2 })
    ).toThrow('not among the selected scenarios');
  });
});

describe('auto-start trail from the session log (D19)', () => {
  const at = (ms) => new Date(Date.UTC(2026, 11, 21, 3, 0, 0, ms)).toISOString();

  test('keeps the auto-start steps in order, timed from the first, without the video id', () => {
    const entries = [
      { ts: at(0), level: 'INFO', tag: 'Translator', msg: 'unrelated' },
      { ts: at(100), level: 'INFO', tag: 'AutoStart', msg: 'Watch page entered', videoId: 'v1' },
      {
        ts: at(400),
        level: 'DEBUG',
        tag: 'VideoBinder',
        msg: 'Video element found',
        via: 'observer',
        waitedMs: 300,
        readyState: 0,
      },
      {
        ts: at(450),
        level: 'INFO',
        tag: 'AutoStart',
        msg: 'Settings read',
        videoId: 'v1',
        enabled: true,
        autostartFlag: false,
      },
      {
        ts: at(900),
        level: 'INFO',
        tag: 'Pipeline',
        msg: 'Subtitle pipeline started',
        videoId: 'v1',
        sourceMode: 'auto',
      },
      { ts: at(950), level: 'ERROR', tag: 'Pipeline', msg: 'Subtitle pipeline crashed' },
    ];

    expect(autoStartTrail(entries)).toEqual([
      { atMs: 0, level: 'INFO', tag: 'AutoStart', msg: 'Watch page entered' },
      {
        atMs: 300,
        level: 'DEBUG',
        tag: 'VideoBinder',
        msg: 'Video element found',
        via: 'observer',
        waitedMs: 300,
        readyState: 0,
      },
      {
        atMs: 350,
        level: 'INFO',
        tag: 'AutoStart',
        msg: 'Settings read',
        enabled: true,
        autostartFlag: false,
      },
      {
        atMs: 800,
        level: 'INFO',
        tag: 'Pipeline',
        msg: 'Subtitle pipeline started',
        sourceMode: 'auto',
      },
    ]);
  });

  test('an empty or missing log gives an empty trail', () => {
    expect(autoStartTrail([])).toEqual([]);
    expect(autoStartTrail(undefined)).toEqual([]);
  });
});

describe('pipeline end: pill, error toast or a new telemetry snapshot (D19)', () => {
  const page = (pillText, toasts = []) => ({ pill: { hidden: !pillText, text: pillText }, toasts });

  test('the page shows the end with a Synced pill or a new pipeline error toast', () => {
    expect(pipelineEndedOnPage(page('Cache ✓ 34 cues Synced 34 cues'))).toBe(true);
    expect(pipelineEndedOnPage(page('', [{ id: 'translation-failed', seen: false }]))).toBe(true);
    // A toast that was on screen before the run, a hidden pill or another toast is not an end.
    expect(pipelineEndedOnPage(page('', [{ id: 'translation-failed', seen: true }]))).toBe(false);
    expect(pipelineEndedOnPage(page('', [{ id: 'resume', seen: false }]))).toBe(false);
    expect(pipelineEndedOnPage(page('Extract ✓ 34 cues Translating...'))).toBe(false);
    expect(pipelineEndedOnPage(null)).toBe(false);
  });

  test('only a COMPLETE or ERROR snapshot written after the run started ends the wait', () => {
    expect(isNewTerminalSnapshot({ stage: 'COMPLETE', updatedAt: 2000 }, 1000)).toBe(true);
    expect(isNewTerminalSnapshot({ stage: 'ERROR', updatedAt: 2000 }, 1000)).toBe(true);
    expect(isNewTerminalSnapshot({ stage: 'COMPLETE', updatedAt: 1000 }, 1000)).toBe(false);
    expect(isNewTerminalSnapshot({ stage: 'TRANSLATE', updatedAt: 2000 }, 1000)).toBe(false);
    expect(isNewTerminalSnapshot(null, 0)).toBe(false);
    // Snapshot time unreadable before the run: the telemetry path is off.
    expect(isNewTerminalSnapshot({ stage: 'COMPLETE', updatedAt: 2000 }, Infinity)).toBe(false);
  });

  test('summarizes the copy written last, with the cue count the pill would show', () => {
    const local = {
      stage: 'COMPLETE',
      mode: 'cache',
      updatedAt: 3000,
      sink: { syncedCues: 34, totalCues: 34 },
    };
    const session = { stage: 'TRANSLATE', updatedAt: 2000, coalescer: { coalescedCount: 30 } };
    expect(summarizeSnapshot(local, session)).toEqual({
      stage: 'COMPLETE',
      mode: 'cache',
      updatedAt: 3000,
      cues: 34,
      failureReason: null,
    });
    expect(summarizeSnapshot(null, { ...session, updatedAt: 4000 })).toEqual({
      stage: 'TRANSLATE',
      mode: null,
      updatedAt: 4000,
      cues: 30,
      failureReason: null,
    });
    expect(
      summarizeSnapshot(
        { stage: 'ERROR', updatedAt: 1, error: { failureReason: 'NO_API_KEYS' } },
        null
      )
    ).toMatchObject({ stage: 'ERROR', failureReason: 'NO_API_KEYS', cues: 0 });
    expect(summarizeSnapshot(null, null)).toBe(null);
  });
});

describe('last page load of a video in the session log (D19)', () => {
  const at = (ms) => new Date(Date.UTC(2026, 11, 21, 3, 0, 0, ms)).toISOString();
  const entry = (ms, tag, msg, videoId = 'v1') => ({
    ts: at(ms),
    level: 'INFO',
    tag,
    msg,
    videoId,
  });

  test('reads the last load: entry time and whether auto-start reached the pipeline', () => {
    const entries = [
      entry(0, 'AutoStart', 'Watch page entered'),
      entry(5, 'AutoStart', 'Cached translation found; starting the pipeline'),
      entry(6, 'Pipeline', 'Subtitle pipeline started'),
      entry(500, 'AutoStart', 'Watch page entered'),
      entry(560, 'AutoStart', 'Settings read'),
    ];
    // The earlier load's cache hit does not count for the last one.
    expect(lastPageLoad(entries, 'v1')).toEqual({
      enteredAt: Date.parse(at(500)),
      cacheHit: false,
      pipelineStarted: false,
    });
    entries.push(
      entry(600, 'AutoStart', 'Cached translation found; starting the pipeline'),
      entry(601, 'Pipeline', 'Subtitle pipeline started')
    );
    expect(lastPageLoad(entries, 'v1')).toMatchObject({ cacheHit: true, pipelineStarted: true });
  });

  test('ignores other videos; no load gives null', () => {
    const entries = [
      entry(0, 'AutoStart', 'Watch page entered'),
      entry(10, 'AutoStart', 'Watch page entered', 'v2'),
      entry(20, 'Pipeline', 'Subtitle pipeline started', 'v2'),
    ];
    expect(lastPageLoad(entries, 'v1')).toEqual({
      enteredAt: Date.parse(at(0)),
      cacheHit: false,
      pipelineStarted: false,
    });
    expect(lastPageLoad(entries, 'v3')).toBe(null);
    expect(lastPageLoad(undefined, 'v1')).toBe(null);
  });
});
