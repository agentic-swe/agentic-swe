'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { minimalChildEnv } = require('../scripts/lib/shared/child-env.cjs');
const { setup } = require('../scripts/setup.cjs');
const { inspect } = require('../scripts/doctor.cjs');

const REPO_ROOT = path.resolve(__dirname, '..');
const BIN = path.join(REPO_ROOT, 'bin', 'agentic-swe.cjs');
const CHILD_ENV = { GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1' };
const NOT_FOUND_LINE = /^code: SETUP_MANIFEST_NOT_FOUND \(see docs\/troubleshooting\.md#setup_manifest_not_found\)$/m;
const CORRUPT_LINE = /^code: SETUP_CORRUPT_MANIFEST \(see docs\/troubleshooting\.md#setup_corrupt_manifest\)$/m;

function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'install-manifest-cli-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function gitRepo(dir) {
  fs.mkdirSync(dir, { recursive: true });
  assert.equal(spawnSync('git', ['-C', dir, 'init', '-q'], { env: minimalChildEnv(CHILD_ENV) }).status, 0);
  return dir;
}

function cli(args) {
  return spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', shell: false, env: minimalChildEnv(CHILD_ENV) });
}

function snapshot(dir) {
  return fs
    .readdirSync(dir, { recursive: true })
    .filter((rel) => !rel.split(path.sep).includes('.git'))
    .sort()
    .map((rel) => {
      const full = path.join(dir, rel);
      return fs.statSync(full).isFile() ? `${rel}:${fs.readFileSync(full, 'utf8')}` : `${rel}/`;
    });
}

test('uninstall and update without a manifest report SETUP_MANIFEST_NOT_FOUND and write nothing', (t) => {
  const repo = gitRepo(path.join(tmp(t), 'repo'));
  const manifestFile = path.join(repo, '.agentic-swe', 'install-state.json');
  for (const args of [['uninstall'], ['uninstall', '--dry-run'], ['uninstall', '--json'], ['update']]) {
    const res = cli([...args, '--target', repo]);
    assert.equal(res.status, 1, `${args.join(' ')}: ${res.stderr}`);
    assert.ok(res.stderr.includes(`error: no install manifest found at ${manifestFile}; ${args[0]} changed nothing.`), res.stderr);
    assert.match(res.stderr, NOT_FOUND_LINE);
    assert.doesNotMatch(res.stderr, /corrupt/);
    assert.equal(res.stdout, '');
  }
  assert.deepEqual(snapshot(repo), [], 'no files created');
});

test('uninstall without a manifest leaves an existing .agentic-swe/ directory untouched', (t) => {
  const repo = gitRepo(path.join(tmp(t), 'repo'));
  fs.mkdirSync(path.join(repo, '.agentic-swe', 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(repo, '.agentic-swe', 'scripts', 'kept.cjs'), 'keep\n');
  fs.writeFileSync(path.join(repo, '.agentic-swe', 'jev.json'), '{}\n');
  const before = snapshot(repo);
  const res = cli(['uninstall', '--target', repo]);
  assert.equal(res.status, 1);
  assert.match(res.stderr, NOT_FOUND_LINE);
  assert.deepEqual(snapshot(repo), before);
});

test('a genuinely corrupt manifest is still reported as corrupt and left in place', (t) => {
  const base = tmp(t);
  for (const [name, body] of [
    ['bad-json', '{not json'],
    ['wrong-schema', '{"schema_version":2,"files":[]}'],
    ['no-files', '{"schema_version":1}'],
  ]) {
    const repo = gitRepo(path.join(base, name));
    fs.mkdirSync(path.join(repo, '.agentic-swe'));
    const manifestFile = path.join(repo, '.agentic-swe', 'install-state.json');
    fs.writeFileSync(manifestFile, body);
    for (const command of ['uninstall', 'update', 'repair']) {
      const res = cli([command, '--target', repo]);
      assert.equal(res.status, 1, `${name} ${command}`);
      assert.match(res.stderr, /^error: corrupt manifest$/m, `${name} ${command}`);
      assert.match(res.stderr, CORRUPT_LINE, `${name} ${command}`);
      assert.doesNotMatch(res.stderr, /SETUP_MANIFEST_NOT_FOUND/);
    }
    assert.equal(fs.readFileSync(manifestFile, 'utf8'), body, `${name}: manifest rewritten`);
  }
});

test('uninstall with a valid manifest removes owned files and prints no error code', (t) => {
  const base = tmp(t);
  const repo = gitRepo(path.join(base, 'repo'));
  const home = path.join(base, 'home');
  fs.mkdirSync(home);
  setup({ hosts: ['codex'], target: repo, dryRun: false, gitignore: true }, { packRoot: REPO_ROOT, home, skipDependencyInstall: true });
  const manifestFile = path.join(repo, '.agentic-swe', 'install-state.json');
  const owned = JSON.parse(fs.readFileSync(manifestFile, 'utf8')).files.map((file) => file.path);
  assert.ok(owned.length > 0);

  const dry = cli(['uninstall', '--dry-run', '--json', '--target', repo]);
  assert.equal(dry.status, 0, dry.stderr);
  assert.ok(fs.existsSync(manifestFile), 'dry run removed the manifest');

  const res = cli(['uninstall', '--json', '--target', repo]);
  assert.equal(res.status, 0, res.stderr);
  assert.doesNotMatch(res.stderr, /code: /);
  const result = JSON.parse(res.stdout);
  assert.deepEqual(result.drifted, []);
  assert.ok(result.changes.includes(`remove ${owned[0]}`));
  assert.ok(!fs.existsSync(manifestFile), 'manifest kept after a clean uninstall');
  for (const rel of owned) assert.ok(!fs.existsSync(path.join(repo, '.agentic-swe', rel)), `${rel} left behind`);

  const again = cli(['uninstall', '--target', repo]);
  assert.equal(again.status, 1);
  assert.match(again.stderr, NOT_FOUND_LINE);
});

test('doctor separates a missing manifest (advisory) from a corrupt one (required)', (t) => {
  const repo = gitRepo(path.join(tmp(t), 'repo'));
  const manifestCheck = () => inspect({ target: repo }, { home: repo, env: {} }).checks.filter((c) => c.name === 'Install manifest');

  const [missing] = manifestCheck();
  assert.equal(missing.code, 'DOCTOR_INSTALL_MANIFEST');
  assert.equal(missing.ok, false);
  assert.equal(missing.level, 'advisory');

  fs.mkdirSync(path.join(repo, '.agentic-swe'));
  fs.writeFileSync(path.join(repo, '.agentic-swe', 'install-state.json'), '{not json');
  const [corrupt] = manifestCheck();
  assert.equal(corrupt.code, 'DOCTOR_INSTALL_MANIFEST_CORRUPT');
  assert.equal(corrupt.ok, false);
  assert.equal(corrupt.level, 'required');
  assert.equal(inspect({ target: repo }, { home: repo, env: {} }).ok, false);
});
