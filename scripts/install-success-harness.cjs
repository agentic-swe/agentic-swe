#!/usr/bin/env node
/**
 * AE-043f: install-success harness.
 *
 * Runs the installer from this checkout (install.sh, or install.ps1 on Windows) at a pinned
 * release ref with its SHA-256, then `agentic-swe setup` and `agentic-swe doctor --json` in a
 * fresh git repository. Every attempt gets its own temporary HOME, install directory, bin
 * directory, and npm cache. It writes a dated report (JSON + markdown) with the success rate and
 * one classified failure per failed attempt: download, checksum, node_version, setup, or doctor
 * (unknown when the output matches none of them).
 *
 * Usage:
 *   node scripts/install-success-harness.cjs [--ref <tag> --sha256 <hex>] [--attempts <n>]
 *        [--host <name>] [--out-dir <dir>] [--record <file>] [--json]
 *   node scripts/install-success-harness.cjs --replay <recording.json> [--out-dir <dir>] [--json]
 *   node scripts/install-success-harness.cjs --self-test [--fixtures <dir>]
 *
 * Without --ref, the ref and checksum are the defaults pinned in this platform's installer.
 * --ref needs --sha256 (the archive this platform's installer downloads: .tar.gz or .zip).
 * --record saves each step's exit status and output (temporary paths replaced) for --replay.
 * --self-test replays every recording under test/fixtures/install-harness and checks the
 * classification each one expects.
 *
 * A live run downloads the release archive and its npm dependencies (that is what it measures).
 * On Windows, install.ps1 adds its bin directory to the user PATH; run live mode there only on a
 * throwaway machine such as a CI runner.
 *
 * Exit 0 when every attempt succeeds, 1 when any fails, 2 on usage errors.
 */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { minimalChildEnv } = require('./lib/shared/child-env.cjs');
const { readPin } = require('./distribution-health.cjs');

const ROOT = path.resolve(__dirname, '..');
const DEFAULT_OUT_DIR = path.join('docs', 'evidence', 'install-success');
const DEFAULT_FIXTURES = path.join(ROOT, 'test', 'fixtures', 'install-harness');
const DEFAULT_ATTEMPTS = 3;
const MAX_ATTEMPTS = 10;
const DEFAULT_HOST = 'codex';
const FAILURE_CLASSES = ['download', 'checksum', 'node_version', 'setup', 'doctor', 'unknown'];
const SHA256_RE = /^[0-9a-f]{64}$/;
const REF_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/;
const HOST_RE = /^[a-z][a-z-]{0,31}$/;
const RECORD_KEEP = 3000;
const TIMEOUT_MS = { install: 15 * 60_000, setup: 15 * 60_000, doctor: 2 * 60_000 };
/** Non-secret variables Windows children need to start (PowerShell, npm, git). */
const WINDOWS_ENV = ['SystemRoot', 'SystemDrive', 'ComSpec', 'PATHEXT', 'WINDIR', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramData', 'APPDATA', 'LOCALAPPDATA', 'PSModulePath'];

/** v3.4.0 doctor checks carry no code; these names map to the codes later versions print. */
const LEGACY_DOCTOR_CODES = { 'Node.js': 'DOCTOR_NODE_VERSION' };

/**
 * Installer failure messages, most specific first. Each `re` must match text that install.sh or
 * install.ps1 prints (test/install-success-harness.test.js checks the installers still say it).
 */
const INSTALL_FAILURES = [
  { re: /requires Node\.js 22\.13 or newer \(found/, cls: 'node_version', code: 'INSTALL_NODE_TOO_OLD' },
  { re: /requires Node\.js 22\.13 or newer/, cls: 'node_version', code: 'INSTALL_NODE_MISSING' },
  { re: /npm must be available with Node\.js/, cls: 'node_version', code: 'INSTALL_NPM_MISSING' },
  { re: /SHA-256 mismatch/, cls: 'checksum', code: 'INSTALL_CHECKSUM_MISMATCH' },
  { re: /sha256sum or shasum is required/, cls: 'checksum', code: 'INSTALL_CHECKSUM_TOOL_MISSING' },
  { re: /curl and tar are required/, cls: 'download', code: 'INSTALL_TOOLS_MISSING' },
  { re: /not an Agentic SWE tool release/i, cls: 'download', code: 'INSTALL_ARCHIVE_INVALID' },
  { re: /npm install failed/, cls: 'download', code: 'INSTALL_DEPS_FAILED' },
];
const INSTALL_STAGE_MARKERS = [
  { re: /Installing runtime dependencies/, cls: 'download', code: 'INSTALL_DEPS_FAILED' },
  { re: /Downloading Agentic SWE/, cls: 'download', code: 'INSTALL_DOWNLOAD_FAILED' },
];

class HarnessError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function installerFor(platform, root = ROOT) {
  if (platform === 'win32') {
    const file = path.join(root, 'install.ps1');
    return { name: 'install.ps1', file, cmd: 'powershell', args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file] };
  }
  const file = path.join(root, 'install.sh');
  return { name: 'install.sh', file, cmd: 'bash', args: [file] };
}

function parseArgs(argv) {
  const opts = { attempts: DEFAULT_ATTEMPTS, host: DEFAULT_HOST, outDir: DEFAULT_OUT_DIR, json: false };
  const value = (i, flag) => {
    const v = argv[i + 1];
    if (v == null || v === '' || v.startsWith('--')) throw new HarnessError('USAGE', `${flag} needs a value`);
    return v;
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--json') opts.json = true;
    else if (a === '--self-test') opts.selfTest = true;
    else if (a === '--ref') opts.ref = value(i++, a);
    else if (a === '--sha256') opts.sha256 = value(i++, a).toLowerCase();
    else if (a === '--attempts') opts.attempts = Number(value(i++, a));
    else if (a === '--host') opts.host = value(i++, a);
    else if (a === '--out-dir') opts.outDir = value(i++, a);
    else if (a === '--record') opts.record = value(i++, a);
    else if (a === '--replay') opts.replay = value(i++, a);
    else if (a === '--fixtures') opts.fixtures = value(i++, a);
    else throw new HarnessError('USAGE', `unknown option ${a}`);
  }
  if (!Number.isInteger(opts.attempts) || opts.attempts < 1 || opts.attempts > MAX_ATTEMPTS) {
    throw new HarnessError('USAGE', `--attempts must be an integer from 1 to ${MAX_ATTEMPTS}`);
  }
  if (!HOST_RE.test(opts.host)) throw new HarnessError('USAGE', `--host ${opts.host} is not a host name`);
  if (opts.ref != null && !REF_RE.test(opts.ref)) throw new HarnessError('USAGE', `--ref ${opts.ref} is not a git ref`);
  if (opts.ref != null && opts.sha256 == null) throw new HarnessError('PIN_REQUIRED', '--ref needs --sha256: the harness only installs a pinned, checksummed archive');
  if (opts.sha256 != null && opts.ref == null) throw new HarnessError('USAGE', '--sha256 needs --ref');
  if (opts.sha256 != null && !SHA256_RE.test(opts.sha256)) throw new HarnessError('USAGE', '--sha256 must be 64 hexadecimal characters');
  const modes = [opts.selfTest, opts.replay, opts.ref != null || opts.record].filter(Boolean).length;
  if (modes > 1) throw new HarnessError('USAGE', '--self-test, --replay, and a live run (--ref/--record) are separate modes');
  return opts;
}

/** The ref and checksum pinned in the installer this platform runs. */
function defaultPin(platform, root = ROOT) {
  const inst = installerFor(platform, root);
  const pin = readPin(inst.name, fs.readFileSync(inst.file, 'utf8'));
  return { ref: pin.ref, sha256: pin.sha256 };
}

function firstLine(text, re) {
  const line = String(text || '').split(/\r?\n/).find((l) => re.test(l));
  return line ? line.trim().slice(0, 300) : '';
}

function failure(cls, code, stage, detail) {
  return { class: cls, code, stage, detail: detail || '' };
}

function timedOut(step) {
  return step.error === 'ETIMEDOUT' || step.signal === 'SIGTERM';
}

/**
 * Classify the installer step. `null` means it installed, verified the expected checksum, and
 * left the CLI entry point and launcher in place.
 */
function classifyInstall(step, sha256) {
  if (step.error === 'ENOENT') return failure('unknown', 'INSTALL_SPAWN_FAILED', 'install', 'installer shell not found');
  if (timedOut(step)) return failure('unknown', 'INSTALL_TIMEOUT', 'install', 'installer did not finish');
  const out = `${step.stdout || ''}\n${step.stderr || ''}`;
  if (step.status !== 0) {
    const detail = firstLine(step.stderr, /\S/) || firstLine(step.stdout, /error/i);
    for (const f of INSTALL_FAILURES) if (f.re.test(out)) return failure(f.cls, f.code, 'install', firstLine(out, f.re) || detail);
    for (const m of INSTALL_STAGE_MARKERS) if (m.re.test(out)) return failure(m.cls, m.code, 'install', detail);
    return failure('unknown', 'INSTALL_FAILED', 'install', detail);
  }
  if (!new RegExp(`Verified SHA-256 ${sha256}\\b`, 'i').test(out)) {
    return failure('checksum', 'INSTALL_CHECKSUM_NOT_VERIFIED', 'install', firstLine(out, /not verified|warning/i) || 'no "Verified SHA-256" line for the expected checksum');
  }
  if (!step.files || !step.files.entry) return failure('unknown', 'INSTALL_ENTRY_MISSING', 'install', 'bin/agentic-swe.cjs is missing from the install directory');
  if (!step.files.launcher) return failure('unknown', 'INSTALL_LAUNCHER_MISSING', 'install', 'no agentic-swe launcher in the bin directory');
  return null;
}

function classifySetup(step) {
  if (timedOut(step)) return failure('setup', 'SETUP_TIMEOUT', 'setup', 'setup did not finish');
  if (step.status === 0) return null;
  const out = `${step.stdout || ''}\n${step.stderr || ''}`;
  const coded = /^\s*code: (SETUP_[A-Z0-9_]+)/m.exec(out);
  return failure('setup', coded ? coded[1] : 'SETUP_FAILED', 'setup', firstLine(out, /^error:/) || firstLine(step.stderr, /\S/));
}

function doctorCode(check) {
  if (check.code) return check.code;
  if (LEGACY_DOCTOR_CODES[check.name]) return LEGACY_DOCTOR_CODES[check.name];
  return `DOCTOR_${String(check.name || 'check').toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '')}`;
}

/**
 * Classify `doctor --json` after setup: it must exit 0, report ok, pass every required check,
 * and find the install manifest setup writes.
 */
function classifyDoctor(step) {
  if (timedOut(step)) return failure('doctor', 'DOCTOR_TIMEOUT', 'doctor', 'doctor did not finish');
  let report;
  try {
    report = JSON.parse(step.stdout);
  } catch {
    return failure('doctor', 'DOCTOR_OUTPUT_INVALID', 'doctor', firstLine(`${step.stderr || ''}\n${step.stdout || ''}`, /\S/) || 'doctor --json printed no JSON');
  }
  const checks = Array.isArray(report.checks) ? report.checks : [];
  const required = checks.find((c) => c.level === 'required' && !c.ok);
  if (required) return failure('doctor', doctorCode(required), 'doctor', `${required.name}: ${required.detail}`);
  if (step.status !== 0 || report.ok !== true) return failure('doctor', 'DOCTOR_NOT_OK', 'doctor', `exit ${step.status}, ok=${report.ok}`);
  const manifest = checks.find((c) => doctorCode(c) === 'DOCTOR_INSTALL_MANIFEST');
  if (!manifest || !manifest.ok) return failure('doctor', 'DOCTOR_INSTALL_MANIFEST', 'doctor', manifest ? `Install manifest: ${manifest.detail}` : 'no install manifest check');
  return null;
}

/**
 * One attempt: install → setup → doctor, stopping at the first failure.
 * `exec(step)` runs (or replays) a step and returns { status, stdout, stderr, signal, error, files? }.
 */
function runAttempt(exec, sha256) {
  const steps = {};
  steps.install = exec('install');
  let f = classifyInstall(steps.install, sha256);
  if (!f) {
    steps.setup = exec('setup');
    f = classifySetup(steps.setup);
  }
  if (!f) {
    steps.doctor = exec('doctor');
    f = classifyDoctor(steps.doctor);
  }
  return { ok: !f, failure: f, steps };
}

function utcDate(now) {
  return now.toISOString().slice(0, 10);
}

function buildReport({ ref, sha256, installer, host, platform, attempts, now, source }) {
  const byClass = Object.fromEntries(FAILURE_CLASSES.map((c) => [c, 0]));
  for (const a of attempts) if (a.failure) byClass[a.failure.class] += 1;
  const succeeded = attempts.filter((a) => a.ok).length;
  return {
    schema_version: 1,
    kind: 'install-success-report',
    date: utcDate(now),
    generated_at: now.toISOString(),
    source,
    ref,
    sha256,
    installer,
    host,
    platform,
    summary: {
      attempts: attempts.length,
      succeeded,
      failed: attempts.length - succeeded,
      success_rate: attempts.length ? Number((succeeded / attempts.length).toFixed(4)) : 0,
      failures_by_class: byClass,
    },
    attempts: attempts.map((a, i) => ({ attempt: i + 1, ok: a.ok, failure: a.failure })),
  };
}

function mdCell(text) {
  return String(text || '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

function renderMarkdown(report) {
  const s = report.summary;
  const p = report.platform;
  const lines = [
    `# Install success: ${report.ref} on ${p.os}-${p.arch} (${report.date})`,
    '',
    `Generated by \`scripts/install-success-harness.cjs\` (${report.source}). Each attempt ran \`${report.installer}\` with the pinned ref and SHA-256, then \`agentic-swe setup --host ${report.host} --yes\` and \`agentic-swe doctor --json\` in a new git repository, with its own temporary HOME, install directory, and npm cache.`,
    '',
    '| Field | Value |',
    '|---|---|',
    `| Ref | \`${report.ref}\` |`,
    `| SHA-256 | \`${report.sha256}\` |`,
    `| Installer | \`${report.installer}\` |`,
    `| Platform | ${p.os} ${p.arch}, Node.js ${p.node} |`,
    `| Result | ${s.succeeded} of ${s.attempts} attempts succeeded |`,
    '',
    '## Failures by class',
    '',
    '| Class | Attempts |',
    '|---|---|',
    ...FAILURE_CLASSES.map((c) => `| ${c} | ${s.failures_by_class[c]} |`),
    '',
    '## Attempts',
    '',
    '| Attempt | Result | Stage | Code | Detail |',
    '|---|---|---|---|---|',
    ...report.attempts.map((a) =>
      a.ok
        ? `| ${a.attempt} | ok | | | |`
        : `| ${a.attempt} | failed | ${a.failure.stage} | \`${a.failure.code}\` | ${mdCell(a.failure.detail)} |`,
    ),
    '',
    'A failed attempt stops at its first failing step. Classes: download (archive or npm dependencies), checksum (mismatch or not verified), node_version (Node.js or npm missing or too old), setup (`setup` exited non-zero; code from its `code:` line, else `SETUP_FAILED`), doctor (a required check failed, or no install manifest), unknown (none of these).',
    '',
  ];
  return lines.join('\n');
}

function reportBaseName(report) {
  return `install-success-${report.date}-${report.platform.os}-${report.platform.arch}`;
}

function writeReport(report, outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  let name = reportBaseName(report);
  let n = 2;
  while (fs.existsSync(path.join(outDir, `${name}.json`))) {
    name = `${reportBaseName(report)}-${n}`;
    n += 1;
  }
  const base = path.join(outDir, name);
  fs.writeFileSync(`${base}.json`, `${JSON.stringify(report, null, 2)}\n`);
  fs.writeFileSync(`${base}.md`, renderMarkdown(report));
  return { json: `${base}.json`, md: `${base}.md` };
}

/** Replace machine-specific paths so recordings and reports name no local directories. */
function makeRedactor(pairs) {
  const sorted = pairs.filter(([from]) => from && from.length > 1).sort((a, b) => b[0].length - a[0].length);
  return (text) => {
    let out = String(text == null ? '' : text);
    for (const [from, to] of sorted) out = out.split(from).join(to);
    return out;
  };
}

function trimMiddle(text) {
  if (text.length <= RECORD_KEEP * 2) return text;
  return `${text.slice(0, RECORD_KEEP)}\n[... ${text.length - RECORD_KEEP * 2} characters omitted ...]\n${text.slice(-RECORD_KEEP)}`;
}

function childEnv(platform, layout) {
  const extra = {
    PATH: `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH || ''}`,
    HOME: layout.home,
    TMPDIR: layout.tmp,
    AGENTIC_SWE_HOME: layout.installDir,
    AGENTIC_SWE_BIN_DIR: layout.binDir,
    npm_config_cache: layout.npmCache,
    npm_config_userconfig: path.join(layout.home, '.npmrc'),
    npm_config_update_notifier: 'false',
    GIT_CONFIG_NOSYSTEM: '1',
  };
  if (platform === 'win32') {
    for (const k of WINDOWS_ENV) if (process.env[k] != null) extra[k] = process.env[k];
    Object.assign(extra, { USERPROFILE: layout.home, TEMP: layout.tmp, TMP: layout.tmp });
  }
  return minimalChildEnv(extra);
}

function attemptLayout(dir) {
  const layout = {
    dir,
    home: path.join(dir, 'home'),
    tmp: path.join(dir, 'tmp'),
    npmCache: path.join(dir, 'npm-cache'),
    installDir: path.join(dir, 'home', '.local', 'share', 'agentic-swe'),
    binDir: path.join(dir, 'home', '.local', 'bin'),
    project: path.join(dir, 'project'),
  };
  for (const d of [layout.home, layout.tmp, layout.npmCache, layout.project]) fs.mkdirSync(d, { recursive: true });
  return layout;
}

function spawnStep(cmd, args, opts) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', input: '', maxBuffer: 64 * 1024 * 1024, windowsHide: true, ...opts });
  return {
    status: r.status,
    signal: r.signal || null,
    error: r.error ? r.error.code || String(r.error.message) : null,
    stdout: r.stdout || '',
    stderr: r.stderr || '',
  };
}

/** Live attempt in a fresh temporary directory; returns the attempt and its redacted recording. */
function liveAttempt({ platform, ref, sha256, host, root = ROOT }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentic-swe-install-'));
  try {
    const layout = attemptLayout(dir);
    const env = childEnv(platform, layout);
    const inst = installerFor(platform, root);
    const git = spawnStep('git', ['init', '-q'], { cwd: layout.project, env });
    if (git.status !== 0) throw new HarnessError('PREP_FAILED', `git init failed: ${git.stderr || git.error}`);
    const cli = path.join(layout.installDir, 'bin', 'agentic-swe.cjs');
    const exec = (step) => {
      if (step === 'install') {
        const r = spawnStep(inst.cmd, inst.args, {
          cwd: layout.dir,
          env: { ...env, AGENTIC_SWE_REF: ref, AGENTIC_SWE_SHA256: sha256 },
          timeout: TIMEOUT_MS.install,
        });
        const launcher = platform === 'win32' ? 'agentic-swe.cmd' : 'agentic-swe';
        r.files = { entry: fs.existsSync(cli), launcher: fs.existsSync(path.join(layout.binDir, launcher)) };
        return r;
      }
      if (step === 'setup') return spawnStep(process.execPath, [cli, 'setup', '--host', host, '--yes'], { cwd: layout.project, env, timeout: TIMEOUT_MS.setup });
      return spawnStep(process.execPath, [cli, 'doctor', '--json'], { cwd: layout.project, env, timeout: TIMEOUT_MS.doctor });
    };
    const attempt = runAttempt(exec, sha256);
    const redact = makeRedactor([
      [fs.realpathSync(dir), '$ATTEMPT'],
      [dir, '$ATTEMPT'],
      [root, '$PACK'],
      [os.homedir(), '$USER_HOME'],
    ]);
    const steps = {};
    for (const [name, s] of Object.entries(attempt.steps)) {
      steps[name] = { ...s, stdout: name === 'doctor' ? redact(s.stdout) : trimMiddle(redact(s.stdout)), stderr: trimMiddle(redact(s.stderr)) };
    }
    if (attempt.failure) attempt.failure.detail = redact(attempt.failure.detail);
    return { attempt, recording: { steps } };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

function platformInfo(platform = process.platform) {
  return { os: platform, arch: process.arch, node: process.versions.node };
}

function runLive({ ref, sha256, attempts, host, platform = process.platform, now = new Date(), root = ROOT }) {
  const results = [];
  const recordings = [];
  for (let i = 0; i < attempts; i += 1) {
    const { attempt, recording } = liveAttempt({ platform, ref, sha256, host, root });
    results.push(attempt);
    recordings.push(recording);
  }
  const report = buildReport({
    ref, sha256, installer: installerFor(platform, root).name, host, platform: platformInfo(platform), attempts: results, now, source: 'live',
  });
  const recording = {
    kind: 'install-harness-recording',
    recorded_at: now.toISOString(),
    note: 'Recorded by scripts/install-success-harness.cjs --record (temporary paths replaced).',
    ref, sha256, installer: report.installer, host, platform: report.platform,
    attempts: recordings,
  };
  return { report, recording };
}

/** Rebuild a report from a recording: classification only, no processes. */
function replay(recording, { now, source } = {}) {
  if (!recording || recording.kind !== 'install-harness-recording' || !Array.isArray(recording.attempts)) {
    throw new HarnessError('RECORDING_INVALID', 'not an install-harness recording');
  }
  const attempts = recording.attempts.map((rec) => {
    const exec = (step) => {
      const s = rec.steps && rec.steps[step];
      if (!s) throw new HarnessError('RECORDING_INVALID', `recording has no ${step} step where one was needed`);
      return s;
    };
    return runAttempt(exec, recording.sha256);
  });
  return buildReport({
    ref: recording.ref,
    sha256: recording.sha256,
    installer: recording.installer,
    host: recording.host,
    platform: recording.platform,
    attempts,
    now: now || new Date(recording.recorded_at),
    source: source || 'replay',
  });
}

/** Replays every recording in `dir` and compares the result with its `expect` block. */
function selfTest(dir = DEFAULT_FIXTURES) {
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
  const cases = files.map((file) => {
    const recording = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
    const want = recording.expect || {};
    let got;
    try {
      const report = replay(recording);
      got = report.attempts.map((a) => (a.ok ? 'ok' : `${a.failure.class}:${a.failure.code}`));
    } catch (err) {
      got = [`error:${err.code || err.message}`];
    }
    const expected = Array.isArray(want.attempts) ? want.attempts : [];
    return { file, expected, got, pass: expected.length > 0 && JSON.stringify(expected) === JSON.stringify(got) };
  });
  return { ok: cases.length > 0 && cases.every((c) => c.pass), cases };
}

function printSummary(report, written) {
  const s = report.summary;
  console.log(`install-success-harness: ${s.succeeded}/${s.attempts} attempts succeeded (${report.ref}, ${report.installer}, ${report.platform.os}-${report.platform.arch})`);
  for (const a of report.attempts) {
    console.log(`  attempt ${a.attempt}: ${a.ok ? 'ok' : `FAIL ${a.failure.class} ${a.failure.code} — ${a.failure.detail}`}`);
  }
  if (written) console.log(`  report: ${written.json}\n  report: ${written.md}`);
  if (process.env.GITHUB_ACTIONS === 'true') {
    for (const a of report.attempts.filter((x) => !x.ok)) {
      console.log(`::error title=${a.failure.code}::attempt ${a.attempt} (${a.failure.class}): ${a.failure.detail}`);
    }
  }
}

function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`install-success-harness: ${err.code} ${err.message}`);
    console.error('usage: node scripts/install-success-harness.cjs [--ref <tag> --sha256 <hex>] [--attempts <n>] [--host <name>] [--out-dir <dir>] [--record <file>] [--json] | --replay <file> | --self-test');
    process.exit(2);
  }
  try {
    if (opts.selfTest) {
      const r = selfTest(opts.fixtures ? path.resolve(opts.fixtures) : DEFAULT_FIXTURES);
      if (opts.json) console.log(JSON.stringify(r, null, 2));
      else {
        console.log(`install-success-harness self-test: ${r.ok ? 'OK' : 'FAIL'} (${r.cases.length} recordings)`);
        for (const c of r.cases) console.log(`  ${c.pass ? 'ok  ' : 'FAIL'} ${c.file}: expected ${c.expected.join(', ')}; got ${c.got.join(', ')}`);
      }
      process.exit(r.ok ? 0 : 1);
    }
    let report;
    if (opts.replay) {
      const file = path.resolve(opts.replay);
      report = replay(JSON.parse(fs.readFileSync(file, 'utf8')), { now: new Date(), source: `replay of ${path.basename(file)}` });
    } else {
      const pin = opts.ref ? { ref: opts.ref, sha256: opts.sha256 } : defaultPin(process.platform);
      const live = runLive({ ...pin, attempts: opts.attempts, host: opts.host });
      report = live.report;
      if (opts.record) fs.writeFileSync(path.resolve(opts.record), `${JSON.stringify(live.recording, null, 2)}\n`);
    }
    const written = writeReport(report, path.resolve(opts.outDir));
    if (opts.json) console.log(JSON.stringify(report, null, 2));
    else printSummary(report, written);
    process.exit(report.summary.failed === 0 ? 0 : 1);
  } catch (err) {
    console.error(`install-success-harness: FAIL code=${err.code || 'ERROR'} ${err.message}`);
    process.exit(1);
  }
}

if (require.main === module) main();

module.exports = {
  DEFAULT_OUT_DIR,
  FAILURE_CLASSES,
  INSTALL_FAILURES,
  INSTALL_STAGE_MARKERS,
  HarnessError,
  buildReport,
  classifyDoctor,
  classifyInstall,
  classifySetup,
  defaultPin,
  installerFor,
  makeRedactor,
  parseArgs,
  renderMarkdown,
  replay,
  reportBaseName,
  runAttempt,
  runLive,
  selfTest,
  writeReport,
};
