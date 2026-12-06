'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');

// SemVer 2.0.0 core + optional pre-release (no build metadata in a badge).
const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?$/;

/**
 * Version from a shields.io static badge `badge/version-<message>-<color>`.
 * shields.io writes a literal `-` as `--` and `_` as `__` in the message.
 * Returns null when there is no badge or the message is not a semver version.
 * @param {string} readme
 */
function versionFromBadge(readme) {
  const m = /img\.shields\.io\/badge\/version-((?:[^-/?"\s]|--)+)-[0-9A-Za-z]+(?:\.svg)?\b/.exec(String(readme || ''));
  if (!m) return null;
  const version = m[1].replace(/--/g, '-').replace(/__/g, '_');
  return SEMVER_RE.test(version) ? version : null;
}

function badge(message) {
  return `<img src="https://img.shields.io/badge/version-${message}-orange.svg" alt="Version" />`;
}

test('README version badge matches package.json version', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  const readme = fs.readFileSync(path.join(REPO_ROOT, 'README.md'), 'utf8');
  const version = versionFromBadge(readme);
  assert.ok(version, 'README must have a shields.io version badge with a semver version');
  assert.equal(version, pkg.version, `version badge says ${version} but package.json is ${pkg.version} — bump README badge`);
});

test('version badge parser accepts semver pre-releases and rejects garbage', () => {
  assert.equal(versionFromBadge(badge('3.4.0')), '3.4.0');
  assert.equal(versionFromBadge(badge('4.0.0--rc.1')), '4.0.0-rc.1');
  assert.equal(versionFromBadge(badge('10.20.30--rc.12')), '10.20.30-rc.12');
  assert.equal(versionFromBadge('https://img.shields.io/badge/version-4.0.0--rc.1-blue'), '4.0.0-rc.1');

  for (const bad of ['4.0', '4.0.0.1', '04.0.0', '4.0.0--', '4.0.0--rc..1', '4.0.0--rc.01', 'v4.0.0', 'latest', '...', '4.0.0+build.1']) {
    assert.equal(versionFromBadge(badge(bad)), null, bad);
  }
  assert.equal(versionFromBadge('no badge here'), null);
  assert.equal(versionFromBadge(''), null);
});
