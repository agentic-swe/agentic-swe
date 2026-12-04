'use strict';

/**
 * AE-025a/b: local file + git-tag skill registry (PD-30).
 * Layer: skills (service). No tools/ require.
 *
 * Git tag / ref conventions (immutable version pointers):
 *   skill/<name>/v<semver>   e.g. skill/alpha/v1.2.0
 * Digest in the lockfile is authoritative if a tag moves.
 * Revocation list is local: skills-revocation.json under the registry root.
 * Update = publish a new semver; never mutate a published digest.
 * Revoke blocks NEW installs; already-installed files are left in place.
 * Mutators (install/publish/deprecate/revoke/registerSharedInstall) run under one
 * expiring registry lease (M3-F8b); readers stay lock-free over atomic writes.
 */

const fs = require('node:fs');
const path = require('node:path');
const { acquireWriteLockSync } = require('../shared/state-lock.cjs');
const { releaseLease } = require('../shared/lease.cjs');
const { validateSkillManifest, satisfiesRange } = require('./skill-manifest.cjs');
const {
  digestSkillBody,
  verifySkillDigest,
  emptyLockfile,
  readLockfile,
  writeLockfileAtomic,
  lockPin,
  resolveLockPin,
  LOCKFILE_NAME,
} = require('./skill-integrity.cjs');
const { scanInstallPackage } = require('./install-scan.cjs');
const { requirePublishReview } = require('./skill-publish-review.cjs');
const { assertPublishCompareGate } = require('./skill-version-compare.cjs');
const { assertPublishPermissionsGate } = require('./skill-permissions-diff.cjs');
const {
  SKILL_VISIBILITY_PUBLIC,
  SKILL_VISIBILITY_ORGANIZATION,
  SKILL_VISIBILITY_TEAM,
  SKILL_VISIBILITY_PRIVATE,
  SKILL_VISIBILITIES,
  normalizeSkillVisibility,
  entryVisibility,
  resolvePublishVisibility,
  visibilityIndexFields,
  viewerMayAccessSkill,
  isPubliclyListable,
} = require('./skill-visibility.cjs');

const INDEX_NAME = 'skills-index.json';
const REVOCATION_NAME = 'skills-revocation.json';
const REGISTRY_LOG_NAME = 'skills-registry.jsonl';
/** AE-037c: shared org/team/private install ledger (revocation propagates here). */
const SHARED_INSTALLS_NAME = 'skills-shared-installs.json';

const STATUS_ACTIVE = 'active';
const STATUS_DEPRECATED = 'deprecated';
const STATUS_REVOKED = 'revoked';

/**
 * Canonical git tag ref for a published skill version (PD-30 / ADR-010).
 * @param {string} name
 * @param {string} version
 * @returns {string}
 */
function gitTagRef(name, version) {
  const n = String(name || '').trim();
  const v = String(version || '').trim().replace(/^v/i, '');
  if (!n || !v) {
    const err = new Error('git tag ref requires name and version');
    err.code = 'TAG_REF_INVALID';
    throw err;
  }
  return `skill/${n}/v${v}`;
}

function emptyIndex() {
  return { version: 1, skills: {} };
}

function emptyRevocation() {
  return { version: 1, entries: [] };
}

function emptySharedInstalls() {
  return { version: 1, installs: [] };
}

function readSharedInstalls(sharedPath) {
  if (!fs.existsSync(sharedPath)) return emptySharedInstalls();
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(sharedPath, 'utf8'));
  } catch {
    const err = new Error('skills shared-installs parse failed');
    err.code = 'SHARED_INSTALLS_INVALID';
    throw err;
  }
  if (!isPlainObject(parsed) || !Array.isArray(parsed.installs)) {
    const err = new Error('skills shared-installs schema invalid');
    err.code = 'SHARED_INSTALLS_INVALID';
    throw err;
  }
  return parsed;
}

function writeSharedInstallsAtomic(sharedPath, list) {
  const dir = path.dirname(sharedPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${sharedPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(list, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, sharedPath);
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readIndex(indexPath) {
  if (!fs.existsSync(indexPath)) return emptyIndex();
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
  } catch {
    const err = new Error('skills index parse failed');
    err.code = 'INDEX_INVALID';
    throw err;
  }
  // Fail closed: parseable but missing/non-object `skills` must not look like an empty registry.
  if (!isPlainObject(parsed) || !isPlainObject(parsed.skills)) {
    const err = new Error('skills index schema invalid');
    err.code = 'INDEX_INVALID';
    throw err;
  }
  return parsed;
}

function writeIndexAtomic(indexPath, index) {
  const dir = path.dirname(indexPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${indexPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(index, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, indexPath);
}

function readRevocation(revocationPath) {
  if (!fs.existsSync(revocationPath)) return emptyRevocation();
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(revocationPath, 'utf8'));
  } catch {
    const err = new Error('skills revocation list parse failed');
    err.code = 'REVOCATION_INVALID';
    throw err;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !Array.isArray(parsed.entries)) {
    const err = new Error('skills revocation list schema invalid');
    err.code = 'REVOCATION_INVALID';
    throw err;
  }
  return parsed;
}

function writeRevocationAtomic(revocationPath, list) {
  const dir = path.dirname(revocationPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${revocationPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(list, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, revocationPath);
}

/**
 * M3-F8b: serialize registry mutations across processes with the shared expiring
 * lease (O_EXCL create; reclaim only when the holder pid is dead on this host AND
 * the lease expired). Snapshot → install → audit → compensation all run inside one
 * lease, so a compensating whole-index restore cannot erase a concurrent writer.
 * Fail closed: a held, unreadable, or symlinked lease means no mutation.
 * @template T
 * @param {string} registryRoot
 * @param {string} op
 * @param {() => T} fn
 * @param {{ maxAttempts?: number, baseDelayMs?: number, ttlMs?: number }} [leaseOpts]
 * @returns {T | { ok: false, code: string, errors: string[] }}
 */
function withRegistryLease(registryRoot, op, fn, leaseOpts = {}) {
  const root = path.resolve(registryRoot);
  let handle;
  try {
    handle = acquireWriteLockSync(root, { ...leaseOpts, holder: `skill-registry:${op}:pid:${process.pid}` });
  } catch (err) {
    const code = err && err.code === 'LOCK_TIMEOUT' ? 'REGISTRY_LOCKED' : (err && err.code) || 'REGISTRY_LOCK_FAILED';
    return {
      ok: false,
      code,
      errors: [`registry ${op} refused: lease not acquired (${err && err.message ? err.message : err})`],
    };
  }
  let result;
  let releaseError = null;
  try {
    result = fn();
  } finally {
    try {
      releaseLease(root, handle.token);
    } catch (err) {
      releaseError = err;
    }
  }
  if (releaseError && result && typeof result === 'object') {
    return { ...result, lease_release_error: releaseError.message };
  }
  return result;
}

function normalizeActor(actor) {
  const a = String(actor || '').trim();
  if (!a) {
    const err = new Error('actor required for registry lifecycle');
    err.code = 'ACTOR_REQUIRED';
    throw err;
  }
  return a;
}

/**
 * Append-only registry audit log (JSONL). No invented events — caller supplies action.
 * Fail closed on blank actor/action or write error (surfaces to caller).
 */
function appendRegistryLog(registryRoot, event) {
  const actor = String(event && event.actor || '').trim();
  const action = String(event && event.action || '').trim();
  if (!actor) {
    const err = new Error('registry log requires actor');
    err.code = 'ACTOR_REQUIRED';
    throw err;
  }
  if (!action) {
    const err = new Error('registry log requires action');
    err.code = 'LOG_ACTION_REQUIRED';
    throw err;
  }
  const line = JSON.stringify({
    ts: event.ts || new Date().toISOString(),
    action,
    actor,
    name: event.name != null ? String(event.name) : undefined,
    version: event.version != null ? String(event.version) : undefined,
    digest: event.digest != null ? String(event.digest) : undefined,
    reason: event.reason != null ? String(event.reason) : undefined,
    tag: event.tag != null ? String(event.tag) : undefined,
    code: event.code != null ? String(event.code) : undefined,
    approval_ref: event.approval_ref != null ? String(event.approval_ref) : undefined,
    reviewer: event.reviewer != null ? String(event.reviewer) : undefined,
    review_verdict: event.review_verdict != null ? String(event.review_verdict) : undefined,
    compare_digest: event.compare_digest != null ? String(event.compare_digest) : undefined,
    // AE-037c: how many shared installs were marked revoked in this revoke event.
    shared_installs_revoked:
      event.shared_installs_revoked != null ? Number(event.shared_installs_revoked) : undefined,
  });
  const logPath = path.join(path.resolve(registryRoot), REGISTRY_LOG_NAME);
  fs.mkdirSync(path.dirname(logPath), { recursive: true });
  fs.appendFileSync(logPath, `${line}\n`, 'utf8');
  return logPath;
}

function readRegistryLog(registryRoot) {
  const logPath = path.join(path.resolve(registryRoot), REGISTRY_LOG_NAME);
  if (!fs.existsSync(logPath)) return [];
  const text = fs.readFileSync(logPath, 'utf8');
  const out = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      const err = new Error('skills registry log parse failed');
      err.code = 'REGISTRY_LOG_INVALID';
      throw err;
    }
  }
  return out;
}

function versionStatus(v) {
  const s = String((v && v.status) || STATUS_ACTIVE).trim().toLowerCase();
  if (s === STATUS_DEPRECATED || s === STATUS_REVOKED) return s;
  return STATUS_ACTIVE;
}

function findVersionEntry(index, name, version) {
  const entry = index.skills[name];
  if (!entry || !Array.isArray(entry.versions)) return null;
  return entry.versions.find((v) => v && v.manifest && String(v.manifest.version) === String(version)) || null;
}

function isRevokedInList(list, name, version) {
  const n = String(name || '').trim();
  const ver = String(version || '').trim();
  if (!n || !ver) return false;
  return (list.entries || []).some(
    (e) => e && String(e.name || '').trim() === n && String(e.version || '').trim() === ver
  );
}

/**
 * Build viewer context for visibility checks. Never infers tenant from caller identity.
 * @param {object} [opts]
 * @returns {object}
 */
function resolveViewerContext(opts = {}) {
  const viewer = opts.viewer && typeof opts.viewer === 'object' ? { ...opts.viewer } : {};
  if (opts.tenant_id != null && viewer.tenant_id == null) viewer.tenant_id = opts.tenant_id;
  if (opts.org_id != null && viewer.org_id == null) viewer.org_id = opts.org_id;
  if (opts.team_id != null && viewer.team_id == null) viewer.team_id = opts.team_id;
  if (opts.user_id != null && viewer.user_id == null) viewer.user_id = opts.user_id;
  if (opts.owner_id != null && viewer.owner_id == null) viewer.owner_id = opts.owner_id;
  if (opts.catalog != null && viewer.catalog == null) viewer.catalog = opts.catalog;
  // Default: public catalog unless an explicit tenant_id is provided.
  if (viewer.catalog == null) {
    const hasTenant =
      viewer.tenant_id != null && String(viewer.tenant_id).trim() !== '';
    viewer.catalog = hasTenant ? 'tenant' : 'public';
  }
  return viewer;
}

/**
 * @param {string} name
 * @param {string} range
 * @param {object} index
 * @param {{ allowRevoked?: boolean, revocation?: object, viewer?: object, tenant_id?: string, catalog?: string }} [opts]
 * @returns {{ ok: true, manifest: object, version: string, status: string, visibility?: string, warning?: object } | { ok: false, code: string }}
 */
function resolve(name, range, index, opts = {}) {
  const n = String(name || '').trim();
  if (!n) return { ok: false, code: 'NOT_FOUND' };
  const entry = index.skills[n];
  if (!entry || !Array.isArray(entry.versions) || !entry.versions.length) {
    return { ok: false, code: 'NOT_FOUND' };
  }
  const allowRevoked = opts.allowRevoked === true;
  const revocation = opts.revocation || null;
  const viewer = resolveViewerContext(opts);

  const matching = entry.versions
    .filter((v) => v && v.manifest && satisfiesRange(v.manifest.version, range || '*'))
    .filter((v) => {
      const status = versionStatus(v);
      if (status === STATUS_REVOKED && !allowRevoked) return false;
      if (
        revocation &&
        isRevokedInList(revocation, n, v.manifest.version) &&
        !allowRevoked
      ) {
        return false;
      }
      return true;
    })
    .sort((a, b) =>
      String(b.manifest.version).localeCompare(String(a.manifest.version), undefined, { numeric: true })
    );

  if (!matching.length) {
    // Distinguish: versions exist but all revoked / none satisfy range.
    const anySatisfy = entry.versions.some(
      (v) => v && v.manifest && satisfiesRange(v.manifest.version, range || '*')
    );
    if (anySatisfy) return { ok: false, code: 'NO_SATISFYING_VERSION' };
    return { ok: false, code: 'NO_SATISFYING_VERSION' };
  }

  // AE-037a: pick highest semver the viewer may access; fail closed on visibility.
  let deniedCode = null;
  let chosen = null;
  for (const candidate of matching) {
    const access = viewerMayAccessSkill(candidate, viewer);
    if (access.ok) {
      chosen = candidate;
      break;
    }
    deniedCode = access.code || 'VISIBILITY_DENIED';
  }
  if (!chosen) {
    return { ok: false, code: deniedCode || 'VISIBILITY_DENIED' };
  }

  const status = versionStatus(chosen);
  const result = {
    ok: true,
    manifest: structuredClone(chosen.manifest),
    version: chosen.manifest.version,
    status,
    visibility: entryVisibility(chosen),
  };
  if (status === STATUS_DEPRECATED) {
    result.warning = {
      code: 'DEPRECATED',
      name: n,
      version: chosen.manifest.version,
      reason: chosen.deprecated_reason || undefined,
    };
  }
  return result;
}

/**
 * AE-037b: strip client-side visibility widen attempts. Server never honors
 * includePrivate / include_private / visibilities supersets / forcePublic=false tricks.
 * @param {object} [opts]
 * @returns {{ opts: object, ignored: string[] }}
 */
function sanitizeRegistryQueryOpts(opts = {}) {
  const ignored = [];
  const cleaned = { ...opts };

  if (cleaned.includePrivate === true || cleaned.include_private === true) {
    ignored.push('includePrivate');
    delete cleaned.includePrivate;
    delete cleaned.include_private;
  }
  if (cleaned.includePrivate === false) delete cleaned.includePrivate;
  if (cleaned.include_private === false) delete cleaned.include_private;

  // Reject client-supplied visibility allow-lists that try to pull private into public.
  if (cleaned.visibilities != null || cleaned.visibilityFilter != null) {
    ignored.push('visibilities');
    delete cleaned.visibilities;
    delete cleaned.visibilityFilter;
  }
  // Never let a client force catalog away from public without an explicit tenant_id.
  if (
    cleaned.catalog != null &&
    String(cleaned.catalog).trim().toLowerCase() !== 'public' &&
    !(cleaned.tenant_id != null && String(cleaned.tenant_id).trim()) &&
    !(cleaned.viewer && cleaned.viewer.tenant_id != null && String(cleaned.viewer.tenant_id).trim())
  ) {
    ignored.push('catalog');
    cleaned.catalog = 'public';
  }
  if (cleaned.viewer && typeof cleaned.viewer === 'object') {
    const v = { ...cleaned.viewer };
    if (v.includePrivate === true || v.include_private === true) {
      ignored.push('viewer.includePrivate');
      delete v.includePrivate;
      delete v.include_private;
    }
    cleaned.viewer = v;
  }
  return { opts: cleaned, ignored: [...new Set(ignored)] };
}

/**
 * Shared server-side list/search implementation (visibility enforced here, not client-side).
 * @param {object} index
 * @param {object} [opts]
 * @returns {{ ok: true, skills: Array<object>, ignored?: string[] } | { ok: false, code: string, errors?: string[] }}
 */
function listRegistrySkills(index, opts = {}) {
  if (!index || !isPlainObject(index.skills)) {
    return { ok: false, code: 'INDEX_INVALID', errors: ['skills index schema invalid'] };
  }
  const sanitized = sanitizeRegistryQueryOpts(opts);
  const safeOpts = sanitized.opts;
  const viewer = resolveViewerContext(safeOpts);
  // Public catalog viewers never see non-public, even if ignored widen flags were present.
  if (viewer.catalog === 'public' || !(viewer.tenant_id && String(viewer.tenant_id).trim())) {
    viewer.catalog = 'public';
    delete viewer.tenant_id;
  }

  const q =
    safeOpts.query != null && String(safeOpts.query).trim()
      ? String(safeOpts.query).trim().toLowerCase()
      : '';

  const skills = [];
  for (const [name, skillEntry] of Object.entries(index.skills)) {
    if (!skillEntry || !Array.isArray(skillEntry.versions)) continue;
    if (q && !String(name).toLowerCase().includes(q)) continue;
    // Prefer highest accessible non-revoked version for listing.
    const versions = [...skillEntry.versions]
      .filter((v) => v && v.manifest && versionStatus(v) !== STATUS_REVOKED)
      .sort((a, b) =>
        String(b.manifest.version).localeCompare(String(a.manifest.version), undefined, {
          numeric: true,
        })
      );
    let listed = null;
    for (const v of versions) {
      if (viewerMayAccessSkill(v, viewer).ok) {
        listed = v;
        break;
      }
    }
    if (!listed) continue;
    // Defense in depth: public catalog results must be publicly listable.
    if (viewer.catalog === 'public' && !isPubliclyListable(listed)) continue;
    skills.push({
      name,
      version: listed.manifest.version,
      visibility: entryVisibility(listed),
      status: versionStatus(listed),
      description: listed.manifest.description || '',
    });
  }
  skills.sort((a, b) => String(a.name).localeCompare(String(b.name)));
  const out = { ok: true, skills };
  if (sanitized.ignored.length) out.ignored = sanitized.ignored;
  return out;
}

/**
 * AE-037b: server-side search. Same visibility enforcement as list; query matches
 * name and description. Client includePrivate cannot widen results.
 * @param {object} index
 * @param {string|object} queryOrOpts
 * @param {object} [maybeOpts]
 * @returns {{ ok: true, skills: Array<object>, ignored?: string[] } | { ok: false, code: string, errors?: string[] }}
 */
function searchRegistrySkills(index, queryOrOpts, maybeOpts) {
  let opts;
  if (typeof queryOrOpts === 'string' || queryOrOpts == null) {
    opts = { ...(maybeOpts || {}), query: queryOrOpts == null ? '' : queryOrOpts };
  } else if (typeof queryOrOpts === 'object') {
    opts = { ...queryOrOpts, ...(maybeOpts || {}) };
  } else {
    return { ok: false, code: 'QUERY_INVALID', errors: ['search query must be string or options object'] };
  }
  // Search matches name OR description (list only filters name when query set).
  if (!index || !isPlainObject(index.skills)) {
    return { ok: false, code: 'INDEX_INVALID', errors: ['skills index schema invalid'] };
  }
  const sanitized = sanitizeRegistryQueryOpts(opts);
  const safeOpts = sanitized.opts;
  const viewer = resolveViewerContext(safeOpts);
  if (viewer.catalog === 'public' || !(viewer.tenant_id && String(viewer.tenant_id).trim())) {
    viewer.catalog = 'public';
    delete viewer.tenant_id;
  }
  const q =
    safeOpts.query != null && String(safeOpts.query).trim()
      ? String(safeOpts.query).trim().toLowerCase()
      : '';

  const skills = [];
  for (const [name, skillEntry] of Object.entries(index.skills)) {
    if (!skillEntry || !Array.isArray(skillEntry.versions)) continue;
    const versions = [...skillEntry.versions]
      .filter((v) => v && v.manifest && versionStatus(v) !== STATUS_REVOKED)
      .sort((a, b) =>
        String(b.manifest.version).localeCompare(String(a.manifest.version), undefined, {
          numeric: true,
        })
      );
    let listed = null;
    for (const v of versions) {
      if (viewerMayAccessSkill(v, viewer).ok) {
        listed = v;
        break;
      }
    }
    if (!listed) continue;
    if (viewer.catalog === 'public' && !isPubliclyListable(listed)) continue;
    const desc = String((listed.manifest && listed.manifest.description) || '').toLowerCase();
    if (q && !String(name).toLowerCase().includes(q) && !desc.includes(q)) continue;
    skills.push({
      name,
      version: listed.manifest.version,
      visibility: entryVisibility(listed),
      status: versionStatus(listed),
      description: listed.manifest.description || '',
    });
  }
  skills.sort((a, b) => String(a.name).localeCompare(String(b.name)));
  const out = { ok: true, skills };
  if (sanitized.ignored.length) out.ignored = sanitized.ignored;
  return out;
}

function detectDepCycle(name, index, stack = []) {
  if (stack.includes(name)) return [...stack, name];
  const entry = index.skills[name];
  if (!entry || !entry.versions || !entry.versions.length) return null;
  // Use highest non-revoked for cycle probe when possible
  const active = entry.versions.find((v) => versionStatus(v) !== STATUS_REVOKED) || entry.versions[0];
  const manifest = active && active.manifest;
  const deps = (manifest && manifest.dependencies) || [];
  for (const d of deps) {
    const hit = detectDepCycle(d.name, index, [...stack, name]);
    if (hit) return hit;
  }
  return null;
}

/**
 * Validate dependencies against index. Missing, revoked-only, or cyclic → DEP_INVALID.
 */
function validateDependencies(manifest, index, opts = {}) {
  const deps = Array.isArray(manifest.dependencies) ? manifest.dependencies : [];
  for (const d of deps) {
    const r = resolve(d.name, d.range || '*', index, opts);
    if (!r.ok) {
      return { ok: false, code: 'DEP_INVALID', errors: [`dependency ${d.name}@${d.range || '*'} ${r.code}`] };
    }
  }
  const cycle = detectDepCycle(manifest.name, index);
  const probe = structuredClone(index);
  if (!probe.skills[manifest.name]) {
    probe.skills[manifest.name] = { versions: [{ manifest, status: STATUS_ACTIVE }] };
  }
  for (const d of deps) {
    const hit = detectDepCycle(d.name, probe, [manifest.name]);
    if (hit) {
      return { ok: false, code: 'DEP_INVALID', errors: [`dependency cycle: ${hit.join(' -> ')}`] };
    }
  }
  if (cycle) {
    return { ok: false, code: 'DEP_INVALID', errors: [`dependency cycle: ${cycle.join(' -> ')}`] };
  }
  return { ok: true };
}

/**
 * Install a skill package from a local directory into registry root.
 * @param {{
 *   registryRoot: string,
 *   sourceDir: string,
 *   transport?: { fetch?: Function } | null,
 *   crashBeforeActivate?: boolean,
 *   actor?: string,
 *   requireNetwork?: boolean,
 * }} opts
 */
function installSkill(opts) {
  return withRegistryLease(opts.registryRoot, 'install', () => installSkillUnlocked(opts), opts.lease);
}

/** Caller must hold the registry lease (withRegistryLease). */
function installSkillUnlocked(opts) {
  const registryRoot = path.resolve(opts.registryRoot);
  const sourceDir = path.resolve(opts.sourceDir);
  const transport = opts.transport || null;

  // Network default deny: any fetch without injected transport fails closed.
  if (opts.requireNetwork) {
    if (!transport || typeof transport.fetch !== 'function') {
      return { ok: false, code: 'NETWORK_DENIED' };
    }
  }

  const manifestPath = path.join(sourceDir, 'manifest.json');
  const skillMdPath = path.join(sourceDir, 'SKILL.md');
  if (!fs.existsSync(manifestPath) || !fs.existsSync(skillMdPath)) {
    return { ok: false, code: 'SOURCE_INVALID', errors: ['manifest.json and SKILL.md required'] };
  }

  // Refuse lifecycle scripts / postinstall equivalents.
  for (const banned of ['postinstall.js', 'install.js', 'preinstall.js', 'package.json']) {
    if (fs.existsSync(path.join(sourceDir, banned))) {
      // package.json only banned if it declares scripts
      if (banned === 'package.json') {
        try {
          const pkg = JSON.parse(fs.readFileSync(path.join(sourceDir, banned), 'utf8'));
          if (pkg.scripts && Object.keys(pkg.scripts).length) {
            return { ok: false, code: 'INSTALL_SCRIPTS_FORBIDDEN' };
          }
        } catch {
          return { ok: false, code: 'INSTALL_SCRIPTS_FORBIDDEN' };
        }
      } else {
        return { ok: false, code: 'INSTALL_SCRIPTS_FORBIDDEN' };
      }
    }
  }

  // AE-027b: artifact/deps scan before activation (additive fail-closed).
  if (opts.skipScan !== true) {
    const scan = typeof opts.scan === 'function' ? opts.scan(sourceDir) : scanInstallPackage(sourceDir);
    if (!scan || scan.ok !== true) {
      return {
        ok: false,
        code: (scan && scan.code) || 'SCAN_FAILED',
        findings: (scan && scan.findings) || [],
        message: (scan && scan.message) || 'install scan failed',
      };
    }
  }

  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch (err) {
    return { ok: false, code: 'MANIFEST_PARSE', errors: [err.message] };
  }
  const validated = validateSkillManifest(manifest);
  if (!validated.ok) return { ok: false, code: validated.code, errors: validated.errors };

  const raw = fs.readFileSync(skillMdPath, 'utf8');
  const digest = digestSkillBody(raw);
  if (manifest.digest) {
    const v = verifySkillDigest(raw, manifest.digest);
    if (!v.ok) return { ok: false, code: v.code, digest: v.digest, expected: v.expected };
  } else {
    manifest = { ...manifest, digest };
  }

  const indexPath = path.join(registryRoot, INDEX_NAME);
  const lockPath = path.join(registryRoot, LOCKFILE_NAME);
  const revocationPath = path.join(registryRoot, REVOCATION_NAME);

  let index;
  let revocation;
  try {
    index = readIndex(indexPath);
    revocation = readRevocation(revocationPath);
  } catch (err) {
    return { ok: false, code: err.code || 'REGISTRY_INVALID', errors: [err.message] };
  }

  // Revoked versions cannot be newly installed (list or index status).
  const existingEntry = findVersionEntry(index, manifest.name, manifest.version);
  if (
    isRevokedInList(revocation, manifest.name, manifest.version) ||
    (existingEntry && versionStatus(existingEntry) === STATUS_REVOKED)
  ) {
    return { ok: false, code: 'REVOKED', name: manifest.name, version: manifest.version };
  }

  // AE-037a: validate visibility before activation (unknown fails closed).
  // Non-public requires explicit tenant_id. Idempotent reinstall without an
  // explicit visibility opts preserves the prior index visibility fields.
  const visibilityExplicit =
    (opts && opts.visibility != null) || (opts && opts.skillVisibility != null);
  let publishVis;
  if (!visibilityExplicit && existingEntry && existingEntry.visibility != null) {
    publishVis = {
      ok: true,
      visibility: entryVisibility(existingEntry),
      tenant_id: existingEntry.tenant_id,
      org_id: existingEntry.org_id,
      team_id: existingEntry.team_id,
      owner_id: existingEntry.owner_id,
    };
    if (publishVis.visibility === '__invalid__') {
      return {
        ok: false,
        code: 'UNKNOWN_VISIBILITY',
        errors: ['existing index visibility is unknown; refuse install'],
      };
    }
  } else {
    publishVis = resolvePublishVisibility(opts || {});
    if (!publishVis.ok) {
      return {
        ok: false,
        code: publishVis.code || 'UNKNOWN_VISIBILITY',
        errors: publishVis.errors || ['invalid skill visibility'],
      };
    }
  }

  const deps = validateDependencies(manifest, index, { revocation });
  if (!deps.ok) return deps;

  // Fail closed on corrupt lock before any activation (do not swallow parse errors).
  let lock;
  try {
    lock = readLockfile(lockPath);
  } catch (err) {
    return { ok: false, code: 'LOCKFILE_INVALID', errors: [err.message] };
  }

  const destDir = path.join(registryRoot, 'skills', manifest.name, manifest.version);
  const staging = `${destDir}.staging.${process.pid}.${Date.now()}`;

  fs.mkdirSync(staging, { recursive: true });
  try {
    fs.copyFileSync(skillMdPath, path.join(staging, 'SKILL.md'));
    fs.writeFileSync(path.join(staging, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

    if (opts.crashBeforeActivate) {
      // Simulate crash mid-install: staging left behind, dest/index/lock untouched.
      return { ok: false, code: 'INSTALL_CRASHED', staging };
    }

    fs.mkdirSync(path.dirname(destDir), { recursive: true });
    if (fs.existsSync(destDir)) {
      // Same version already installed — refuse digest drift (incl. blank vs set).
      const existing = JSON.parse(fs.readFileSync(path.join(destDir, 'manifest.json'), 'utf8'));
      const prev = String(existing.digest || '').trim().toLowerCase();
      const next = String(manifest.digest || '').trim().toLowerCase();
      if (prev !== next) {
        fs.rmSync(staging, { recursive: true, force: true });
        return { ok: false, code: 'VERSION_IMMUTABLE' };
      }
      fs.rmSync(staging, { recursive: true, force: true });
    } else {
      fs.renameSync(staging, destDir);
    }

    if (!index.skills[manifest.name]) index.skills[manifest.name] = { versions: [] };
    const versions = index.skills[manifest.name].versions.filter(
      (v) => v.manifest.version !== manifest.version
    );
    const priorStatus = existingEntry ? versionStatus(existingEntry) : STATUS_ACTIVE;
    const visFields = visibilityIndexFields(publishVis);
    versions.push({
      manifest,
      path: path.relative(registryRoot, destDir),
      status: priorStatus === STATUS_REVOKED ? STATUS_REVOKED : priorStatus,
      tag: gitTagRef(manifest.name, manifest.version),
      ...visFields,
    });
    index.skills[manifest.name].versions = versions;
    writeIndexAtomic(indexPath, index);

    lockPin(lock, manifest.name, { version: manifest.version, digest: manifest.digest });
    writeLockfileAtomic(lockPath, lock);

    return {
      ok: true,
      path: destDir,
      manifest,
      digest: manifest.digest,
      visibility: publishVis.visibility,
    };
  } catch (err) {
    fs.rmSync(staging, { recursive: true, force: true });
    return { ok: false, code: 'INSTALL_FAILED', errors: [err.message] };
  }
}

function readFileOrNull(filePath) {
  if (!fs.existsSync(filePath)) return null;
  return fs.readFileSync(filePath);
}

function restoreFileBytesAtomic(filePath, priorBytes) {
  if (priorBytes === null) {
    if (fs.existsSync(filePath)) fs.rmSync(filePath, { force: true });
    return;
  }
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, priorBytes);
  fs.renameSync(tmp, filePath);
}

/**
 * Surface the audit failure; if compensation also fails, name both errors.
 * Never swallow the original append error.
 */
function registryLogFailure(err, compensate) {
  const code = err.code || 'REGISTRY_LOG_FAILED';
  try {
    compensate();
    return { ok: false, code, errors: [err.message] };
  } catch (compErr) {
    return {
      ok: false,
      code: 'REGISTRY_LOG_FAILED',
      errors: [
        `audit log failed: ${err.message}`,
        `compensation failed: ${compErr.message}`,
      ],
    };
  }
}

function peekPackageIdentity(sourceDir) {
  const manifestPath = path.join(path.resolve(sourceDir), 'manifest.json');
  if (!fs.existsSync(manifestPath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const name = String((parsed && parsed.name) || '').trim();
    const version = String((parsed && parsed.version) || '').trim();
    if (!name || !version) return null;
    return { name, version };
  } catch {
    return null;
  }
}

function snapshotPublishState(registryRoot, name, version) {
  const root = path.resolve(registryRoot);
  const indexPath = path.join(root, INDEX_NAME);
  const lockPath = path.join(root, LOCKFILE_NAME);
  const destDir = path.join(root, 'skills', name, version);
  return {
    indexPath,
    lockPath,
    destDir,
    priorIndex: readFileOrNull(indexPath),
    priorLock: readFileOrNull(lockPath),
    destExisted: fs.existsSync(destDir),
  };
}

function compensatePublishInstall(snap) {
  if (!snap.destExisted && fs.existsSync(snap.destDir)) {
    fs.rmSync(snap.destDir, { recursive: true, force: true });
  }
  restoreFileBytesAtomic(snap.indexPath, snap.priorIndex);
  restoreFileBytesAtomic(snap.lockPath, snap.priorLock);
}

/**
 * Publish = install + immutability gate + audit log with actor.
 * Re-publishing the same version with a different digest fails VERSION_IMMUTABLE.
 * Audit-append failure rolls back the just-installed version + index/lock (no partial state).
 */
/**
 * AE-030d/h2 / PD-46 / ADR-012 A6 — publish must declare memorySource.
 * Omitted or unknown memorySource fails closed (no silent private→public).
 * Positively declared public-safe content is allowed; org/private still needs
 * a governed path (approval_ref / governedPublish).
 * @param {object} opts
 */
const MEMORY_SOURCE_PUBLIC_SAFE = new Set(['public-safe', 'first-party', 'external-public']);
const MEMORY_SOURCE_SCOPES = new Set([
  'execution',
  'repository',
  'project',
  'skill',
  'organizational',
  'evaluation',
]);
const MEMORY_SOURCE_VISIBILITIES = new Set(['private', 'local', 'public']);

function assertMemorySourcePublishAllowed(opts) {
  const src = opts && opts.memorySource;
  if (!src || typeof src !== 'object' || Array.isArray(src)) {
    const err = new Error(
      'memorySource is required on publish (omitted source fails closed; declare public-safe or org/private explicitly)'
    );
    err.code = 'MEMORY_SOURCE_REQUIRED';
    err.path = 'memorySource';
    throw err;
  }

  const declaration =
    src.declaration != null ? String(src.declaration).trim().toLowerCase() : '';
  if (src.publicSafe === true || MEMORY_SOURCE_PUBLIC_SAFE.has(declaration)) {
    return;
  }

  const scope = src.scope != null ? String(src.scope).trim() : '';
  const visibility = src.visibility != null ? String(src.visibility).trim() : '';

  if (!scope && !visibility) {
    const err = new Error(
      'unknown memorySource: declare publicSafe/declaration or scope+visibility'
    );
    err.code = 'UNKNOWN_MEMORY_SOURCE';
    err.path = 'memorySource';
    throw err;
  }
  if (scope && !MEMORY_SOURCE_SCOPES.has(scope)) {
    const err = new Error(`unknown memorySource.scope: ${scope}`);
    err.code = 'UNKNOWN_MEMORY_SOURCE';
    err.path = 'memorySource.scope';
    throw err;
  }
  if (visibility && !MEMORY_SOURCE_VISIBILITIES.has(visibility)) {
    const err = new Error(`unknown memorySource.visibility: ${visibility}`);
    err.code = 'UNKNOWN_MEMORY_SOURCE';
    err.path = 'memorySource.visibility';
    throw err;
  }

  const fromPrivateOrg =
    scope === 'organizational' ||
    visibility === 'private' ||
    visibility === 'local';
  if (!fromPrivateOrg) {
    // Known non-private declaration (e.g. visibility public) — allowed.
    return;
  }
  const governed =
    opts.governedPublish === true ||
    (opts.approvalRef != null && String(opts.approvalRef).trim() !== '');
  if (!governed) {
    const err = new Error(
      'publishing skill content sourced from organizational/private memory requires a governed path (approval_ref or governedPublish)'
    );
    err.code = 'PRIVATE_MEMORY_PUBLISH_FORBIDDEN';
    err.path = 'memorySource';
    throw err;
  }
}

/**
 * Resolve AE-032c review input: explicit artifact/path, else sourceDir/publish-review.json.
 * Explicit `reviewArtifact: null` (own property) means missing — fail closed.
 * @param {object} opts
 * @param {string} sourceDir
 */
function resolvePublishReviewInput(opts, sourceDir) {
  // Explicit null (not undefined) means "no review" — fail closed without sidecar fallback.
  if (Object.prototype.hasOwnProperty.call(opts, 'reviewArtifact') && opts.reviewArtifact === null) {
    return null;
  }
  if (opts.reviewArtifact != null) return opts.reviewArtifact;
  if (opts.reviewPath != null && String(opts.reviewPath).trim()) {
    return opts.reviewPath;
  }
  if (!sourceDir) return null;
  const sidecar = path.join(path.resolve(sourceDir), 'publish-review.json');
  if (fs.existsSync(sidecar)) return sidecar;
  return null;
}

function publishSkill(opts) {
  let actor;
  try {
    actor = normalizeActor(opts.actor);
  } catch (err) {
    return { ok: false, code: err.code || 'ACTOR_REQUIRED', errors: [err.message] };
  }

  try {
    assertMemorySourcePublishAllowed(opts);
  } catch (err) {
    return {
      ok: false,
      code: err.code || 'PRIVATE_MEMORY_PUBLISH_FORBIDDEN',
      errors: [err.message],
    };
  }

  return withRegistryLease(
    opts.registryRoot,
    'publish',
    () => publishSkillUnlocked(opts, actor),
    opts.lease
  );
}

/** Caller must hold the registry lease; actor + memorySource already validated. */
function publishSkillUnlocked(opts, actor) {
  const registryRoot = path.resolve(opts.registryRoot);
  const identity = peekPackageIdentity(opts.sourceDir);
  const snap = identity
    ? snapshotPublishState(registryRoot, identity.name, identity.version)
    : null;

  // AE-032c: machine-checkable independent review required before install/publish.
  // When identity is known, bind skill/version; digest checked against installed result below
  // and against package digest when present in the review.
  let packageDigest = null;
  if (opts.sourceDir) {
    try {
      const mPath = path.join(path.resolve(opts.sourceDir), 'manifest.json');
      if (fs.existsSync(mPath)) {
        const parsed = JSON.parse(fs.readFileSync(mPath, 'utf8'));
        packageDigest = parsed && parsed.digest != null ? String(parsed.digest).trim().toLowerCase() : null;
      }
    } catch {
      packageDigest = null;
    }
  }
  const reviewInput = resolvePublishReviewInput(opts, opts.sourceDir);
  const reviewGate = requirePublishReview({
    reviewArtifact: reviewInput,
    skill: identity ? identity.name : undefined,
    version: identity ? identity.version : undefined,
    digest: packageDigest || undefined,
  });
  if (!reviewGate.ok) {
    return {
      ok: false,
      code: reviewGate.code || 'REVIEW_REQUIRED',
      errors: reviewGate.errors || ['review artifact required before publishSkill'],
    };
  }

  // AE-033a / PD-45: when scorecards are supplied, ANY regression blocks publish.
  const compareGate = assertPublishCompareGate({
    ...opts,
    compareSkill: opts.compareSkill || (identity && identity.name),
    compareToVersion: opts.compareToVersion || (identity && identity.version),
  });
  if (!compareGate.ok) {
    return {
      ok: false,
      code: compareGate.code || 'REGRESSION',
      errors: compareGate.errors || (compareGate.regressions || []).map(
        (r) => `[${r.id}] ${r.kind}: ${r.message}`
      ),
      regressions: compareGate.regressions,
    };
  }

  // AE-033b / PD-45: any permission expansion vs prior published version → fail closed.
  const permissionsGate = assertPublishPermissionsGate({
    ...opts,
    compareSkill: opts.compareSkill || (identity && identity.name),
  });
  if (!permissionsGate.ok) {
    return {
      ok: false,
      code: permissionsGate.code || 'PERMISSIONS_EXPANDED',
      errors: permissionsGate.errors || ['permission expansion rejected'],
      expanded: permissionsGate.expanded,
      diff: permissionsGate.diff,
    };
  }

  const result = installSkillUnlocked(opts);
  if (!result.ok) return result;

  // Re-check digest against installed package (fail closed on review/package drift).
  const postReview = requirePublishReview({
    reviewArtifact: reviewGate.review,
    skill: result.manifest.name,
    version: result.manifest.version,
    digest: result.digest,
  });
  if (!postReview.ok) {
    const errors = postReview.errors || ['review digest mismatch after install'];
    if (!snap) {
      return {
        ok: false,
        code: 'REGISTRY_COMPENSATION_FAILED',
        errors: [...errors, 'publish compensation unavailable: missing pre-install snapshot'],
      };
    }
    try {
      compensatePublishInstall(snap);
    } catch (compErr) {
      return {
        ok: false,
        code: 'REGISTRY_COMPENSATION_FAILED',
        errors: [...errors, `compensation failed: ${compErr.message}`],
      };
    }
    return {
      ok: false,
      code: postReview.code || 'REVIEW_INVALID',
      errors,
    };
  }

  const tag = gitTagRef(result.manifest.name, result.manifest.version);
  const approvalRef =
    opts.approvalRef != null && String(opts.approvalRef).trim()
      ? String(opts.approvalRef).trim()
      : undefined;
  try {
    appendRegistryLog(registryRoot, {
      action: 'publish',
      actor,
      name: result.manifest.name,
      version: result.manifest.version,
      digest: result.digest,
      tag,
      approval_ref: approvalRef,
      reviewer: postReview.review.reviewer,
      review_verdict: postReview.review.verdict,
      compare_digest: compareGate.compare_digest,
    });
  } catch (err) {
    return registryLogFailure(err, () => {
      if (!snap) {
        throw new Error('publish compensation unavailable: missing pre-install snapshot');
      }
      compensatePublishInstall(snap);
    });
  }

  return {
    ...result,
    tag,
    actor,
    approvalRef,
    review: postReview.review,
    compare_digest: compareGate.compare_digest,
    visibility: result.visibility || SKILL_VISIBILITY_PUBLIC,
  };
}

/**
 * Mark a published version deprecated. Still resolvable with a warning record.
 * Audit-append failure restores the prior index (no partial deprecation).
 */
function deprecateSkill(opts) {
  return withRegistryLease(opts.registryRoot, 'deprecate', () => deprecateSkillUnlocked(opts), opts.lease);
}

function deprecateSkillUnlocked(opts) {
  const registryRoot = path.resolve(opts.registryRoot);
  const name = String(opts.name || '').trim();
  const version = String(opts.version || '').trim();
  let actor;
  try {
    actor = normalizeActor(opts.actor);
  } catch (err) {
    return { ok: false, code: err.code || 'ACTOR_REQUIRED', errors: [err.message] };
  }
  if (!name || !version) return { ok: false, code: 'NOT_FOUND' };

  const indexPath = path.join(registryRoot, INDEX_NAME);
  let index;
  try {
    index = readIndex(indexPath);
  } catch (err) {
    return { ok: false, code: err.code || 'INDEX_INVALID', errors: [err.message] };
  }

  const entry = findVersionEntry(index, name, version);
  if (!entry) return { ok: false, code: 'NOT_FOUND' };
  if (versionStatus(entry) === STATUS_REVOKED) {
    return { ok: false, code: 'REVOKED', name, version };
  }

  const priorIndex = structuredClone(index);

  entry.status = STATUS_DEPRECATED;
  entry.deprecated_at = new Date().toISOString();
  entry.deprecated_by = actor;
  if (opts.reason != null && String(opts.reason).trim()) {
    entry.deprecated_reason = String(opts.reason).trim();
  }
  writeIndexAtomic(indexPath, index);

  try {
    appendRegistryLog(registryRoot, {
      action: 'deprecate',
      actor,
      name,
      version,
      digest: entry.manifest && entry.manifest.digest,
      reason: entry.deprecated_reason,
      tag: entry.tag || gitTagRef(name, version),
    });
  } catch (err) {
    return registryLogFailure(err, () => {
      writeIndexAtomic(indexPath, priorIndex);
    });
  }

  return { ok: true, name, version, status: STATUS_DEPRECATED, actor };
}

/**
 * AE-037c: register a shared install of an org/team/private skill.
 * Subsequent revokeSkill propagates to all installs for that name+version.
 * @param {object} opts
 * @returns {{ ok: true, install: object } | { ok: false, code: string, errors?: string[] }}
 */
function registerSharedInstall(opts) {
  return withRegistryLease(
    opts.registryRoot,
    'register-shared-install',
    () => registerSharedInstallUnlocked(opts),
    opts.lease
  );
}

function registerSharedInstallUnlocked(opts) {
  const registryRoot = path.resolve(opts.registryRoot);
  const name = String(opts.name || '').trim();
  const version = String(opts.version || '').trim();
  const install_id =
    opts.install_id != null && String(opts.install_id).trim()
      ? String(opts.install_id).trim()
      : opts.installId != null && String(opts.installId).trim()
        ? String(opts.installId).trim()
        : '';
  if (!name || !version || !install_id) {
    return { ok: false, code: 'SHARED_INSTALL_INVALID', errors: ['name, version, install_id required'] };
  }

  const indexPath = path.join(registryRoot, INDEX_NAME);
  const revocationPath = path.join(registryRoot, REVOCATION_NAME);
  const sharedPath = path.join(registryRoot, SHARED_INSTALLS_NAME);

  let index;
  let revocation;
  let shared;
  try {
    index = readIndex(indexPath);
    revocation = readRevocation(revocationPath);
    shared = readSharedInstalls(sharedPath);
  } catch (err) {
    return { ok: false, code: err.code || 'REGISTRY_INVALID', errors: [err.message] };
  }

  const entry = findVersionEntry(index, name, version);
  if (!entry) return { ok: false, code: 'NOT_FOUND' };
  if (
    versionStatus(entry) === STATUS_REVOKED ||
    isRevokedInList(revocation, name, version)
  ) {
    return { ok: false, code: 'REVOKED', name, version };
  }

  const visibility = entryVisibility(entry);
  if (
    visibility !== SKILL_VISIBILITY_ORGANIZATION &&
    visibility !== SKILL_VISIBILITY_TEAM &&
    visibility !== SKILL_VISIBILITY_PRIVATE
  ) {
    return {
      ok: false,
      code: 'NOT_SHAREABLE',
      errors: ['only organization/team/private skills may register shared installs'],
    };
  }

  const tenant_id =
    opts.tenant_id != null && String(opts.tenant_id).trim()
      ? String(opts.tenant_id).trim()
      : entry.tenant_id != null && String(entry.tenant_id).trim()
        ? String(entry.tenant_id).trim()
        : '';
  if (!tenant_id) {
    return {
      ok: false,
      code: 'TENANT_REQUIRED',
      errors: ['shared install requires explicit tenant_id'],
    };
  }

  const existing = (shared.installs || []).find(
    (i) =>
      i &&
      String(i.install_id || '').trim() === install_id &&
      String(i.name || '').trim() === name &&
      String(i.version || '').trim() === version
  );
  if (existing) {
    if (String(existing.status || STATUS_ACTIVE) === STATUS_REVOKED) {
      return { ok: false, code: 'REVOKED', name, version, install_id };
    }
    return { ok: true, install: structuredClone(existing), idempotent: true };
  }

  const install = {
    install_id,
    name,
    version,
    visibility,
    tenant_id,
    org_id: entry.org_id,
    team_id: entry.team_id,
    owner_id: entry.owner_id,
    status: STATUS_ACTIVE,
    registered_at: new Date().toISOString(),
  };
  shared.installs.push(install);
  writeSharedInstallsAtomic(sharedPath, shared);
  return { ok: true, install: structuredClone(install) };
}

/**
 * Resolve via a shared install binding. Fail closed if the install or skill is revoked.
 * @param {object} opts
 * @returns {{ ok: true, manifest: object, version: string, install: object, visibility: string }
 *   | { ok: false, code: string }}
 */
function resolveSharedInstall(opts) {
  const registryRoot = path.resolve(opts.registryRoot);
  const install_id =
    opts.install_id != null && String(opts.install_id).trim()
      ? String(opts.install_id).trim()
      : opts.installId != null && String(opts.installId).trim()
        ? String(opts.installId).trim()
        : '';
  if (!install_id) return { ok: false, code: 'SHARED_INSTALL_INVALID' };

  const indexPath = path.join(registryRoot, INDEX_NAME);
  const revocationPath = path.join(registryRoot, REVOCATION_NAME);
  const sharedPath = path.join(registryRoot, SHARED_INSTALLS_NAME);

  let index;
  let revocation;
  let shared;
  try {
    index = readIndex(indexPath);
    revocation = readRevocation(revocationPath);
    shared = readSharedInstalls(sharedPath);
  } catch (err) {
    return { ok: false, code: err.code || 'REGISTRY_INVALID', errors: [err.message] };
  }

  const install = (shared.installs || []).find(
    (i) => i && String(i.install_id || '').trim() === install_id
  );
  if (!install) return { ok: false, code: 'NOT_FOUND' };
  if (String(install.status || STATUS_ACTIVE) === STATUS_REVOKED) {
    return { ok: false, code: 'REVOKED', name: install.name, version: install.version, install_id };
  }
  if (isRevokedInList(revocation, install.name, install.version)) {
    return { ok: false, code: 'REVOKED', name: install.name, version: install.version, install_id };
  }

  const r = resolve(install.name, install.version, index, {
    revocation,
    tenant_id: install.tenant_id,
    org_id: install.org_id,
    team_id: install.team_id,
    owner_id: install.owner_id,
  });
  if (!r.ok) return r;
  return {
    ok: true,
    manifest: r.manifest,
    version: r.version,
    visibility: r.visibility,
    status: r.status,
    install: structuredClone(install),
  };
}

/**
 * Revoke a version: blocks NEW installs; does not delete already-installed files.
 * AE-037c: propagates revocation to all shared installs of the same name+version.
 * Dependency resolve will not newly select a revoked version.
 * Audit-append failure restores prior index + revocation + shared-installs (no partial revoke).
 */
function revokeSkill(opts) {
  return withRegistryLease(opts.registryRoot, 'revoke', () => revokeSkillUnlocked(opts), opts.lease);
}

function revokeSkillUnlocked(opts) {
  const registryRoot = path.resolve(opts.registryRoot);
  const name = String(opts.name || '').trim();
  const version = String(opts.version || '').trim();
  let actor;
  try {
    actor = normalizeActor(opts.actor);
  } catch (err) {
    return { ok: false, code: err.code || 'ACTOR_REQUIRED', errors: [err.message] };
  }
  if (!name || !version) return { ok: false, code: 'NOT_FOUND' };

  const indexPath = path.join(registryRoot, INDEX_NAME);
  const revocationPath = path.join(registryRoot, REVOCATION_NAME);
  const sharedPath = path.join(registryRoot, SHARED_INSTALLS_NAME);

  let index;
  let revocation;
  let shared;
  try {
    index = readIndex(indexPath);
    revocation = readRevocation(revocationPath);
    shared = readSharedInstalls(sharedPath);
  } catch (err) {
    return { ok: false, code: err.code || 'REGISTRY_INVALID', errors: [err.message] };
  }

  const entry = findVersionEntry(index, name, version);
  if (!entry) return { ok: false, code: 'NOT_FOUND' };

  const priorIndex = structuredClone(index);
  const priorRevocation = structuredClone(revocation);
  const priorShared = structuredClone(shared);
  const revocationExisted = fs.existsSync(revocationPath);
  const sharedExisted = fs.existsSync(sharedPath);

  const revokedAt = new Date().toISOString();
  entry.status = STATUS_REVOKED;
  entry.revoked_at = revokedAt;
  entry.revoked_by = actor;
  if (opts.reason != null && String(opts.reason).trim()) {
    entry.revoked_reason = String(opts.reason).trim();
  }
  writeIndexAtomic(indexPath, index);

  if (!isRevokedInList(revocation, name, version)) {
    revocation.entries.push({
      name,
      version,
      digest: entry.manifest && entry.manifest.digest,
      revoked_at: entry.revoked_at,
      revoked_by: actor,
      reason: entry.revoked_reason || undefined,
      tag: entry.tag || gitTagRef(name, version),
    });
    writeRevocationAtomic(revocationPath, revocation);
  }

  // Propagate to shared installs (AE-037c).
  let shared_revoked = 0;
  for (const inst of shared.installs || []) {
    if (
      !inst ||
      String(inst.name || '').trim() !== name ||
      String(inst.version || '').trim() !== version
    ) {
      continue;
    }
    if (String(inst.status || STATUS_ACTIVE) === STATUS_REVOKED) continue;
    inst.status = STATUS_REVOKED;
    inst.revoked_at = revokedAt;
    inst.revoked_by = actor;
    if (entry.revoked_reason) inst.revoked_reason = entry.revoked_reason;
    shared_revoked += 1;
  }
  if (shared_revoked > 0 || (shared.installs || []).some(
    (i) =>
      i &&
      String(i.name || '').trim() === name &&
      String(i.version || '').trim() === version
  )) {
    writeSharedInstallsAtomic(sharedPath, shared);
  }

  try {
    appendRegistryLog(registryRoot, {
      action: 'revoke',
      actor,
      name,
      version,
      digest: entry.manifest && entry.manifest.digest,
      reason: entry.revoked_reason,
      tag: entry.tag || gitTagRef(name, version),
      shared_installs_revoked: shared_revoked,
    });
  } catch (err) {
    return registryLogFailure(err, () => {
      writeIndexAtomic(indexPath, priorIndex);
      if (!revocationExisted) {
        if (fs.existsSync(revocationPath)) fs.rmSync(revocationPath, { force: true });
      } else {
        writeRevocationAtomic(revocationPath, priorRevocation);
      }
      if (!sharedExisted) {
        if (fs.existsSync(sharedPath)) fs.rmSync(sharedPath, { force: true });
      } else {
        writeSharedInstallsAtomic(sharedPath, priorShared);
      }
    });
  }

  const installedPath = path.join(registryRoot, 'skills', name, version);
  return {
    ok: true,
    name,
    version,
    status: STATUS_REVOKED,
    actor,
    shared_installs_revoked: shared_revoked,
    // Document already-installed behavior (ADR / M3.2): files remain; new installs blocked.
    already_installed: fs.existsSync(installedPath)
      ? 'retained; new installs blocked'
      : 'none',
  };
}

/**
 * Resolve from registry and verify lock pin.
 */
function resolveAndVerify(registryRoot, name, range, opts = {}) {
  const root = path.resolve(registryRoot);
  let index;
  let revocation;
  try {
    index = readIndex(path.join(root, INDEX_NAME));
    revocation = readRevocation(path.join(root, REVOCATION_NAME));
  } catch (err) {
    return { ok: false, code: err.code || 'REGISTRY_INVALID', errors: [err.message] };
  }
  const r = resolve(name, range, index, { ...opts, revocation });
  if (!r.ok) return r;
  const lockPath = path.join(root, LOCKFILE_NAME);
  if (!fs.existsSync(lockPath)) return { ok: false, code: 'LOCK_NOT_FOUND' };
  let lock;
  try {
    lock = readLockfile(lockPath);
  } catch (err) {
    return { ok: false, code: 'LOCKFILE_INVALID', errors: [err.message] };
  }
  const skillDir = path.join(root, 'skills', name, r.version);
  const raw = fs.readFileSync(path.join(skillDir, 'SKILL.md'), 'utf8');
  const pin = resolveLockPin(lock, name, raw);
  if (!pin.ok) return pin;
  return {
    ok: true,
    manifest: r.manifest,
    version: r.version,
    digest: pin.digest,
    status: r.status,
    visibility: r.visibility,
    warning: r.warning,
  };
}

module.exports = {
  INDEX_NAME,
  REVOCATION_NAME,
  REGISTRY_LOG_NAME,
  SHARED_INSTALLS_NAME,
  STATUS_ACTIVE,
  STATUS_DEPRECATED,
  STATUS_REVOKED,
  SKILL_VISIBILITY_PUBLIC,
  SKILL_VISIBILITY_ORGANIZATION,
  SKILL_VISIBILITY_TEAM,
  SKILL_VISIBILITY_PRIVATE,
  SKILL_VISIBILITIES,
  emptyIndex,
  emptyRevocation,
  emptySharedInstalls,
  readIndex,
  writeIndexAtomic,
  readRevocation,
  writeRevocationAtomic,
  readSharedInstalls,
  writeSharedInstallsAtomic,
  gitTagRef,
  appendRegistryLog,
  readRegistryLog,
  resolve,
  listRegistrySkills,
  searchRegistrySkills,
  sanitizeRegistryQueryOpts,
  validateDependencies,
  withRegistryLease,
  installSkill,
  publishSkill,
  assertMemorySourcePublishAllowed,
  MEMORY_SOURCE_PUBLIC_SAFE,
  MEMORY_SOURCE_SCOPES,
  MEMORY_SOURCE_VISIBILITIES,
  normalizeSkillVisibility,
  entryVisibility,
  resolvePublishVisibility,
  viewerMayAccessSkill,
  isPubliclyListable,
  registerSharedInstall,
  resolveSharedInstall,
  deprecateSkill,
  revokeSkill,
  resolveAndVerify,
  scanInstallPackage,
};
