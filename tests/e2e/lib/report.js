// Machine-readable E2E run report (Rule 9 / Rule 6 of CLAUDE.md).
//
// Per run:   logs/e2e/<runId>/events.jsonl       one JSON object per line
//            logs/e2e/<runId>/*.png               device screenshots (Android)
//            logs/e2e/<runId>/<scenario>-yousub-logs.jsonl   the extension's own session logs
// Latest:    logs/e2e-latest.json                 run summary (status, scenarios, failures)
//            logs/e2e-latest.jsonl                copy of the latest events.jsonl
// Rotation:  only the newest KEEP_RUNS run folders are kept.
//
// Every line is redacted (provider keys never reach disk) and the shape is
// {"ts","level","tag","msg", ...fields}, the same as the extension's JSONL logs.
import fs from 'node:fs';
import path from 'node:path';
import { redactSecrets } from './secrets.js';

export const KEEP_RUNS = 10;
const RESERVED = new Set(['ts', 'level', 'tag', 'msg']);

/**
 * Build one log entry. Fields never override ts/level/tag/msg.
 * @returns {{ts:string, level:string, tag:string, msg:string}}
 */
export function makeLogEntry(level, tag, msg, fields = {}, now = new Date()) {
  const entry = { ts: now.toISOString(), level, tag, msg: String(msg) };
  for (const [key, value] of Object.entries(fields || {})) {
    if (!RESERVED.has(key) && value !== undefined) entry[key] = value;
  }
  return entry;
}

/**
 * Summarize scenario results.
 * @param {Array<{status:string, assertions:number}>} scenarios
 */
export function summarizeScenarios(scenarios) {
  const totals = { scenarios: scenarios.length, passed: 0, failed: 0, skipped: 0, assertions: 0 };
  for (const s of scenarios) {
    if (s.status === 'passed') totals.passed += 1;
    else if (s.status === 'skipped') totals.skipped += 1;
    else totals.failed += 1;
    totals.assertions += s.assertions || 0;
  }
  const status = totals.failed > 0 ? 'failed' : totals.passed > 0 ? 'passed' : 'skipped';
  return { status, totals };
}

/** Run id such as 20261218-101500-android (UTC, sortable). */
export function makeRunId(platform, now = new Date()) {
  const stamp = now
    .toISOString()
    .replace(/[-:]/g, '')
    .replace('T', '-')
    .replace(/\.\d+Z$/, '');
  return `${stamp}-${platform}`;
}

export class RunReport {
  constructor({ repoRoot, platform, secrets = [], keepRuns = KEEP_RUNS }) {
    this.platform = platform;
    this.secrets = secrets;
    this.keepRuns = keepRuns;
    this.logsDir = path.join(repoRoot, 'logs');
    this.runId = makeRunId(platform);
    this.runDir = path.join(this.logsDir, 'e2e', this.runId);
    fs.mkdirSync(this.runDir, { recursive: true });
    this.eventsPath = path.join(this.runDir, 'events.jsonl');
    fs.writeFileSync(this.eventsPath, '', 'utf8');
    this.startedAt = new Date();
    this.scenarios = [];
    this.current = null;
  }

  addSecret(value) {
    if (typeof value === 'string' && value.length >= 8) this.secrets.push(value);
  }

  redact(value) {
    return redactSecrets(value, this.secrets);
  }

  log(level, tag, msg, fields = {}) {
    const scenario = this.current ? { scenario: this.current.id } : {};
    const entry = makeLogEntry(level, tag, msg, { ...scenario, ...fields });
    const line = this.redact(entry);
    fs.appendFileSync(this.eventsPath, `${line}\n`, 'utf8');
    if (level !== 'DEBUG') {
      const extra = fields && Object.keys(fields).length ? ` ${this.redact(fields)}` : '';
      console.log(`[e2e] ${level.padEnd(5)} ${tag}: ${this.redact(msg)}${extra.slice(0, 400)}`);
    }
    return entry;
  }

  startScenario(id, title) {
    this.current = {
      id,
      title,
      status: 'running',
      assertions: 0,
      failures: [],
      started: Date.now(),
    };
    this.log('INFO', 'Scenario', `START ${id}: ${title}`);
  }

  /**
   * Record an assertion. Returns `ok` so callers can branch on it.
   * @param {string} name
   * @param {boolean} ok
   * @param {{expected?: unknown, actual?: unknown}} [detail]
   */
  check(name, ok, detail = {}) {
    if (!this.current) throw new Error('check() outside a scenario');
    this.current.assertions += 1;
    const fields = { assertion: name, expected: detail.expected, actual: detail.actual };
    if (ok) {
      this.log('INFO', 'Assert', `PASS ${name}`, fields);
    } else {
      this.current.failures.push(JSON.parse(this.redact(fields)));
      this.log('ERROR', 'Assert', `FAIL ${name}`, fields);
    }
    return Boolean(ok);
  }

  skip(reason) {
    if (this.current) this.current.skipReason = reason;
    this.log('WARN', 'Scenario', `SKIP ${this.current?.id}: ${reason}`);
  }

  endScenario(error) {
    const s = this.current;
    if (!s) return;
    if (error) {
      s.failures.push(
        JSON.parse(
          this.redact({
            assertion: 'scenario completed without an exception',
            error: String(error.message || error),
            lastValue: error.lastValue,
            lastError: error.lastError,
          })
        )
      );
      this.log('ERROR', 'Scenario', `ERROR ${s.id}: ${error.message || error}`, {
        stack: String(error.stack || '')
          .split('\n')
          .slice(0, 6)
          .join(' | '),
        lastValue: error.lastValue,
        lastError: error.lastError,
      });
    }
    s.status = s.failures.length ? 'failed' : s.skipReason ? 'skipped' : 'passed';
    s.durationMs = Date.now() - s.started;
    this.scenarios.push({
      id: s.id,
      title: s.title,
      status: s.status,
      durationMs: s.durationMs,
      assertions: s.assertions,
      skipReason: s.skipReason,
      failures: s.failures,
    });
    this.log(
      s.status === 'failed' ? 'ERROR' : 'INFO',
      'Scenario',
      `${s.status.toUpperCase()} ${s.id}`,
      {
        durationMs: s.durationMs,
        assertions: s.assertions,
      }
    );
    this.current = null;
  }

  artifactPath(name) {
    return path.join(this.runDir, name.replace(/[^\w.-]+/g, '_'));
  }

  writeJsonl(name, entries) {
    const file = this.artifactPath(name);
    const body = entries.map((e) => this.redact(e)).join('\n');
    fs.writeFileSync(file, body ? `${body}\n` : '', 'utf8');
    return path.relative(path.dirname(this.logsDir), file);
  }

  finish({ environment = {}, setupError = null } = {}) {
    const { status, totals } = summarizeScenarios(this.scenarios);
    const finalStatus = setupError ? 'failed' : status;
    const summary = {
      runId: this.runId,
      platform: this.platform,
      status: finalStatus,
      startedAt: this.startedAt.toISOString(),
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - this.startedAt.getTime(),
      environment,
      setupError: setupError ? String(setupError.message || setupError) : null,
      totals,
      scenarios: this.scenarios,
      logs: {
        events: path.relative(path.dirname(this.logsDir), this.eventsPath).replace(/\\/g, '/'),
        runDir: path.relative(path.dirname(this.logsDir), this.runDir).replace(/\\/g, '/'),
      },
    };
    const json = this.redact(summary);
    fs.writeFileSync(path.join(this.runDir, 'summary.json'), json, 'utf8');
    fs.writeFileSync(path.join(this.logsDir, 'e2e-latest.json'), json, 'utf8');
    fs.copyFileSync(this.eventsPath, path.join(this.logsDir, 'e2e-latest.jsonl'));
    this.rotate();
    return JSON.parse(json);
  }

  rotate() {
    const root = path.join(this.logsDir, 'e2e');
    const runs = fs
      .readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isDirectory() && /^\d{8}-\d{6}-/.test(d.name))
      .map((d) => d.name)
      .sort();
    for (const name of runs.slice(0, Math.max(0, runs.length - this.keepRuns))) {
      fs.rmSync(path.join(root, name), { recursive: true, force: true });
    }
  }
}
