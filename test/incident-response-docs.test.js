'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const OPS = 'docs/ops';
const RUNBOOK = `${OPS}/incident-response.md`;

function read(rel) {
  return fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
}

function stripCodeFences(md) {
  return md.replace(/^```[\s\S]*?^```/gm, '');
}

function githubSlug(heading) {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s/g, '-');
}

function headingSlugs(md) {
  return new Set(
    stripCodeFences(md)
      .split('\n')
      .filter((l) => /^#{1,6}\s/.test(l))
      .map((l) => githubSlug(l.replace(/^#{1,6}\s+/, '').replace(/`/g, ''))),
  );
}

function relativeLinks(md) {
  const out = [];
  for (const m of stripCodeFences(md).matchAll(/\]\(([^)\s]+)\)/g)) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(m[1])) continue;
    out.push(m[1]);
  }
  return out;
}

function tabletopRecords() {
  return fs
    .readdirSync(path.join(REPO_ROOT, OPS))
    .filter((n) => /^incident-tabletop-\d{4}-\d{2}-\d{2}\.md$/.test(n))
    .sort();
}

function incidentDocs() {
  return [RUNBOOK, ...tabletopRecords().map((n) => `${OPS}/${n}`)];
}

test('incident runbook and at least one tabletop record exist', () => {
  assert.ok(fs.existsSync(path.join(REPO_ROOT, RUNBOOK)), `${RUNBOOK} is missing`);
  assert.ok(tabletopRecords().length >= 1, 'no docs/ops/incident-tabletop-YYYY-MM-DD.md record');
});

test('relative links and anchors in incident docs resolve', () => {
  for (const rel of [...incidentDocs(), 'SECURITY.md']) {
    const md = read(rel);
    for (const link of relativeLinks(md)) {
      const [file, anchor] = link.split('#');
      const targetRel = file ? path.normalize(path.join(path.dirname(rel), file)) : rel;
      assert.ok(fs.existsSync(path.join(REPO_ROOT, targetRel)), `${rel}: broken link ${link}`);
      if (anchor && targetRel.endsWith('.md')) {
        assert.ok(headingSlugs(read(targetRel)).has(anchor), `${rel}: missing anchor #${anchor} in ${targetRel}`);
      }
    }
  }
});

test('runbook names the founder as sole incident owner with best-effort response and no on-call', () => {
  const md = read(RUNBOOK);
  assert.match(md, /Incident owner and only escalation point \| Suraj Gupta \(\[@surajSFDC\]/);
  assert.match(md, /\| Backup \| None\./);
  assert.match(md, /no on-call rotation and no paging/);
  assert.match(md, /best effort/);
  assert.doesNotMatch(md, /within \d+\s*(minutes?|hours?|business days?)/i, 'runbook must not promise response times');
});

test('runbook has a severity matrix with SEV1 to SEV3', () => {
  const md = read(RUNBOOK);
  assert.match(md, /^## 3\. Severity matrix$/m);
  for (const sev of ['SEV1 — critical', 'SEV2 — high', 'SEV3 — moderate']) {
    assert.match(md, new RegExp(`^\\| \\*\\*${sev}\\*\\* \\|`, 'm'), `severity row ${sev} missing`);
  }
});

test('runbook states there is no service or monitoring and labels unbuilt items Planned', () => {
  const md = read(RUNBOOK);
  assert.match(md, /There is \*\*no running production service\*\*/);
  assert.match(md, /there is \*\*no automated monitoring or alerting\*\*/);
  for (const line of md.split('\n')) {
    if (/AE-045[bcd]\b/.test(line)) {
      assert.match(line, /\*Planned/, `unbuilt item mentioned without a Planned label: ${line.trim()}`);
    }
  }
});

test('runbook references to repo code still exist', () => {
  const md = read(RUNBOOK);
  for (const m of md.matchAll(/`((?:scripts|test)\/[\w./-]+\.(?:cjs|js))`/g)) {
    assert.ok(fs.existsSync(path.join(REPO_ROOT, m[1])), `runbook cites missing file ${m[1]}`);
  }
  assert.match(md, /`revokeSkill` in `scripts\/lib\/skills\/skill-registry\.cjs`/);
  const registry = read('scripts/lib/skills/skill-registry.cjs');
  assert.match(registry, /^function revokeSkill\(/m);
  assert.match(registry, /^\s+revokeSkill,$/m, 'revokeSkill is no longer exported');
});

test('runbook rollback section points at the release checklist rollback options', () => {
  const md = read(RUNBOOK);
  assert.match(md, /^## 6\. Release rollback$/m);
  assert.match(md, /\]\(\.\.\/RELEASE-CHECKLIST\.md#rollback\)/);
});

test('every tabletop record is listed in the runbook and has the required sections', () => {
  const md = read(RUNBOOK);
  for (const name of tabletopRecords()) {
    const date = name.match(/(\d{4}-\d{2}-\d{2})/)[1];
    assert.match(md, new RegExp(`^\\| ${date} \\|.*\\]\\(${name.replace(/\./g, '\\.')}\\)`, 'm'), `${name} not listed under Exercises`);
    const record = read(`${OPS}/${name}`);
    assert.match(record, new RegExp(`^# Tabletop exercise: .+\\(${date}\\)$`, 'm'));
    for (const h of ['## Scenario', '## Timeline', '## Decisions', '## Gaps found']) {
      assert.match(record, new RegExp(`^${h}$`, 'm'), `${name}: missing "${h}"`);
    }
    assert.match(record, /\*\*Format:\*\*/);
    assert.match(record, /simulated/i, `${name}: must say which steps were simulated`);
  }
});

test('SECURITY.md links the incident runbook', () => {
  assert.match(read('SECURITY.md'), /\]\(docs\/ops\/incident-response\.md\)/);
});
