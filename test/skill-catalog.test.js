'use strict';

/**
 * AE-044a — public skill catalog generator (PD-30 / PD-71; reuses AE-037b filter).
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
  VOLTAGENT_DERIVED,
} = require('../scripts/lib/skills/skill-catalog.cjs');
const {
  parseSkillTagRefs,
  listSkillTags,
  loadFirstPartyCatalogInputs,
  loadRegistryCatalogInputs,
  renderCatalogOutputs,
  checkCatalogFiles,
} = require('../scripts/lib/skills/skill-catalog-sources.cjs');
const { revokeSkill, deprecateSkill } = require('../scripts/lib/skills/skill-registry.cjs');
const { LIBRARY_CONFIG } = require('../scripts/lib/skills/first-party-library.cjs');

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
  for (const f of fs.readdirSync(FIXTURE_REGISTRY)) {
    fs.copyFileSync(path.join(FIXTURE_REGISTRY, f), path.join(dir, f));
  }
  return dir;
}

describe('AE-044a committed catalog', () => {
  it('docs/catalog/skills.json validates against schemas/skill-catalog.schema.json', () => {
    const catalog = JSON.parse(fs.readFileSync(CATALOG_JSON, 'utf8'));
    const v = validateCatalog(catalog);
    assert.equal(v.ok, true, v.errors && v.errors.join('\n'));
    assert.equal(catalog.counts.skills, 10);
    assert.equal(catalog.sources.first_party_library, LIBRARY_CONFIG);
  });

  it('committed docs/catalog output is up to date (fails closed on drift)', () => {
    const r = checkCatalogFiles({ repoRoot: REPO_ROOT });
    assert.deepEqual(r.drift, [], 'regenerate with: node scripts/skill-catalog.cjs');
    assert.equal(r.ok, true);
  });

  it('npm run verify runs the catalog freshness check', () => {
    const { scripts } = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
    assert.match(scripts.verify, /node scripts\/skill-catalog\.cjs --check(?:\s|$)/);
    assert.equal(scripts['catalog:skills'], 'node scripts/skill-catalog.cjs');
  });

  it('first-party entries carry version history, validation, maintainer, digest, origin', () => {
    const { catalog } = renderCatalogOutputs({ repoRoot: REPO_ROOT, tags: [] });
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

  it('a failing first-party contract check is reported as failed, not verified', () => {
    const root = tmpDir('catalog-fp');
    try {
      fs.mkdirSync(path.join(root, 'config'), { recursive: true });
      fs.copyFileSync(path.join(REPO_ROOT, LIBRARY_CONFIG), path.join(root, LIBRARY_CONFIG));
      const lib = JSON.parse(fs.readFileSync(path.join(root, LIBRARY_CONFIG), 'utf8'));
      for (const row of lib.skills) {
        fs.cpSync(path.join(REPO_ROOT, 'skills', row.name), path.join(root, 'skills', row.name), { recursive: true });
      }
      fs.appendFileSync(path.join(root, 'skills', 'code-reviewer', 'SKILL.md'), '\ntampered\n');
      const catalog = buildPublicCatalog({ firstParty: loadFirstPartyCatalogInputs(root), tags: [] });
      const tampered = bySkill(catalog, 'code-reviewer');
      assert.equal(tampered.validation.status, 'failed');
      assert.ok(tampered.validation.errors.some((e) => /digest/i.test(e)), tampered.validation.errors.join('; '));
      assert.equal(bySkill(catalog, 'api-designer').validation.status, 'verified');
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
