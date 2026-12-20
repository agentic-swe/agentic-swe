'use strict';

/**
 * AE-043c: every sample project under examples/ ships green tests that run offline.
 * golden-path-demo is the exception: it is red until the golden-path fix (test/golden-path.test.js).
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const ROOT = path.resolve(__dirname, '..');
const EXAMPLES = path.join(ROOT, 'examples');
const INTENTIONALLY_RED = new Set(['golden-path-demo']);
const MIN_SAMPLES = 3;

const samples = fs
  .readdirSync(EXAMPLES, { withFileTypes: true })
  .filter((e) => e.isDirectory() && !INTENTIONALLY_RED.has(e.name))
  .map((e) => e.name)
  .sort();

function testFiles(dir) {
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory() && ent.name !== 'node_modules') out.push(...testFiles(p));
    else if (ent.isFile() && /\.test\.[cm]?js$/.test(ent.name)) out.push(p);
  }
  return out.sort();
}

test(`examples/ has at least ${MIN_SAMPLES} sample projects besides golden-path-demo`, () => {
  assert.ok(samples.length >= MIN_SAMPLES, `found ${samples.length}: ${samples.join(', ')}`);
});

for (const name of samples) {
  const dir = path.join(EXAMPLES, name);

  test(`${name}: private, dependency-free, Node >=22.13, tested with node --test`, () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    assert.equal(pkg.private, true);
    assert.equal(pkg.dependencies, undefined, 'samples must install nothing (no network in npm test)');
    assert.equal(pkg.devDependencies, undefined, 'samples must install nothing (no network in npm test)');
    assert.equal(pkg.engines?.node, '>=22.13');
    assert.equal(pkg.scripts?.test, 'node --test');
    for (const hook of ['preinstall', 'install', 'postinstall', 'prepare']) {
      assert.equal(pkg.scripts?.[hook], undefined, `${hook} script not allowed`);
    }
  });

  test(`${name}: README links the golden path and suggests a /work task`, () => {
    const readme = fs.readFileSync(path.join(dir, 'README.md'), 'utf8');
    assert.match(readme, /\]\(\.\.\/\.\.\/docs\/golden-path\.md\)/);
    assert.match(readme, /^\/work /m);
    assert.ok(fs.existsSync(path.join(ROOT, 'docs', 'golden-path.md')));
  });

  test(`${name}: its tests pass`, () => {
    const files = testFiles(dir);
    assert.ok(files.length > 0, `${name} has no *.test.js files`);
    // Drop node:test's recursion guard so the nested run executes these files (explicit list only).
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...files], {
      cwd: dir,
      encoding: 'utf8',
      env,
      timeout: 120_000,
    });
    assert.equal(r.status, 0, `${name} tests failed:\n${r.stdout}\n${r.stderr}`);
    const pass = Number((/^# pass (\d+)$/m.exec(r.stdout) || [])[1]);
    assert.ok(pass > 0, `${name}: no passing tests reported`);
    assert.match(r.stdout, /^# fail 0$/m);
  });
}
