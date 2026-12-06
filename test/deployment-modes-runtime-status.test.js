'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { lintLine } = require('../scripts/claims-lint.cjs');

const ROOT = path.join(__dirname, '..');
const MODULE_REL = 'scripts/lib/deployment/modes.cjs';
const DOC_REL = 'docs/ops/deployment-modes.md';

const SKIP_DIRS = new Set(['node_modules', '.git', 'test', 'docs', '.worklogs', 'graphify-out', 'coverage']);
const SOURCE_EXT = new Set(['.js', '.cjs', '.mjs', '.ts', '.json', '.sh', '.ps1']);

// A path reference (static, path.join, or dynamic string) or a unique export name.
const REFERENCE_PATTERNS = [
  /deployment['"\s,/\\]+modes(?:\.cjs)?\b/,
  /['"]\.\/modes(?:\.cjs)?['"]/,
  /\b(?:PRIVATE_RUNNER_PROFILE|filterPrivateRunnerEnv|assertPrivateRunnerNetwork|checkHybridRemote|managedControlPlaneStatus|assertSelfHostedTenantIsolation|resolveSelfHostedTenantPath)\b/,
];

function nonTestReferences(root) {
  const hits = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      const rel = path.relative(root, abs).split(path.sep).join('/');
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) walk(abs);
        continue;
      }
      if (!entry.isFile() || !SOURCE_EXT.has(path.extname(entry.name)) || rel === MODULE_REL) continue;
      const text = fs.readFileSync(abs, 'utf8');
      text.split(/\r?\n/).forEach((line, i) => {
        if (REFERENCE_PATTERNS.some((re) => re.test(line))) hits.push(`${rel}:${i + 1}: ${line.trim()}`);
      });
    }
  };
  walk(root);
  return hits;
}

function section(doc, heading) {
  const start = doc.indexOf(heading);
  assert.notEqual(start, -1, `${DOC_REL} is missing section ${heading}`);
  const next = doc.indexOf('\n## ', start + heading.length);
  return doc.slice(start, next === -1 ? undefined : next);
}

test('E1: no non-test file loads scripts/lib/deployment/modes.cjs', () => {
  const hits = nonTestReferences(ROOT);
  assert.deepEqual(
    hits,
    [],
    `${MODULE_REL} is now referenced outside test/. ${DOC_REL} says the mode helpers are NOT applied ` +
      'by the CLI or work engine at runtime; update that doc (Runtime status + each "Tested vs limit" row) ' +
      'and this test in the same PR.\n' +
      hits.join('\n'),
  );
});

test('E1: reference scanner catches static, path.join, dynamic and export-name loads', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'e1-modes-scan-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (rel, body) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), body);
  };
  write(MODULE_REL, "module.exports = { checkHybridRemote() {} };\n");
  write('scripts/a.cjs', "require('./lib/deployment/modes.cjs');\n");
  write('scripts/b.cjs', "require(path.join(__dirname, 'lib', 'deployment', 'modes.cjs'));\n");
  write('scripts/lib/deployment/c.cjs', "const m = require('./modes');\n");
  write('bin/d.js', 'const { PRIVATE_RUNNER_PROFILE } = load();\n');
  write('test/e.test.js', "require('../scripts/lib/deployment/modes.cjs');\n");
  write('docs/f.md', 'scripts/lib/deployment/modes.cjs\n');
  write('scripts/clean.cjs', "const mode = 'self-hosted';\n");

  const files = nonTestReferences(root).map((h) => h.split(':')[0]).sort();
  assert.deepEqual(files, ['bin/d.js', 'scripts/a.cjs', 'scripts/b.cjs', 'scripts/lib/deployment/c.cjs']);
});

test('E1: doc says every mode is library-tested only, not applied at runtime, operator-enforced', () => {
  const doc = fs.readFileSync(path.join(ROOT, DOC_REL), 'utf8');
  const status = section(doc, '## Runtime status (read first)');
  assert.match(status, /tested as library behavior in this repo/);
  assert.match(status, /not applied by the CLI or work engine at runtime/);
  assert.match(status, /Operators must enforce the equivalent at their runner and network/);
  assert.match(status, /Managed and hybrid planes remain not implemented/);

  for (const heading of ['## 1. Self-hosted', '## 2. Private runners', '## 3. Managed (control plane)', '## 4. Hybrid']) {
    const body = section(doc, heading);
    const runtime = body.split('\n').find((l) => l.startsWith('- **Runtime:**'));
    assert.ok(runtime, `${heading} has no "- **Runtime:**" row`);
    assert.match(runtime, /tested as library behavior in this repo/, heading);
    assert.match(runtime, /not applied by the CLI or work engine at runtime/, heading);
  }
  for (const heading of ['## 3. Managed (control plane)', '## 4. Hybrid']) {
    assert.match(section(doc, heading), /remains Planned — not implemented/, heading);
  }
  for (const heading of ['## 1. Self-hosted', '## 2. Private runners', '## 4. Hybrid']) {
    assert.match(section(doc, heading), /Operators must enforce the equivalent/, heading);
  }
});

test('E1: runtime-status wording passes claims-lint rules (safe for the site Enterprise page)', () => {
  const doc = fs.readFileSync(path.join(ROOT, DOC_REL), 'utf8');
  const lines = [
    ...section(doc, '## Runtime status (read first)').split('\n'),
    ...doc.split('\n').filter((l) => l.startsWith('- **Runtime:**')),
  ].filter((l) => l.trim());
  assert.ok(lines.length >= 5);
  for (const line of lines) {
    assert.deepEqual(lintLine({ line, heading: '', generatedBlock: false }), [], line);
  }
});
