'use strict';

/**
 * AE-044a: public skill catalog builder (PD-30 / PD-71). Layer: skills (service).
 * Pure: callers supply the first-party library, registry index/revocation/log, and
 * git tag list (see skill-catalog-sources.cjs). No tools/ require, no I/O here
 * except reading the catalog schema.
 *
 * Visibility reuses the AE-037b predicates (isPubliclyListable + viewerMayAccessSkill
 * with the public viewer) per version, then cross-checks the registry-derived name
 * set against listRegistrySkills. Any divergence fails closed.
 * Tags only annotate versions already known to be public; a tag never adds a
 * version or a skill, so a private skill's tag cannot leak into the catalog.
 */

const fs = require('node:fs');
const path = require('node:path');
const Ajv = require('ajv').default;
const {
  STATUS_ACTIVE,
  STATUS_DEPRECATED,
  STATUS_REVOKED,
  gitTagRef,
  listRegistrySkills,
} = require('./skill-registry.cjs');
const {
  SKILL_VISIBILITY_PUBLIC,
  isPubliclyListable,
  viewerMayAccessSkill,
} = require('./skill-visibility.cjs');
const { validateSkillManifest } = require('./skill-manifest.cjs');

const SCHEMA_PATH = path.join(__dirname, '..', '..', '..', 'schemas', 'skill-catalog.schema.json');
const CATALOG_VERSION = 1;
const GENERATOR = 'scripts/skill-catalog.cjs';
const PUBLIC_VIEWER = Object.freeze({ catalog: 'public' });
const SOURCE_FIRST_PARTY = 'first-party-library';
const SOURCE_REGISTRY = 'registry';
const DIGEST_RE = /^[a-f0-9]{64}$/;

/** NOTICE (PD-4c): agents/subagents/ content and derived skill bodies are VoltAgent MIT. */
const VOLTAGENT_SOURCE_PREFIX = 'agents/subagents/';
const VOLTAGENT_DERIVED = Object.freeze({
  upstream: 'VoltAgent/awesome-claude-code-subagents',
  license: 'MIT',
  notice: 'NOTICE',
});

const VALIDATION_VERIFIED = 'verified';
const VALIDATION_REVIEWED = 'reviewed';
const VALIDATION_UNREVIEWED = 'unreviewed';
const VALIDATION_FAILED = 'failed';

const STATE_SEVERITY = Object.freeze({ [STATUS_ACTIVE]: 0, [STATUS_DEPRECATED]: 1, [STATUS_REVOKED]: 2 });

let cachedValidator = null;

function catalogError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function getValidator() {
  if (!cachedValidator) {
    const ajv = new Ajv({ allErrors: true, strict: false });
    cachedValidator = ajv.compile(JSON.parse(fs.readFileSync(SCHEMA_PATH, 'utf8')));
  }
  return cachedValidator;
}

/**
 * Validate a catalog object against schemas/skill-catalog.schema.json.
 * @param {object} catalog
 * @returns {{ ok: true } | { ok: false, code: string, errors: string[] }}
 */
function validateCatalog(catalog) {
  const validate = getValidator();
  if (!validate(catalog)) {
    return {
      ok: false,
      code: 'CATALOG_SCHEMA_INVALID',
      errors: (validate.errors || []).map((e) => `${e.instancePath || '/'} ${e.message}`),
    };
  }
  return { ok: true };
}

/**
 * AE-037b public filter applied to one index version entry.
 * @param {object} versionEntry
 * @returns {boolean}
 */
function isPublicCatalogVersion(versionEntry) {
  if (!versionEntry || !versionEntry.manifest) return false;
  return isPubliclyListable(versionEntry) && viewerMayAccessSkill(versionEntry, PUBLIC_VIEWER).ok === true;
}

/**
 * Locale-independent semver order (descending). Release > prerelease of the same triple.
 */
function compareVersionsDesc(a, b) {
  const pa = /^(\d+)\.(\d+)\.(\d+)(.*)$/.exec(String(a));
  const pb = /^(\d+)\.(\d+)\.(\d+)(.*)$/.exec(String(b));
  if (pa && pb) {
    for (let i = 1; i <= 3; i += 1) {
      const d = Number(pb[i]) - Number(pa[i]);
      if (d !== 0) return d;
    }
    if (pa[4] !== pb[4]) {
      if (!pa[4]) return -1;
      if (!pb[4]) return 1;
      return pa[4] < pb[4] ? 1 : -1;
    }
    return 0;
  }
  if (a === b) return 0;
  return String(a) < String(b) ? 1 : -1;
}

function indexStatus(versionEntry) {
  const s = String((versionEntry && versionEntry.status) || STATUS_ACTIVE).trim().toLowerCase();
  if (s === STATUS_DEPRECATED || s === STATUS_REVOKED) return s;
  return STATUS_ACTIVE;
}

function revokedKeySet(revocation) {
  const out = new Set();
  for (const e of (revocation && revocation.entries) || []) {
    const n = String((e && e.name) || '').trim();
    const v = String((e && e.version) || '').trim();
    if (n && v) out.add(`${n}@${v}`);
  }
  return out;
}

function tagMap(tags) {
  const out = new Map();
  for (const t of tags || []) {
    if (!t || !t.name || !t.version) continue;
    out.set(`${t.name}@${t.version}`, { ref: t.ref, commit: t.commit || null });
  }
  return out;
}

function nonBlank(value) {
  const s = value == null ? '' : String(value).trim();
  return s || null;
}

/**
 * Approved AE-032c publish review recorded in the registry log for this exact digest.
 */
function hasApprovedReview(log, name, version, digest) {
  return (log || []).some(
    (ev) =>
      ev &&
      ev.action === 'publish' &&
      String(ev.name || '') === name &&
      String(ev.version || '') === version &&
      String(ev.digest || '').trim().toLowerCase() === digest &&
      String(ev.review_verdict || '').trim().toLowerCase() === 'approved'
  );
}

function sourceFromSkillMd(skillMd) {
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(String(skillMd || ''));
  if (!fm) return null;
  const m = /^\s*source:\s*"?([^"\r\n]+?)"?\s*$/m.exec(fm[1]);
  return m ? m[1].trim() : null;
}

function assertPublicManifest(name, manifest, where) {
  const v = validateSkillManifest(manifest);
  if (!v.ok) {
    throw catalogError(
      'CATALOG_ENTRY_INVALID',
      `${where} ${name}@${manifest && manifest.version}: manifest invalid (${v.code}: ${(v.errors || []).join('; ')})`
    );
  }
  if (String(manifest.name) !== name) {
    throw catalogError('CATALOG_ENTRY_INVALID', `${where} ${name}: manifest.name ${JSON.stringify(manifest.name)} mismatch`);
  }
  const digest = String(manifest.digest || '').trim().toLowerCase();
  if (!DIGEST_RE.test(digest)) {
    throw catalogError('CATALOG_ENTRY_INVALID', `${where} ${name}@${manifest.version}: content digest missing or malformed`);
  }
  if (!nonBlank(manifest.maintainer)) {
    throw catalogError('CATALOG_ENTRY_INVALID', `${where} ${name}@${manifest.version}: maintainer blank`);
  }
  return digest;
}

/**
 * Collect candidate public versions keyed by name. Each candidate keeps its manifest
 * and the facts needed for validation status.
 */
function collectCandidates(inputs) {
  /** @type {Map<string, Map<string, object>>} */
  const byName = new Map();
  const put = (name, version, record) => {
    if (!byName.has(name)) byName.set(name, new Map());
    const versions = byName.get(name);
    const prior = versions.get(version);
    if (!prior) {
      versions.set(version, record);
      return;
    }
    if (prior.digest !== record.digest) {
      throw catalogError(
        'CATALOG_DIGEST_CONFLICT',
        `${name}@${version}: first-party library digest and registry digest differ`
      );
    }
    prior.sources = [...new Set([...prior.sources, ...record.sources])].sort();
    // Most severe state wins (revoked > deprecated > active); never downgrade.
    if (STATE_SEVERITY[record.indexStatus] > STATE_SEVERITY[prior.indexStatus]) {
      prior.indexStatus = record.indexStatus;
    }
    if (!prior.derivedFrom && record.derivedFrom) prior.derivedFrom = record.derivedFrom;
    // A registry review never masks a first-party verified/failed result.
    if (prior.validation.status === VALIDATION_UNREVIEWED && record.validation.status === VALIDATION_REVIEWED) {
      prior.validation = record.validation;
    }
  };

  const fp = inputs.firstParty;
  if (fp) {
    for (const row of fp.skills || []) {
      const name = String((row && row.name) || '').trim();
      const manifest = row && row.manifest;
      if (!name || !manifest) {
        throw catalogError('CATALOG_ENTRY_INVALID', `first-party ${name || '(blank)'}: manifest missing`);
      }
      // First-party skills ship in the MIT pack; they still pass the same public predicate.
      if (!isPublicCatalogVersion({ manifest, visibility: row.visibility })) continue;
      const digest = assertPublicManifest(name, manifest, 'first-party');
      const verification = row.verification || { ok: false, errors: ['verification missing'] };
      const source = sourceFromSkillMd(row.skillMd);
      put(name, String(manifest.version), {
        manifest,
        digest,
        sources: [SOURCE_FIRST_PARTY],
        indexStatus: STATUS_ACTIVE,
        derivedFrom: source && source.startsWith(VOLTAGENT_SOURCE_PREFIX) ? { ...VOLTAGENT_DERIVED } : null,
        validation: {
          status: verification.ok ? VALIDATION_VERIFIED : VALIDATION_FAILED,
          method: fp.suite_id || 'first-party-library',
          rules: [...((manifest.validation && manifest.validation.rules) || [])],
          errors: verification.ok
            ? []
            : (verification.errors && verification.errors.length ? verification.errors : ['verification failed'])
                .map((e) => String(e).trim())
                .filter(Boolean),
        },
      });
    }
  }

  const reg = inputs.registry;
  const registryNonRevoked = new Set();
  if (reg) {
    const index = reg.index;
    if (!index || typeof index !== 'object' || !index.skills || typeof index.skills !== 'object' || Array.isArray(index.skills)) {
      throw catalogError('INDEX_INVALID', 'skills index schema invalid');
    }
    for (const name of Object.keys(index.skills).sort()) {
      const entry = index.skills[name];
      if (!entry || !Array.isArray(entry.versions)) continue;
      for (const v of entry.versions) {
        if (!isPublicCatalogVersion(v)) continue;
        const manifest = v.manifest;
        const version = String(manifest.version);
        const digest = assertPublicManifest(name, manifest, 'registry');
        const status = indexStatus(v);
        if (status !== STATUS_REVOKED) registryNonRevoked.add(name);
        const upstream = nonBlank(manifest.provenance && manifest.provenance.upstream_repo);
        const reviewed = hasApprovedReview(reg.log, name, version, digest);
        put(name, version, {
          manifest,
          digest,
          sources: [SOURCE_REGISTRY],
          indexStatus: status,
          derivedFrom: upstream
            ? { upstream, license: nonBlank(manifest.provenance.license), notice: null }
            : null,
          validation: {
            status: reviewed ? VALIDATION_REVIEWED : VALIDATION_UNREVIEWED,
            method: reviewed ? 'ae-032c-publish-review' : 'none',
            rules: [...((manifest.validation && manifest.validation.rules) || [])],
            errors: [],
          },
        });
      }
    }

    // Defense in depth: the AE-037b server-side list must agree on which registry
    // skills are publicly listable.
    const listed = listRegistrySkills(index, {});
    if (!listed.ok) throw catalogError(listed.code || 'INDEX_INVALID', (listed.errors || []).join('; '));
    const listedNames = new Set(listed.skills.map((s) => s.name));
    const a = [...listedNames].sort().join(',');
    const b = [...registryNonRevoked].sort().join(',');
    if (a !== b) {
      throw catalogError('CATALOG_FILTER_MISMATCH', 'catalog public filter disagrees with listRegistrySkills');
    }
  }
  return byName;
}

/**
 * Build the public catalog object (deterministic for the same inputs).
 * @param {{
 *   firstParty?: null | { library_path: string, attestation_digest: string|null, suite_id?: string,
 *     skills: Array<{ name: string, manifest: object, skillMd?: string, verification: { ok: boolean, errors?: string[] } }> },
 *   registry?: null | { index: object, revocation?: object, log?: object[] },
 *   tags?: null | Array<{ ref: string, name: string, version: string, commit: string|null }>,
 * }} inputs
 * @returns {object}
 */
function buildPublicCatalog(inputs = {}) {
  const byName = collectCandidates(inputs);
  const revoked = revokedKeySet(inputs.registry && inputs.registry.revocation);
  const tags = tagMap(inputs.tags);

  const skills = [];
  for (const name of [...byName.keys()].sort()) {
    const versionsMap = byName.get(name);
    const versions = [];
    for (const version of [...versionsMap.keys()].sort(compareVersionsDesc)) {
      const rec = versionsMap.get(version);
      const state = revoked.has(`${name}@${version}`) ? STATUS_REVOKED : rec.indexStatus;
      const ref = gitTagRef(name, version);
      const tag = tags.get(`${name}@${version}`);
      versions.push({
        rec,
        out: {
          version,
          state,
          visibility: SKILL_VISIBILITY_PUBLIC,
          digest: rec.digest,
          tag: ref,
          tag_present: Boolean(tag),
          commit: tag && tag.commit ? tag.commit : null,
          validation_status: rec.validation.status,
          sources: [...rec.sources],
        },
      });
    }
    const current = versions.find((v) => v.out.state !== STATUS_REVOKED) || null;
    const head = current || versions[0];
    const manifest = head.rec.manifest;
    const provenance = manifest.provenance || {};
    skills.push({
      name,
      description: String(manifest.description || ''),
      kind: String(manifest.kind || 'unknown'),
      visibility: SKILL_VISIBILITY_PUBLIC,
      state: current ? current.out.state : STATUS_REVOKED,
      current_version: current ? current.out.version : null,
      maintainer: String(manifest.maintainer).trim(),
      digest: head.rec.digest,
      origin: String(provenance.origin || 'unknown'),
      license: nonBlank(provenance.license),
      derived_from: head.rec.derivedFrom,
      validation: {
        status: head.rec.validation.status,
        method: head.rec.validation.method,
        rules: head.rec.validation.rules,
        errors: head.rec.validation.errors,
      },
      versions: versions.map((v) => v.out),
    });
  }

  const fp = inputs.firstParty || null;
  const catalog = {
    catalog_version: CATALOG_VERSION,
    generator: GENERATOR,
    visibility: SKILL_VISIBILITY_PUBLIC,
    sources: {
      first_party_library: fp ? fp.library_path : null,
      first_party_attestation_digest: fp && fp.attestation_digest ? fp.attestation_digest : null,
      registry: Boolean(inputs.registry),
      git_tags: Array.isArray(inputs.tags) ? 'refs/tags/skill/*' : 'none',
    },
    counts: {
      skills: skills.length,
      active: skills.filter((s) => s.state === STATUS_ACTIVE).length,
      deprecated: skills.filter((s) => s.state === STATUS_DEPRECATED).length,
      revoked: skills.filter((s) => s.state === STATUS_REVOKED).length,
    },
    skills,
  };

  const valid = validateCatalog(catalog);
  if (!valid.ok) {
    throw catalogError(valid.code, `generated catalog failed schema: ${valid.errors.join('; ')}`);
  }
  return catalog;
}

function serializeCatalogJson(catalog) {
  return `${JSON.stringify(catalog, null, 2)}\n`;
}

function mdCell(value) {
  return String(value == null ? '' : value).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

function originLabel(entry) {
  if (entry.derived_from) return `${entry.origin} (derived from ${entry.derived_from.upstream})`;
  return entry.origin;
}

/**
 * Render the catalog as markdown. Same input → same bytes.
 * @param {object} catalog
 * @returns {string}
 */
function renderCatalogMarkdown(catalog) {
  const lines = [];
  lines.push('# Public skill catalog');
  lines.push('');
  lines.push('<!-- Generated by `node scripts/skill-catalog.cjs`. Do not edit by hand. -->');
  lines.push('');
  const src = catalog.sources;
  const from = [
    src.first_party_library ? `the first-party skill library (\`${src.first_party_library}\`)` : null,
    src.registry ? 'the local skill registry' : null,
  ].filter(Boolean);
  lines.push(
    `Public skills from ${from.length ? from.join(' and ') : 'no source'}. ` +
      'Organization, team, and private skills are never listed. ' +
      `Schema: \`schemas/skill-catalog.schema.json\`. Machine-readable copy: [\`skills.json\`](skills.json).`
  );
  lines.push('');
  const c = catalog.counts;
  lines.push(`Skills: ${c.skills} (active ${c.active}, deprecated ${c.deprecated}, revoked ${c.revoked}).`);
  lines.push('');
  lines.push('| Skill | Current version | State | Validation | Maintainer | Origin | Digest |');
  lines.push('|---|---|---|---|---|---|---|');
  for (const s of catalog.skills) {
    lines.push(
      `| [${mdCell(s.name)}](#${s.name}) | ${mdCell(s.current_version || '—')} | ${s.state} | ${s.validation.status} | ` +
        `${mdCell(s.maintainer)} | ${mdCell(originLabel(s))} | \`${s.digest.slice(0, 12)}\` |`
    );
  }
  lines.push('');
  lines.push('## Validation status');
  lines.push('');
  lines.push('- `verified`: first-party contract check passed (manifest schema, content digest re-computed from `SKILL.md`, eval attestation).');
  lines.push('- `reviewed`: an approved independent publish review for this exact digest is recorded in the registry log.');
  lines.push('- `unreviewed`: schema-valid and digest-pinned, with no publish review recorded.');
  lines.push('- `failed`: the first-party contract check failed; see the errors listed for the skill.');
  lines.push('');
  lines.push(
    'Version history lists the canonical git tag `skill/<name>/v<version>` for each version. ' +
      '"Tag present" is read from the repository at generation time; "no" means the tag has not been created yet.'
  );
  for (const s of catalog.skills) {
    lines.push('');
    lines.push(`## ${s.name}`);
    lines.push('');
    if (s.description) {
      lines.push(mdCell(s.description));
      lines.push('');
    }
    lines.push(`- Current version: ${s.current_version || 'none (all versions revoked)'}`);
    lines.push(`- State: ${s.state}`);
    lines.push(`- Kind: ${s.kind}`);
    lines.push(`- Maintainer: ${mdCell(s.maintainer)}`);
    lines.push(`- Origin: ${mdCell(s.origin)}${s.license ? ` (license ${mdCell(s.license)})` : ''}`);
    if (s.derived_from) {
      const d = s.derived_from;
      const extra = [d.license ? `license ${d.license}` : null, d.notice ? `see \`${d.notice}\`` : null]
        .filter(Boolean)
        .join(', ');
      lines.push(`- Derived from: ${mdCell(d.upstream)}${extra ? ` (${extra})` : ''}`);
    }
    lines.push(`- Validation: ${s.validation.status} (${mdCell(s.validation.method)})`);
    if (s.validation.rules.length) lines.push(`- Validation rules: ${s.validation.rules.map((r) => `\`${r}\``).join(', ')}`);
    for (const e of s.validation.errors) lines.push(`- Validation error: ${mdCell(e)}`);
    lines.push(`- Content digest (SHA-256): \`${s.digest}\``);
    lines.push('');
    lines.push('| Version | State | Validation | Tag | Tag present | Commit | Digest |');
    lines.push('|---|---|---|---|---|---|---|');
    for (const v of s.versions) {
      lines.push(
        `| ${mdCell(v.version)} | ${v.state} | ${v.validation_status} | \`${mdCell(v.tag)}\` | ${v.tag_present ? 'yes' : 'no'} | ` +
          `${v.commit ? `\`${v.commit.slice(0, 12)}\`` : '—'} | \`${v.digest.slice(0, 12)}\` |`
      );
    }
  }
  lines.push('');
  return lines.join('\n');
}

module.exports = {
  CATALOG_VERSION,
  GENERATOR,
  PUBLIC_VIEWER,
  SOURCE_FIRST_PARTY,
  SOURCE_REGISTRY,
  VOLTAGENT_DERIVED,
  VALIDATION_VERIFIED,
  VALIDATION_REVIEWED,
  VALIDATION_UNREVIEWED,
  VALIDATION_FAILED,
  validateCatalog,
  isPublicCatalogVersion,
  compareVersionsDesc,
  sourceFromSkillMd,
  buildPublicCatalog,
  serializeCatalogJson,
  renderCatalogMarkdown,
};
