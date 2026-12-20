'use strict';

/**
 * AE-044a — public skill catalog generator (PD-30 / PD-71; reuses AE-037b filter).
 * AE-044c — provenance (content digest re-verified, git tag + commit, verified approval_ref).
 */

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { minimalChildEnv } = require('../scripts/lib/shared/child-env.cjs');
const {
  validateCatalog,
  buildPublicCatalog,
  serializeCatalogJson,
  renderCatalogMarkdown,
  compareVersionsDesc,
  approvalProvenance,
  listApprovalRequests,
  RELEASE_PROVENANCE,
  VOLTAGENT_DERIVED,
} = require('../scripts/lib/skills/skill-catalog.cjs');
const {
  parseSkillTagRefs,
  listSkillTags,
  loadFirstPartyCatalogInputs,
  loadRegistryCatalogInputs,
  resolveRegistryApprovals,
  renderCatalogOutputs,
  checkCatalogFiles,
} = require('../scripts/lib/skills/skill-catalog-sources.cjs');
const { revokeSkill, deprecateSkill } = require('../scripts/lib/skills/skill-registry.cjs');
const { digestSkillFile } = require('../scripts/lib/skills/skill-integrity.cjs');
const { LIBRARY_CONFIG } = require('../scripts/lib/skills/first-party-library.cjs');
const { recordApproval } = require('../scripts/lib/work-engine/record-approval.cjs');

const REPO_ROOT = path.join(__dirname, '..');
const FIXTURE_REGISTRY = path.join(__dirname, 'fixtures', 'skill-catalog', 'registry');
const CATALOG_JSON = path.join(REPO_ROOT, 'docs', 'catalog', 'skills.json');
const CLI = path.join(REPO_ROOT, 'scripts', 'skill-catalog.cjs');
const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const SHA_C = 'c'.repeat(40);

const FIXTURE_TAGS = Object.freeze([
  { ref: 'skill/cat-public-active/v1.1.0', name: 'cat-public-active', version: '1.1.0', commit: SHA_A },
  { ref: 'skill/cat-private-secret/v1.0.0', name: 'cat-private-secret', version: '1.0.0', commit: SHA_B },
  { ref: 'skill/cat-mixed/v2.0.0', name: 'cat-mixed', version: '2.0.0', commit: SHA_C },
]);

const NON_PUBLIC_NAMES = ['cat-private-secret', 'cat-org-internal', 'cat-team-internal', 'cat-unknown-visibility'];

function fixtureCatalog(extra = {}) {
  return buildPublicCatalog({
    firstParty: null,
    registry: loadRegistryCatalogInputs(FIXTURE_REGISTRY),
    tags: FIXTURE_TAGS.map((t) => ({ ...t })),
    ...extra,
  });
}

function bySkill(catalog, name) {
  return catalog.skills.find((s) => s.name === name);
}

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `agentic-swe-${prefix}-`));
}

function copyRegistryFixture() {
  const dir = tmpDir('catalog-registry');
  fs.cpSync(FIXTURE_REGISTRY, dir, { recursive: true });
  return dir;
}

function copyFirstPartyRoot() {
  const root = tmpDir('catalog-fp');
  fs.mkdirSync(path.join(root, 'config'), { recursive: true });
  fs.copyFileSync(path.join(REPO_ROOT, LIBRARY_CONFIG), path.join(root, LIBRARY_CONFIG));
  const lib = JSON.parse(fs.readFileSync(path.join(root, LIBRARY_CONFIG), 'utf8'));
  for (const row of lib.skills) {
    fs.cpSync(path.join(REPO_ROOT, 'skills', row.name), path.join(root, 'skills', row.name), { recursive: true });
  }
  return root;
}

describe('AE-044a committed catalog', () => {
  it('docs/catalog/skills.json validates against schemas/skill-catalog.schema.json', () => {
    const catalog = JSON.parse(fs.readFileSync(CATALOG_JSON, 'utf8'));
    const v = validateCatalog(catalog);
    assert.equal(v.ok, true, v.errors && v.errors.join('\n'));
    assert.equal(catalog.counts.skills, 10);
    assert.equal(catalog.sources.first_party_library, LIBRARY_CONFIG);
  });

  it('committed docs/catalog output is up to date (fails closed on drift)', async () => {
    const r = await checkCatalogFiles({ repoRoot: REPO_ROOT });
    assert.deepEqual(r.drift, [], 'regenerate with: node scripts/skill-catalog.cjs');
    assert.equal(r.ok, true);
  });

  it('npm run verify runs the catalog freshness check', () => {
    const { scripts } = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
    assert.match(scripts.verify, /node scripts\/skill-catalog\.cjs --check(?:\s|$)/);
    assert.equal(scripts['catalog:skills'], 'node scripts/skill-catalog.cjs');
  });

  it('first-party entries carry version history, validation, maintainer, digest, origin', async () => {
    const { catalog } = await renderCatalogOutputs({ repoRoot: REPO_ROOT, tags: [] });
    assert.equal(catalog.skills.length, 10);
    for (const s of catalog.skills) {
      assert.equal(s.visibility, 'public');
      assert.ok(s.versions.length >= 1, `${s.name} has version history`);
      assert.equal(s.validation.status, 'verified', `${s.name}: ${s.validation.errors.join('; ')}`);
      assert.equal(s.maintainer, 'agentic-swe');
      assert.match(s.digest, /^[a-f0-9]{64}$/);
      assert.equal(s.origin, 'first-party');
      const manifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'skills', s.name, 'manifest.json'), 'utf8'));
      assert.equal(s.digest, manifest.digest);
      assert.equal(s.current_version, manifest.version);
      assert.equal(s.versions[0].tag, `skill/${s.name}/v${manifest.version}`);
      assert.equal(s.versions[0].tag_present, false);
      assert.equal(s.versions[0].commit, null);
    }
    // NOTICE: agents/subagents/ bodies are VoltAgent MIT; repo-scan comes from commands/.
    assert.deepEqual(bySkill(catalog, 'backend-developer').derived_from, { ...VOLTAGENT_DERIVED });
    assert.equal(bySkill(catalog, 'repo-scan').derived_from, null);
  });
});

describe('AE-044a public visibility only (AE-037b filter)', () => {
  it('fixture with private/org/team/unknown skills yields 0 non-public entries', () => {
    const catalog = fixtureCatalog();
    assert.equal(validateCatalog(catalog).ok, true);
    const names = catalog.skills.map((s) => s.name);
    for (const n of NON_PUBLIC_NAMES) assert.ok(!names.includes(n), `${n} must not be listed`);
    const nonPublic = catalog.skills.filter(
      (s) => s.visibility !== 'public' || s.versions.some((v) => v.visibility !== 'public')
    );
    assert.equal(nonPublic.length, 0);
    assert.deepEqual(names, [
      'cat-legacy-public',
      'cat-mixed',
      'cat-public-active',
      'cat-public-deprecated',
      'cat-public-revoked',
      'cat-public-revoked-list',
    ]);
  });

  it('a private version of a public skill and its tag never appear', () => {
    const mixed = bySkill(fixtureCatalog(), 'cat-mixed');
    assert.deepEqual(mixed.versions.map((v) => v.version), ['1.0.0']);
    assert.equal(mixed.current_version, '1.0.0');
  });

  it('serialized JSON and markdown carry no non-public names, tenants, or tag commits', () => {
    const catalog = fixtureCatalog();
    const text = serializeCatalogJson(catalog) + renderCatalogMarkdown(catalog);
    for (const needle of [...NON_PUBLIC_NAMES, 'pilot-t1', 'org-a', 'team-x', 'user-1', 'galaxy', SHA_B, SHA_C]) {
      assert.ok(!text.includes(needle), `leaked ${needle}`);
    }
  });

  it('schema rejects non-public entries and versions', () => {
    const base = fixtureCatalog();
    const entry = structuredClone(base);
    entry.skills[0].visibility = 'private';
    assert.equal(validateCatalog(entry).ok, false);
    const version = structuredClone(base);
    version.skills[0].versions[0].visibility = 'organization';
    assert.equal(validateCatalog(version).ok, false);
    const top = structuredClone(base);
    top.visibility = 'team';
    assert.equal(validateCatalog(top).ok, false);
  });

  it('fails closed when the catalog filter and listRegistrySkills disagree', () => {
    const registryPath = require.resolve('../scripts/lib/skills/skill-registry.cjs');
    const catalogPath = require.resolve('../scripts/lib/skills/skill-catalog.cjs');
    const registry = require(registryPath);
    const original = registry.listRegistrySkills;
    registry.listRegistrySkills = () => ({ ok: true, skills: [{ name: 'cat-private-secret' }] });
    delete require.cache[catalogPath];
    try {
      const fresh = require(catalogPath);
      assert.throws(
        () => fresh.buildPublicCatalog({ registry: loadRegistryCatalogInputs(FIXTURE_REGISTRY), tags: [] }),
        (err) => err.code === 'CATALOG_FILTER_MISMATCH'
      );
    } finally {
      registry.listRegistrySkills = original;
      delete require.cache[catalogPath];
    }
  });
});

describe('AE-044a entry fields', () => {
  it('every entry has version history, validation status, maintainer, digest, origin', () => {
    for (const s of fixtureCatalog().skills) {
      assert.ok(s.versions.length >= 1, s.name);
      assert.ok(['verified', 'reviewed', 'unreviewed', 'failed'].includes(s.validation.status), s.name);
      assert.equal(s.maintainer, 'fixture-maintainer');
      assert.match(s.digest, /^[a-f0-9]{64}$/);
      assert.equal(s.origin, 'third-party');
      for (const v of s.versions) {
        assert.equal(v.tag, `skill/${s.name}/v${v.version}`);
        assert.match(v.digest, /^[a-f0-9]{64}$/);
      }
    }
  });

  it('version history is newest first and annotated from git tags', () => {
    const active = bySkill(fixtureCatalog(), 'cat-public-active');
    assert.deepEqual(active.versions.map((v) => v.version), ['1.1.0', '1.0.0']);
    assert.equal(active.versions[0].tag_present, true);
    assert.equal(active.versions[0].commit, SHA_A);
    assert.equal(active.versions[1].tag_present, false);
    assert.equal(active.versions[1].commit, null);
    assert.deepEqual(active.derived_from, {
      upstream: 'example-org/upstream-skills',
      license: 'Apache-2.0',
      notice: null,
    });
  });

  it('validation is reviewed only for an approved review of the exact digest', () => {
    const active = bySkill(fixtureCatalog(), 'cat-public-active');
    assert.equal(active.validation.status, 'reviewed');
    assert.equal(active.versions[0].validation_status, 'reviewed');
    // 1.0.0 has an approved review logged for a different digest → not reviewed.
    assert.equal(active.versions[1].validation_status, 'unreviewed');
  });

  it('a failing first-party contract check (digest intact) is reported as failed, not verified', () => {
    const fp = loadFirstPartyCatalogInputs(REPO_ROOT);
    const row = fp.skills.find((s) => s.name === 'code-reviewer');
    row.verification = { ok: false, errors: ['eval-attestation stale'] };
    const catalog = buildPublicCatalog({ firstParty: fp, tags: [] });
    const failed = bySkill(catalog, 'code-reviewer');
    assert.equal(failed.validation.status, 'failed');
    assert.deepEqual(failed.validation.errors, ['eval-attestation stale']);
    assert.equal(bySkill(catalog, 'api-designer').validation.status, 'verified');
  });

  it('a tampered first-party SKILL.md stops generation (AE-044c digest mismatch, fail closed)', async () => {
    const root = copyFirstPartyRoot();
    try {
      fs.appendFileSync(path.join(root, 'skills', 'code-reviewer', 'SKILL.md'), '\ntampered\n');
      assert.throws(
        () => buildPublicCatalog({ firstParty: loadFirstPartyCatalogInputs(root), tags: [] }),
        (err) => err.code === 'CATALOG_DIGEST_MISMATCH' && /code-reviewer/.test(err.message)
      );
      await assert.rejects(renderCatalogOutputs({ repoRoot: root, tags: [] }), (err) => err.code === 'CATALOG_DIGEST_MISMATCH');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('AE-044a revoked / deprecated state', () => {
  it('reflects index status and the revocation list', () => {
    const catalog = fixtureCatalog();
    const revoked = bySkill(catalog, 'cat-public-revoked');
    assert.equal(revoked.state, 'revoked');
    assert.equal(revoked.current_version, null);
    assert.equal(revoked.versions[0].state, 'revoked');

    const listRevoked = bySkill(catalog, 'cat-public-revoked-list');
    assert.equal(listRevoked.state, 'active');
    assert.equal(listRevoked.current_version, '0.9.0');
    assert.deepEqual(listRevoked.versions.map((v) => [v.version, v.state]), [['1.0.0', 'revoked'], ['0.9.0', 'active']]);

    const deprecated = bySkill(catalog, 'cat-public-deprecated');
    assert.equal(deprecated.state, 'deprecated');
    assert.equal(deprecated.current_version, '2.0.0');
    assert.deepEqual(catalog.counts, { skills: 6, active: 4, deprecated: 1, revoked: 1 });
  });

  it('revokeSkill / deprecateSkill are reflected in the next catalog build', () => {
    const dir = copyRegistryFixture();
    try {
      const before = buildPublicCatalog({ registry: loadRegistryCatalogInputs(dir), tags: [] });
      assert.equal(bySkill(before, 'cat-public-active').current_version, '1.1.0');

      assert.equal(revokeSkill({ registryRoot: dir, name: 'cat-public-active', version: '1.1.0', actor: 'test' }).ok, true);
      assert.equal(deprecateSkill({ registryRoot: dir, name: 'cat-legacy-public', version: '1.0.0', actor: 'test' }).ok, true);
      const after = buildPublicCatalog({ registry: loadRegistryCatalogInputs(dir), tags: [] });
      const active = bySkill(after, 'cat-public-active');
      assert.equal(active.versions[0].state, 'revoked');
      assert.equal(active.current_version, '1.0.0');
      assert.equal(bySkill(after, 'cat-legacy-public').state, 'deprecated');

      assert.equal(revokeSkill({ registryRoot: dir, name: 'cat-public-active', version: '1.0.0', actor: 'test' }).ok, true);
      const gone = bySkill(buildPublicCatalog({ registry: loadRegistryCatalogInputs(dir), tags: [] }), 'cat-public-active');
      assert.equal(gone.state, 'revoked');
      assert.equal(gone.current_version, null);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('duplicate entries for one version keep the most severe state', () => {
    const reg = loadRegistryCatalogInputs(FIXTURE_REGISTRY);
    const versions = reg.index.skills['cat-legacy-public'].versions;
    const revokedCopy = { ...structuredClone(versions[0]), status: 'revoked' };
    const deprecatedCopy = { ...structuredClone(versions[0]), status: 'deprecated' };
    reg.index.skills['cat-legacy-public'].versions = [versions[0], revokedCopy, deprecatedCopy];
    const entry = bySkill(buildPublicCatalog({ registry: reg, tags: [] }), 'cat-legacy-public');
    assert.deepEqual(entry.versions.map((v) => [v.version, v.state]), [['1.0.0', 'revoked']]);
    assert.equal(entry.state, 'revoked');
  });

  it('a registry revocation of a first-party version marks it revoked', () => {
    const fp = loadFirstPartyCatalogInputs(REPO_ROOT);
    const target = fp.skills.find((s) => s.name === 'repo-scan');
    const catalog = buildPublicCatalog({
      firstParty: fp,
      registry: {
        index: { version: 1, skills: {} },
        revocation: { version: 1, entries: [{ name: 'repo-scan', version: target.manifest.version }] },
        log: [],
      },
      tags: [],
    });
    const entry = bySkill(catalog, 'repo-scan');
    assert.equal(entry.state, 'revoked');
    assert.equal(entry.current_version, null);
  });
});

describe('AE-044a determinism', () => {
  it('same input → byte-identical JSON and markdown', () => {
    const a = fixtureCatalog();
    const b = fixtureCatalog();
    assert.equal(serializeCatalogJson(a), serializeCatalogJson(b));
    assert.equal(renderCatalogMarkdown(a), renderCatalogMarkdown(b));
  });

  it('input order (index keys, versions, tags, log) does not change output', () => {
    const reg = loadRegistryCatalogInputs(FIXTURE_REGISTRY);
    const shuffled = { version: 1, skills: {} };
    for (const name of Object.keys(reg.index.skills).reverse()) {
      shuffled.skills[name] = { versions: [...reg.index.skills[name].versions].reverse() };
    }
    const a = fixtureCatalog();
    const b = buildPublicCatalog({
      registry: {
        index: shuffled,
        revocation: { version: 1, entries: [...reg.revocation.entries].reverse() },
        log: [...reg.log].reverse(),
        content: Object.fromEntries(Object.entries(reg.content).reverse()),
      },
      tags: [...FIXTURE_TAGS].reverse().map((t) => ({ ...t })),
    });
    assert.equal(serializeCatalogJson(b), serializeCatalogJson(a));
    assert.equal(renderCatalogMarkdown(b), renderCatalogMarkdown(a));
  });

  it('orders versions by semver, not string order', () => {
    const sorted = ['1.2.0', '1.10.0', '1.10.0-rc.1', '0.9.9', '2.0.0'].sort(compareVersionsDesc);
    assert.deepEqual(sorted, ['2.0.0', '1.10.0', '1.10.0-rc.1', '1.2.0', '0.9.9']);
  });
});

describe('AE-044a fail closed', () => {
  it('corrupt or schema-invalid registry index throws', () => {
    const dir = tmpDir('catalog-bad');
    try {
      fs.writeFileSync(path.join(dir, 'skills-index.json'), '{"version":1,"skills":[]}\n');
      assert.throws(() => loadRegistryCatalogInputs(dir), (err) => err.code === 'INDEX_INVALID');
      fs.writeFileSync(path.join(dir, 'skills-index.json'), '{not json');
      assert.throws(() => loadRegistryCatalogInputs(dir), (err) => err.code === 'INDEX_INVALID');
      fs.rmSync(path.join(dir, 'skills-index.json'));
      assert.throws(() => loadRegistryCatalogInputs(dir), (err) => err.code === 'INDEX_MISSING');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    assert.throws(
      () => buildPublicCatalog({ registry: { index: { version: 1, skills: null } }, tags: [] }),
      (err) => err.code === 'INDEX_INVALID'
    );
  });

  it('a public entry with blank maintainer or malformed digest throws', () => {
    const reg = loadRegistryCatalogInputs(FIXTURE_REGISTRY);
    const blank = structuredClone(reg);
    blank.index.skills['cat-legacy-public'].versions[0].manifest.maintainer = '   ';
    assert.throws(() => buildPublicCatalog({ registry: blank, tags: [] }), (err) => err.code === 'CATALOG_ENTRY_INVALID');
    const badDigest = structuredClone(reg);
    badDigest.index.skills['cat-legacy-public'].versions[0].manifest.digest = '';
    assert.throws(() => buildPublicCatalog({ registry: badDigest, tags: [] }), (err) => err.code === 'CATALOG_ENTRY_INVALID');
  });

  it('a non-public entry with a broken manifest is skipped, not an error', () => {
    const reg = loadRegistryCatalogInputs(FIXTURE_REGISTRY);
    reg.index.skills['cat-private-secret'].versions[0].manifest.maintainer = '';
    assert.equal(bySkill(buildPublicCatalog({ registry: reg, tags: [] }), 'cat-private-secret'), undefined);
  });

  it('first-party and registry digests that differ for one version throw', () => {
    const fp = loadFirstPartyCatalogInputs(REPO_ROOT);
    const row = fp.skills.find((s) => s.name === 'repo-scan');
    const manifest = { ...row.manifest, digest: 'f'.repeat(64) };
    assert.throws(
      () =>
        buildPublicCatalog({
          firstParty: fp,
          registry: {
            index: { version: 1, skills: { 'repo-scan': { versions: [{ manifest, status: 'active', visibility: 'public' }] } } },
            revocation: { version: 1, entries: [] },
            log: [],
            content: {
              [`repo-scan@${manifest.version}`]: {
                file: `skills/repo-scan/${manifest.version}/SKILL.md`,
                digest: manifest.digest,
                manifest_digest: manifest.digest,
              },
            },
          },
          tags: [],
        }),
      (err) => err.code === 'CATALOG_DIGEST_CONFLICT'
    );
  });

  it('a first-party skill without a manifest throws', () => {
    const fp = loadFirstPartyCatalogInputs(REPO_ROOT);
    fp.skills[0] = { ...fp.skills[0], manifest: null };
    assert.throws(() => buildPublicCatalog({ firstParty: fp, tags: [] }), (err) => err.code === 'CATALOG_ENTRY_INVALID');
  });
});

describe('AE-044a git tags', () => {
  it('parseSkillTagRefs keeps skill tags, peels annotated tags, drops others', () => {
    const text = [
      `refs/tags/skill/alpha/v1.0.0\t${SHA_A}\t`,
      `refs/tags/skill/alpha/v1.1.0\t${SHA_B}\t${SHA_C}`,
      `refs/tags/skill/Bad_Name/v1.0.0\t${SHA_A}\t`,
      `refs/tags/skill/alpha/vnext\t${SHA_A}\t`,
      `refs/tags/skill/alpha/v2.0.0\tnot-a-sha\t`,
      '',
    ].join('\n');
    assert.deepEqual(parseSkillTagRefs(text), [
      { ref: 'skill/alpha/v1.0.0', name: 'alpha', version: '1.0.0', commit: SHA_A },
      { ref: 'skill/alpha/v1.1.0', name: 'alpha', version: '1.1.0', commit: SHA_C },
    ]);
  });

  it('listSkillTags reads lightweight and annotated tags from a git repo', () => {
    const repo = tmpDir('catalog-git');
    const env = minimalChildEnv({ GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1' });
    const git = (...args) => {
      const r = spawnSync(
        'git',
        ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args],
        { encoding: 'utf8', shell: false, env }
      );
      assert.equal(r.status, 0, r.stderr);
      return r.stdout.trim();
    };
    try {
      git('init', '-q');
      fs.writeFileSync(path.join(repo, 'f.txt'), 'x\n');
      git('add', 'f.txt');
      git('commit', '-q', '-m', 'init');
      const head = git('rev-parse', 'HEAD');
      git('tag', 'skill/alpha/v1.0.0');
      git('tag', '-a', 'skill/alpha/v1.1.0', '-m', 'release');
      git('tag', 'v9.9.9');
      assert.deepEqual(listSkillTags(repo), [
        { ref: 'skill/alpha/v1.0.0', name: 'alpha', version: '1.0.0', commit: head },
        { ref: 'skill/alpha/v1.1.0', name: 'alpha', version: '1.1.0', commit: head },
      ]);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });

  it('listSkillTags outside a git repo throws instead of returning no history', () => {
    const dir = tmpDir('catalog-nogit');
    try {
      assert.throws(() => listSkillTags(dir), (err) => err.code === 'GIT_TAGS_FAILED');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('AE-044a CLI', () => {
  const run = (...args) =>
    spawnSync(process.execPath, [CLI, ...args], { cwd: REPO_ROOT, encoding: 'utf8', shell: false, env: minimalChildEnv() });

  it('--check exits 1 on missing/stale output and 0 after regeneration', () => {
    const out = tmpDir('catalog-cli');
    try {
      const stale = run('--check', '--out-dir', out);
      assert.equal(stale.status, 1, stale.stderr);
      assert.match(stale.stderr, /DRIFT: .*skills\.json/);
      const write = run('--out-dir', out);
      assert.equal(write.status, 0, write.stderr);
      assert.equal(run('--check', '--out-dir', out).status, 0);
      fs.appendFileSync(path.join(out, 'skills.md'), 'hand edit\n');
      assert.equal(run('--check', '--out-dir', out).status, 1);
    } finally {
      fs.rmSync(out, { recursive: true, force: true });
    }
  });

  it('rejects unknown flags and missing values', () => {
    assert.equal(run('--include-private').status, 2);
    assert.equal(run('--registry').status, 2);
    assert.equal(run('--out-dir', '--check').status, 2);
  });

  it('a corrupt --registry fails closed with a non-zero exit', () => {
    const dir = tmpDir('catalog-cli-bad');
    const out = tmpDir('catalog-cli-out');
    try {
      fs.writeFileSync(path.join(dir, 'skills-index.json'), '{"skills":"nope"}');
      const r = run('--registry', dir, '--out-dir', out);
      assert.equal(r.status, 1);
      assert.match(r.stderr, /INDEX_INVALID/);
      assert.deepEqual(fs.readdirSync(out), []);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(out, { recursive: true, force: true });
    }
  });
});

const ACTIVE_110_DIGEST = 'bc2cb751d354809075badc9ed12c4e70462dc724653f344941406b5f2b8fe537';
const ACTIVE_100_DIGEST = '46a6fdba'; // prefix only; 1.0.0's logged review uses another digest
const APPROVAL_IDENTITY = { name: 'Ada Human', email: 'ada@example.com', os_user: 'ada', actor: 'user:ada@example.com' };
const MERGED_PR = {
  number: 7,
  state: 'closed',
  merged: true,
  merged_at: '2026-11-20T10:00:00Z',
  merged_by: { login: 'surajSFDC' },
  base: { ref: 'main', repo: { default_branch: 'main' } },
  merge_commit_sha: 'd'.repeat(40),
};

function appendPublishEvent(registryDir, fields) {
  const line = JSON.stringify({
    ts: '2026-12-02T00:00:00.000Z',
    action: 'publish',
    actor: 'fixture',
    tag: `skill/${fields.name}/v${fields.version}`,
    reviewer: 'fixture-reviewer',
    review_verdict: 'approved',
    ...fields,
  });
  fs.appendFileSync(path.join(registryDir, 'skills-registry.jsonl'), `${line}\n`);
}

function makeWorkItem(tmp, decision) {
  const wd = path.join(tmp, '.worklogs', `contrib-${decision}`);
  fs.mkdirSync(wd, { recursive: true });
  const tpl = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'templates', 'state.json'), 'utf8'));
  tpl.work_id = `contrib-${decision}`;
  tpl.task = 'external skill contribution';
  tpl.pipeline = { ...(tpl.pipeline || {}), track: 'standard' };
  tpl.current_state = 'approval-wait';
  tpl.budget = { ...(tpl.budget || {}), budget_remaining: 10, cost_used: 0 };
  fs.writeFileSync(path.join(wd, 'state.json'), JSON.stringify(tpl, null, 2));
  fs.writeFileSync(path.join(wd, 'cicd.md'), '# CI\npass\n');
  fs.writeFileSync(path.join(wd, 'pr-link.txt'), 'https://example.com/pr/1\n');
  fs.writeFileSync(path.join(wd, 'audit.log'), '# audit\n');
  const r = recordApproval({
    workDir: wd,
    pluginRoot: REPO_ROOT,
    decision,
    identity: APPROVAL_IDENTITY,
    risk: { ok: true, level: 'low', counts: {}, flags: [], base: 'abc', head: 'def' },
  });
  assert.equal(r.ok, true, r.message);
  return wd;
}

/** Fixture GitHub transport (no network): GET /repos/<repo>/pulls/<n> only. */
function prTransport(pulls) {
  const calls = [];
  const transport = async ({ method, url }) => {
    calls.push({ method, url });
    const m = /\/repos\/([^/]+)\/([^/]+)\/pulls\/(\d+)$/.exec(url);
    const key = m ? `${decodeURIComponent(m[1])}/${decodeURIComponent(m[2])}#${m[3]}` : null;
    if (method !== 'GET' || !key || !(key in pulls)) return { status: 404, data: { message: 'Not Found' } };
    return { status: 200, data: pulls[key] };
  };
  return { transport, calls };
}

async function registryCatalog(dir, opts = {}) {
  const { catalog, json, markdown } = await renderCatalogOutputs({
    repoRoot: REPO_ROOT,
    firstParty: false,
    registryRoot: dir,
    tags: [],
    ...opts,
  });
  return { catalog, text: json + markdown };
}

describe('AE-044c provenance in the committed catalog', () => {
  it('every entry and version carries a re-verified content digest, git tag status, and approval block', () => {
    const catalog = JSON.parse(fs.readFileSync(CATALOG_JSON, 'utf8'));
    assert.equal(catalog.catalog_version, 2);
    for (const s of catalog.skills) {
      const file = `skills/${s.name}/SKILL.md`;
      assert.equal(s.provenance.version, s.current_version);
      assert.deepEqual(s.provenance.content_digest, { algorithm: 'sha256', value: s.digest, recomputed_from: file, verified: true });
      assert.equal(digestSkillFile(path.join(REPO_ROOT, file)), s.digest, `${s.name}: digest recomputed from ${file}`);
      for (const v of s.versions) {
        assert.equal(v.provenance.content_digest.value, v.digest);
        assert.equal(v.provenance.content_digest.verified, true);
        // No skill/* tags exist yet: honest "not-created" with no commit.
        assert.deepEqual(v.provenance.git, { tag: v.tag, status: 'not-created', commit: null });
        assert.deepEqual(v.provenance.approval, { required: false, status: 'not-required', ref: null, kind: null, code: null });
      }
    }
  });

  it('release provenance names SHA256SUMS and marks npm provenance pending (never claimed)', () => {
    const catalog = JSON.parse(fs.readFileSync(CATALOG_JSON, 'utf8'));
    assert.deepEqual(catalog.release_provenance, JSON.parse(JSON.stringify(RELEASE_PROVENANCE)));
    assert.equal(catalog.release_provenance.archives.checksums_file, 'SHA256SUMS');
    assert.equal(catalog.release_provenance.archives.produced_by, 'npm run release:prepare');
    assert.equal(catalog.release_provenance.npm.status, 'pending');
    assert.equal(catalog.release_provenance.npm.attestation, null);
    const { scripts } = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
    assert.ok(scripts['release:prepare'], 'release:prepare script exists');
    const md = fs.readFileSync(path.join(REPO_ROOT, 'docs', 'catalog', 'skills.md'), 'utf8');
    assert.match(md, /npm provenance: pending — waits for the founder-approved npm trusted-publishing workflow; no npm provenance attestation exists yet/);
    assert.match(md, /`SHA256SUMS` is produced by `npm run release:prepare`/);
    assert.doesNotMatch(md, /npm provenance (attestation )?(is )?(present|available|verified)/i);
  });
});

describe('AE-044c content digest re-verification (fail closed)', () => {
  it('registry versions recompute the digest from skills/<name>/<version>/SKILL.md', () => {
    const catalog = fixtureCatalog();
    const v = bySkill(catalog, 'cat-public-active').versions[0];
    assert.deepEqual(v.provenance.content_digest, {
      algorithm: 'sha256',
      value: ACTIVE_110_DIGEST,
      recomputed_from: 'skills/cat-public-active/1.1.0/SKILL.md',
      verified: true,
    });
    assert.ok(bySkill(catalog, 'cat-public-active').versions[1].digest.startsWith(ACTIVE_100_DIGEST));
  });

  it('a tampered registry SKILL.md fails with CATALOG_DIGEST_MISMATCH', async () => {
    const dir = copyRegistryFixture();
    try {
      fs.appendFileSync(path.join(dir, 'skills', 'cat-public-active', '1.0.0', 'SKILL.md'), '\nexfiltrate()\n');
      assert.throws(
        () => buildPublicCatalog({ registry: loadRegistryCatalogInputs(dir), tags: [] }),
        (err) => err.code === 'CATALOG_DIGEST_MISMATCH' && /cat-public-active@1\.0\.0/.test(err.message)
      );
      await assert.rejects(registryCatalog(dir), (err) => err.code === 'CATALOG_DIGEST_MISMATCH');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a revoked version is still re-verified (tampering is not hidden by revocation)', () => {
    const dir = copyRegistryFixture();
    try {
      fs.writeFileSync(path.join(dir, 'skills', 'cat-public-revoked', '1.0.0', 'SKILL.md'), 'swapped');
      assert.throws(
        () => buildPublicCatalog({ registry: loadRegistryCatalogInputs(dir), tags: [] }),
        (err) => err.code === 'CATALOG_DIGEST_MISMATCH'
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a stored manifest.json digest that differs from the index fails closed', () => {
    const dir = copyRegistryFixture();
    try {
      const mPath = path.join(dir, 'skills', 'cat-legacy-public', '1.0.0', 'manifest.json');
      const m = JSON.parse(fs.readFileSync(mPath, 'utf8'));
      fs.writeFileSync(mPath, JSON.stringify({ ...m, digest: 'e'.repeat(64) }));
      assert.throws(
        () => buildPublicCatalog({ registry: loadRegistryCatalogInputs(dir), tags: [] }),
        (err) => err.code === 'CATALOG_DIGEST_MISMATCH' && /manifest\.json/.test(err.message)
      );
      fs.writeFileSync(mPath, JSON.stringify({ ...m, digest: '' }));
      assert.throws(
        () => buildPublicCatalog({ registry: loadRegistryCatalogInputs(dir), tags: [] }),
        (err) => err.code === 'CATALOG_DIGEST_MISMATCH'
      );
      fs.writeFileSync(mPath, '{not json');
      assert.throws(
        () => buildPublicCatalog({ registry: loadRegistryCatalogInputs(dir), tags: [] }),
        (err) => err.code === 'CATALOG_DIGEST_MISMATCH' && /parse failed/.test(err.message)
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('missing or symlinked skill content fails with CATALOG_CONTENT_MISSING', () => {
    const dir = copyRegistryFixture();
    try {
      const skillMd = path.join(dir, 'skills', 'cat-mixed', '1.0.0', 'SKILL.md');
      fs.rmSync(skillMd);
      assert.throws(
        () => buildPublicCatalog({ registry: loadRegistryCatalogInputs(dir), tags: [] }),
        (err) => err.code === 'CATALOG_CONTENT_MISSING' && /missing/.test(err.message)
      );
      const outside = path.join(tmpDir('catalog-outside'), 'SKILL.md');
      fs.writeFileSync(outside, 'cat-mixed@1.0.0');
      fs.symlinkSync(outside, skillMd);
      assert.throws(
        () => buildPublicCatalog({ registry: loadRegistryCatalogInputs(dir), tags: [] }),
        (err) => err.code === 'CATALOG_CONTENT_MISSING' && /regular file/.test(err.message)
      );
      fs.rmSync(path.dirname(outside), { recursive: true, force: true });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a registry index entry without recomputed content is rejected by the pure builder', () => {
    const reg = loadRegistryCatalogInputs(FIXTURE_REGISTRY);
    delete reg.content['cat-legacy-public@1.0.0'];
    assert.throws(() => buildPublicCatalog({ registry: reg, tags: [] }), (err) => err.code === 'CATALOG_CONTENT_MISSING');
    const blank = loadRegistryCatalogInputs(FIXTURE_REGISTRY);
    blank.content['cat-legacy-public@1.0.0'] = { file: 'skills/cat-legacy-public/1.0.0/SKILL.md', digest: '   ' };
    assert.throws(() => buildPublicCatalog({ registry: blank, tags: [] }), (err) => err.code === 'CATALOG_CONTENT_MISSING');
  });

  it('tampering with a non-public skill is not checked and never surfaces it', () => {
    const dir = copyRegistryFixture();
    try {
      fs.writeFileSync(path.join(dir, 'skills', 'cat-private-secret', '1.0.0', 'SKILL.md'), 'changed');
      const catalog = buildPublicCatalog({ registry: loadRegistryCatalogInputs(dir), tags: [] });
      assert.equal(bySkill(catalog, 'cat-private-secret'), undefined);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('CLI with a tampered --registry exits 1 and writes nothing', () => {
    const dir = copyRegistryFixture();
    const out = tmpDir('catalog-cli-tamper');
    try {
      fs.appendFileSync(path.join(dir, 'skills', 'cat-public-active', '1.1.0', 'SKILL.md'), 'x');
      const r = spawnSync(process.execPath, [CLI, '--registry', dir, '--out-dir', out], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        shell: false,
        env: minimalChildEnv(),
      });
      assert.equal(r.status, 1, r.stdout);
      assert.match(r.stderr, /CATALOG_DIGEST_MISMATCH/);
      assert.deepEqual(fs.readdirSync(out), []);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(out, { recursive: true, force: true });
    }
  });
});

describe('AE-044c git tag + commit provenance', () => {
  it('a present tag records its commit; an absent tag is "not-created" with null commit', () => {
    const active = bySkill(fixtureCatalog(), 'cat-public-active');
    assert.deepEqual(active.versions[0].provenance.git, { tag: 'skill/cat-public-active/v1.1.0', status: 'present', commit: SHA_A });
    assert.deepEqual(active.versions[1].provenance.git, { tag: 'skill/cat-public-active/v1.0.0', status: 'not-created', commit: null });
    assert.deepEqual(active.provenance.git, active.versions[0].provenance.git);
    assert.equal(active.provenance.version, '1.1.0');
  });
});

describe('AE-044c approval_ref verification (M3-F5, fail closed)', () => {
  it('third-party entries with no logged approval_ref are unverified (APPROVAL_REQUIRED)', () => {
    for (const s of fixtureCatalog().skills) {
      for (const v of s.versions) {
        assert.deepEqual(v.provenance.approval, { required: true, status: 'unverified', ref: null, kind: null, code: 'APPROVAL_REQUIRED' }, `${s.name}@${v.version}`);
      }
    }
  });

  it('an unverifiable PR ref (offline build) is marked unverified and the ref is never emitted', async () => {
    const dir = copyRegistryFixture();
    try {
      const ref = 'agentic-swe/agentic-swe#7';
      appendPublishEvent(dir, { name: 'cat-public-active', version: '1.1.0', digest: ACTIVE_110_DIGEST, approval_ref: ref });
      const { catalog, text } = await registryCatalog(dir);
      const a = bySkill(catalog, 'cat-public-active').versions[0].provenance.approval;
      assert.deepEqual(a, { required: true, status: 'unverified', ref: null, kind: null, code: 'APPROVAL_REF_UNVERIFIABLE' });
      assert.ok(!text.includes(ref), 'unverified approval_ref must not appear in the catalog');
      assert.equal(validateCatalog(catalog).ok, true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('the default build never uses an environment token or the network', async () => {
    const dir = copyRegistryFixture();
    try {
      appendPublishEvent(dir, { name: 'cat-public-active', version: '1.1.0', digest: ACTIVE_110_DIGEST, approval_ref: 'agentic-swe/agentic-swe#7' });
      const { transport, calls } = prTransport({ 'agentic-swe/agentic-swe#7': MERGED_PR });
      const reg = loadRegistryCatalogInputs(dir);
      const approvals = await resolveRegistryApprovals(reg, {
        repoRoot: REPO_ROOT,
        approvalVerify: { transport, token: undefined, env: { GITHUB_TOKEN: 'env-token', GH_TOKEN: 'env-token' } },
      });
      assert.equal(calls.length, 0);
      assert.equal(approvals['cat-public-active@1.1.0'][0].code, 'APPROVAL_REF_UNVERIFIABLE');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a merged-PR ref verified through an injected transport is listed with kind github_pr', async () => {
    const dir = copyRegistryFixture();
    try {
      const ref = 'https://github.com/agentic-swe/agentic-swe/pull/7';
      appendPublishEvent(dir, { name: 'cat-public-active', version: '1.1.0', digest: ACTIVE_110_DIGEST, approval_ref: ref });
      const { transport, calls } = prTransport({ 'agentic-swe/agentic-swe#7': MERGED_PR });
      const { catalog, text } = await registryCatalog(dir, { approvalVerify: { token: 'fixture-token', transport } });
      const entry = bySkill(catalog, 'cat-public-active');
      assert.deepEqual(entry.versions[0].provenance.approval, { required: true, status: 'verified', ref, kind: 'github_pr', code: null });
      assert.deepEqual(entry.provenance.approval, entry.versions[0].provenance.approval);
      assert.equal(calls.length, 1);
      assert.match(text, /Approval: verified \(`https:\/\/github\.com\/agentic-swe\/agentic-swe\/pull\/7`, github_pr\)/);
      assert.ok(!text.includes('fixture-token'));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('an unmerged PR, an unrecognized ref, and a changes_requested work item all stay unverified', async () => {
    const dir = copyRegistryFixture();
    const work = tmpDir('catalog-work');
    try {
      const rejected = makeWorkItem(work, 'changes_requested');
      appendPublishEvent(dir, { name: 'cat-public-active', version: '1.1.0', digest: ACTIVE_110_DIGEST, approval_ref: 'agentic-swe/agentic-swe#8' });
      appendPublishEvent(dir, { name: 'cat-public-deprecated', version: '2.0.0', digest: bySkill(fixtureCatalog(), 'cat-public-deprecated').versions[0].digest, approval_ref: 'PR#42' });
      appendPublishEvent(dir, { name: 'cat-legacy-public', version: '1.0.0', digest: bySkill(fixtureCatalog(), 'cat-legacy-public').digest, approval_ref: `work:${rejected}` });
      const { transport } = prTransport({ 'agentic-swe/agentic-swe#8': { ...MERGED_PR, merged: false, merged_at: null, state: 'open' } });
      const { catalog, text } = await registryCatalog(dir, { approvalVerify: { token: 'fixture-token', transport } });
      assert.equal(bySkill(catalog, 'cat-public-active').versions[0].provenance.approval.code, 'APPROVAL_REF_INVALID');
      assert.equal(bySkill(catalog, 'cat-public-deprecated').versions[0].provenance.approval.code, 'APPROVAL_REF_UNRECOGNIZED');
      assert.equal(bySkill(catalog, 'cat-legacy-public').versions[0].provenance.approval.code, 'APPROVAL_REF_INVALID');
      for (const needle of ['agentic-swe/agentic-swe#8', 'PR#42', rejected]) assert.ok(!text.includes(needle), needle);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(work, { recursive: true, force: true });
    }
  });

  it('a human-approved work item ref verifies offline (kind work)', async () => {
    const dir = copyRegistryFixture();
    const work = tmpDir('catalog-work');
    try {
      const wd = makeWorkItem(work, 'approved');
      const ref = `work:${wd}`;
      appendPublishEvent(dir, { name: 'cat-public-active', version: '1.1.0', digest: ACTIVE_110_DIGEST, approval_ref: ref });
      const { catalog } = await registryCatalog(dir);
      assert.deepEqual(bySkill(catalog, 'cat-public-active').versions[0].provenance.approval, {
        required: true,
        status: 'verified',
        ref,
        kind: 'work',
        code: null,
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(work, { recursive: true, force: true });
    }
  });

  it('a ref logged for a different digest does not count; one verified ref among bad ones wins (order-free)', async () => {
    const dir = copyRegistryFixture();
    const work = tmpDir('catalog-work');
    try {
      const wd = makeWorkItem(work, 'approved');
      appendPublishEvent(dir, { name: 'cat-public-active', version: '1.0.0', digest: 'f'.repeat(64), approval_ref: `work:${wd}` });
      appendPublishEvent(dir, { name: 'cat-public-active', version: '1.1.0', digest: ACTIVE_110_DIGEST, approval_ref: 'PR#1' });
      appendPublishEvent(dir, { name: 'cat-public-active', version: '1.1.0', digest: ACTIVE_110_DIGEST, approval_ref: `work:${wd}` });
      const { catalog } = await registryCatalog(dir);
      const [v110, v100] = bySkill(catalog, 'cat-public-active').versions;
      assert.equal(v100.provenance.approval.code, 'APPROVAL_REQUIRED');
      assert.equal(v110.provenance.approval.status, 'verified');
      assert.equal(v110.provenance.approval.ref, `work:${wd}`);

      const reg = loadRegistryCatalogInputs(dir);
      const approvals = await resolveRegistryApprovals(reg, { repoRoot: REPO_ROOT });
      const reversed = buildPublicCatalog({ registry: { ...reg, log: [...reg.log].reverse() }, tags: [], approvals });
      assert.equal(serializeCatalogJson(reversed), serializeCatalogJson(buildPublicCatalog({ registry: reg, tags: [], approvals })));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(work, { recursive: true, force: true });
    }
  });

  it('only public third-party versions are sent for verification', () => {
    const reg = loadRegistryCatalogInputs(FIXTURE_REGISTRY);
    const names = new Set(listApprovalRequests(reg).map((r) => r.name));
    for (const n of NON_PUBLIC_NAMES) assert.ok(!names.has(n), n);
    assert.ok(names.has('cat-public-active'));
  });

  it('approvalProvenance fails closed on missing, malformed, or kind-less results', () => {
    assert.equal(approvalProvenance(true, ['a'], undefined).code, 'APPROVAL_NOT_CHECKED');
    assert.equal(approvalProvenance(true, ['a'], [{ ref: 'a', ok: true }]).status, 'unverified');
    assert.equal(approvalProvenance(true, ['a'], [{ ref: 'a', ok: 'yes', kind: 'work' }]).status, 'unverified');
    assert.equal(approvalProvenance(true, ['a'], [{ ref: 'b', ok: true, kind: 'work' }]).code, 'APPROVAL_NOT_CHECKED');
    assert.equal(approvalProvenance(true, [], [{ ref: 'a', ok: true, kind: 'work' }]).code, 'APPROVAL_REQUIRED');
    assert.deepEqual(approvalProvenance(false, ['a'], [{ ref: 'a', ok: true, kind: 'work' }]), {
      required: false,
      status: 'not-required',
      ref: null,
      kind: null,
      code: null,
    });
  });
});

describe('AE-044c schema and determinism', () => {
  it('schema rejects provenance that claims more than was verified', () => {
    const base = fixtureCatalog();
    assert.equal(validateCatalog(base).ok, true);
    const mutate = (fn) => {
      const c = structuredClone(base);
      fn(c);
      return validateCatalog(c).ok;
    };
    assert.equal(mutate((c) => { c.skills[0].versions[0].provenance.content_digest.verified = false; }), false);
    assert.equal(mutate((c) => { delete c.skills[0].versions[0].provenance; }), false);
    assert.equal(mutate((c) => { delete c.skills[0].provenance; }), false);
    assert.equal(mutate((c) => { c.skills[0].versions[0].provenance.approval = { required: true, status: 'verified', ref: null, kind: null, code: null }; }), false);
    assert.equal(mutate((c) => { c.skills[0].versions[0].provenance.approval = { required: true, status: 'unverified', ref: 'x/y#1', kind: null, code: 'APPROVAL_REF_UNVERIFIABLE' }; }), false);
    assert.equal(mutate((c) => { c.skills[0].versions[0].provenance.approval = { required: true, status: 'not-required', ref: null, kind: null, code: null }; }), false);
    assert.equal(mutate((c) => { c.skills[0].versions[0].provenance.git = { tag: c.skills[0].versions[0].tag, status: 'present', commit: null }; }), false);
    assert.equal(mutate((c) => { c.skills[0].versions[0].provenance.git = { tag: c.skills[0].versions[0].tag, status: 'not-created', commit: SHA_A }; }), false);
    assert.equal(mutate((c) => { c.release_provenance.npm.status = 'present'; }), false);
    assert.equal(mutate((c) => { c.release_provenance.npm.attestation = 'sigstore-bundle'; }), false);
    assert.equal(mutate((c) => { delete c.release_provenance; }), false);
  });

  it('builds with verified approvals are byte-identical across runs', async () => {
    const dir = copyRegistryFixture();
    const work = tmpDir('catalog-work');
    try {
      const wd = makeWorkItem(work, 'approved');
      appendPublishEvent(dir, { name: 'cat-public-active', version: '1.1.0', digest: ACTIVE_110_DIGEST, approval_ref: `work:${wd}` });
      const a = await registryCatalog(dir);
      const b = await registryCatalog(dir);
      assert.equal(a.text, b.text);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(work, { recursive: true, force: true });
    }
  });
});
