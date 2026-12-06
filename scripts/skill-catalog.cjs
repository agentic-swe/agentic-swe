#!/usr/bin/env node
/**
 * AE-044a: generate the public skill catalog (JSON + markdown) from the first-party
 * skill library, an optional local skill registry, and `refs/tags/skill/*`.
 * Public visibility only (AE-037b filter); see scripts/lib/skills/skill-catalog.cjs.
 *
 * Usage:
 *   node scripts/skill-catalog.cjs                      # write docs/catalog/skills.{json,md}
 *   node scripts/skill-catalog.cjs --check              # exit 1 if committed output is stale
 *   node scripts/skill-catalog.cjs --registry <dir>     # also read a local registry root
 *   node scripts/skill-catalog.cjs --out-dir <dir>      # write/check elsewhere
 *
 * --check must use the same flags as the run that produced the committed files.
 */
'use strict';

const path = require('node:path');
const { DEFAULT_OUT_DIR, writeCatalogFiles, checkCatalogFiles } = require('./lib/skills/skill-catalog-sources.cjs');

const REPO_ROOT = path.resolve(__dirname, '..');
const USAGE = 'usage: node scripts/skill-catalog.cjs [--check] [--registry <dir>] [--out-dir <dir>]';

function parseArgs(argv) {
  const args = { check: false, registryRoot: null, outDir: DEFAULT_OUT_DIR, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--check') args.check = true;
    else if (a === '--help' || a === '-h') args.help = true;
    else if (a === '--registry' || a === '--out-dir') {
      const value = argv[i + 1];
      if (value == null || !String(value).trim() || String(value).startsWith('--')) {
        return { error: `${a} requires a value` };
      }
      if (a === '--registry') args.registryRoot = path.resolve(value);
      else args.outDir = value;
      i += 1;
    } else {
      return { error: `unknown argument: ${a}` };
    }
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.error) {
    process.stderr.write(`skill-catalog: ${args.error}\n${USAGE}\n`);
    return 2;
  }
  if (args.help) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  const opts = { repoRoot: REPO_ROOT, registryRoot: args.registryRoot, outDir: args.outDir };
  if (args.check) {
    const r = await checkCatalogFiles(opts);
    if (!r.ok) {
      for (const f of r.drift) process.stderr.write(`DRIFT: ${path.relative(REPO_ROOT, f)}\n`);
      process.stderr.write('\nFix with: node scripts/skill-catalog.cjs\n');
      return 1;
    }
    process.stdout.write('skill-catalog: OK (catalog up to date)\n');
    return 0;
  }
  const r = await writeCatalogFiles(opts);
  for (const f of r.changed) process.stdout.write(`UPDATED: ${path.relative(REPO_ROOT, f)}\n`);
  process.stdout.write(`skill-catalog: ${r.catalog.counts.skills} public skill(s); ${r.changed.length} file(s) changed\n`);
  return 0;
}

if (require.main === module) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (err) => {
      process.stderr.write(`skill-catalog: ${err.code ? `${err.code}: ` : ''}${err.message}\n`);
      process.exitCode = 1;
    }
  );
}

module.exports = { parseArgs };
