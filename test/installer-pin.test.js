'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const { parseArgs, parseSha256Sums, pinInstallers, validatePinTag } = require('../scripts/installer-pin.cjs');

const ROOT = path.resolve(__dirname, '..');
const SCRIPT = path.join(ROOT, 'scripts', 'installer-pin.cjs');
const TAR = 'c'.repeat(64);
const ZIP = 'd'.repeat(64);

function repoCopy(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentic-swe-pin-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.copyFileSync(path.join(ROOT, 'install.sh'), path.join(dir, 'install.sh'));
  fs.copyFileSync(path.join(ROOT, 'install.ps1'), path.join(dir, 'install.ps1'));
  return dir;
}

function snapshot(dir) {
  return ['install.sh', 'install.ps1'].map((f) => fs.readFileSync(path.join(dir, f), 'utf8'));
}

function code(fn) {
  try {
    fn();
  } catch (err) {
    return err.code;
  }
  return 'NO_ERROR';
}

test('parseSha256Sums accepts shasum output and fails closed on anything else', () => {
  const sums = parseSha256Sums(`${TAR}  agentic-swe-v4.0.0.tar.gz\n${ZIP} *agentic-swe-v4.0.0.zip\r\n\n`);
  assert.equal(sums.get('agentic-swe-v4.0.0.tar.gz'), TAR);
  assert.equal(sums.get('agentic-swe-v4.0.0.zip'), ZIP);
  assert.equal(code(() => parseSha256Sums('')), 'SUMS_EMPTY');
  assert.equal(code(() => parseSha256Sums('   \n')), 'SUMS_EMPTY');
  assert.equal(code(() => parseSha256Sums(`${TAR} agentic-swe-v4.0.0.tar.gz junk\n`)), 'SUMS_INVALID');
  assert.equal(code(() => parseSha256Sums(`${TAR.toUpperCase()}  a.tar.gz\n`)), 'SUMS_INVALID');
  assert.equal(code(() => parseSha256Sums(`${TAR.slice(1)}  a.tar.gz\n`)), 'SUMS_INVALID');
  assert.equal(code(() => parseSha256Sums(`${TAR}  a.tar.gz\n${ZIP}  a.tar.gz\n`)), 'SUMS_DUPLICATE');
});

test('validatePinTag allows final releases from v4.0.0 only', () => {
  assert.equal(validatePinTag('v4.0.0').version, '4.0.0');
  assert.equal(validatePinTag('v12.3.4').version, '12.3.4');
  assert.equal(code(() => validatePinTag('v4.0.0-rc.1')), 'TAG_PRERELEASE');
  assert.equal(code(() => validatePinTag('v3.4.0')), 'TAG_NO_RELEASE_ASSET');
  for (const bad of ['main', '', '4.0.0', 'v4.0', 'v4.0.0-beta.1', 'v04.0.0']) {
    assert.equal(code(() => validatePinTag(bad)), 'TAG_INVALID', bad);
  }
});

test('pinInstallers sets both installers together from SHA256SUMS', (t) => {
  const dir = repoCopy(t);
  const r = pinInstallers({ tag: 'v4.2.0', repo: dir, sums: `${ZIP}  agentic-swe-v4.2.0.zip\n${TAR}  agentic-swe-v4.2.0.tar.gz\n` });
  assert.equal(r.install_sh.sha256, TAR);
  assert.equal(r.install_ps1.sha256, ZIP);
  const [sh, ps] = snapshot(dir);
  assert.match(sh, /^DEFAULT_REF="v4\.2\.0"$/m);
  assert.match(sh, new RegExp(`^DEFAULT_SHA256="${TAR}"$`, 'm'));
  assert.match(ps, /^\$DefaultRef = "v4\.2\.0"$/m);
  assert.match(ps, new RegExp(`^\\$DefaultSha256 = "${ZIP}"$`, 'm'));
  const [origSh, origPs] = snapshot(ROOT);
  assert.equal(sh.split('\n').length, origSh.split('\n').length, 'only the default lines change');
  assert.equal(ps.split('\n').length, origPs.split('\n').length, 'only the default lines change');
});

test('pinInstallers writes nothing when an archive is missing or an installer is ambiguous', (t) => {
  const dir = repoCopy(t);
  const before = snapshot(dir);
  assert.equal(code(() => pinInstallers({ tag: 'v4.0.0', repo: dir, sums: `${TAR}  agentic-swe-v4.0.0.tar.gz\n` })), 'SUMS_MISSING_ARCHIVE');
  assert.equal(code(() => pinInstallers({ tag: 'v4.0.0', repo: dir, sums: `${ZIP}  agentic-swe-v4.0.0.zip\n` })), 'SUMS_MISSING_ARCHIVE');
  assert.equal(code(() => pinInstallers({ tag: 'v4.0.0', repo: dir, sums: `${TAR}  agentic-swe-v4.0.1.tar.gz\n${ZIP}  agentic-swe-v4.0.1.zip\n` })), 'SUMS_MISSING_ARCHIVE');
  assert.deepEqual(snapshot(dir), before);

  const ps = path.join(dir, 'install.ps1');
  fs.writeFileSync(ps, `${before[1]}\n$DefaultSha256 = ""\n`);
  const sums = `${TAR}  agentic-swe-v4.0.0.tar.gz\n${ZIP}  agentic-swe-v4.0.0.zip\n`;
  assert.equal(code(() => pinInstallers({ tag: 'v4.0.0', repo: dir, sums })), 'INSTALLER_LAYOUT');
  assert.equal(fs.readFileSync(path.join(dir, 'install.sh'), 'utf8'), before[0], 'install.sh untouched when install.ps1 is ambiguous');
});

test('installer-pin CLI requires --tag and --sha256sums and fails closed', (t) => {
  assert.equal(code(() => parseArgs(['--sha256sums', 'x'])), 'ARG_MISSING');
  assert.equal(code(() => parseArgs(['--tag', 'v4.0.0'])), 'ARG_MISSING');
  assert.equal(code(() => parseArgs(['--tag', '--sha256sums', 'x'])), 'ARG_MISSING');
  assert.equal(code(() => parseArgs(['--tag', 'v4.0.0', '--sha256sums', 'x', '--force'])), 'ARG_UNKNOWN');

  const usage = spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8' });
  assert.equal(usage.status, 2);
  const dir = repoCopy(t);
  const missing = spawnSync(process.execPath, [SCRIPT, '--tag', 'v4.0.0', '--sha256sums', path.join(dir, 'nope'), '--repo', dir, '--json'], { encoding: 'utf8' });
  assert.equal(missing.status, 1);
  assert.equal(JSON.parse(missing.stdout).code, 'SUMS_MISSING');

  const sumsFile = path.join(dir, 'SHA256SUMS');
  fs.writeFileSync(sumsFile, `${TAR}  agentic-swe-v4.0.0.tar.gz\n${ZIP}  agentic-swe-v4.0.0.zip\n`);
  const ok = spawnSync(process.execPath, [SCRIPT, '--tag', 'v4.0.0', '--sha256sums', sumsFile, '--repo', dir, '--json'], { encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(JSON.parse(ok.stdout).install_sh.sha256, TAR);
});
