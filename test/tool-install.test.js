'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const { inspect } = require('../scripts/doctor.cjs');

function temporaryDirectory(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'agentic-swe-tool-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test('doctor reports required pack and project checks', (t) => {
  const target = temporaryDirectory(t);
  fs.writeFileSync(path.join(target, 'CLAUDE.md'), '# policy\n');
  fs.writeFileSync(path.join(target, '.gitignore'), '.worklogs/\n');

  const result = inspect(
    { target },
    { packRoot: path.resolve(__dirname, '..'), home: temporaryDirectory(t) },
  );

  assert.equal(result.ok, true);
  assert.equal(result.checks.find((check) => check.name === 'Project policy').ok, true);
  assert.equal(result.checks.find((check) => check.name === 'Worklog ignore').ok, true);
});

function unixFixture(t) {
  const root = temporaryDirectory(t);
  const fixture = path.join(root, 'agentic-swe-fixture');
  const fakeBin = path.join(root, 'fake-bin');
  fs.mkdirSync(path.join(fixture, 'bin'), { recursive: true });
  fs.mkdirSync(fakeBin, { recursive: true });
  fs.writeFileSync(path.join(fixture, 'package.json'), '{"name":"fixture","version":"1.0.0"}\n');
  fs.writeFileSync(
    path.join(fixture, 'bin', 'agentic-swe.cjs'),
    '#!/usr/bin/env node\nconsole.log("fixture tool")\n',
  );
  fs.writeFileSync(path.join(fakeBin, 'npm'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });

  const archive = path.join(root, 'fixture.tar.gz');
  const packed = spawnSync('tar', ['-czf', archive, '-C', root, path.basename(fixture)]);
  assert.equal(packed.status, 0, packed.stderr?.toString());
  const sha256 = require('node:crypto').createHash('sha256').update(fs.readFileSync(archive)).digest('hex');

  const installDir = path.join(root, 'installed');
  const binDir = path.join(root, 'bin');
  const run = (extraEnv = {}) =>
    spawnSync('bash', [path.resolve(__dirname, '..', 'install.sh')], {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${fakeBin}:${process.env.PATH}`,
        AGENTIC_SWE_ARCHIVE_URL: `file://${archive}`,
        AGENTIC_SWE_HOME: installDir,
        AGENTIC_SWE_BIN_DIR: binDir,
        AGENTIC_SWE_SHA256: '',
        ...extraEnv,
      },
    });
  return { run, sha256, installDir, binDir };
}

test('Unix installer creates a runnable durable command', { skip: process.platform === 'win32' ? 'Unix installer (install.sh); not run on win32' : false }, (t) => {
  const { run, binDir } = unixFixture(t);
  const installed = run();
  assert.equal(installed.status, 0, installed.stderr);
  assert.match(installed.stderr, /download not verified/);

  const executed = spawnSync(path.join(binDir, 'agentic-swe'), [], { encoding: 'utf8' });
  assert.equal(executed.status, 0, executed.stderr);
  assert.equal(executed.stdout.trim(), 'fixture tool');
});

test('Unix installer verifies AGENTIC_SWE_SHA256 before extracting', { skip: process.platform === 'win32' ? 'Unix installer (install.sh); not run on win32' : false }, (t) => {
  const { run, sha256, binDir } = unixFixture(t);
  const installed = run({ AGENTIC_SWE_SHA256: sha256.toUpperCase() });
  assert.equal(installed.status, 0, installed.stderr);
  assert.match(installed.stdout, new RegExp(`Verified SHA-256 ${sha256}`));
  assert.ok(fs.existsSync(path.join(binDir, 'agentic-swe')));
});

test('Unix installer refuses a SHA-256 mismatch and installs nothing', { skip: process.platform === 'win32' ? 'Unix installer (install.sh); not run on win32' : false }, (t) => {
  const { run, installDir, binDir } = unixFixture(t);
  const refused = run({ AGENTIC_SWE_SHA256: '0'.repeat(64) });
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /SHA-256 mismatch/);
  assert.equal(fs.existsSync(installDir), false);
  assert.equal(fs.existsSync(path.join(binDir, 'agentic-swe')), false);
});

const ROOT = path.resolve(__dirname, '..');
const FINAL_TAG_RE = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

// Releases before v4.0.0 have no release-attached archive; their pin is the SHA-256 of GitHub's
// generated source archive (archive/<tag>.tar.gz and .zip), downloaded once and hashed with shasum -a 256.
const SOURCE_ARCHIVE_PINS = {
  'v3.4.0': {
    tarGz: '670fe955f33cd25303738cb69a6d2e1f9ac14f09b4577ccda11c795508991bbf',
    zip: '60224da704363fedefe3a49250adb9ba72dce8637d599ecbd8170ce26327189a',
  },
};

function installerDefaults(root = ROOT) {
  const sh = fs.readFileSync(path.join(root, 'install.sh'), 'utf8');
  const ps = fs.readFileSync(path.join(root, 'install.ps1'), 'utf8');
  return {
    sh,
    ps,
    shRef: (sh.match(/^DEFAULT_REF="([^"]*)"$/m) || [])[1],
    shSha: (sh.match(/^DEFAULT_SHA256="([^"]*)"$/m) || [])[1],
    psRef: (ps.match(/^\$DefaultRef = "([^"]*)"$/m) || [])[1],
    psSha: (ps.match(/^\$DefaultSha256 = "([^"]*)"$/m) || [])[1],
  };
}

function usesReleaseAsset(ref) {
  const m = /^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-rc\.[1-9][0-9]*)?$/.exec(ref);
  return Boolean(m) && Number(m[1]) >= 4;
}

function expectedArchiveUrl(ref, ext) {
  return usesReleaseAsset(ref)
    ? `https://github.com/agentic-swe/agentic-swe/releases/download/${ref}/agentic-swe-${ref}.${ext}`
    : `https://github.com/agentic-swe/agentic-swe/archive/${ref}.${ext}`;
}

function compareCore(a, b) {
  const pa = a.split(/[-+]/)[0].split('.').map(Number);
  const pb = b.split(/[-+]/)[0].split('.').map(Number);
  for (let i = 0; i < 3; i += 1) if (pa[i] !== pb[i]) return pa[i] - pb[i];
  return 0;
}

/**
 * Runs an install.sh with fake curl (records the URL, serves the fixture archive) and fake npm.
 * Inherited AGENTIC_SWE_* variables are dropped so only `extraEnv` selects ref/checksum/URL.
 */
function defaultsFixture(t, installer = path.join(ROOT, 'install.sh')) {
  const { sha256, installDir, binDir } = unixFixture(t);
  const root = path.dirname(installDir);
  const archive = path.join(root, 'fixture.tar.gz');
  const fakeBin = path.join(root, 'fake-bin');
  const curlLog = path.join(root, 'curl.log');
  fs.writeFileSync(
    path.join(fakeBin, 'curl'),
    [
      '#!/bin/sh',
      'out=""; url=""',
      'while [ $# -gt 0 ]; do',
      '  case "$1" in',
      '    -o) out="$2"; shift 2;;',
      '    -*) shift;;',
      '    *) url="$1"; shift;;',
      '  esac',
      'done',
      'printf "%s\\n" "$url" >> "$FAKE_CURL_LOG"',
      'cp "$FAKE_CURL_ARCHIVE" "$out"',
      '',
    ].join('\n'),
    { mode: 0o755 },
  );
  const baseEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('AGENTIC_SWE_')));
  const run = (extraEnv = {}) => {
    fs.rmSync(curlLog, { force: true });
    const r = spawnSync('bash', [installer], {
      encoding: 'utf8',
      env: {
        ...baseEnv,
        PATH: `${fakeBin}:${process.env.PATH}`,
        FAKE_CURL_LOG: curlLog,
        FAKE_CURL_ARCHIVE: archive,
        AGENTIC_SWE_HOME: installDir,
        AGENTIC_SWE_BIN_DIR: binDir,
        ...extraEnv,
      },
    });
    r.urls = fs.existsSync(curlLog) ? fs.readFileSync(curlLog, 'utf8').trim().split('\n') : [];
    return r;
  };
  return { run, sha256, installDir, binDir, root };
}

const unixOnly = { skip: process.platform === 'win32' ? 'Unix installer (install.sh); not run on win32' : false };

test('installer defaults pin the latest final release tag and its archive checksums', () => {
  const d = installerDefaults();
  assert.notEqual(d.shRef, 'main', 'the default must be a release tag, not main');
  assert.match(d.shRef || '', FINAL_TAG_RE, 'DEFAULT_REF is a final release tag vX.Y.Z');
  assert.equal(d.psRef, d.shRef, 'both installers default to the same tag');
  assert.match(d.shSha || '', /^[0-9a-f]{64}$/, 'install.sh DEFAULT_SHA256 is the .tar.gz SHA-256');
  assert.match(d.psSha || '', /^[0-9a-f]{64}$/, 'install.ps1 $DefaultSha256 is the .zip SHA-256');
  assert.notEqual(d.shSha, d.psSha, 'the .tar.gz and .zip checksums are different files');

  const version = d.shRef.slice(1);
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.ok(compareCore(version, pkg.version) <= 0, `default ${d.shRef} is newer than package.json ${pkg.version}`);
  const changelog = fs.readFileSync(path.join(ROOT, 'CHANGELOG.md'), 'utf8');
  assert.match(changelog, new RegExp(`^## \\[${version.replace(/\./g, '\\.')}\\] - \\d{4}-\\d{2}-\\d{2}$`, 'm'), `CHANGELOG has a ${version} release section`);

  if (!usesReleaseAsset(d.shRef)) {
    const pin = SOURCE_ARCHIVE_PINS[d.shRef];
    assert.ok(pin, `${d.shRef} predates release assets; record its source-archive checksums in SOURCE_ARCHIVE_PINS`);
    assert.equal(d.shSha, pin.tarGz, `install.sh DEFAULT_SHA256 != recorded ${d.shRef} .tar.gz checksum`);
    assert.equal(d.psSha, pin.zip, `install.ps1 $DefaultSha256 != recorded ${d.shRef} .zip checksum`);
  }
});

test('installers verify before extracting and share one release-asset tag rule', () => {
  const { sh, ps } = installerDefaults();
  assert.ok(sh.indexOf('SHA-256 mismatch') < sh.indexOf('tar -xzf'), 'install.sh verifies before tar');
  assert.match(ps, /Get-FileHash -Algorithm SHA256/);
  assert.ok(ps.indexOf('SHA-256 mismatch') < ps.indexOf('Expand-Archive'), 'install.ps1 verifies before Expand-Archive');

  const shRe = (sh.match(/^RELEASE_ASSET_TAG_RE='([^']+)'$/m) || [])[1];
  const psRe = (ps.match(/^\$ReleaseAssetTagRe = '([^']+)'$/m) || [])[1];
  assert.ok(shRe && psRe, 'both installers declare the release-asset tag pattern');
  assert.equal(psRe, shRe, 'install.sh and install.ps1 classify tags with the same pattern');
  assert.match(sh, /releases\/download\/\$\{REF\}\/agentic-swe-\$\{REF\}\.tar\.gz/);
  assert.match(ps, /releases\/download\/\$Ref\/agentic-swe-\$Ref\.zip/);
  assert.match(ps, /-cmatch \$ReleaseAssetTagRe/, 'install.ps1 matches tags case-sensitively like bash');
  assert.match(ps, /AGENTIC_SWE_REF=main installs unreleased code/);

  for (const ref of ['v4.0.0', 'v4.0.0-rc.1', 'v10.2.3', 'v4.12.0-rc.12']) assert.equal(usesReleaseAsset(ref), true, ref);
  for (const ref of ['v3.4.0', 'v3.99.0-rc.1', 'main', 'v04.0.0', 'v4.0', '4.0.0', 'v4.0.0-beta.1', 'v4.0.0-rc.0', 'V4.0.0', '']) {
    assert.equal(usesReleaseAsset(ref), false, ref);
  }
});

test('Unix installer default install checks DEFAULT_SHA256 and refuses a mismatch', unixOnly, (t) => {
  const { run, installDir, binDir } = defaultsFixture(t);
  const d = installerDefaults();
  const refused = run();
  assert.notEqual(refused.status, 0);
  assert.deepEqual(refused.urls, [expectedArchiveUrl(d.shRef, 'tar.gz')]);
  assert.match(refused.stdout, new RegExp(`Downloading Agentic SWE \\(${d.shRef.replace(/\./g, '\\.')}\\)`));
  assert.match(refused.stderr, /SHA-256 mismatch/);
  assert.match(refused.stderr, new RegExp(`expected ${d.shSha}`));
  assert.doesNotMatch(refused.stderr, /download not verified/);
  assert.equal(fs.existsSync(installDir), false);
  assert.equal(fs.existsSync(path.join(binDir, 'agentic-swe')), false);
});

test('Unix installer installs main only with explicit AGENTIC_SWE_REF=main and warns', unixOnly, (t) => {
  const { run, binDir } = defaultsFixture(t);
  const installed = run({ AGENTIC_SWE_REF: 'main' });
  assert.equal(installed.status, 0, installed.stderr);
  assert.deepEqual(installed.urls, ['https://github.com/agentic-swe/agentic-swe/archive/main.tar.gz']);
  assert.match(installed.stderr, /AGENTIC_SWE_REF=main installs unreleased code/);
  assert.match(installed.stderr, /download not verified/);
  assert.ok(fs.existsSync(path.join(binDir, 'agentic-swe')));

  const blank = run({ AGENTIC_SWE_REF: '' });
  assert.notEqual(blank.status, 0, 'a blank AGENTIC_SWE_REF falls back to the pinned default, not main');
  assert.deepEqual(blank.urls, [expectedArchiveUrl(installerDefaults().shRef, 'tar.gz')]);
});

test('Unix installer picks the release asset for v4+ tags and the source archive otherwise', unixOnly, (t) => {
  const { run, sha256 } = defaultsFixture(t);
  for (const ref of ['v4.0.0-rc.1', 'v10.0.0']) {
    const r = run({ AGENTIC_SWE_REF: ref, AGENTIC_SWE_SHA256: sha256 });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.urls, [`https://github.com/agentic-swe/agentic-swe/releases/download/${ref}/agentic-swe-${ref}.tar.gz`]);
    assert.match(r.stdout, /Verified SHA-256/);
  }
  const old = run({ AGENTIC_SWE_REF: 'v3.3.1' });
  assert.equal(old.status, 0, old.stderr);
  assert.deepEqual(old.urls, ['https://github.com/agentic-swe/agentic-swe/archive/v3.3.1.tar.gz']);
  assert.match(old.stderr, /download not verified/, 'a non-default ref without AGENTIC_SWE_SHA256 is not verified');
  assert.doesNotMatch(old.stderr, /AGENTIC_SWE_REF=main/);
});

test('installer:pin output installs the v4+ release asset verified against SHA256SUMS', unixOnly, (t) => {
  const { pinInstallers } = require('../scripts/installer-pin.cjs');
  const repo = temporaryDirectory(t);
  fs.copyFileSync(path.join(ROOT, 'install.sh'), path.join(repo, 'install.sh'));
  fs.copyFileSync(path.join(ROOT, 'install.ps1'), path.join(repo, 'install.ps1'));
  const { run, sha256, installDir } = defaultsFixture(t, path.join(repo, 'install.sh'));
  const zipSha = 'a'.repeat(64);

  pinInstallers({ tag: 'v4.0.0', repo, sums: `${sha256}  agentic-swe-v4.0.0.tar.gz\n${zipSha}  agentic-swe-v4.0.0.zip\n` });
  const d = installerDefaults(repo);
  assert.deepEqual([d.shRef, d.shSha, d.psRef, d.psSha], ['v4.0.0', sha256, 'v4.0.0', zipSha]);
  const ok = run();
  assert.equal(ok.status, 0, ok.stderr);
  assert.deepEqual(ok.urls, ['https://github.com/agentic-swe/agentic-swe/releases/download/v4.0.0/agentic-swe-v4.0.0.tar.gz']);
  assert.match(ok.stdout, new RegExp(`Verified SHA-256 ${sha256}`));

  fs.rmSync(installDir, { recursive: true, force: true });
  pinInstallers({ tag: 'v4.0.1', repo, sums: `${'b'.repeat(64)}  agentic-swe-v4.0.1.tar.gz\n${zipSha}  agentic-swe-v4.0.1.zip\n` });
  const refused = run();
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /SHA-256 mismatch/);
  assert.equal(fs.existsSync(installDir), false);
});
