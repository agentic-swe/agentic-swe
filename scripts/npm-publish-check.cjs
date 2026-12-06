#!/usr/bin/env node
/**
 * Gate for .github/workflows/npm-publish.yml: decide whether a published
 * GitHub release may go to npm, and under which dist-tag.
 *
 * Usage:
 *   node scripts/npm-publish-check.cjs --tag vX.Y.Z[-rc.N] --release-json <file> [--repo <dir>]
 *
 * <file> is `gh release view <tag> --json tagName,isDraft,isPrerelease`.
 * Passes only when the tag is vX.Y.Z or vX.Y.Z-rc.N, equals `v` + package.json
 * version, names a published (non-draft) release, and the release's
 * pre-release flag matches the tag. Prints `dist_tag=next` for an rc and
 * `dist_tag=latest` otherwise, and appends it to $GITHUB_OUTPUT when set.
 * Reads files only; publishes nothing.
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { ReleaseError, validateTag } = require('./release-prepare.cjs');

/**
 * @param {{ tag: string, release: unknown, packageVersion: unknown }} input
 * @returns {{ tag: string, version: string, prerelease: boolean, dist_tag: 'next'|'latest' }}
 */
function checkPublish(input) {
  const tag = String(input.tag || '');
  const info = validateTag(tag);
  const pkgVersion = typeof input.packageVersion === 'string' ? input.packageVersion.trim() : '';
  if (!pkgVersion) throw new ReleaseError('PACKAGE_VERSION_MISSING', 'package.json has no version');
  if (info.version !== pkgVersion) {
    throw new ReleaseError('TAG_VERSION_MISMATCH', `tag ${tag} != package.json version ${pkgVersion}`);
  }
  const rel = input.release;
  if (!rel || typeof rel !== 'object') throw new ReleaseError('RELEASE_MISSING', 'no GitHub release data');
  if (rel.tagName !== tag) {
    throw new ReleaseError('RELEASE_TAG_MISMATCH', `release tag ${JSON.stringify(rel.tagName)} != ${tag}`);
  }
  if (rel.isDraft !== false) throw new ReleaseError('RELEASE_NOT_PUBLISHED', `release ${tag} is a draft or its state is unknown`);
  if (typeof rel.isPrerelease !== 'boolean') {
    throw new ReleaseError('RELEASE_PRERELEASE_UNKNOWN', `release ${tag} has no pre-release flag`);
  }
  if (rel.isPrerelease !== info.prerelease) {
    throw new ReleaseError(
      'RELEASE_PRERELEASE_MISMATCH',
      `release ${tag} pre-release=${rel.isPrerelease} but the tag says ${info.prerelease ? 'release candidate' : 'final'}`,
    );
  }
  return { tag, version: info.version, prerelease: info.prerelease, dist_tag: info.npm_dist_tag };
}

function parseArgs(argv) {
  const out = { tag: null, releaseJson: null, repo: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const key = { '--tag': 'tag', '--release-json': 'releaseJson', '--repo': 'repo' }[a];
    if (!key) throw new ReleaseError('ARG_UNKNOWN', `unknown argument ${JSON.stringify(a)}`);
    const v = argv[i + 1];
    if (v == null || !String(v).trim() || String(v).startsWith('--')) throw new ReleaseError('ARG_MISSING', `${a} needs a value`);
    out[key] = String(v).trim();
    i += 1;
  }
  if (!out.tag) throw new ReleaseError('ARG_MISSING', '--tag is required');
  if (!out.releaseJson) throw new ReleaseError('ARG_MISSING', '--release-json is required');
  return out;
}

function readJson(file, code) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    throw new ReleaseError(code, `${file}: ${err.message}`);
  }
}

function main() {
  try {
    const opts = parseArgs(process.argv.slice(2));
    const repo = path.resolve(opts.repo || path.join(__dirname, '..'));
    const pkg = readJson(path.join(repo, 'package.json'), 'PACKAGE_JSON_INVALID');
    const release = readJson(path.resolve(opts.releaseJson), 'RELEASE_JSON_INVALID');
    const r = checkPublish({ tag: opts.tag, release, packageVersion: pkg.version });
    console.log(`npm-publish-check: OK ${r.tag} -> ${pkg.name}@${r.version}`);
    console.log(`dist_tag=${r.dist_tag}`);
    if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `dist_tag=${r.dist_tag}\n`);
  } catch (err) {
    console.error(`npm-publish-check: FAIL code=${err.code || 'ERROR'} ${err.message}`);
    process.exit(1);
  }
}

if (require.main === module) main();

module.exports = { checkPublish, parseArgs };
