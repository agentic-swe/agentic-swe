#!/usr/bin/env node
/**
 * AE-045b: point both installers at a published release in one change.
 *
 * Usage:
 *   node scripts/installer-pin.cjs --tag vX.Y.Z --sha256sums <path> [--repo <dir>] [--json]
 *   npm run installer:pin -- --tag vX.Y.Z --sha256sums <path>
 *
 * Reads the SHA256SUMS attached to the published release (the file
 * `npm run release:prepare` wrote) and sets, together:
 *   install.sh   DEFAULT_REF / DEFAULT_SHA256  <- agentic-swe-<tag>.tar.gz
 *   install.ps1  $DefaultRef / $DefaultSha256  <- agentic-swe-<tag>.zip
 *
 * Final releases from v4.0.0 on only: an rc is not the latest release, and
 * earlier tags have no release-attached archive (they were pinned by hand to
 * GitHub's source archive; see docs/RELEASE-CHECKLIST.md). Edits only the two
 * installer files; no git, no network. Fails closed on any malformed input.
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { ReleaseError, validateTag } = require('./release-prepare.cjs');

const MIN_RELEASE_ASSET_MAJOR = 4;
const SUM_LINE_RE = /^([0-9a-f]{64}) [ *](\S+)$/;
const SH_REF_RE = /^DEFAULT_REF="[^"\n]*"$/gm;
const SH_SHA_RE = /^DEFAULT_SHA256="[^"\n]*"$/gm;
const PS_REF_RE = /^\$DefaultRef = "[^"\n]*"$/gm;
const PS_SHA_RE = /^\$DefaultSha256 = "[^"\n]*"$/gm;

/**
 * `shasum -a 256` / `sha256sum` output -> Map(file -> sha256). Every non-empty
 * line must parse and file names must be unique.
 * @param {string} text
 */
function parseSha256Sums(text) {
  const sums = new Map();
  const lines = String(text || '').split(/\r?\n/);
  for (const [i, line] of lines.entries()) {
    if (!line.trim()) continue;
    const m = SUM_LINE_RE.exec(line);
    if (!m) throw new ReleaseError('SUMS_INVALID', `SHA256SUMS line ${i + 1} is not "<sha256>  <file>"`);
    if (sums.has(m[2])) throw new ReleaseError('SUMS_DUPLICATE', `SHA256SUMS lists ${m[2]} twice`);
    sums.set(m[2], m[1]);
  }
  if (!sums.size) throw new ReleaseError('SUMS_EMPTY', 'SHA256SUMS has no entries');
  return sums;
}

/**
 * @param {string} tag
 */
function validatePinTag(tag) {
  const info = validateTag(tag);
  if (info.prerelease) {
    throw new ReleaseError('TAG_PRERELEASE', `${tag} is a release candidate; installers default to the latest final release`);
  }
  if (Number(info.version.split('.')[0]) < MIN_RELEASE_ASSET_MAJOR) {
    throw new ReleaseError('TAG_NO_RELEASE_ASSET', `${tag} predates release-attached archives (v${MIN_RELEASE_ASSET_MAJOR}.0.0)`);
  }
  return info;
}

/**
 * Replace the single line matching `re`; anything other than exactly one match fails.
 * @param {string} text
 * @param {RegExp} re global, multiline
 * @param {string} line
 * @param {string} file
 */
function replaceOnce(text, re, line, file) {
  const hits = text.match(re) || [];
  if (hits.length !== 1) {
    throw new ReleaseError('INSTALLER_LAYOUT', `${file}: expected one line matching ${re.source}, found ${hits.length}`);
  }
  return { text: text.replace(re, () => line), previous: hits[0] };
}

/**
 * @param {{ tag: string, sums: string, repo?: string|null }} opts
 */
function pinInstallers(opts) {
  const tag = String(opts.tag || '');
  validatePinTag(tag);
  const sums = parseSha256Sums(opts.sums);
  const tarName = `agentic-swe-${tag}.tar.gz`;
  const zipName = `agentic-swe-${tag}.zip`;
  const tarSha = sums.get(tarName);
  const zipSha = sums.get(zipName);
  if (!tarSha) throw new ReleaseError('SUMS_MISSING_ARCHIVE', `SHA256SUMS has no ${tarName}`);
  if (!zipSha) throw new ReleaseError('SUMS_MISSING_ARCHIVE', `SHA256SUMS has no ${zipName}`);

  const repo = path.resolve(opts.repo || path.join(__dirname, '..'));
  const shPath = path.join(repo, 'install.sh');
  const psPath = path.join(repo, 'install.ps1');
  let sh;
  let ps;
  try {
    sh = fs.readFileSync(shPath, 'utf8');
    ps = fs.readFileSync(psPath, 'utf8');
  } catch (err) {
    throw new ReleaseError('INSTALLER_MISSING', err.message);
  }

  const shRef = replaceOnce(sh, SH_REF_RE, `DEFAULT_REF="${tag}"`, 'install.sh');
  const shSha = replaceOnce(shRef.text, SH_SHA_RE, `DEFAULT_SHA256="${tarSha}"`, 'install.sh');
  const psRef = replaceOnce(ps, PS_REF_RE, `$DefaultRef = "${tag}"`, 'install.ps1');
  const psSha = replaceOnce(psRef.text, PS_SHA_RE, `$DefaultSha256 = "${zipSha}"`, 'install.ps1');

  // Both new texts are built before either file is written.
  fs.writeFileSync(shPath, shSha.text);
  fs.writeFileSync(psPath, psSha.text);
  return {
    ok: true,
    tag,
    install_sh: { archive: tarName, sha256: tarSha, previous: [shRef.previous, shSha.previous] },
    install_ps1: { archive: zipName, sha256: zipSha, previous: [psRef.previous, psSha.previous] },
  };
}

/**
 * @param {string[]} argv
 */
function parseArgs(argv) {
  const out = { tag: null, sha256sums: null, repo: null, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--json') out.json = true;
    else if (a === '--tag' || a === '--sha256sums' || a === '--repo') {
      const v = argv[i + 1];
      if (v == null || !String(v).trim() || String(v).startsWith('--')) {
        throw new ReleaseError('ARG_MISSING', `${a} needs a value`);
      }
      out[a.slice(2)] = String(v).trim();
      i += 1;
    } else {
      throw new ReleaseError('ARG_UNKNOWN', `unknown argument ${JSON.stringify(a)}`);
    }
  }
  if (!out.tag) throw new ReleaseError('ARG_MISSING', '--tag is required');
  if (!out.sha256sums) throw new ReleaseError('ARG_MISSING', '--sha256sums is required');
  return out;
}

function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`installer:pin: FAIL code=${err.code || 'ERROR'} ${err.message}`);
    console.error('usage: node scripts/installer-pin.cjs --tag vX.Y.Z --sha256sums <path> [--repo <dir>] [--json]');
    process.exit(2);
  }
  let result;
  try {
    let sums;
    try {
      sums = fs.readFileSync(path.resolve(opts.sha256sums), 'utf8');
    } catch (err) {
      throw new ReleaseError('SUMS_MISSING', err.message);
    }
    result = pinInstallers({ tag: opts.tag, sums, repo: opts.repo });
  } catch (err) {
    const out = { ok: false, code: err.code || 'ERROR', message: err.message };
    if (opts.json) console.log(JSON.stringify(out, null, 2));
    else console.error(`installer:pin: FAIL code=${out.code} ${out.message}`);
    process.exit(1);
  }
  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(`installer:pin: ${result.tag}`);
    console.log(`  install.sh   ${result.install_sh.sha256}  ${result.install_sh.archive}`);
    console.log(`  install.ps1  ${result.install_ps1.sha256}  ${result.install_ps1.archive}`);
  }
}

if (require.main === module) main();

module.exports = {
  MIN_RELEASE_ASSET_MAJOR,
  parseArgs,
  parseSha256Sums,
  pinInstallers,
  validatePinTag,
};
