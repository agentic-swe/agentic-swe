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
const LIB_SKILLS = 'scripts/lib/skills/';

function packLibSkills() {
  return fs
    .readdirSync(path.join(REPO_ROOT, LIB_SKILLS), { recursive: true })
    .filter((rel) => fs.statSync(path.join(REPO_ROOT, LIB_SKILLS, rel)).isFile())
    .map((rel) => `${LIB_SKILLS}${rel.split(path.sep).join('/')}`)
    .sort();
}

function installed(t, host = 'codex') {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'install-lib-skills-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const repo = path.join(base, 'repo');
  const home = path.join(base, 'home');
  fs.mkdirSync(repo);
  fs.mkdirSync(home);
  assert.equal(spawnSync('git', ['-C', repo, 'init', '-q'], { env: minimalChildEnv(CHILD_ENV) }).status, 0);
  setup({ hosts: [host], target: repo, dryRun: false, gitignore: true }, { packRoot: REPO_ROOT, home, skipDependencyInstall: true });
  const destination = path.join(repo, '.agentic-swe');
  return { repo, home, destination, manifestFile: path.join(destination, 'install-state.json') };
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function cliJson(args) {
  const res = spawnSync(process.execPath, [BIN, ...args, '--json'], { encoding: 'utf8', shell: false, env: minimalChildEnv(CHILD_ENV) });
  assert.equal(res.status, 0, res.stderr);
  return JSON.parse(res.stdout);
}

test('setup records every scripts/lib/skills/ file and none of the destination-root skills/ tree', (t) => {
  const { destination, manifestFile } = installed(t);
  const expected = packLibSkills();
  assert.ok(expected.length > 0, 'pack has no scripts/lib/skills files');
  const files = readJson(manifestFile).files;
  const recorded = files.map((file) => file.path);
  assert.deepEqual(recorded.filter((rel) => rel.startsWith(LIB_SKILLS)).sort(), expected);
  assert.deepEqual(recorded.filter((rel) => rel.startsWith('skills/')), [], 'runtime skills/ tree must stay untracked');
  assert.equal(new Set(recorded).size, recorded.length, 'duplicate manifest entries');
  assert.ok(fs.existsSync(path.join(destination, 'skills')), 'pack skills/ tree still installed');
});

test('a modified scripts/lib/skills/ file is drift for list-installed, doctor, and uninstall', (t) => {
  const { repo, home, manifestFile } = installed(t);
  const rel = `${LIB_SKILLS}skill-router.cjs`;
  fs.appendFileSync(path.join(repo, '.agentic-swe', rel), '\n// local edit\n');

  assert.deepEqual(cliJson(['list-installed', '--target', repo]).drifted, [rel]);

  const drift = inspect({ target: repo }, { home, env: {} }).checks.find((check) => check.code === 'DOCTOR_OWNED_FILE_DRIFT');
  assert.equal(drift.ok, false);
  assert.equal(drift.detail, '1 drifted');

  const result = cliJson(['uninstall', '--target', repo]);
  assert.deepEqual(result.drifted, [rel]);
  assert.ok(fs.existsSync(path.join(repo, '.agentic-swe', rel)), 'drifted file removed');
  assert.ok(fs.existsSync(manifestFile), 'manifest removed while a file has drifted');
});

test('uninstall removes scripts/lib/skills/ for a current manifest', (t) => {
  const { repo, destination } = installed(t);
  const result = cliJson(['uninstall', '--target', repo]);
  assert.deepEqual(result.drifted, []);
  assert.deepEqual(result.untracked, []);
  for (const rel of packLibSkills()) {
    assert.ok(result.changes.includes(`remove ${rel}`), `${rel} not removed`);
    assert.ok(!fs.existsSync(path.join(destination, rel)), `${rel} left behind`);
  }
});

test('a manifest without scripts/lib/skills/ entries (3.4.0 and earlier) lists them as untracked and keeps them', (t) => {
  const { repo, home, destination, manifestFile } = installed(t);
  const legacy = readJson(manifestFile);
  legacy.installer_version = '3.4.0';
  legacy.files = legacy.files.filter((file) => !file.path.startsWith(LIB_SKILLS));
  fs.writeFileSync(manifestFile, `${JSON.stringify(legacy, null, 2)}\n`);
  const expected = packLibSkills();

  const listed = cliJson(['list-installed', '--target', repo]);
  assert.deepEqual(listed.drifted, [], 'legacy gap must not look like drift');
  assert.deepEqual(listed.adoptable.filter((rel) => rel.startsWith(LIB_SKILLS)).sort(), expected);
  assert.equal(inspect({ target: repo }, { home, env: {} }).checks.find((c) => c.code === 'DOCTOR_OWNED_FILE_DRIFT').ok, true);

  const dry = cliJson(['uninstall', '--dry-run', '--target', repo]);
  assert.deepEqual(dry.untracked.sort(), expected);

  const result = cliJson(['uninstall', '--target', repo]);
  assert.deepEqual(result.drifted, []);
  assert.deepEqual(result.untracked.sort(), expected);
  for (const rel of expected) assert.ok(fs.existsSync(path.join(destination, rel)), `${rel} removed without ownership`);
  for (const file of legacy.files.filter((f) => !f.path.startsWith('../'))) {
    assert.ok(!fs.existsSync(path.join(destination, file.path)), `${file.path} owned but kept`);
  }
});

test('re-running setup over a 3.4.0-era manifest records scripts/lib/skills/', (t) => {
  const { repo, home, manifestFile } = installed(t);
  const legacy = readJson(manifestFile);
  legacy.files = legacy.files.filter((file) => !file.path.startsWith(LIB_SKILLS));
  fs.writeFileSync(manifestFile, `${JSON.stringify(legacy, null, 2)}\n`);

  setup({ hosts: ['codex'], target: repo, dryRun: false, gitignore: true }, { packRoot: REPO_ROOT, home, skipDependencyInstall: true });
  const recorded = readJson(manifestFile).files.map((file) => file.path);
  assert.deepEqual(recorded.filter((rel) => rel.startsWith(LIB_SKILLS)).sort(), packLibSkills());
  assert.deepEqual(cliJson(['uninstall', '--target', repo]).untracked, []);
});
