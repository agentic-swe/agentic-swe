'use strict';

/**
 * M3-F5: approval_ref must resolve to a real approval record; every other path fails closed.
 */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseApprovalRef, verifyApprovalRef } = require('../scripts/lib/approval/approval-ref-verify.cjs');
const { recordApproval } = require('../scripts/lib/work-engine/record-approval.cjs');

const pluginRoot = path.join(__dirname, '..');
const identity = { name: 'Ada Human', email: 'ada@example.com', os_user: 'ada', actor: 'user:ada@example.com' };
const risk = { ok: true, level: 'low', counts: {}, flags: [], base: 'abc', head: 'def' };

function makeWorkItem(tmp, decision) {
  const wd = path.join(tmp, '.worklogs', `contrib-${decision}`);
  fs.mkdirSync(wd, { recursive: true });
  const tpl = JSON.parse(fs.readFileSync(path.join(pluginRoot, 'templates', 'state.json'), 'utf8'));
  tpl.work_id = `contrib-${decision}`;
  tpl.task = 'external skill contribution';
  tpl.pipeline = { ...(tpl.pipeline || {}), track: 'standard' };
  tpl.current_state = 'approval-wait';
  tpl.budget = { ...(tpl.budget || {}), budget_remaining: 10, cost_used: 0 };
  fs.writeFileSync(path.join(wd, 'state.json'), JSON.stringify(tpl, null, 2));
  fs.writeFileSync(path.join(wd, 'cicd.md'), '# CI\npass\n');
  fs.writeFileSync(path.join(wd, 'pr-link.txt'), 'https://example.com/pr/1\n');
  fs.writeFileSync(path.join(wd, 'audit.log'), '# audit\n');
  const r = recordApproval({ workDir: wd, pluginRoot, decision, identity, risk });
  assert.equal(r.ok, true, r.message);
  return wd;
}

/** Fixture transport: GET /repos/<repo>/pulls/<n> only; records every call. */
function prTransport(pulls) {
  const calls = [];
  const transport = async ({ method, url, headers }) => {
    calls.push({ method, url, auth: headers.Authorization || null });
    const m = /\/repos\/([^/]+)\/([^/]+)\/pulls\/(\d+)$/.exec(url);
    const key = m ? `${decodeURIComponent(m[1])}/${decodeURIComponent(m[2])}#${m[3]}` : null;
    if (method !== 'GET' || !key || !(key in pulls)) return { status: 404, data: { message: 'Not Found' } };
    const v = pulls[key];
    if (typeof v === 'number') return { status: v, data: { message: `HTTP ${v}` } };
    return { status: 200, data: v };
  };
  return { transport, calls };
}

const MERGED = {
  number: 7,
  state: 'closed',
  merged: true,
  merged_at: '2026-11-20T10:00:00Z',
  merged_by: { login: 'surajSFDC' },
  base: { ref: 'main', repo: { default_branch: 'main' } },
  merge_commit_sha: 'a'.repeat(40),
};

describe('parseApprovalRef', () => {
  it('accepts work:, PR URL and owner/repo#n; rejects bare or blank refs', () => {
    assert.equal(parseApprovalRef('work:.worklogs/x', { cwd: '/r' }).workDir, '/r/.worklogs/x');
    const url = parseApprovalRef('https://github.com/agentic-swe/agentic-swe/pull/42');
    assert.deepEqual([url.kind, url.repo, url.number], ['github_pr', 'agentic-swe/agentic-swe', 42]);
    const short = parseApprovalRef('  agentic-swe/agentic-swe#42 ');
    assert.deepEqual([short.kind, short.repo, short.number], ['github_pr', 'agentic-swe/agentic-swe', 42]);
    for (const bad of ['PR#42', '42', '#42', 'https://github.com/a/b/issues/1', 'https://github.com/a/b/pull/0', 'work:', 'work:   ', 'http://github.com/a/b/pull/1']) {
      const r = parseApprovalRef(bad);
      assert.equal(r.ok, false, bad);
      assert.equal(r.code, 'APPROVAL_REF_UNRECOGNIZED', bad);
      assert.match(r.errors[0], /approval reference/);
    }
    for (const blank of ['', '   ', null, undefined]) {
      assert.equal(parseApprovalRef(blank).code, 'APPROVAL_REQUIRED');
    }
  });
});

describe('verifyApprovalRef — local work item record', () => {
  let tmp;
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'approval-ref-'));
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it('passes for a human-approved, completed, journal-verified work item', async () => {
    const wd = makeWorkItem(tmp, 'approved');
    const r = await verifyApprovalRef(`work:${path.relative(tmp, wd)}`, { cwd: tmp });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.kind, 'work');
    assert.equal(r.evidence.actor, identity.actor);
    assert.equal(r.evidence.journal, 'verified');
  });

  it('fails closed for changes_requested, missing dir, missing journal, tampered record/state', async () => {
    const rejected = makeWorkItem(tmp, 'changes_requested');
    const r1 = await verifyApprovalRef(`work:${rejected}`);
    assert.equal(r1.code, 'APPROVAL_REF_INVALID');
    assert.match(r1.errors[0], /decision/);

    const r2 = await verifyApprovalRef(`work:${path.join(tmp, 'nope')}`);
    assert.equal(r2.code, 'APPROVAL_REF_INVALID');
    assert.match(r2.errors[0], /missing/);

    const wd = makeWorkItem(tmp, 'approved');
    const recordPath = path.join(wd, 'approval-record.json');
    const statePath = path.join(wd, 'state.json');
    const goodRecord = fs.readFileSync(recordPath, 'utf8');
    const goodState = fs.readFileSync(statePath, 'utf8');
    const journal = path.join(wd, 'journal.jsonl');
    const goodJournal = fs.readFileSync(journal, 'utf8');

    const cases = [
      ['agent actor', () => fs.writeFileSync(recordPath, JSON.stringify({ ...JSON.parse(goodRecord), actor: 'hypervisor' })), /user identity/],
      ['blank user actor', () => fs.writeFileSync(recordPath, JSON.stringify({ ...JSON.parse(goodRecord), actor: 'user:' })), /user identity/],
      ['no timestamp', () => fs.writeFileSync(recordPath, JSON.stringify({ ...JSON.parse(goodRecord), at: '' })), /timestamp/],
      ['other work id', () => fs.writeFileSync(recordPath, JSON.stringify({ ...JSON.parse(goodRecord), work_id: 'other' })), /work_id/],
      ['record swapped after approval', () => fs.writeFileSync(recordPath, JSON.stringify({ ...JSON.parse(goodRecord), at: '2026-01-01T00:00:00.000Z' })), /last_decision/],
      ['unparseable record', () => fs.writeFileSync(recordPath, '{bad'), /unreadable/],
      ['not completed', () => fs.writeFileSync(statePath, JSON.stringify({ ...JSON.parse(goodState), current_state: 'approval-wait' })), /not completed/],
      ['pr_approved false', () => fs.writeFileSync(statePath, JSON.stringify({ ...JSON.parse(goodState), approvals: { ...JSON.parse(goodState).approvals, pr_approved: false } })), /pr_approved/],
      ['journal removed', () => fs.rmSync(journal), /journal integrity is "FAILED/],
      ['journal and seq removed', () => {
        fs.rmSync(journal);
        const st = JSON.parse(goodState);
        delete st.journal;
        fs.writeFileSync(statePath, JSON.stringify(st));
      }, /journal integrity is "no-journal"/],
      ['journal tampered', () => fs.writeFileSync(journal, goodJournal.replace('"approved"', '"approvex"')), /journal integrity/],
    ];
    for (const [label, mutate, pattern] of cases) {
      fs.writeFileSync(recordPath, goodRecord);
      fs.writeFileSync(statePath, goodState);
      fs.writeFileSync(journal, goodJournal);
      mutate();
      const r = await verifyApprovalRef(`work:${wd}`);
      assert.equal(r.ok, false, label);
      assert.equal(r.code, 'APPROVAL_REF_INVALID', label);
      assert.match(r.errors[0], pattern, `${label}: ${r.errors[0]}`);
    }
  });
});

describe('verifyApprovalRef — GitHub PR', () => {
  const ref = 'https://github.com/agentic-swe/agentic-swe/pull/7';

  it('passes for a merged PR and sends the token', async () => {
    const { transport, calls } = prTransport({ 'agentic-swe/agentic-swe#7': MERGED });
    const r = await verifyApprovalRef(ref, { token: 'tok', transport });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.evidence.merged_by, 'surajSFDC');
    assert.equal(r.evidence.merge_commit_sha, MERGED.merge_commit_sha);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].auth, 'Bearer tok');
  });

  it('no token → UNVERIFIABLE without any network call', async () => {
    const { transport, calls } = prTransport({ 'agentic-swe/agentic-swe#7': MERGED });
    for (const opts of [{ env: {} }, { token: '   ', env: {} }]) {
      const r = await verifyApprovalRef(ref, { ...opts, transport });
      assert.equal(r.ok, false);
      assert.equal(r.code, 'APPROVAL_REF_UNVERIFIABLE');
      assert.match(r.errors[0], /no read token/);
    }
    assert.equal(calls.length, 0);
  });

  it('token from config token_env is used when none is injected', async () => {
    const { transport, calls } = prTransport({ 'agentic-swe/agentic-swe#7': MERGED });
    const r = await verifyApprovalRef('agentic-swe/agentic-swe#7', { env: { AGENTIC_SWE_GITHUB_TOKEN: 'envtok' }, transport });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(calls[0].auth, 'Bearer envtok');
  });

  it('open, closed-unmerged, missing merged_by, non-default base, 404, API error and network error all fail closed', async () => {
    const { transport } = prTransport({
      'a/open#1': { state: 'open', merged: false, merged_at: null },
      'a/closed#2': { state: 'closed', merged: false, merged_at: null },
      'a/nobody#3': { ...MERGED, merged_by: null },
      'a/forbidden#5': 403,
      'a/sidebranch#6': { ...MERGED, base: { ref: 'scratch', repo: { default_branch: 'main' } } },
      'a/nobase#7': { ...MERGED, base: undefined },
    });
    const expect = [
      ['a/open#1', 'APPROVAL_REF_INVALID', /not merged/],
      ['a/closed#2', 'APPROVAL_REF_INVALID', /not merged/],
      ['a/nobody#3', 'APPROVAL_REF_INVALID', /merged_by/],
      ['a/missing#4', 'APPROVAL_REF_INVALID', /Not Found/],
      ['a/forbidden#5', 'APPROVAL_REF_UNVERIFIABLE', /HTTP 403/],
      ['a/sidebranch#6', 'APPROVAL_REF_INVALID', /merged into "scratch", not the default branch "main"/],
      ['a/nobase#7', 'APPROVAL_REF_INVALID', /not the default branch/],
    ];
    for (const [r0, code, pattern] of expect) {
      const r = await verifyApprovalRef(r0, { token: 't', transport });
      assert.equal(r.ok, false, r0);
      assert.equal(r.code, code, r0);
      assert.match(r.errors[0], pattern, r0);
    }
    const down = await verifyApprovalRef('a/b#1', {
      token: 't',
      transport: async () => {
        throw new Error('ECONNREFUSED');
      },
    });
    assert.equal(down.code, 'APPROVAL_REF_UNVERIFIABLE');
    assert.match(down.errors[0], /ECONNREFUSED/);
    const broken = await verifyApprovalRef('a/b#1', {
      env: {},
      config: Object.defineProperty({}, 'token_env', { get() { throw new Error('bad github config'); } }),
    });
    assert.equal(broken.ok, false);
    assert.equal(broken.code, 'APPROVAL_REF_UNVERIFIABLE');
    assert.match(broken.errors[0], /bad github config/);
  });
});
