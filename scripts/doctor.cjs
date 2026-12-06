#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const { detectHosts, PORTABLE_ENTRIES } = require('./lib/install-state/hosts.cjs');
const { reportHostParity } = require('./lib/host-parity/report.cjs');
const { readManifest, classifyDestination } = require('./lib/install-state/manifest.cjs');
const { sha256File } = require('./lib/install-state/hash.cjs');
const { checkMuscleMemoryReadiness } = require('./lib/doctor/muscle-memory-doctor.cjs');
const { verifyCriticalPackFiles } = require('./lib/doctor/verify-pack.cjs');
const { summarizeRedactionHits } = require('./lib/hooks/redaction-summary.cjs');
const { meetsNodeFloor, NODE_FLOOR_LABEL } = require('./lib/shared/node-version.cjs');
const { troubleshootingRef } = require('./lib/install-state/setup-errors.cjs');

function jevReadiness(env) {
  if (env.AGENTIC_SWE_JEV === '0') return { state: 'disabled' };
  if (!env.TYPESAFE_API_KEY) return { state: 'missing_key' };
  return { state: 'ready' };
}

function packFilesMap(root) {
  const map = new Map();
  function addFile(relative, full) {
    map.set(relative.split(path.sep).join('/'), sha256File(full));
  }
  function walkDir(relativeDir, fullDir) {
    for (const entry of fs.readdirSync(fullDir, { withFileTypes: true })) {
      const relative = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;
      const full = path.join(fullDir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules') continue;
        walkDir(relative, full);
      } else addFile(relative, full);
    }
  }
  for (const entry of PORTABLE_ENTRIES) {
    const full = path.join(root, entry);
    if (!fs.existsSync(full)) continue;
    if (fs.statSync(full).isFile()) addFile(entry, full);
    else walkDir(entry, full);
  }
  return map;
}

function inspect(options = {}, context = {}) {
  const packRoot = context.packRoot || path.resolve(__dirname, '..');
  const target = path.resolve(options.target || process.cwd());
  const checks = [];
  const add = (code, name, ok, detail, level = 'required') => checks.push({ code, name, ok, detail, level });

  add(
    'DOCTOR_NODE_VERSION',
    'Node.js',
    meetsNodeFloor(process.versions.node),
    `${process.version} (requires >=${NODE_FLOOR_LABEL})`
  );
  add('DOCTOR_PACK_ROOT', 'Pack root', fs.existsSync(path.join(packRoot, 'CLAUDE.md')), packRoot);
  add('DOCTOR_STATE_MACHINE', 'State machine', fs.existsSync(path.join(packRoot, 'state-machine.json')), path.join(packRoot, 'state-machine.json'));
  add('DOCTOR_TARGET_REPOSITORY', 'Target repository', fs.existsSync(target) && fs.statSync(target).isDirectory(), target);

  const hosts = detectHosts(context.home);
  add('DOCTOR_SUPPORTED_HOST', 'Supported host', hosts.length > 0, hosts.length ? hosts.join(', ') : 'none detected', 'advisory');

  if (fs.existsSync(target) && fs.statSync(target).isDirectory()) {
    add('DOCTOR_PROJECT_POLICY', 'Project policy', fs.existsSync(path.join(target, 'CLAUDE.md')), path.join(target, 'CLAUDE.md'), 'advisory');
    add('DOCTOR_WORKLOG_IGNORE', 'Worklog ignore', hasWorklogIgnore(target), path.join(target, '.gitignore'), 'advisory');
  }

  const destination = path.join(target, '.agentic-swe');
  const manifestPath = path.join(destination, 'install-state.json');
  let manifest = { present: false };
  let drift = { count: 0 };
  let last_scan = null;
  try {
    const record = readManifest(destination);
    if (record) {
      manifest = { present: true, host: record.host, profile: record.profile };
      last_scan = record.last_scan ?? null;
      const classified = classifyDestination({
        destination,
        manifest: record,
        packFiles: packFilesMap(packRoot),
      });
      drift = { count: classified.drifted.length };
      add('DOCTOR_INSTALL_MANIFEST', 'Install manifest', true, manifestPath, 'advisory');
      add(
        'DOCTOR_OWNED_FILE_DRIFT',
        'Owned-file drift',
        classified.drifted.length === 0,
        classified.drifted.length === 0 ? 'none' : `${classified.drifted.length} drifted`,
        'advisory',
      );
    } else {
      add('DOCTOR_INSTALL_MANIFEST', 'Install manifest', false, manifestPath, 'advisory');
    }
  } catch (error) {
    if (error.code === 'SETUP_CORRUPT_MANIFEST') {
      manifest = { present: true, corrupt: true };
      add('DOCTOR_INSTALL_MANIFEST_CORRUPT', 'Install manifest', false, 'corrupt manifest', 'required');
    } else {
      throw error;
    }
  }

  const env = context.env || process.env;

  let muscle_memory = null;
  try {
    muscle_memory = checkMuscleMemoryReadiness({ projectRoot: target, pluginRoot: packRoot });
    const ready = muscle_memory && muscle_memory.ok === true;
    add(
      'DOCTOR_MUSCLE_MEMORY',
      'Muscle memory',
      ready,
      ready ? 'ready' : 'needs-warm (run cold-start-warm / fleet-onboard)',
      'advisory',
    );
  } catch (error) {
    muscle_memory = { ok: false, error: error.message };
    add('DOCTOR_MUSCLE_MEMORY', 'Muscle memory', false, error.message, 'advisory');
  }

  const redaction = summarizeRedactionHits(target);
  add(
    'DOCTOR_REDACTION_HITS',
    'Redaction hits (recent hooks)',
    true,
    `${redaction.total} across ${redaction.receipts_with_hits} receipts`,
    'advisory',
  );

  let pack_verify = null;
  if (options.verifyPack) {
    pack_verify = verifyCriticalPackFiles(packRoot);
    add(
      'DOCTOR_PACK_VERIFY',
      'Pack verify',
      pack_verify.ok,
      pack_verify.ok
        ? `${pack_verify.files.length} critical files hashed`
        : `missing: ${(pack_verify.missing || []).join(', ') || 'hash failure'}`,
      'required',
    );
  }

  return {
    ok: checks.every((check) => check.level !== 'required' || check.ok),
    target,
    hosts,
    checks,
    manifest,
    drift,
    last_scan,
    jev: jevReadiness(env),
    hostParity: reportHostParity(),
    muscle_memory,
    redaction,
    pack_verify,
  };
}

function hasWorklogIgnore(target) {
  const file = path.join(target, '.gitignore');
  if (!fs.existsSync(file)) return false;
  return /(?:^|\n)\s*\.worklogs\/?\s*(?:$|#)/m.test(fs.readFileSync(file, 'utf8'));
}

function main() {
  const args = process.argv.slice(2);
  const json = args.includes('--json');
  const verifyPack = args.includes('--verify-pack');
  const targetIndex = args.indexOf('--target');
  const target = targetIndex >= 0 ? args[targetIndex + 1] : process.cwd();
  if (args.includes('--help') || args.includes('-h')) {
    console.log('Usage: agentic-swe doctor [--target <repo>] [--json] [--verify-pack]');
    return;
  }
  if (targetIndex >= 0 && !target) {
    console.error('error: --target requires a path');
    console.error(`code: DOCTOR_USAGE (see ${troubleshootingRef('DOCTOR_USAGE')})`);
    process.exitCode = 1;
    return;
  }

  const result = inspect({ target, verifyPack });
  if (json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log('Agentic SWE doctor');
    for (const check of result.checks) {
      const marker = check.ok ? '✓' : check.level === 'required' ? '✗' : '!';
      console.log(`${marker} ${check.name}: ${check.detail}`);
      if (!check.ok) console.log(`  code: ${check.code} (see ${troubleshootingRef(check.code)})`);
    }
  }
  if (!result.ok) process.exitCode = 1;
}

if (require.main === module) main();
else module.exports = { inspect, hasWorklogIgnore, jevReadiness };
