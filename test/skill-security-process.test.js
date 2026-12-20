'use strict';

/**
 * AE-044d — public skill contribution rules, private reporting of malicious or
 * vulnerable skills, and the revoke path, as documented in
 * docs/skill-contribution.md and SECURITY.md.
 */

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { minimalChildEnv } = require('../scripts/lib/shared/child-env.cjs');
const { revokeSkill, REVOCATION_NAME } = require('../scripts/lib/skills/skill-registry.cjs');
const { ALLOWED_EXTERNAL_ORIGINS } = require('../scripts/lib/skills/skill-external-publish.cjs');

const REPO_ROOT = path.join(__dirname, '..');
const SKILL_DOC = 'docs/skill-contribution.md';
const SECURITY = 'SECURITY.md';
const CLI = path.join(REPO_ROOT, 'scripts', 'skill-catalog.cjs');
const FIXTURE_REGISTRY = path.join(__dirname, 'fixtures', 'skill-catalog', 'registry');
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;

function read(rel) {
  return fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
}

function githubSlug(heading) {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s/g, '-');
}

function anchorsOf(rel) {
  const anchors = new Set();
  let inFence = false;
  for (const line of read(rel).split('\n')) {
    if (/^\s*```/.test(line)) inFence = !inFence;
    if (inFence) continue;
    const m = /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(line);
    if (m) anchors.add(githubSlug(m[1]));
  }
  return anchors;
}

function section(rel, heading) {
  const text = read(rel);
  const start = text.indexOf(`\n## ${heading}\n`);
  assert.ok(start >= 0, `${rel} has a "## ${heading}" section`);
  const next = text.indexOf('\n## ', start + 1);
  return text.slice(start, next < 0 ? undefined : next);
}

/** Relative markdown links outside code fences whose file or #anchor does not exist. */
function brokenLinks(rel) {
  const broken = [];
  let inFence = false;
  for (const line of read(rel).split('\n')) {
    if (/^\s*```/.test(line)) inFence = !inFence;
    if (inFence) continue;
    for (const m of line.matchAll(/\]\(([^)\s]+)\)/g)) {
      const target = m[1];
      if (/^[a-z]+:/i.test(target)) continue;
      const [file, anchor] = target.split('#');
      const resolved = file ? path.normalize(path.join(path.dirname(rel), file)) : rel;
      if (!fs.existsSync(path.join(REPO_ROOT, resolved))) {
        broken.push(`${target} (missing ${resolved})`);
        continue;
      }
      if (anchor && resolved.endsWith('.md') && !anchorsOf(resolved).has(anchor)) {
        broken.push(`${target} (no #${anchor} in ${resolved})`);
      }
    }
  }
  return broken;
}

function runCatalogCli(args) {
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    shell: false,
    env: minimalChildEnv(),
  });
}

describe('AE-044d documentation links', () => {
  for (const rel of [SKILL_DOC, SECURITY]) {
    it(`${rel}: every relative link and #anchor resolves`, () => {
      assert.deepEqual(brokenLinks(rel), []);
    });
  }

  it('SECURITY.md has a Skills section linking to the skill report and revoke sections', () => {
    const skills = section(SECURITY, 'Skills');
    assert.match(skills, /\]\(docs\/skill-contribution\.md#reporting-a-malicious-or-vulnerable-skill\)/);
    assert.match(skills, /revoked/);
    const anchors = anchorsOf(SKILL_DOC);
    for (const a of ['reporting-a-malicious-or-vulnerable-skill', 'revoking-a-skill', 'rules-for-contributing-a-skill']) {
      assert.ok(anchors.has(a), `${SKILL_DOC} has #${a}`);
    }
  });

  it('CONTRIBUTING.md still points contributors at docs/skill-contribution.md', () => {
    assert.match(read('CONTRIBUTING.md'), /\]\(docs\/skill-contribution\.md[)#]/);
  });
});

describe('AE-044d private reporting channel', () => {
  it('the skill doc sends reports to GitHub private vulnerability reporting, not a public issue', () => {
    const report = section(SKILL_DOC, 'Reporting a malicious or vulnerable skill');
    assert.match(report, /private vulnerability reporting/i);
    assert.match(report, /\*\*Security\*\* tab/);
    assert.match(report, /\*\*Report a vulnerability\*\*/);
    assert.match(report, /private security advisory/i);
    assert.match(report, /Do not put the details in a public issue/);
  });

  it('SECURITY.md uses the same private channel for skills', () => {
    const text = read(SECURITY);
    assert.match(text, /private vulnerability reporting/i);
    assert.match(text, /Report a vulnerability/);
    assert.match(section(SECURITY, 'Skills'), /Report it privately/);
  });

  for (const rel of [SKILL_DOC, SECURITY]) {
    it(`${rel}: no email address is invented`, () => {
      assert.deepEqual(read(rel).match(EMAIL_RE) || [], []);
    });
  }

  it('the skill doc says plainly there is no security email address', () => {
    assert.match(section(SKILL_DOC, 'Reporting a malicious or vulnerable skill'), /no security email address/);
  });
});

describe('AE-044d contribution rules match the repository', () => {
  const rules = () => section(SKILL_DOC, 'Rules for contributing a skill');

  it('names the sole maintainer from GOVERNANCE.md and CODEOWNERS', () => {
    const governance = read('GOVERNANCE.md');
    assert.match(governance, /@surajSFDC/);
    assert.match(read('.github/CODEOWNERS'), /@surajSFDC/);
    assert.match(rules(), /one maintainer, Suraj Gupta \(\[@surajSFDC\]/);
    assert.match(rules(), /GOVERNANCE\.md#maintainer/);
  });

  it('lists exactly the required checks named in GOVERNANCE.md', () => {
    const governance = read('GOVERNANCE.md');
    for (const check of ['test (22)', 'main-merge-source']) {
      assert.ok(governance.includes(`\`${check}\``), `GOVERNANCE.md names ${check}`);
      assert.ok(rules().includes(`\`${check}\``), `rules name ${check}`);
    }
  });

  it('requires DCO sign-off and links DCO.md', () => {
    assert.match(rules(), /`git commit -s`/);
    assert.match(rules(), /\]\(\.\.\/DCO\.md\)/);
  });

  it('the external publish allowlist in the doc equals ALLOWED_EXTERNAL_ORIGINS', () => {
    const line = rules().split('\n').find((l) => l.includes('external publication'));
    assert.ok(line, 'rules describe the external publish allowlist');
    const named = new Set([...line.matchAll(/`([a-z-]+)`/g)].map((m) => m[1]));
    assert.deepEqual([...named].sort(), [...ALLOWED_EXTERNAL_ORIGINS].sort());
    assert.match(line, /`ORIGIN_NOT_ALLOWED`/);
  });

  it('requires a verified approval_ref and points at governed publication', () => {
    assert.match(rules(), /`approval_ref`/);
    assert.match(rules(), /#governed-publication-maintainer/);
    assert.match(rules(), /catalog\/skills\.md#provenance/);
  });
});

describe('AE-044d revoke path', () => {
  it('the doc names the real function, revocation file, and CLI flag', () => {
    const revoke = section(SKILL_DOC, 'Revoking a skill');
    assert.equal(typeof revokeSkill, 'function');
    assert.match(revoke, /`revokeSkill` in `scripts\/lib\/skills\/skill-registry\.cjs`/);
    assert.ok(revoke.includes(`\`${REVOCATION_NAME}\``), `doc names ${REVOCATION_NAME}`);
    assert.match(revoke, /`node scripts\/skill-catalog\.cjs --registry <dir>`/);
    assert.match(revoke, /no CLI command for it yet/);
    assert.match(read('docs/ops/incident-response.md'), /`revokeSkill`/);
  });

  it('a revoked registry version is marked revoked in the next catalog build (CLI)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ae044d-registry-'));
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'ae044d-catalog-'));
    try {
      fs.cpSync(FIXTURE_REGISTRY, dir, { recursive: true });
      const before = runCatalogCli(['--registry', dir, '--out-dir', out]);
      assert.equal(before.status, 0, before.stderr);
      const entryBefore = JSON.parse(fs.readFileSync(path.join(out, 'skills.json'), 'utf8')).skills.find((s) => s.name === 'cat-public-active');
      assert.equal(entryBefore.current_version, '1.1.0');
      assert.equal(entryBefore.versions.find((v) => v.version === '1.1.0').state, 'active');

      const r = revokeSkill({ registryRoot: dir, name: 'cat-public-active', version: '1.1.0', actor: 'maintainer', reason: 'malicious' });
      assert.equal(r.ok, true, JSON.stringify(r));
      assert.ok(fs.existsSync(path.join(dir, REVOCATION_NAME)));

      const after = runCatalogCli(['--registry', dir, '--out-dir', out]);
      assert.equal(after.status, 0, after.stderr);
      const catalog = JSON.parse(fs.readFileSync(path.join(out, 'skills.json'), 'utf8'));
      const entry = catalog.skills.find((s) => s.name === 'cat-public-active');
      const revoked = entry.versions.find((v) => v.version === '1.1.0');
      assert.equal(revoked.state, 'revoked');
      assert.equal(revoked.provenance.content_digest.verified, true);
      assert.equal(entry.current_version, '1.0.0');

      const md = fs.readFileSync(path.join(out, 'skills.md'), 'utf8');
      const row = md.split('\n').find((l) => l.startsWith('|') && l.includes('1.1.0') && l.includes('revoked'));
      assert.ok(row, 'markdown version table shows 1.1.0 as revoked');

      assert.equal(revokeSkill({ registryRoot: dir, name: 'cat-public-active', version: '1.0.0', actor: 'maintainer', reason: 'malicious' }).ok, true);
      const last = runCatalogCli(['--registry', dir, '--out-dir', out]);
      assert.equal(last.status, 0, last.stderr);
      const gone = JSON.parse(fs.readFileSync(path.join(out, 'skills.json'), 'utf8')).skills.find((s) => s.name === 'cat-public-active');
      assert.equal(gone.state, 'revoked');
      assert.equal(gone.current_version, null);
      assert.deepEqual(gone.versions.map((v) => v.state), ['revoked', 'revoked']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(out, { recursive: true, force: true });
    }
  });
});
