'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { computeCatalogCounts } = require('../scripts/lib/catalog/counts.cjs');
const {
  MANIFEST_TARGETS,
  rewriteManifest,
  rewriteTarget,
} = require('../scripts/render-catalog-counts.cjs');
const { SUPPORTED_HOSTS } = require('../scripts/lib/install-state/hosts.cjs');
const HOST_ADAPTERS = require('../config/host-adapters.json');

const REPO_ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
const README = read('README.md');
const PUBLIC_FILES = ['README.md', 'references/gemini-tools.md', ...MANIFEST_TARGETS.map((m) => m.file)];
const COUNT_PHRASE_RE = /(\d+)\+?\s+(?:specialist\s+)?(?:subagents?|specialists|agents)\b|subagents-(\d+)%2B/gi;
const MARKER_BLOCK_RE = /<!--\s*catalog-counts:start[\s\S]*?catalog-counts:end\s*-->/g;
const total = computeCatalogCounts(path.join(REPO_ROOT, 'agents', 'subagents')).total;

function countsIn(text) {
  return [...text.matchAll(COUNT_PHRASE_RE)].map((m) => ({ phrase: m[0], n: Number(m[1] || m[2]) }));
}

function readmeSection(heading) {
  const start = README.indexOf(`\n## ${heading}\n`);
  assert.ok(start >= 0, `README section "${heading}" missing`);
  const end = README.indexOf('\n## ', start + 1);
  return README.slice(start, end < 0 ? undefined : end);
}

test('README Node badge matches engines.node', () => {
  const engines = JSON.parse(read('package.json')).engines.node;
  const badges = [...README.matchAll(/img\.shields\.io\/badge\/node-([^-"]+)-/g)].map((m) => decodeURIComponent(m[1]));
  assert.deepEqual(badges, [engines], `Node badge(s) ${JSON.stringify(badges)} must equal engines.node ${engines}`);
});

test('README and plugin manifests carry no stale Node 18 or 135+ literal', () => {
  for (const rel of PUBLIC_FILES) {
    const text = read(rel);
    assert.doesNotMatch(text, />=\s*18\b|%3E%3D18\b|node-18\b/i, `${rel} still states Node 18`);
    assert.doesNotMatch(text, /\b135\+/, `${rel} still states 135+`);
  }
});

test('every subagent count in README and plugin manifests equals the generated total', () => {
  for (const rel of PUBLIC_FILES) {
    const found = countsIn(read(rel));
    assert.ok(found.length > 0, `${rel} has no subagent count to check`);
    for (const { phrase, n } of found) {
      assert.equal(n, total, `${rel}: "${phrase}" differs from generated count ${total}`);
    }
  }
});

test('README subagent counts live only inside catalog-counts markers', () => {
  const outside = countsIn(README.replace(MARKER_BLOCK_RE, ''));
  assert.deepEqual(outside.map((c) => c.phrase), [], 'hand-typed count outside a catalog-counts block');
});

test('plugin manifest counts are what the generator writes', () => {
  const counts = computeCatalogCounts(path.join(REPO_ROOT, 'agents', 'subagents'));
  for (const { file } of MANIFEST_TARGETS) {
    const result = rewriteTarget(file, counts);
    assert.equal(result.status, 'unchanged', `${file}: ${result.status}${result.reason ? ` (${result.reason})` : ''}`);
  }
});

test('rewriteManifest fixes a stale count, keeps formatting, and fails closed', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'catalog-manifest-'));
  try {
    const counts = { total: 7, categories: [] };
    const file = path.join(dir, 'plugin.json');
    fs.writeFileSync(file, '{\n    "name": "x",\n    "description": "pipeline — 135+ specialist agents"\n}\n');
    const changed = rewriteManifest(file, ['description'], counts);
    assert.equal(changed.status, 'changed');
    assert.equal(changed.after, '{\n    "name": "x",\n    "description": "pipeline — 7+ specialist agents"\n}\n');

    fs.writeFileSync(file, changed.after);
    assert.equal(rewriteManifest(file, ['description'], counts).status, 'unchanged');

    fs.writeFileSync(file, '{ "description": "pipeline with agents" }\n');
    assert.equal(rewriteManifest(file, ['description'], counts).status, 'no-marker');
    assert.equal(rewriteManifest(file, ['missing', 0, 'description'], counts).status, 'no-marker');

    fs.writeFileSync(file, '{ "a": "135+ specialist agents", "description": "135+ specialist agents" }\n');
    assert.throws(() => rewriteManifest(file, ['description'], counts), /not a unique/);

    assert.equal(rewriteManifest(path.join(dir, 'absent.json'), ['description'], counts).status, 'missing');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('README receipt sample is the renderer output for its fixture', () => {
  const sample = README.match(/Sample from `test\/fixtures\/receipt\/lean-happy\/`:\n\n```markdown\n([\s\S]*?)\n```\n/);
  assert.ok(sample, 'README receipt sample block missing');
  const out = execFileSync(process.execPath, ['scripts/render-receipt.cjs', '--work-dir', 'test/fixtures/receipt/lean-happy'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  });
  assert.equal(sample[1], out.replace(/\n+$/, ''));
});

test('Quickstart presents Claude Code, Cursor, Codex, and OpenCode with real setup host values', () => {
  const quickstart = readmeSection('Quickstart');
  const rows = [...quickstart.matchAll(/^\| \*\*([^*]+)\*\* \| `([\w-]+)` \| (yes|no)\b/gm)]
    .map(([, name, host, hook]) => ({ name, host, hook }));
  assert.deepEqual(rows.map((r) => r.host), ['claude-code', 'cursor', 'codex', 'opencode']);
  for (const { host, hook } of rows) {
    assert.ok(SUPPORTED_HOSTS.includes(host), `${host} is not a setup host`);
    assert.equal(hook === 'yes', HOST_ADAPTERS[host].policy_hook === true, `${host} policy hook claim`);
  }
  assert.doesNotMatch(quickstart, /Then in Claude Code/);
});

test('README host table policy-hook claims match host-adapters.json', () => {
  const install = readmeSection('Install & first run');
  const rows = [...install.matchAll(/^\| \*\*[^*]+\*\* \| `agentic-swe setup --host ([\w-]+)`[^|]*\| (yes|no)\b/gm)];
  assert.deepEqual(rows.map((r) => r[1]).sort(), [...SUPPORTED_HOSTS].sort(), 'one row per setup host');
  for (const [, host, hook] of rows) {
    assert.equal(hook === 'yes', HOST_ADAPTERS[host].policy_hook === true, `${host} policy hook claim`);
  }
  for (const [, host] of README.matchAll(/--host ([a-z][\w-]*)/g)) {
    assert.ok(SUPPORTED_HOSTS.includes(host) || host === 'all', `README names unknown host ${host}`);
  }
});

test('README and plugin manifests make no autonomy capability claim', () => {
  for (const rel of [...PUBLIC_FILES, 'package.json']) {
    const text = read(rel);
    assert.doesNotMatch(text, /autonomous/i, `${rel} claims autonomy`);
    assert.doesNotMatch(text, /nothing ships without/i, `${rel} uses absolute shipping wording`);
  }
});
