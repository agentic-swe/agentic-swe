'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { minimatch } = require('minimatch');

const { parseYamlSubset } = require('./helpers/yaml-subset.cjs');

const REPO_ROOT = path.resolve(__dirname, '..');
const CONFIG = '.github/dependabot.yml';

/** PD-75: the exact fixture directories whose dependencies Dependabot ignores. */
const FIXTURE_DIRECTORIES = ['/bench/corpus/*/repo', '/bench/tasks/*/repo', '/test/fixtures/**'];
const PACKAGE_DIRECTORIES = ['/', '/agents/plugin-runtime/brainstorm-server'];
/** Tracked manifests outside every entry. Each has no dependencies, so there is nothing to update. */
const UNCOVERED_MANIFEST_DIRS = [
  '/examples/golden-path-demo',
  '/examples/sample-cli',
  '/examples/sample-http-api',
  '/examples/sample-node-lib',
  '/integrations/vscode',
];
const INTERVALS = new Set(['daily', 'weekly', 'monthly', 'quarterly', 'semiannually', 'yearly']);
const MANIFEST_RE = /(^|\/)(package\.json|package-lock\.json|npm-shrinkwrap\.json)$/;

function loadConfig(text = fs.readFileSync(path.join(REPO_ROOT, CONFIG), 'utf8')) {
  return parseYamlSubset(text, CONFIG, { integers: true });
}

function entryDirs(entry) {
  if (typeof entry.directory === 'string') return [entry.directory];
  return Array.isArray(entry.directories) ? entry.directories : [];
}

function sameSet(a, b) {
  return a.length === b.length && [...a].sort().every((x, i) => x === [...b].sort()[i]);
}

/** Structural problems with a parsed dependabot.yml; [] when it matches the PD-75 shape. */
function configProblems(doc) {
  const problems = [];
  if (!doc || typeof doc !== 'object') return ['not a mapping'];
  const top = Object.keys(doc).sort().join(',');
  if (top !== 'updates,version') problems.push(`top-level keys must be exactly version, updates (got ${top})`);
  if (doc.version !== 2) problems.push(`version must be the integer 2 (got ${JSON.stringify(doc.version)})`);
  const updates = Array.isArray(doc.updates) ? doc.updates : [];
  if (!updates.length) problems.push('updates must be a non-empty list');

  for (const [i, u] of updates.entries()) {
    const at = `updates[${i}]`;
    if (u['package-ecosystem'] !== 'npm') problems.push(`${at}: only the npm ecosystem is allowed (got ${JSON.stringify(u['package-ecosystem'])})`);
    if (u['open-pull-requests-limit'] !== 0) {
      problems.push(`${at}: open-pull-requests-limit must be 0 (got ${JSON.stringify(u['open-pull-requests-limit'])})`);
    }
    if (!u.schedule || !INTERVALS.has(u.schedule.interval)) problems.push(`${at}: schedule.interval is required`);
    if (('directory' in u) === ('directories' in u)) problems.push(`${at}: set exactly one of directory / directories`);
    if ('allow' in u) problems.push(`${at}: allow is not used`);
  }

  const fixtures = updates.filter((u) => sameSet(entryDirs(u), FIXTURE_DIRECTORIES));
  if (fixtures.length !== 1) {
    problems.push(`exactly one entry must list the fixture directories ${FIXTURE_DIRECTORIES.join(', ')}`);
  } else {
    const ignore = fixtures[0].ignore;
    const ignoresAll =
      Array.isArray(ignore) &&
      ignore.length === 1 &&
      ignore[0] &&
      Object.keys(ignore[0]).join(',') === 'dependency-name' &&
      ignore[0]['dependency-name'] === '*';
    if (!ignoresAll) problems.push('the fixture entry must ignore exactly [{ dependency-name: "*" }]');
  }
  for (const dir of PACKAGE_DIRECTORIES) {
    const matches = updates.filter((u) => sameSet(entryDirs(u), [dir]));
    if (matches.length !== 1) problems.push(`exactly one entry must cover ${dir}`);
    // An ignore rule on a real package would also hold back its security update pull requests.
    else if ('ignore' in matches[0]) problems.push(`${dir}: no ignore rules, so security updates still apply`);
  }
  if (updates.length !== PACKAGE_DIRECTORIES.length + 1) {
    problems.push(`expected ${PACKAGE_DIRECTORIES.length + 1} entries (got ${updates.length})`);
  }
  return problems;
}

function trackedManifestDirs() {
  const r = spawnSync('git', ['-C', REPO_ROOT, 'ls-files', '-z'], { encoding: 'utf8', shell: false });
  assert.equal(r.status, 0, `git ls-files failed: ${r.stderr}`);
  const dirs = new Set();
  for (const f of r.stdout.split('\0').filter((x) => MANIFEST_RE.test(x))) {
    const d = path.posix.dirname(f);
    dirs.add(d === '.' ? '/' : `/${d}`);
  }
  return [...dirs].sort();
}

test('dependabot.yml parses and matches the PD-75 shape', () => {
  assert.deepEqual(configProblems(loadConfig()), []);
});

test('a version-update limit other than 0 is rejected', () => {
  const doc = loadConfig();
  doc.updates[0]['open-pull-requests-limit'] = 5;
  assert.ok(configProblems(doc).some((p) => /open-pull-requests-limit must be 0/.test(p)));
  const text = fs.readFileSync(path.join(REPO_ROOT, CONFIG), 'utf8');
  const unlimited = text.replace(/^(\s+)open-pull-requests-limit: 0$/m, '');
  assert.ok(configProblems(loadConfig(unlimited)).some((p) => /open-pull-requests-limit must be 0 \(got undefined\)/.test(p)));
});

test('an extra ecosystem is rejected', () => {
  const doc = loadConfig();
  doc.updates.push({
    'package-ecosystem': 'github-actions',
    directory: '/',
    schedule: { interval: 'weekly' },
    'open-pull-requests-limit': 0,
  });
  const problems = configProblems(doc);
  assert.ok(problems.some((p) => /only the npm ecosystem/.test(p)));
  assert.ok(problems.some((p) => /expected 3 entries/.test(p)));
});

test('removing or narrowing the fixture ignore is rejected', () => {
  const removed = loadConfig();
  delete removed.updates.find((u) => Array.isArray(u.directories)).ignore;
  assert.ok(configProblems(removed).some((p) => /fixture entry must ignore/.test(p)));

  const narrowed = loadConfig();
  narrowed.updates.find((u) => Array.isArray(u.directories)).ignore = [{ 'dependency-name': 'minimatch' }];
  assert.ok(configProblems(narrowed).some((p) => /fixture entry must ignore/.test(p)));

  const dropped = loadConfig();
  const fixture = dropped.updates.find((u) => Array.isArray(u.directories));
  fixture.directories = fixture.directories.filter((d) => d !== '/test/fixtures/**');
  assert.ok(configProblems(dropped).some((p) => /exactly one entry must list the fixture directories/.test(p)));
});

test('an ignore rule on a real package is rejected (it would hold back security updates)', () => {
  const doc = loadConfig();
  doc.updates.find((u) => u.directory === '/').ignore = [{ 'dependency-name': 'ajv' }];
  assert.ok(configProblems(doc).some((p) => /^\/: no ignore rules/.test(p)));
});

test('the fixture globs cover every tracked bench and test fixture manifest', () => {
  const dirs = trackedManifestDirs();
  const fixtureDirs = dirs.filter((d) => FIXTURE_DIRECTORIES.some((g) => minimatch(d, g)));
  const benchOrTest = dirs.filter((d) => d.startsWith('/bench/') || d.startsWith('/test/'));
  assert.ok(benchOrTest.length >= 10, `expected the bench/test fixture manifests (got ${benchOrTest.join(', ')})`);
  assert.deepEqual(benchOrTest, fixtureDirs, 'every bench/ and test/ manifest is a fixture covered by the ignore entry');

  const uncovered = dirs.filter((d) => !PACKAGE_DIRECTORIES.includes(d) && !fixtureDirs.includes(d));
  assert.deepEqual(uncovered, UNCOVERED_MANIFEST_DIRS, 'a new manifest needs a decision: add it to dependabot.yml or to this list');
  for (const d of uncovered) {
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, d, 'package.json'), 'utf8'));
    for (const key of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
      assert.deepEqual(Object.keys(pkg[key] || {}), [], `${d}/package.json ${key} is empty, so Dependabot has nothing to update`);
    }
  }
});

test('yaml-subset reads plain integers only when asked', () => {
  assert.deepEqual(parseYamlSubset('a: 0\nb: 2\n', 'x', { integers: true }), { a: 0, b: 2 });
  assert.throws(() => parseYamlSubset('a: 2\n', 'x'), /numeric-looking plain scalar/);
  for (const v of ['-1', '1.5', '0x1f', '07', '1e3']) {
    assert.throws(() => parseYamlSubset(`a: ${v}\n`, 'x', { integers: true }), /numeric-looking plain scalar/, v);
  }
});
