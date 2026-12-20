'use strict';

/** AE-043c: docs/golden-path.md is linked, its links resolve, and what it names exists. */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const ROOT = path.resolve(__dirname, '..');
const DOC = 'docs/golden-path.md';
const SITE_GOLDEN_PATH = 'agentic-swe.github.io/agentic-swe/docs/golden-path';

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function stripCodeFences(md) {
  return md.replace(/^\s*```[\s\S]*?^\s*```/gm, '');
}

function githubSlug(heading) {
  return heading.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');
}

function headingSlugs(md) {
  return new Set([...stripCodeFences(md).matchAll(/^#{1,6} (.+)$/gm)].map((m) => githubSlug(m[1])));
}

function brokenLinks(rel) {
  const md = read(rel);
  const broken = [];
  for (const [, target] of stripCodeFences(md).matchAll(/\]\(([^)\s]+)\)/g)) {
    if (/^(?:https?:|mailto:)/.test(target)) continue;
    const [file, anchor] = target.split('#');
    const abs = file ? path.resolve(path.dirname(path.join(ROOT, rel)), file) : path.join(ROOT, rel);
    if (!fs.existsSync(abs)) {
      broken.push(`${target} (no file)`);
      continue;
    }
    if (anchor && abs.endsWith('.md') && !headingSlugs(fs.readFileSync(abs, 'utf8')).has(anchor)) {
      broken.push(`${target} (no anchor)`);
    }
  }
  return broken;
}

const exampleDirs = fs
  .readdirSync(path.join(ROOT, 'examples'), { withFileTypes: true })
  .filter((e) => e.isDirectory())
  .map((e) => e.name)
  .sort();

test('golden path doc, sample READMEs, and the demo script have no broken links or anchors', () => {
  const files = [DOC, ...exampleDirs.map((d) => `examples/${d}/README.md`), 'examples/golden-path-demo/DEMO_SCRIPT.md'];
  for (const rel of files) assert.deepEqual(brokenLinks(rel), [], rel);
});

test('README and the demo link the in-repo golden path, not the site copy', () => {
  assert.match(read('README.md'), /\]\(docs\/golden-path\.md\)/);
  assert.match(read('examples/golden-path-demo/README.md'), /\]\(\.\.\/\.\.\/docs\/golden-path\.md\)/);
  assert.match(read('examples/golden-path-demo/DEMO_SCRIPT.md'), /\]\(\.\.\/\.\.\/docs\/golden-path\.md\)/);
  for (const rel of ['README.md', 'examples/golden-path-demo/README.md', 'examples/golden-path-demo/DEMO_SCRIPT.md']) {
    assert.ok(!read(rel).includes(SITE_GOLDEN_PATH), `${rel} still links the site golden path`);
  }
});

test('the sample table lists every examples/ project', () => {
  const doc = read(DOC);
  const start = doc.indexOf('\n## Sample projects\n');
  assert.ok(start >= 0);
  const section = doc.slice(start, doc.indexOf('\n## ', start + 1));
  const listed = [...section.matchAll(/^\| \[`([^`]+)`\]\(\.\.\/examples\/\1\/\)/gm)].map((m) => m[1]).sort();
  assert.deepEqual(listed, exampleDirs);
});

test('every agentic-swe command the doc names exists in this CLI', () => {
  const doc = read(DOC);
  const bin = path.join(ROOT, 'bin', 'agentic-swe.cjs');
  const help = spawnSync(process.execPath, [bin, 'help'], { encoding: 'utf8' });
  const workHelp = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'work-engine.cjs'), 'help'], { encoding: 'utf8' });
  const used = new Set([...doc.matchAll(/agentic-swe (setup|doctor|work|receipt|help)\b/g)].map((m) => m[1]));
  assert.deepEqual([...used].sort(), ['doctor', 'help', 'receipt', 'setup', 'work']);
  for (const cmd of used) assert.match(help.stderr, new RegExp(`agentic-swe ${cmd}\\b`), `CLI help lacks ${cmd}`);
  const workSubs = new Set([...doc.matchAll(/agentic-swe work ([a-z-]+)/g)].map((m) => m[1]));
  for (const sub of workSubs) {
    if (sub === 'help') continue;
    assert.match(workHelp.stdout + workHelp.stderr, new RegExp(`^\\s+${sub}\\b`, 'm'), `work help lacks ${sub}`);
  }
  const { parseArgs } = require('../scripts/render-receipt.cjs');
  assert.equal(parseArgs(['node', 'x', 'verify', '--work-dir', 'w']).verify, true);
});
