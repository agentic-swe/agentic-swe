'use strict';

const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { parseYamlSubset } = require('./helpers/yaml-subset.cjs');

const REPO_ROOT = path.resolve(__dirname, '..');

const COMMUNITY_DOCS = ['GOVERNANCE.md', 'SUPPORT.md', 'CONTRIBUTING.md', 'SECURITY.md', 'CODE_OF_CONDUCT.md'];

// SHA-256 of https://www.contributor-covenant.org/version/2/1/code_of_conduct/code_of_conduct.md
// (leading blank line removed), with the contact still "[INSERT CONTACT METHOD]".
const CONTRIBUTOR_COVENANT_2_1_SHA256 = '8aa745a47b709aa2398f18369ea80095574c899494fe2113383ee749fc5d18a0';
const COC_CONTACT_RE = /(responsible for enforcement at )(.+?)(\. All complaints will be reviewed)/;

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
    const target = m[1];
    if (/^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
    out.push(target);
  }
  return out;
}

function documentedLabels(governance) {
  const section = governance.split(/^### Label set$/m)[1];
  assert.ok(section, 'GOVERNANCE.md must have a "### Label set" section');
  const labels = new Set();
  for (const m of section.split(/^## /m)[0].matchAll(/^\|\s*`([^`]+)`\s*\|/gm)) labels.add(m[1]);
  return labels;
}

function issueTemplateLabels() {
  const dir = path.join(REPO_ROOT, '.github', 'ISSUE_TEMPLATE');
  const labels = new Set();
  for (const name of fs.readdirSync(dir)) {
    if (name.endsWith('.yml') && name !== 'config.yml') {
      const form = parseYamlSubset(fs.readFileSync(path.join(dir, name), 'utf8'), name);
      for (const l of form.labels || []) labels.add(l);
      continue;
    }
    if (!name.endsWith('.md')) continue;
    const front = fs.readFileSync(path.join(dir, name), 'utf8').match(/^---\n([\s\S]*?)\n---/);
    if (!front) continue;
    const line = front[1].match(/^labels:\s*(.+)$/m);
    if (!line) continue;
    for (const l of line[1].replace(/[[\]"']/g, '').split(',')) {
      if (l.trim()) labels.add(l.trim());
    }
  }
  return labels;
}

test('community files exist at the repo root', () => {
  for (const rel of COMMUNITY_DOCS) {
    assert.ok(fs.existsSync(path.join(REPO_ROOT, rel)), `${rel} is missing`);
  }
});

test('relative links and anchors in community files resolve', () => {
  for (const rel of COMMUNITY_DOCS) {
    const md = read(rel);
    for (const link of relativeLinks(md)) {
      const [file, anchor] = link.split('#');
      const targetRel = file ? path.normalize(path.join(path.dirname(rel), file)) : rel;
      const abs = path.join(REPO_ROOT, targetRel);
      assert.ok(fs.existsSync(abs), `${rel}: broken link ${link}`);
      if (anchor && targetRel.endsWith('.md')) {
        assert.ok(headingSlugs(read(targetRel)).has(anchor), `${rel}: missing anchor #${anchor} in ${targetRel}`);
      }
    }
  }
});

test('GOVERNANCE names the sole maintainer, bus-factor risk, DCO, and human merge of agent PRs', () => {
  const gov = read('GOVERNANCE.md');
  assert.match(gov, /Sole maintainer and final decision-maker \| Suraj Gupta \(\[@surajSFDC\]/);
  assert.match(gov, /^### Bus-factor risk$/m);
  assert.match(gov, /bus factor of one/);
  assert.match(gov, /git commit -s/);
  assert.match(gov, /^### Pull requests written by AI agents$/m);
  assert.match(gov, /Agents have no account or merge rights of their own/);
  assert.match(gov, /stay as draft pull requests until the human maintainer has reviewed the exact diff and merges it/);
  const codeowners = read('.github/CODEOWNERS');
  assert.match(codeowners, /^\*\s+@surajSFDC\s*$/m, 'GOVERNANCE says @surajSFDC owns every path; CODEOWNERS disagrees');
});

test('GOVERNANCE required checks match the workflows that produce them', () => {
  const gov = read('GOVERNANCE.md');
  assert.match(gov, /`test \(22\)` and `main-merge-source`/);
  const ci = read('.github/workflows/ci.yml');
  assert.match(ci, /^\s{2}test:\s*$/m, 'ci.yml no longer has a `test` job');
  assert.match(ci, /node-version:\s*\[[^\]]*\b22\b[^\]]*\]/, 'ci.yml matrix no longer includes Node 22');
  const mms = read('.github/workflows/main-merge-source.yml');
  assert.match(mms, /^\s+name:\s*main-merge-source\s*$/m);
});

test('triage label set documents every label applied by an issue template', () => {
  const documented = documentedLabels(read('GOVERNANCE.md'));
  assert.ok(documented.size >= 5, `expected a label table, found ${documented.size} labels`);
  const fromTemplates = issueTemplateLabels();
  assert.ok(fromTemplates.size > 0, 'expected issue templates to apply labels');
  for (const l of fromTemplates) {
    assert.ok(documented.has(l), `issue template label "${l}" is not documented in GOVERNANCE.md`);
  }
});

test('SUPPORT lists Issues, Discussions, and private security reporting with no SLA', () => {
  const support = read('SUPPORT.md');
  assert.match(support, /https:\/\/github\.com\/agentic-swe\/agentic-swe\/issues/);
  assert.match(support, /https:\/\/github\.com\/agentic-swe\/agentic-swe\/discussions/);
  assert.match(support, /Private vulnerability reporting, as described in \[`SECURITY\.md`\]\(SECURITY\.md\)/);
  assert.match(support, /no service-level agreement/);
  assert.match(support, /no paid support/);
  assert.match(support, /about a week/);
  assert.doesNotMatch(support, /\b24\/7\b|within \d+\s*(hours?|business days?)/i, 'SUPPORT must not promise response times');
});

test('CODE_OF_CONDUCT is Contributor Covenant 2.1 verbatim apart from the enforcement contact', () => {
  const coc = read('CODE_OF_CONDUCT.md');
  const contact = coc.match(COC_CONTACT_RE);
  assert.ok(contact, 'enforcement contact sentence not found');
  assert.notEqual(contact[2].trim(), '', 'enforcement contact is blank');
  assert.notEqual(contact[2], '[INSERT CONTACT METHOD]', 'template placeholder left in place');
  assert.doesNotMatch(contact[2], /TODO/i, 'enforcement contact still a TODO');
  assert.match(contact[2], /security\/advisories\/new/, 'enforcement contact must offer the private advisory channel');
  assert.doesNotMatch(contact[2], /[\w.+-]+@[\w-]+\.[\w.]+/, 'no email address is designated for enforcement');
  const normalized = coc.replace(COC_CONTACT_RE, '$1[INSERT CONTACT METHOD]$3');
  const digest = crypto.createHash('sha256').update(normalized).digest('hex');
  assert.equal(digest, CONTRIBUTOR_COVENANT_2_1_SHA256, 'CODE_OF_CONDUCT.md differs from the official 2.1 text');
});

test('community files use the Agentic SWE brand without capability overclaims', () => {
  for (const rel of ['GOVERNANCE.md', 'SUPPORT.md']) {
    const md = read(rel);
    assert.doesNotMatch(md, /AutoEng/, `${rel}: AutoEng is labelled direction only (PD-70)`);
    assert.doesNotMatch(md, /\bunlimited\b|\bautonomous\b/i, `${rel}: unbounded capability wording`);
  }
});
