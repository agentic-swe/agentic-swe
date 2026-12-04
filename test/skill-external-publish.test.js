'use strict';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  publishExternalContribution,
  ALLOWED_EXTERNAL_ORIGINS,
  PRIVATE_ORG_ORIGINS,
  normalizeApprovalRef,
  normalizePublishActor,
} = require('../scripts/lib/skills/skill-external-publish.cjs');
const {
  validateSkillContribution,
  formatContributionResult,
} = require('../scripts/lib/skills/skill-contribution-validate.cjs');
const {
  checkCommitDco,
  checkCommitsDco,
  formatDcoResult,
} = require('../scripts/lib/skills/dco-check.cjs');
const { readRegistryLog, gitTagRef } = require('../scripts/lib/skills/skill-registry.cjs');

const root = path.resolve(__dirname, '..');
const fixtures = path.join(root, 'test', 'fixtures', 'skill-external-contribution');
const goodDir = path.join(fixtures, 'good', 'contrib-external-example');
const privateDir = path.join(fixtures, 'private-origin', 'contrib-private-example');
const msgDir = path.join(fixtures, 'dco-messages');
/** Must never land under test/ — use OS temp so worktrees stay clean. */
const strayInRepo = path.join(__dirname, '_tmp-skill-external-publish');
let tmpRoot;

const MERGED_REF = 'https://github.com/agentic-swe/agentic-swe/pull/7';
const MERGED_KEY = 'agentic-swe/agentic-swe#7';
const MERGED_PR = {
  number: 7,
  state: 'closed',
  merged: true,
  merged_at: '2026-11-20T10:00:00Z',
  merged_by: { login: 'surajSFDC' },
  base: { ref: 'main', repo: { default_branch: 'main' } },
  merge_commit_sha: 'b'.repeat(40),
};

/** Fixture GitHub transport (no network): GET /repos/<o>/<r>/pulls/<n>. */
function prTransport(pulls) {
  const calls = [];
  const transport = async ({ method, url }) => {
    calls.push({ method, url });
    const m = /\/repos\/([^/]+)\/([^/]+)\/pulls\/(\d+)$/.exec(url);
    const key = m ? `${m[1]}/${m[2]}#${m[3]}` : null;
    if (method !== 'GET' || !key || !(key in pulls)) return { status: 404, data: { message: 'Not Found' } };
    return { status: 200, data: pulls[key] };
  };
  return { transport, calls };
}

function loadMsg(name) {
  return fs.readFileSync(path.join(msgDir, name), 'utf8');
}

function readDigest(dir) {
  const m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  return String(m.digest).toLowerCase();
}

describe('AE-028b governed external publication', () => {
  before(() => {
    fs.rmSync(strayInRepo, { recursive: true, force: true });
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-external-publish-'));
  });
  after(() => {
    if (tmpRoot) fs.rmSync(tmpRoot, { recursive: true, force: true });
    fs.rmSync(strayInRepo, { recursive: true, force: true });
  });

  it('does not leave test/_tmp-skill-external-publish in the worktree', async () => {
    assert.equal(
      fs.existsSync(strayInRepo),
      false,
      'in-repo test/_tmp-skill-external-publish must not exist'
    );
    assert.ok(tmpRoot && tmpRoot.startsWith(os.tmpdir()), 'scratch dir must be under os.tmpdir()');
    assert.ok(fs.existsSync(tmpRoot), 'OS temp scratch must exist during the suite');
  });

  it('refuses blank actor and blank approval (fail closed)', async () => {
    const registry = path.join(tmpRoot, 'reg-blank');
    assert.throws(() => normalizePublishActor(''), { code: 'ACTOR_REQUIRED' });
    assert.throws(() => normalizePublishActor('   '), { code: 'ACTOR_REQUIRED' });
    assert.throws(() => normalizeApprovalRef(''), { code: 'APPROVAL_REQUIRED' });
    assert.throws(() => normalizeApprovalRef(null), { code: 'APPROVAL_REQUIRED' });

    const noActor = await publishExternalContribution({
      registryRoot: registry,
      sourceDir: goodDir,
      actor: '  ',
      approvalRef: 'PR#1',
    });
    assert.equal(noActor.ok, false);
    assert.equal(noActor.code, 'ACTOR_REQUIRED');

    const noApproval = await publishExternalContribution({
      registryRoot: registry,
      sourceDir: goodDir,
      actor: 'maintainer:test',
      approvalRef: '',
    });
    assert.equal(noApproval.ok, false);
    assert.equal(noApproval.code, 'APPROVAL_REQUIRED');

    const missingApproval = await publishExternalContribution({
      registryRoot: registry,
      sourceDir: goodDir,
      actor: 'maintainer:test',
    });
    assert.equal(missingApproval.ok, false);
    assert.equal(missingApproval.code, 'APPROVAL_REQUIRED');
  });

  it('refuses private/org provenance.origin via allowlist (M3-F7)', async () => {
    assert.deepEqual([...ALLOWED_EXTERNAL_ORIGINS], ['third-party']);
    for (const origin of PRIVATE_ORG_ORIGINS) {
      assert.ok(typeof origin === 'string' && origin.length > 0);
      assert.equal(ALLOWED_EXTERNAL_ORIGINS.has(origin), false);
    }
    const registry = path.join(tmpRoot, 'reg-private');
    const refused = await publishExternalContribution({
      registryRoot: registry,
      sourceDir: privateDir,
      actor: 'maintainer:test',
      approvalRef: 'PR#99',
    });
    assert.equal(refused.ok, false);
    assert.equal(refused.code, 'ORIGIN_NOT_ALLOWED');
    assert.equal(fs.existsSync(path.join(registry, 'skills')), false);
  });

  it('refuses unknown provenance.origin not on the allowlist (M3-F7)', async () => {
    const registry = path.join(tmpRoot, 'reg-unknown-origin');
    const source = path.join(tmpRoot, 'contrib-unknown-origin');
    fs.cpSync(goodDir, source, { recursive: true });
    const manifestPath = path.join(source, 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    manifest.provenance = { ...(manifest.provenance || {}), origin: 'not-a-schema-origin' };
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

    const refused = await publishExternalContribution({
      registryRoot: registry,
      sourceDir: source,
      actor: 'maintainer:test',
      approvalRef: 'PR#unknown',
    });
    assert.equal(refused.ok, false);
    assert.equal(refused.code, 'ORIGIN_NOT_ALLOWED');
    assert.equal(refused.origin, 'not-a-schema-origin');
    assert.equal(fs.existsSync(path.join(registry, 'skills')), false);
  });

  it('refuses blank expectedDigest and digest mismatch', async () => {
    const registry = path.join(tmpRoot, 'reg-digest');
    const blankExpected = await publishExternalContribution({
      registryRoot: registry,
      sourceDir: goodDir,
      actor: 'maintainer:test',
      approvalRef: 'PR#2',
      expectedDigest: '   ',
    });
    assert.equal(blankExpected.ok, false);
    assert.equal(blankExpected.code, 'DIGEST_EXPECTED_BLANK');

    const mismatch = await publishExternalContribution({
      registryRoot: registry,
      sourceDir: goodDir,
      actor: 'maintainer:test',
      approvalRef: 'PR#2',
      expectedDigest: '0'.repeat(64),
    });
    assert.equal(mismatch.ok, false);
    assert.equal(mismatch.code, 'DIGEST_MISMATCH');
  });

  it('happy path: merged-PR approval → published with tag ref + approval_ref in log', async () => {
    const registry = path.join(tmpRoot, 'reg-happy');
    const digest = readDigest(goodDir);
    const { transport, calls } = prTransport({ [MERGED_KEY]: MERGED_PR });
    const pub = await publishExternalContribution({
      registryRoot: registry,
      sourceDir: goodDir,
      actor: 'maintainer:alice',
      approvalRef: MERGED_REF,
      expectedDigest: digest,
      approvalVerify: { token: 'fixture-token', transport },
    });
    assert.equal(pub.ok, true, JSON.stringify(pub));
    assert.equal(calls.length, 1, 'exactly one GitHub read to verify the PR');
    assert.equal(pub.tag, gitTagRef('contrib-external-example', '1.0.0'));
    assert.equal(pub.tag, 'skill/contrib-external-example/v1.0.0');
    assert.equal(pub.approvalRef, MERGED_REF);
    assert.equal(pub.approval.kind, 'github_pr');
    assert.equal(pub.approval.evidence.merged_by, 'surajSFDC');
    assert.equal(pub.digest, digest);
    assert.ok(fs.existsSync(path.join(registry, 'skills', 'contrib-external-example', '1.0.0', 'SKILL.md')));

    const log = readRegistryLog(registry);
    const publishLine = log.find((e) => e.action === 'publish');
    assert.ok(publishLine, 'publish audit line missing');
    assert.equal(publishLine.actor, 'maintainer:alice');
    assert.equal(publishLine.approval_ref, MERGED_REF);
    assert.equal(publishLine.tag, pub.tag);
    assert.equal(publishLine.digest, digest);
  });

  it('M3-F5: opaque, unverifiable or unapproved refs are refused before any registry write', async () => {
    const digest = readDigest(goodDir);
    const { transport, calls } = prTransport({
      [MERGED_KEY]: MERGED_PR,
      'agentic-swe/agentic-swe#8': { number: 8, state: 'open', merged: false, merged_at: null },
    });
    const cases = [
      ['PR#42', {}, 'APPROVAL_REF_UNRECOGNIZED'],
      ['42', {}, 'APPROVAL_REF_UNRECOGNIZED'],
      ['https://example.com/review/1', {}, 'APPROVAL_REF_UNRECOGNIZED'],
      [MERGED_REF, { env: {}, transport }, 'APPROVAL_REF_UNVERIFIABLE'],
      ['agentic-swe/agentic-swe#8', { token: 't', transport }, 'APPROVAL_REF_INVALID'],
      ['agentic-swe/agentic-swe#9', { token: 't', transport }, 'APPROVAL_REF_INVALID'],
      [`work:${path.join(tmpRoot, 'no-such-work-item')}`, {}, 'APPROVAL_REF_INVALID'],
    ];
    for (const [ref, approvalVerify, code] of cases) {
      const registry = path.join(tmpRoot, `reg-ref-${code}-${calls.length}-${ref.length}`);
      const r = await publishExternalContribution({
        registryRoot: registry,
        sourceDir: goodDir,
        actor: 'maintainer:test',
        approvalRef: ref,
        expectedDigest: digest,
        approvalVerify,
      });
      assert.equal(r.ok, false, ref);
      assert.equal(r.code, code, `${ref}: ${JSON.stringify(r)}`);
      assert.ok(r.errors && r.errors[0], ref);
      assert.equal(fs.existsSync(registry), false, `${ref} must not touch the registry`);
    }
  });
});

describe('M3-F5 CLI', () => {
  it('scripts/skill-external-publish.cjs refuses an opaque ref and an untokened GitHub ref (exit 1, no registry)', () => {
    const { spawnSync } = require('node:child_process');
    const cli = path.join(root, 'scripts', 'skill-external-publish.cjs');
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-external-publish-cli-'));
    try {
      const env = { ...process.env };
      for (const k of ['AGENTIC_SWE_GITHUB_TOKEN', 'GITHUB_TOKEN', 'GH_TOKEN']) delete env[k];
      for (const [ref, code] of [['PR#123', 'APPROVAL_REF_UNRECOGNIZED'], [MERGED_REF, 'APPROVAL_REF_UNVERIFIABLE']]) {
        const registry = path.join(scratch, `reg-${code}`);
        const r = spawnSync(
          process.execPath,
          [cli, '--registry', registry, '--source', goodDir, '--actor', 'maintainer:cli', '--approval-ref', ref, '--json'],
          { encoding: 'utf8', env }
        );
        assert.equal(r.status, 1, r.stderr);
        assert.equal(JSON.parse(r.stdout).code, code);
        assert.equal(fs.existsSync(registry), false);
      }
    } finally {
      fs.rmSync(scratch, { recursive: true, force: true });
    }
  });
});

describe('AE-028b offline dry-run (validator → DCO → publish gates)', () => {
  before(() => {
    fs.mkdirSync(tmpRoot, { recursive: true });
  });

  it('exercises the full external path offline', async () => {
    // 1) Contribution validator passes on the fixture skill
    const validated = validateSkillContribution(goodDir);
    assert.equal(validated.ok, true, formatContributionResult(validated));

    // 2) DCO: signed fixture passes; unsigned fails
    const signed = checkCommitDco({
      hash: 'aa11',
      authorEmail: 'alice@example.com',
      message: loadMsg('signed-ok.txt'),
      parentCount: 1,
    });
    assert.equal(signed.ok, true);

    const unsigned = checkCommitDco({
      hash: 'bb22',
      authorEmail: 'alice@example.com',
      message: loadMsg('unsigned.txt'),
      parentCount: 1,
    });
    assert.equal(unsigned.ok, false);
    assert.equal(unsigned.code, 'DCO_MISSING');
    assert.match(formatDcoResult(checkCommitsDco([unsigned])), /dco-check: FAIL/);

    // 3) Approval missing → refused (no registry write)
    const registry = path.join(tmpRoot, 'reg-dry-run');
    fs.rmSync(registry, { recursive: true, force: true });
    const noApproval = await publishExternalContribution({
      registryRoot: registry,
      sourceDir: goodDir,
      actor: 'maintainer:dry',
      approvalRef: '  ',
    });
    assert.equal(noApproval.ok, false);
    assert.equal(noApproval.code, 'APPROVAL_REQUIRED');
    assert.equal(fs.existsSync(path.join(registry, 'skills')), false);

    // 4) Approval present → published to temp registry with tag ref
    const digest = readDigest(goodDir);
    const published = await publishExternalContribution({
      registryRoot: registry,
      sourceDir: goodDir,
      actor: 'maintainer:dry',
      approvalRef: MERGED_REF,
      expectedDigest: digest,
      approvalVerify: { token: 'fixture-token', transport: prTransport({ [MERGED_KEY]: MERGED_PR }).transport },
    });
    assert.equal(published.ok, true, JSON.stringify(published));
    assert.equal(published.tag, 'skill/contrib-external-example/v1.0.0');
    assert.ok(fs.existsSync(path.join(registry, 'skills', 'contrib-external-example', '1.0.0', 'manifest.json')));
  });
});
