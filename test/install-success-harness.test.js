'use strict';

/**
 * AE-043f: install-success harness. No network: recorded runs are replayed, and the live code
 * path runs against a stub installer in a temporary checkout.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { describe, it } = require('node:test');
const h = require('../scripts/install-success-harness.cjs');

const ROOT = path.resolve(__dirname, '..');
const SCRIPT = path.join(ROOT, 'scripts', 'install-success-harness.cjs');
const FIXTURES = path.join(__dirname, 'fixtures', 'install-harness');
const REPORTS = path.join(ROOT, 'docs', 'evidence', 'install-success');
const WORKFLOW = path.join(ROOT, '.github', 'workflows', 'install-harness.yml');
const SHA = 'a'.repeat(64);
const NOW = new Date('2026-12-06T12:00:00Z');

const read = (p) => fs.readFileSync(p, 'utf8');
const fixtureFiles = fs.readdirSync(FIXTURES).filter((f) => f.endsWith('.json')).sort();
const fixture = (f) => JSON.parse(read(path.join(FIXTURES, f)));
const cli = (args, opts = {}) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', input: '', ...opts });
const step = (over = {}) => ({ status: 0, signal: null, error: null, stdout: '', stderr: '', ...over });
const installed = (over = {}) => step({ stdout: `Downloading Agentic SWE (v9.9.9)...\nVerified SHA-256 ${SHA}\n`, files: { entry: true, launcher: true }, ...over });

describe('recorded runs', () => {
  it('self-test replays every recording to the classification it expects', () => {
    const r = h.selfTest(FIXTURES);
    assert.equal(r.ok, true, JSON.stringify(r.cases.filter((c) => !c.pass), null, 2));
    assert.equal(r.cases.length, fixtureFiles.length);
  });

  it('covers every failure class except unknown, and a success', () => {
    const seen = new Set(fixtureFiles.flatMap((f) => fixture(f).expect.attempts.map((a) => a.split(':')[0])));
    assert.deepEqual([...seen].sort(), ['checksum', 'doctor', 'download', 'node_version', 'ok', 'setup']);
  });

  it('say how they were made and name no machine paths', () => {
    for (const f of fixtureFiles) {
      const rec = fixture(f);
      assert.equal(rec.kind, 'install-harness-recording', f);
      assert.match(rec.source, /^(Recorded live|Assembled|Synthesized)/, f);
      if (rec.platform.os === 'win32') assert.match(rec.source, /^Synthesized/, `${f}: no Windows run was recorded`);
      assert.doesNotMatch(read(path.join(FIXTURES, f)), /\/Users\/|\/home\/runner|\/var\/folders|\/private\/tmp|C:\\\\Users/, f);
    }
  });

  it('the v3.4.0 recording is the default pin failing at setup', () => {
    const rec = fixture('v3.4.0-setup-crash.json');
    assert.deepEqual({ ref: rec.ref, sha256: rec.sha256 }, h.defaultPin('darwin'));
    const report = h.replay(rec);
    assert.equal(report.summary.succeeded, 0);
    assert.match(report.attempts[0].failure.detail, /portableEntries is not a function/);
  });
});

describe('classification', () => {
  it('every installer message the classifier keys on is still printed by an installer', () => {
    const installers = read(path.join(ROOT, 'install.sh')) + read(path.join(ROOT, 'install.ps1'));
    for (const f of [...h.INSTALL_FAILURES, ...h.INSTALL_STAGE_MARKERS]) {
      assert.match(installers, f.re, `${f.code}: no installer prints ${f.re}`);
    }
    for (const name of ['install.sh', 'install.ps1']) assert.match(read(path.join(ROOT, name)), /Verified SHA-256 \$/, name);
  });

  it('install: success needs the expected checksum verified and the CLI in place', () => {
    assert.equal(h.classifyInstall(installed(), SHA), null);
    assert.equal(h.classifyInstall(installed({ stdout: 'warning: download not verified\n' }), SHA).code, 'INSTALL_CHECKSUM_NOT_VERIFIED');
    assert.equal(h.classifyInstall(installed({ stdout: `Verified SHA-256 ${'b'.repeat(64)}\n` }), SHA).code, 'INSTALL_CHECKSUM_NOT_VERIFIED');
    assert.equal(h.classifyInstall(installed({ files: { entry: false, launcher: true } }), SHA).code, 'INSTALL_ENTRY_MISSING');
    assert.equal(h.classifyInstall(installed({ files: { entry: true, launcher: false } }), SHA).code, 'INSTALL_LAUNCHER_MISSING');
    assert.equal(h.classifyInstall(installed({ files: undefined }), SHA).code, 'INSTALL_ENTRY_MISSING');
  });

  it('install: failures map to their class', () => {
    const fail = (stdout, stderr) => h.classifyInstall(step({ status: 1, stdout, stderr }), SHA);
    assert.deepEqual(
      [
        fail('', 'error: Agentic SWE requires Node.js 22.13 or newer: https://nodejs.org/'),
        fail('', 'error: Agentic SWE requires Node.js 22.13 or newer (found v20.1.0)'),
        fail('Downloading Agentic SWE (v1)...\n', 'error: SHA-256 mismatch for x'),
        fail('Downloading Agentic SWE (v1)...\n', 'curl: (6) Could not resolve host: github.com'),
        fail('Downloading Agentic SWE (v1)...\nVerified SHA-256 x\nInstalling runtime dependencies...\n', 'npm error network'),
        fail('', 'error: curl and tar are required'),
        fail('', 'something else'),
      ].map((f) => `${f.class}:${f.code}`),
      [
        'node_version:INSTALL_NODE_MISSING',
        'node_version:INSTALL_NODE_TOO_OLD',
        'checksum:INSTALL_CHECKSUM_MISMATCH',
        'download:INSTALL_DOWNLOAD_FAILED',
        'download:INSTALL_DEPS_FAILED',
        'download:INSTALL_TOOLS_MISSING',
        'unknown:INSTALL_FAILED',
      ],
    );
    assert.equal(h.classifyInstall(step({ status: null, error: 'ENOENT' }), SHA).code, 'INSTALL_SPAWN_FAILED');
    assert.equal(h.classifyInstall(step({ status: null, error: 'ETIMEDOUT', signal: 'SIGTERM' }), SHA).code, 'INSTALL_TIMEOUT');
  });

  it('setup: the printed code wins, else SETUP_FAILED', () => {
    assert.equal(h.classifySetup(step()), null);
    const coded = h.classifySetup(step({ status: 1, stderr: 'error: target is not a git repository\ncode: SETUP_NOT_GIT_REPOSITORY (see docs/troubleshooting.md#setup_not_git_repository)\n' }));
    assert.deepEqual(coded, { class: 'setup', code: 'SETUP_NOT_GIT_REPOSITORY', stage: 'setup', detail: 'error: target is not a git repository' });
    assert.equal(h.classifySetup(step({ status: 1, stderr: 'error: boom\n' })).code, 'SETUP_FAILED');
    assert.equal(h.classifySetup(step({ status: null, error: 'ETIMEDOUT', signal: 'SIGTERM' })).code, 'SETUP_TIMEOUT');
  });

  it('doctor: required checks, ok, and the install manifest; v3.4.0 checks without codes', () => {
    const doc = (checks, extra = {}) => step({ stdout: JSON.stringify({ ok: true, checks, ...extra }) });
    const manifest = { name: 'Install manifest', ok: true, level: 'advisory' };
    assert.equal(h.classifyDoctor(doc([{ name: 'Node.js', ok: true, level: 'required' }, manifest])), null);
    assert.equal(h.classifyDoctor(doc([{ name: 'Node.js', ok: false, level: 'required', detail: 'v20' }, manifest], { ok: false })).code, 'DOCTOR_NODE_VERSION');
    assert.equal(h.classifyDoctor(doc([{ name: 'Pack root', ok: false, level: 'required', detail: 'x' }])).code, 'DOCTOR_PACK_ROOT');
    assert.equal(h.classifyDoctor(doc([{ name: 'Install manifest', ok: false, level: 'advisory', detail: 'p' }])).code, 'DOCTOR_INSTALL_MANIFEST');
    assert.equal(h.classifyDoctor(doc([])).code, 'DOCTOR_INSTALL_MANIFEST');
    assert.equal(h.classifyDoctor(doc([manifest], { ok: false })).code, 'DOCTOR_NOT_OK');
    assert.equal(h.classifyDoctor({ ...doc([manifest]), status: 1 }).code, 'DOCTOR_NOT_OK');
    assert.equal(h.classifyDoctor(step({ stdout: 'not json' })).code, 'DOCTOR_OUTPUT_INVALID');
    assert.equal(h.classifyDoctor(doc([{ code: 'DOCTOR_X', name: 'X', ok: false, level: 'required', detail: 'd' }])).code, 'DOCTOR_X');
    assert.equal(h.classifyDoctor(doc([manifest, { code: 'DOCTOR_SUPPORTED_HOST', name: 'Supported host', ok: false, level: 'advisory' }])), null);
  });

  it('an attempt stops at the first failing step', () => {
    const calls = [];
    const exec = (s) => {
      calls.push(s);
      return s === 'install' ? installed() : step({ status: 1, stderr: 'error: no\n' });
    };
    const a = h.runAttempt(exec, SHA);
    assert.deepEqual(calls, ['install', 'setup']);
    assert.equal(a.ok, false);
    assert.equal(a.failure.stage, 'setup');
  });
});

describe('options', () => {
  it('a ref needs a checksum, and the defaults come from the installer', () => {
    assert.throws(() => h.parseArgs(['--ref', 'v4.0.0']), { code: 'PIN_REQUIRED' });
    assert.throws(() => h.parseArgs(['--sha256', SHA]), { code: 'USAGE' });
    assert.throws(() => h.parseArgs(['--ref', 'v4.0.0', '--sha256', 'abc']), { code: 'USAGE' });
    assert.throws(() => h.parseArgs(['--ref', '$(whoami)', '--sha256', SHA]), { code: 'USAGE' });
    assert.throws(() => h.parseArgs(['--attempts', '0']), { code: 'USAGE' });
    assert.throws(() => h.parseArgs(['--attempts', '11']), { code: 'USAGE' });
    assert.throws(() => h.parseArgs(['--attempts', '1.5']), { code: 'USAGE' });
    assert.throws(() => h.parseArgs(['--host', 'Bad Host']), { code: 'USAGE' });
    assert.throws(() => h.parseArgs(['--self-test', '--replay', 'x']), { code: 'USAGE' });
    assert.throws(() => h.parseArgs(['--replay', 'x', '--record', 'y']), { code: 'USAGE' });
    assert.throws(() => h.parseArgs(['--bogus']), { code: 'USAGE' });
    const d = h.parseArgs([]);
    assert.deepEqual({ attempts: d.attempts, host: d.host, outDir: d.outDir }, { attempts: 3, host: 'codex', outDir: h.DEFAULT_OUT_DIR });
    assert.equal(h.parseArgs(['--ref', 'v4.0.0-rc.1', '--sha256', SHA.toUpperCase()]).sha256, SHA);
    const sh = h.defaultPin('linux');
    const ps = h.defaultPin('win32');
    assert.equal(sh.ref, ps.ref);
    assert.notEqual(sh.sha256, ps.sha256, '.tar.gz and .zip checksums differ');
    assert.equal(h.installerFor('win32').name, 'install.ps1');
    assert.equal(h.installerFor('darwin').name, 'install.sh');
  });

  it('CLI: usage errors exit 2; replay exits 1 on failures and 0 on success; self-test exits 0', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'install-harness-cli-'));
    try {
      assert.equal(cli(['--ref', 'v4.0.0']).status, 2);
      const bad = cli(['--replay', path.join(FIXTURES, 'checksum-mismatch.json'), '--out-dir', tmp, '--json']);
      assert.equal(bad.status, 1, bad.stderr);
      assert.equal(JSON.parse(bad.stdout).attempts[0].failure.code, 'INSTALL_CHECKSUM_MISMATCH');
      const good = cli(['--replay', path.join(FIXTURES, 'success-main-commit.json'), '--out-dir', tmp]);
      assert.equal(good.status, 0, good.stderr);
      assert.match(good.stdout, /1\/1 attempts succeeded/);
      assert.equal(fs.readdirSync(tmp).length, 4, 'two reports, JSON and markdown each');
      const self = cli(['--self-test']);
      assert.equal(self.status, 0, self.stdout + self.stderr);
      assert.match(self.stdout, new RegExp(`self-test: OK \\(${fixtureFiles.length} recordings\\)`));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('reports', () => {
  it('count classes, name files by date and platform, and render markdown', () => {
    const attempts = [
      { ok: true, failure: null },
      { ok: false, failure: { class: 'setup', code: 'SETUP_FAILED', stage: 'setup', detail: 'error: a | b' } },
    ];
    const report = h.buildReport({ ref: 'v9.9.9', sha256: SHA, installer: 'install.sh', host: 'codex', platform: { os: 'linux', arch: 'x64', node: '22.13.0' }, attempts, now: NOW, source: 'live' });
    assert.equal(report.date, '2026-12-06');
    assert.deepEqual(report.summary, {
      attempts: 2, succeeded: 1, failed: 1, success_rate: 0.5,
      failures_by_class: { download: 0, checksum: 0, node_version: 0, setup: 1, doctor: 0, unknown: 0 },
    });
    assert.equal(h.reportBaseName(report), 'install-success-2026-12-06-linux-x64');
    const md = h.renderMarkdown(report);
    assert.match(md, /^# Install success: v9\.9\.9 on linux-x64 \(2026-12-06\)$/m);
    assert.match(md, /\| Result \| 1 of 2 attempts succeeded \|/);
    assert.match(md, /\| 2 \| failed \| setup \| `SETUP_FAILED` \| error: a \\\| b \|/);
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'install-harness-report-'));
    try {
      const w = h.writeReport(report, tmp);
      assert.deepEqual(JSON.parse(read(w.json)), report);
      assert.equal(read(w.md), md);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('committed reports are consistent and their markdown is generated, not edited', () => {
    const jsons = fs.readdirSync(REPORTS).filter((f) => /^install-success-\d{4}-\d{2}-\d{2}-[a-z0-9]+-[a-z0-9]+\.json$/.test(f));
    assert.ok(jsons.length >= 1, 'at least one dated report');
    for (const f of jsons) {
      const r = JSON.parse(read(path.join(REPORTS, f)));
      assert.equal(r.kind, 'install-success-report', f);
      assert.equal(`${h.reportBaseName(r)}.json`, f);
      assert.equal(r.summary.attempts, r.attempts.length, f);
      assert.equal(r.summary.succeeded, r.attempts.filter((a) => a.ok).length, f);
      const sum = Object.values(r.summary.failures_by_class).reduce((a, b) => a + b, 0);
      assert.equal(sum, r.summary.failed, f);
      for (const a of r.attempts.filter((x) => !x.ok)) assert.ok(h.FAILURE_CLASSES.includes(a.failure.class), f);
      assert.equal(read(path.join(REPORTS, f.replace(/\.json$/, '.md'))), h.renderMarkdown(r), `${f}: markdown differs from renderMarkdown`);
      assert.doesNotMatch(read(path.join(REPORTS, f)), /\/Users\/|\/home\/runner|\/var\/folders/, f);
    }
  });

  it('the README documents every code the harness can emit and lists every report', () => {
    const readme = read(path.join(REPORTS, 'README.md'));
    const codes = new Set([...read(SCRIPT).matchAll(/'((?:INSTALL|SETUP|DOCTOR)_[A-Z_]+)'/g)].map((m) => m[1]));
    assert.ok(codes.size >= 15);
    for (const code of codes) assert.ok(readme.includes(`\`${code}\``), `README lacks ${code}`);
    for (const f of fs.readdirSync(REPORTS).filter((x) => /^install-success-.*\.md$/.test(x))) {
      assert.ok(readme.includes(`](${f})`), `README does not link ${f}`);
    }
  });
});

describe('live code path (stub installer, no network)', {
  skip: process.platform === 'win32' ? 'the stub installer is a bash script' : false,
  timeout: 60_000,
}, () => {
  it('runs each attempt in a fresh HOME with a minimal env and redacts temporary paths', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'install-harness-root-'));
    const secret = 'INSTALL_HARNESS_TEST_SECRET';
    process.env[secret] = 'leak';
    try {
      fs.writeFileSync(path.join(root, 'install.sh'), [
        'set -eu',
        'echo "Downloading Agentic SWE ($AGENTIC_SWE_REF)..."',
        'echo "Verified SHA-256 $AGENTIC_SWE_SHA256"',
        'echo "home=$HOME secret=${INSTALL_HARNESS_TEST_SECRET:-unset}"',
        'mkdir -p "$AGENTIC_SWE_HOME/bin" "$AGENTIC_SWE_BIN_DIR"',
        'cat > "$AGENTIC_SWE_HOME/bin/agentic-swe.cjs" <<\'EOF\'',
        "const fs = require('node:fs');",
        "if (process.argv[2] === 'setup') { fs.mkdirSync('.agentic-swe'); fs.writeFileSync('.agentic-swe/marker', process.env.HOME); }",
        "else console.log(JSON.stringify({ ok: true, checks: [{ code: 'DOCTOR_INSTALL_MANIFEST', name: 'Install manifest', ok: fs.existsSync('.agentic-swe/marker'), level: 'advisory', detail: process.cwd() }] }));",
        'EOF',
        'touch "$AGENTIC_SWE_BIN_DIR/agentic-swe"',
        '',
      ].join('\n'));
      const { report, recording } = h.runLive({ ref: 'v9.9.9', sha256: SHA, attempts: 2, host: 'codex', platform: process.platform, now: NOW, root });
      assert.equal(report.summary.succeeded, 2, JSON.stringify(report.attempts));
      assert.equal(report.source, 'live');
      const install = recording.attempts[0].steps.install;
      assert.match(install.stdout, /^home=\$ATTEMPT\/home secret=unset$/m);
      assert.match(recording.attempts[1].steps.doctor.stdout, /"detail":"\$ATTEMPT\/project"/);
      assert.doesNotMatch(JSON.stringify(recording), new RegExp(os.tmpdir().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
      assert.deepEqual(h.replay(recording).summary, report.summary);
      assert.deepEqual(fs.readdirSync(root), ['install.sh'], 'attempt directories are removed');
    } finally {
      delete process.env[secret];
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('workflow', () => {
  const wf = read(WORKFLOW);

  it('runs on a schedule and by hand only, read-only, on three operating systems', () => {
    assert.match(wf, /^on:\n {2}schedule:\n {4}- cron: "[^"]+"\n {2}workflow_dispatch:/m);
    assert.doesNotMatch(wf, /^\s+(pull_request|pull_request_target|push|merge_group):/m, 'never a PR or push check');
    assert.match(wf, /^permissions:\n {2}contents: read\n\n/m);
    assert.equal((wf.match(/permissions:/g) || []).length, 1, 'no job-level permission grants');
    assert.match(wf, /os: \[ubuntu-latest, macos-latest, windows-latest\]/);
    assert.match(wf, /fail-fast: false/);
    assert.match(wf, /persist-credentials: false/);
  });

  it('self-tests, runs the harness with inputs passed through env, and uploads the report', () => {
    assert.match(wf, /node scripts\/install-success-harness\.cjs --self-test/);
    assert.match(wf, /node scripts\/install-success-harness\.cjs "\$\{args\[@\]\}"/);
    assert.doesNotMatch(wf.split('\n').filter((l) => /^\s+run:|^\s{10}\S/.test(l)).join('\n'), /\$\{\{\s*inputs\./, 'inputs reach run scripts through env only');
    assert.match(wf, /uses: actions\/upload-artifact@[0-9a-f]{40} # v\d/);
    assert.match(wf, /if: always\(\)/);
    assert.match(wf, /path: install-reports\//);
  });

  it('is not a required check', () => {
    assert.doesNotMatch(read(path.join(ROOT, 'GOVERNANCE.md')), /install-harness/);
  });
});
