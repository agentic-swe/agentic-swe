'use strict';

/**
 * AE-044a: inputs and file output for the public skill catalog. Layer: skills (service).
 * Reads the first-party library (AE-029a), the local registry (PD-30), and
 * `refs/tags/skill/*` via git (argv only, minimalChildEnv). Fails closed: a corrupt
 * index/revocation/log or a failing git call throws instead of producing a
 * partial catalog.
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { minimalChildEnv } = require('../shared/child-env.cjs');
const {
  INDEX_NAME,
  REVOCATION_NAME,
  readIndex,
  readRevocation,
  readRegistryLog,
} = require('./skill-registry.cjs');
const {
  LIBRARY_CONFIG,
  SUITE_ID,
  loadFirstPartyLibrary,
  verifyFirstPartyLibrary,
} = require('./first-party-library.cjs');
const { loadManifestFile } = require('./skill-manifest.cjs');
const {
  buildPublicCatalog,
  serializeCatalogJson,
  renderCatalogMarkdown,
} = require('./skill-catalog.cjs');

const DEFAULT_OUT_DIR = path.join('docs', 'catalog');
const CATALOG_JSON = 'skills.json';
const CATALOG_MD = 'skills.md';
const TAG_PREFIX = 'refs/tags/skill/';
const TAG_RE = /^refs\/tags\/skill\/([a-z0-9-]{1,64})\/v(\d+\.\d+\.\d+(?:[.-][0-9A-Za-z.-]+)?)$/;
const SHA_RE = /^[a-f0-9]{40}([a-f0-9]{24})?$/;

/**
 * Parse `git for-each-ref` output: "<refname>\t<objectname>\t<peeled objectname>".
 * Annotated tags resolve to the peeled commit. Non-matching refs are ignored.
 * @param {string} text
 * @returns {Array<{ ref: string, name: string, version: string, commit: string }>}
 */
function parseSkillTagRefs(text) {
  const out = [];
  for (const line of String(text || '').split('\n')) {
    if (!line.trim()) continue;
    const [ref, object, peeled] = line.split('\t').map((s) => String(s || '').trim());
    const m = TAG_RE.exec(ref);
    if (!m) continue;
    const commit = peeled || object;
    if (!SHA_RE.test(commit)) continue;
    out.push({ ref: ref.slice('refs/tags/'.length), name: m[1], version: m[2], commit });
  }
  out.sort((a, b) => (a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0));
  return out;
}

/**
 * List skill version tags in a git repository.
 * @param {string} repoRoot
 * @param {{ git?: string }} [opts]
 */
function listSkillTags(repoRoot, opts = {}) {
  const r = spawnSync(
    opts.git || 'git',
    [
      '-C',
      path.resolve(repoRoot),
      'for-each-ref',
      '--format=%(refname)%09%(objectname)%09%(*objectname)',
      TAG_PREFIX,
    ],
    { encoding: 'utf8', shell: false, env: minimalChildEnv() }
  );
  if (r.error) {
    const err = new Error(`git for-each-ref failed: ${r.error.message}`);
    err.code = 'GIT_SPAWN_FAILED';
    throw err;
  }
  if (r.status !== 0) {
    const err = new Error(`git for-each-ref failed: ${String(r.stderr || r.stdout || '').trim().slice(0, 300)}`);
    err.code = 'GIT_TAGS_FAILED';
    throw err;
  }
  return parseSkillTagRefs(r.stdout);
}

/**
 * Load the AE-029a library with per-skill verification for the catalog.
 * @param {string} pluginRoot
 */
function loadFirstPartyCatalogInputs(pluginRoot) {
  const root = path.resolve(pluginRoot);
  const lib = loadFirstPartyLibrary(root);
  const verified = verifyFirstPartyLibrary(root);
  const byName = new Map((verified.results || []).map((r) => [r.skill, r]));
  const allErrors = verified.errors || [];
  // Per-skill errors (including gate-time attestation staleness) are prefixed "<name>: ".
  // Library-level suite-attestation errors invalidate every skill; domain coverage is a
  // library property and follows from a per-skill failure already reported above.
  const libraryErrors = allErrors.filter(
    (e) => !/^[a-z0-9-]+: /.test(e) && !/^missing domain coverage:/.test(e)
  );
  const skills = [];
  for (const row of lib.skills) {
    const name = String(row.name).trim();
    const skillDir = path.join(root, 'skills', name);
    const loaded = loadManifestFile(skillDir);
    const skillMdPath = path.join(skillDir, 'SKILL.md');
    const result = byName.get(name) || { ok: false };
    const own = allErrors.filter((e) => e.startsWith(`${name}: `)).map((e) => e.slice(name.length + 2));
    const errors = [...own, ...libraryErrors];
    if (result.ok !== true && errors.length === 0) errors.push('not verified');
    skills.push({
      name,
      manifest: loaded && loaded.ok ? loaded.manifest : null,
      skillMd: fs.existsSync(skillMdPath) ? fs.readFileSync(skillMdPath, 'utf8') : '',
      verification: { ok: result.ok === true && errors.length === 0, errors },
    });
  }
  return {
    library_path: LIBRARY_CONFIG,
    attestation_digest: verified.attestation_digest || null,
    suite_id: SUITE_ID,
    skills,
  };
}

/**
 * Read registry index, revocation list, and audit log (throws on corruption).
 * @param {string} registryRoot
 */
function loadRegistryCatalogInputs(registryRoot) {
  const root = path.resolve(registryRoot);
  if (!fs.existsSync(path.join(root, INDEX_NAME))) {
    const err = new Error(`registry index missing: ${path.join(root, INDEX_NAME)}`);
    err.code = 'INDEX_MISSING';
    throw err;
  }
  return {
    index: readIndex(path.join(root, INDEX_NAME)),
    revocation: readRevocation(path.join(root, REVOCATION_NAME)),
    log: readRegistryLog(root),
  };
}

/**
 * Build the catalog and render both outputs (no writes).
 * @param {{ repoRoot: string, registryRoot?: string|null, firstParty?: boolean, tags?: Array|null }} opts
 * @returns {{ catalog: object, json: string, markdown: string }}
 */
function renderCatalogOutputs(opts) {
  const repoRoot = path.resolve(opts.repoRoot);
  const firstParty = opts.firstParty === false ? null : loadFirstPartyCatalogInputs(repoRoot);
  const registry = opts.registryRoot ? loadRegistryCatalogInputs(opts.registryRoot) : null;
  const tags = opts.tags !== undefined ? opts.tags : listSkillTags(repoRoot);
  const catalog = buildPublicCatalog({ firstParty, registry, tags });
  return { catalog, json: serializeCatalogJson(catalog), markdown: renderCatalogMarkdown(catalog) };
}

function outputPaths(repoRoot, outDir) {
  const dir = path.resolve(repoRoot, outDir || DEFAULT_OUT_DIR);
  return { dir, json: path.join(dir, CATALOG_JSON), md: path.join(dir, CATALOG_MD) };
}

/**
 * Write docs/catalog/skills.{json,md}.
 * @param {{ repoRoot: string, outDir?: string, registryRoot?: string|null, firstParty?: boolean, tags?: Array|null }} opts
 */
function writeCatalogFiles(opts) {
  const out = renderCatalogOutputs(opts);
  const p = outputPaths(opts.repoRoot, opts.outDir);
  fs.mkdirSync(p.dir, { recursive: true });
  const changed = [];
  for (const [file, body] of [[p.json, out.json], [p.md, out.markdown]]) {
    const before = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    if (before === body) continue;
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, body, 'utf8');
    fs.renameSync(tmp, file);
    changed.push(file);
  }
  return { ok: true, changed, catalog: out.catalog };
}

/**
 * Compare committed outputs to a fresh render. Missing files count as drift.
 * @param {{ repoRoot: string, outDir?: string, registryRoot?: string|null, firstParty?: boolean, tags?: Array|null }} opts
 * @returns {{ ok: boolean, drift: string[] }}
 */
function checkCatalogFiles(opts) {
  const out = renderCatalogOutputs(opts);
  const p = outputPaths(opts.repoRoot, opts.outDir);
  const drift = [];
  for (const [file, body] of [[p.json, out.json], [p.md, out.markdown]]) {
    const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    if (current !== body) drift.push(file);
  }
  return { ok: drift.length === 0, drift };
}

module.exports = {
  DEFAULT_OUT_DIR,
  CATALOG_JSON,
  CATALOG_MD,
  parseSkillTagRefs,
  listSkillTags,
  loadFirstPartyCatalogInputs,
  loadRegistryCatalogInputs,
  renderCatalogOutputs,
  writeCatalogFiles,
  checkCatalogFiles,
};
