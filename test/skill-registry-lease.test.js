'use strict';

/**
 * M3-F8b / OT-03: registry mutations are serialized by an expiring lease so a
 * compensating whole-index restore never erases a concurrent writer's entries.
 */

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const {
  installSkill,
  publishSkill,
  deprecateSkill,
  revokeSkill,
  registerSharedInstall,
  readIndex,
  INDEX_NAME,
} = require('../scripts/lib/skills/skill-registry.cjs');
const { digestSkillBody, readLockfile, LOCKFILE_NAME } = require('../scripts/lib/skills/skill-integrity.cjs');
const { buildApprovedPublishReview } = require('../scripts/lib/skills/skill-publish-review.cjs');
const { LEASE_BASENAME, acquireLease, hostname } = require('../scripts/lib/shared/lease.cjs');

const REGISTRY_MODULE = path.resolve(__dirname, '..', 'scripts', 'lib', 'skills', 'skill-registry.cjs');
const FIRST_PARTY = Object.freeze({ publicSafe: true, declaration: 'first-party' });
const FAST_LEASE = Object.freeze({ maxAttempts: 3, baseDelayMs: 1 });

let tmpRoot;

function writePackage(dir, name, version) {
  fs.mkdirSync(dir, { recursive: true });
  const skillMd = `---
name: ${name}
description: "Lease fixture ${name}"
metadata:
  version: "${version}"
  eval_status: "unevaluated"
  eval_ref: ""
---
# ${name}
`;
  const digest = digestSkillBody(skillMd);
  const manifest = {
    name,
    version,
    description: `Lease fixture ${name}`,
    kind: 'prompt',
    inputs: [],
    outputs: [],
    dependencies: [],
    permissions: [],
    runtime: { node: '>=22.0.0' },
    compatibility: { pack: '^3.0.0' },
    validation: { rules: ['schema'] },
    provenance: { origin: 'first-party', authors: ['test'] },
    maintainer: 'test',
    digest,
  };
  fs.writeFileSync(path.join(dir, 'SKILL.md'), skillMd);
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  fs.writeFileSync(
    path.join(dir, 'publish-review.json'),
    `${JSON.stringify(
      buildApprovedPublishReview({ skill: name, version, digest, reviewer: 'lease-test-reviewer' }),
      null,
      2
    )}\n`
  );
  return manifest;
}

function skillNames(registry) {
  const idx = readIndex(path.join(registry, INDEX_NAME));
  return Object.keys(idx.skills).sort();
}

function lockNames(registry) {
  const lockPath = path.join(registry, LOCKFILE_NAME);
  if (!fs.existsSync(lockPath)) return [];
  return Object.keys(readLockfile(lockPath).skills || {}).sort();
}

/** Child: wait for the go file, then publish each package; optionally force audit-append failure. */
const CHILD_SRC = `
const fs = require('node:fs');
const [modPath, registry, goFile, failAudit, ...dirs] = process.argv.slice(1);
if (failAudit === '1') {
  const real = fs.appendFileSync;
  fs.appendFileSync = function (file, ...rest) {
    if (String(file).endsWith('skills-registry.jsonl')) {
      const e = new Error('forced audit failure'); e.code = 'EIO'; throw e;
    }
    return real.call(fs, file, ...rest);
  };
}
const { publishSkill } = require(modPath);
while (!fs.existsSync(goFile)) { /* barrier */ }
const out = [];
for (const dir of dirs) {
  const r = publishSkill({
    registryRoot: registry, sourceDir: dir, actor: 'lease-test',
    memorySource: { publicSafe: true, declaration: 'first-party' },
    lease: { maxAttempts: 400, baseDelayMs: 2 },
  });
  out.push({ dir, ok: r.ok, code: r.code || null });
}
process.stdout.write(JSON.stringify(out));
`;

function runChild(registry, goFile, failAudit, dirs) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ['-e', CHILD_SRC, REGISTRY_MODULE, registry, goFile, failAudit ? '1' : '0', ...dirs],
      { stdio: ['ignore', 'pipe', 'pipe'] }
    );
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) return reject(new Error(`child exit ${code}: ${stderr}`));
      try {
        resolve(JSON.parse(stdout));
      } catch (err) {
        reject(new Error(`child output not JSON: ${stdout} ${stderr}`));
      }
    });
  });
}

describe('M3-F8b registry mutation lease', () => {
  before(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-registry-lease-'));
  });
  after(() => {
    if (tmpRoot) fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('concurrent publishes with compensating restores keep every committed entry', async () => {
    const registry = path.join(tmpRoot, 'reg-concurrent');
    const goFile = path.join(tmpRoot, 'go-concurrent');
    const okDirs = [];
    const failDirs = [];
    const writers = 6;
    const perWriter = 4;
    for (let w = 0; w < writers; w++) {
      const failing = w % 2 === 1;
      const dirs = [];
      for (let i = 0; i < perWriter; i++) {
        const name = `${failing ? 'fail' : 'keep'}-w${w}-s${i}`;
        const dir = path.join(tmpRoot, 'src-concurrent', name);
        writePackage(dir, name, '1.0.0');
        dirs.push(dir);
      }
      (failing ? failDirs : okDirs).push(dirs);
    }
    const children = [
      ...okDirs.map((dirs) => runChild(registry, goFile, false, dirs)),
      ...failDirs.map((dirs) => runChild(registry, goFile, true, dirs)),
    ];
    fs.writeFileSync(goFile, 'go');
    const results = (await Promise.all(children)).flat();

    const expectKeep = okDirs.flat().map((d) => path.basename(d)).sort();
    for (const r of results) {
      const name = path.basename(r.dir);
      if (name.startsWith('keep-')) assert.equal(r.ok, true, `${name}: ${r.code}`);
      else assert.equal(r.code, 'EIO', `${name} must fail on the forced audit error, got ${r.code}`);
    }
    assert.deepEqual(skillNames(registry), expectKeep, 'index lost or kept wrong entries');
    assert.deepEqual(lockNames(registry), expectKeep, 'lockfile lost or kept wrong pins');
    for (const name of expectKeep) {
      assert.ok(fs.existsSync(path.join(registry, 'skills', name, '1.0.0', 'SKILL.md')), name);
    }
    for (const dirs of failDirs) {
      for (const d of dirs) {
        assert.equal(fs.existsSync(path.join(registry, 'skills', path.basename(d), '1.0.0')), false, d);
      }
    }
    assert.equal(fs.existsSync(path.join(registry, LEASE_BASENAME)), false, 'lease must be released');
  });

  it('a live foreign lease fails closed for every mutator and leaves files untouched', () => {
    const registry = path.join(tmpRoot, 'reg-held');
    const src = path.join(tmpRoot, 'src-held');
    writePackage(src, 'held', '1.0.0');
    assert.equal(
      publishSkill({ registryRoot: registry, sourceDir: src, actor: 'a', memorySource: FIRST_PARTY }).ok,
      true
    );
    const indexBefore = fs.readFileSync(path.join(registry, INDEX_NAME));

    // Holder is this (live) process on this host: never reclaimable, even when expired.
    const held = acquireLease(registry, { holder: 'other-writer', ttlMs: 1, now: Date.now() - 60_000 });
    try {
      const src2 = path.join(tmpRoot, 'src-held-2');
      writePackage(src2, 'held2', '1.0.0');
      const results = [
        installSkill({ registryRoot: registry, sourceDir: src2, lease: FAST_LEASE }),
        publishSkill({ registryRoot: registry, sourceDir: src2, actor: 'a', memorySource: FIRST_PARTY, lease: FAST_LEASE }),
        deprecateSkill({ registryRoot: registry, name: 'held', version: '1.0.0', actor: 'a', lease: FAST_LEASE }),
        revokeSkill({ registryRoot: registry, name: 'held', version: '1.0.0', actor: 'a', lease: FAST_LEASE }),
        registerSharedInstall({ registryRoot: registry, name: 'held', version: '1.0.0', install_id: 'i1', lease: FAST_LEASE }),
      ];
      for (const r of results) {
        assert.equal(r.ok, false);
        assert.equal(r.code, 'REGISTRY_LOCKED', JSON.stringify(r));
        assert.match(r.errors[0], /lease not acquired/);
      }
      assert.equal(fs.readFileSync(path.join(registry, INDEX_NAME)).equals(indexBefore), true);
      assert.equal(fs.existsSync(path.join(registry, 'skills', 'held2')), false);
      const lease = JSON.parse(fs.readFileSync(path.join(registry, LEASE_BASENAME), 'utf8'));
      assert.equal(lease.token, held.lease.token, 'foreign lease must not be released or replaced');
    } finally {
      fs.rmSync(path.join(registry, LEASE_BASENAME), { force: true });
    }
  });

  it('dead-holder lease: refused until expiry, reclaimed after', () => {
    const registry = path.join(tmpRoot, 'reg-stale');
    const src = path.join(tmpRoot, 'src-stale');
    writePackage(src, 'stale', '1.0.0');
    fs.mkdirSync(registry, { recursive: true });
    const leaseFile = path.join(registry, LEASE_BASENAME);
    const dead = {
      holder: 'crashed-writer',
      host: hostname(),
      pid: 2 ** 22 + 12345,
      token: 'dead-token',
      epoch: 1,
      expires_at: new Date(Date.now() + 60_000).toISOString(),
    };
    fs.writeFileSync(leaseFile, JSON.stringify(dead));
    const early = installSkill({ registryRoot: registry, sourceDir: src, lease: FAST_LEASE });
    assert.equal(early.code, 'REGISTRY_LOCKED');
    assert.equal(fs.existsSync(path.join(registry, INDEX_NAME)), false);

    fs.writeFileSync(leaseFile, JSON.stringify({ ...dead, expires_at: new Date(Date.now() - 1000).toISOString() }));
    const late = installSkill({ registryRoot: registry, sourceDir: src, lease: FAST_LEASE });
    assert.equal(late.ok, true, JSON.stringify(late));
    assert.deepEqual(skillNames(registry), ['stale']);
    assert.equal(fs.existsSync(leaseFile), false, 'reclaimed lease released after use');
  });

  it('unreadable or blank lease file fails closed (never treated as free)', () => {
    for (const body of ['{not json', '']) {
      const registry = path.join(tmpRoot, `reg-corrupt-${body.length}`);
      const src = path.join(tmpRoot, `src-corrupt-${body.length}`);
      writePackage(src, `corrupt${body.length}`, '1.0.0');
      fs.mkdirSync(registry, { recursive: true });
      fs.writeFileSync(path.join(registry, LEASE_BASENAME), body);
      const r = installSkill({ registryRoot: registry, sourceDir: src, lease: FAST_LEASE });
      assert.equal(r.ok, false);
      assert.equal(r.code, 'REGISTRY_LOCKED');
      assert.equal(fs.existsSync(path.join(registry, INDEX_NAME)), false);
      assert.equal(fs.readFileSync(path.join(registry, LEASE_BASENAME), 'utf8'), body);
    }
  });

  it('symlinked lease path is refused without mutation', () => {
    const registry = path.join(tmpRoot, 'reg-symlink');
    const src = path.join(tmpRoot, 'src-symlink');
    writePackage(src, 'symlinked', '1.0.0');
    fs.mkdirSync(registry, { recursive: true });
    const target = path.join(tmpRoot, 'elsewhere.json');
    fs.writeFileSync(target, '{}');
    fs.symlinkSync(target, path.join(registry, LEASE_BASENAME));
    const r = installSkill({ registryRoot: registry, sourceDir: src, lease: FAST_LEASE });
    assert.equal(r.ok, false);
    assert.equal(r.code, 'SYMLINK_REFUSED');
    assert.equal(fs.existsSync(path.join(registry, INDEX_NAME)), false);
    assert.equal(fs.readFileSync(target, 'utf8'), '{}');
  });

  it('lease is released after a failed mutation too', () => {
    const registry = path.join(tmpRoot, 'reg-release');
    const r = deprecateSkill({ registryRoot: registry, name: 'missing', version: '1.0.0', actor: 'a' });
    assert.equal(r.code, 'NOT_FOUND');
    assert.equal(fs.existsSync(path.join(registry, LEASE_BASENAME)), false);
  });
});
