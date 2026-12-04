'use strict';

/**
 * M3-F5: verify an `approval_ref` against a real approval record instead of
 * accepting any non-blank string. Fail closed on every path:
 *
 *   work:<dir>                                   local work item approved by a human
 *                                                (`work approve` → approval-record.json,
 *                                                state completed, journal verified)
 *   https://github.com/<owner>/<repo>/pull/<n>   GitHub PR merged into the default branch
 *   <owner>/<repo>#<n>                           same, short form
 *
 * GitHub refs need a read token (config `token_env`, or an injected token). Without
 * one the ref is APPROVAL_REF_UNVERIFIABLE — never a silent pass. Bare numbers such
 * as `42` or `PR#42` name no repository and are APPROVAL_REF_UNRECOGNIZED.
 */

const fs = require('node:fs');
const path = require('node:path');
const { integrityReport } = require('../shared/journal.cjs');
const { loadGitHubConfig, resolveToken, createGitHubConnector } = require('../github/connector.cjs');
const { RECORD_FILE } = require('./human-approval.cjs');

const GITHUB_PR_URL = /^https:\/\/github\.com\/([A-Za-z0-9-]{1,39})\/([A-Za-z0-9._-]{1,100})\/pull\/([1-9][0-9]{0,9})\/?$/;
const GITHUB_PR_SHORT = /^([A-Za-z0-9-]{1,39})\/([A-Za-z0-9._-]{1,100})#([1-9][0-9]{0,9})$/;
const WORK_PREFIX = 'work:';

const ACCEPTED_FORMS = [
  'work:<path to .worklogs/<id>> (human-approved, completed work item)',
  'https://github.com/<owner>/<repo>/pull/<n> (merged PR)',
  '<owner>/<repo>#<n> (merged PR)',
];

function fail(code, ref, message, extra = {}) {
  return { ok: false, code, ref, errors: [message], ...extra };
}

function readJsonFile(file) {
  try {
    return { ok: true, value: JSON.parse(fs.readFileSync(file, 'utf8')) };
  } catch (err) {
    return { ok: false, message: err && err.code === 'ENOENT' ? 'missing' : `unreadable (${err.message})` };
  }
}

/**
 * @param {unknown} value
 * @returns {{ ok: true, kind: 'work', ref: string, workDir: string }
 *   | { ok: true, kind: 'github_pr', ref: string, repo: string, number: number }
 *   | { ok: false, code: string, ref: string, errors: string[] }}
 */
function parseApprovalRef(value, { cwd = process.cwd() } = {}) {
  const ref = String(value == null ? '' : value).trim();
  if (!ref) return fail('APPROVAL_REQUIRED', ref, 'approval reference required');
  if (ref.startsWith(WORK_PREFIX)) {
    const rel = ref.slice(WORK_PREFIX.length).trim();
    if (!rel) return fail('APPROVAL_REF_UNRECOGNIZED', ref, 'work: approval reference has no work directory');
    return { ok: true, kind: 'work', ref, workDir: path.resolve(cwd, rel) };
  }
  const m = GITHUB_PR_URL.exec(ref) || GITHUB_PR_SHORT.exec(ref);
  if (m) {
    return { ok: true, kind: 'github_pr', ref, repo: `${m[1]}/${m[2]}`, number: Number(m[3]) };
  }
  return fail(
    'APPROVAL_REF_UNRECOGNIZED',
    ref,
    `approval reference ${JSON.stringify(ref)} is not verifiable; use one of: ${ACCEPTED_FORMS.join('; ')}`
  );
}

/**
 * Local approval: the record `work approve` writes, bound to a completed, journal-verified item.
 */
function verifyWorkApproval(parsed) {
  const { ref, workDir } = parsed;
  const recordFile = path.join(workDir, RECORD_FILE);
  const record = readJsonFile(recordFile);
  if (!record.ok) return fail('APPROVAL_REF_INVALID', ref, `${RECORD_FILE} ${record.message} in ${workDir}`);
  const rec = record.value;
  if (!rec || typeof rec !== 'object' || Array.isArray(rec)) {
    return fail('APPROVAL_REF_INVALID', ref, `${RECORD_FILE} is not an object`);
  }
  if (rec.decision !== 'approved') {
    return fail('APPROVAL_REF_INVALID', ref, `approval record decision is ${JSON.stringify(rec.decision)}, not "approved"`);
  }
  if (typeof rec.actor !== 'string' || !rec.actor.startsWith('user:') || rec.actor.trim() === 'user:') {
    return fail('APPROVAL_REF_INVALID', ref, 'approval record actor is not a user identity');
  }
  if (typeof rec.at !== 'string' || !Number.isFinite(Date.parse(rec.at))) {
    return fail('APPROVAL_REF_INVALID', ref, 'approval record has no valid timestamp');
  }

  const stateFile = readJsonFile(path.join(workDir, 'state.json'));
  if (!stateFile.ok) return fail('APPROVAL_REF_INVALID', ref, `state.json ${stateFile.message} in ${workDir}`);
  const state = stateFile.value;
  if (!state || typeof state !== 'object') return fail('APPROVAL_REF_INVALID', ref, 'state.json is not an object');
  if (typeof rec.work_id !== 'string' || rec.work_id !== state.work_id) {
    return fail('APPROVAL_REF_INVALID', ref, `approval record work_id ${JSON.stringify(rec.work_id)} does not match state ${JSON.stringify(state.work_id)}`);
  }
  if (state.current_state !== 'completed') {
    return fail('APPROVAL_REF_INVALID', ref, `work item is at ${JSON.stringify(state.current_state)}, not completed`);
  }
  if (!state.approvals || state.approvals.pr_approved !== true) {
    return fail('APPROVAL_REF_INVALID', ref, 'work item approvals.pr_approved is not true');
  }
  const last = state.approvals.last_decision;
  if (!last || last.decision !== 'approved' || last.actor !== rec.actor || last.at !== rec.at) {
    return fail('APPROVAL_REF_INVALID', ref, 'approval record does not match state approvals.last_decision');
  }
  let integrity;
  try {
    integrity = integrityReport(workDir, state).integrity;
  } catch (err) {
    return fail('APPROVAL_REF_INVALID', ref, `journal check failed: ${err.message}`);
  }
  if (integrity !== 'verified') {
    return fail('APPROVAL_REF_INVALID', ref, `work item journal integrity is ${JSON.stringify(integrity)}, not verified`);
  }
  return {
    ok: true,
    kind: 'work',
    ref,
    evidence: { work_id: state.work_id, actor: rec.actor, at: rec.at, record: RECORD_FILE, journal: integrity },
  };
}

/**
 * GitHub approval: the PR must be merged into the repository's default branch, where
 * merges are human-gated by the ruleset (FD-B). Other base branches carry no approval.
 */
async function verifyGitHubApproval(parsed, opts) {
  const { ref, repo, number } = parsed;
  const config = opts.config || loadGitHubConfig({ projectRoot: opts.projectRoot });
  const token = opts.token != null ? String(opts.token).trim() : resolveToken(config, opts.env || process.env);
  if (!token) {
    return fail(
      'APPROVAL_REF_UNVERIFIABLE',
      ref,
      `cannot verify GitHub approval ${ref}: no read token (set one of ${(config.token_env || []).join(', ')}); refusing to treat it as approved`
    );
  }
  const calls = [];
  const connector = createGitHubConnector({
    token,
    transport: opts.transport,
    config,
    journal: { record: (entry) => calls.push(entry) },
  });
  const r = await connector.getPull(repo, number);
  if (!r.ok) {
    const code = r.code === 'GITHUB_NOT_FOUND' ? 'APPROVAL_REF_INVALID' : 'APPROVAL_REF_UNVERIFIABLE';
    return fail(code, ref, `GitHub PR ${repo}#${number}: ${r.message}`, { calls });
  }
  const pr = r.data || {};
  if (pr.merged !== true || !pr.merged_at) {
    return fail('APPROVAL_REF_INVALID', ref, `GitHub PR ${repo}#${number} is not merged (state ${JSON.stringify(pr.state)})`, { calls });
  }
  const mergedBy = pr.merged_by && typeof pr.merged_by.login === 'string' ? pr.merged_by.login : '';
  if (!mergedBy) {
    return fail('APPROVAL_REF_INVALID', ref, `GitHub PR ${repo}#${number} has no merged_by login`, { calls });
  }
  const baseRef = pr.base && typeof pr.base.ref === 'string' ? pr.base.ref : '';
  const defaultBranch = pr.base && pr.base.repo && typeof pr.base.repo.default_branch === 'string'
    ? pr.base.repo.default_branch
    : '';
  if (!baseRef || !defaultBranch || baseRef !== defaultBranch) {
    return fail(
      'APPROVAL_REF_INVALID',
      ref,
      `GitHub PR ${repo}#${number} was merged into ${JSON.stringify(baseRef)}, not the default branch ${JSON.stringify(defaultBranch)}`,
      { calls }
    );
  }
  return {
    ok: true,
    kind: 'github_pr',
    ref,
    evidence: {
      repo,
      number,
      merged_at: pr.merged_at,
      merged_by: mergedBy,
      base: baseRef,
      merge_commit_sha: pr.merge_commit_sha || null,
    },
    calls,
  };
}

/**
 * @param {unknown} approvalRef
 * @param {{ cwd?: string, projectRoot?: string, token?: string, env?: object,
 *           transport?: Function, config?: object }} [opts]
 */
async function verifyApprovalRef(approvalRef, opts = {}) {
  const parsed = parseApprovalRef(approvalRef, opts);
  if (!parsed.ok) return parsed;
  try {
    if (parsed.kind === 'work') return verifyWorkApproval(parsed);
    return await verifyGitHubApproval(parsed, opts);
  } catch (err) {
    return fail('APPROVAL_REF_UNVERIFIABLE', parsed.ref, `approval verification error: ${err && err.message ? err.message : err}`);
  }
}

module.exports = {
  ACCEPTED_FORMS,
  parseApprovalRef,
  verifyApprovalRef,
};
