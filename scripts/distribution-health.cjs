#!/usr/bin/env node
/**
 * AE-045d: distribution-surface health check.
 *
 * Agentic SWE has no running service, so this checks what users download and
 * read: the archives the installers fetch (against the SHA-256 pinned in
 * install.sh / install.ps1), the installers served from `main`, the Pages
 * site, npm dist-tags, and the project links in README.md. It does not watch
 * any server, user machine, or CLI run.
 *
 * Usage:
 *   node scripts/distribution-health.cjs [--inject none|checksum|url] [--json]
 *   node scripts/distribution-health.cjs --dry-run --fixture <dir> [--inject ...] [--json]
 *   node scripts/distribution-health.cjs --self-test
 *   node scripts/distribution-health.cjs --record <file>
 *
 * --dry-run reads <dir>/repo (installers, README.md, package.json) and the
 * recorded responses in <dir>/responses.json; it makes no network calls.
 * --inject replaces the install.sh checksum (checksum) or archive URL (url)
 * with a bad one, so the run must fail. --record writes the live responses
 * in the fixture format.
 *
 * Read-only: HTTP GET and `npm view <package> dist-tags --json`. No tokens,
 * no writes. Exit 0 when every check passes, 1 when any fails, 2 on usage.
 */
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { minimalChildEnv } = require('./lib/shared/child-env.cjs');

const REPO = 'agentic-swe/agentic-swe';
const PAGES_URL = 'https://agentic-swe.github.io/agentic-swe/';
const PAGES_MARKER = 'Agentic SWE';
const RAW_MAIN = `https://raw.githubusercontent.com/${REPO}/main/`;
/** README links under these prefixes are project surfaces and are checked. */
const LINK_PREFIXES = [PAGES_URL, `https://raw.githubusercontent.com/${REPO}/`, `https://github.com/${REPO}/`];
const INJECT_MODES = ['none', 'checksum', 'url'];
const RELEASE_ASSET_TAG_RE = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-rc\.[1-9]\d*)?$/;
const MIN_RELEASE_ASSET_MAJOR = 4;
const SHA256_RE = /^[0-9a-f]{64}$/;
const VERSION_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-rc\.([1-9]\d*))?$/;
const FETCH_TIMEOUT_MS = 60_000;
const NPM_TIMEOUT_MS = 60_000;

const PIN_PATTERNS = {
  'install.sh': { ext: 'tar.gz', ref: /^DEFAULT_REF="([^"\n]*)"$/gm, sha256: /^DEFAULT_SHA256="([^"\n]*)"$/gm },
  'install.ps1': { ext: 'zip', ref: /^\$DefaultRef = "([^"\n]*)"$/gm, sha256: /^\$DefaultSha256 = "([^"\n]*)"$/gm },
};

class HealthError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function onlyMatch(text, re, what) {
  const all = [...String(text).matchAll(re)];
  if (all.length !== 1) throw new HealthError('PIN_UNREADABLE', `${what}: expected exactly one line, found ${all.length}`);
  return all[0][1];
}

/**
 * Default ref and checksum from an installer's text.
 * @param {string} name install.sh | install.ps1
 * @param {string} text
 */
function readPin(name, text) {
  const p = PIN_PATTERNS[name];
  if (!p) throw new HealthError('PIN_UNREADABLE', `unknown installer ${name}`);
  const ref = onlyMatch(text, p.ref, `${name} default ref`);
  const pinned = onlyMatch(text, p.sha256, `${name} default SHA-256`);
  if (!ref) throw new HealthError('PIN_UNREADABLE', `${name}: default ref is empty`);
  if (!SHA256_RE.test(pinned)) throw new HealthError('PIN_UNREADABLE', `${name}: default SHA-256 is not 64 lowercase hex characters`);
  return { installer: name, ref, sha256: pinned, ext: p.ext };
}

/** Same rule as the installers: release tags from v4.0.0 on use the attached asset. */
function archiveUrl(ref, ext) {
  const m = RELEASE_ASSET_TAG_RE.exec(ref);
  if (m && Number(m[1]) >= MIN_RELEASE_ASSET_MAJOR) {
    return `https://github.com/${REPO}/releases/download/${ref}/agentic-swe-${ref}.${ext}`;
  }
  return `https://github.com/${REPO}/archive/${ref}.${ext}`;
}

/** Project links in README.md, in first-seen order, without duplicates. */
function readmeLinks(markdown) {
  const out = [];
  for (const m of String(markdown).matchAll(/\]\((https:\/\/[^)\s]+)\)|<(https:\/\/[^>\s]+)>/g)) {
    const url = m[1] || m[2];
    if (LINK_PREFIXES.some((p) => url.startsWith(p)) && !out.includes(url)) out.push(url);
  }
  return out;
}

function parseVersion(v) {
  const m = VERSION_RE.exec(String(v || ''));
  if (!m) return null;
  return { parts: [Number(m[1]), Number(m[2]), Number(m[3])], rc: m[4] == null ? null : Number(m[4]) };
}

/** Negative, zero, or positive like a comparator. A release sorts after its rc. */
function compareVersions(a, b) {
  for (let i = 0; i < 3; i += 1) if (a.parts[i] !== b.parts[i]) return a.parts[i] - b.parts[i];
  if (a.rc === b.rc) return 0;
  if (a.rc == null) return 1;
  if (b.rc == null) return -1;
  return a.rc - b.rc;
}

function readRepoInputs(repo) {
  const read = (rel) => {
    try {
      return fs.readFileSync(path.join(repo, rel), 'utf8');
    } catch (err) {
      throw new HealthError('INPUT_MISSING', `${rel}: ${err.message}`);
    }
  };
  let pkg;
  try {
    pkg = JSON.parse(read('package.json'));
  } catch (err) {
    if (err instanceof HealthError) throw err;
    throw new HealthError('INPUT_MISSING', `package.json is not valid JSON: ${err.message}`);
  }
  if (!pkg.name || !pkg.version) throw new HealthError('INPUT_MISSING', 'package.json needs name and version');
  return {
    pins: [readPin('install.sh', read('install.sh')), readPin('install.ps1', read('install.ps1'))],
    links: readmeLinks(read('README.md')),
    packageName: pkg.name,
    packageVersion: pkg.version,
  };
}

/** Flip the first hex digit so the value stays well-formed but cannot match. */
function corruptSha256(hex) {
  return `${hex[0] === '0' ? '1' : '0'}${hex.slice(1)}`;
}

/**
 * Run every check. `fetchUrl(url, { text })` resolves to { status, sha256, text?, error? };
 * `npmDistTags(name)` returns { ok, tags?, error? }.
 */
async function runChecks({ inputs, fetchUrl, npmDistTags, inject = 'none' }) {
  if (!INJECT_MODES.includes(inject)) throw new HealthError('ARG_INVALID', `--inject must be one of ${INJECT_MODES.join(', ')}`);
  const results = [];
  const add = (r) => results.push({ ok: !r.code, ...r });

  const [sh, ps] = inputs.pins;
  add({
    surface: 'installers',
    check: 'default ref matches across installers',
    ...(sh.ref === ps.ref ? {} : { code: 'PIN_REF_MISMATCH' }),
    detail: `install.sh ${sh.ref}, install.ps1 ${ps.ref}`,
  });

  for (const pin of inputs.pins) {
    let expected = pin.sha256;
    let url = archiveUrl(pin.ref, pin.ext);
    if (pin.installer === 'install.sh' && inject === 'checksum') expected = corruptSha256(expected);
    if (pin.installer === 'install.sh' && inject === 'url') url = `https://github.com/${REPO}/archive/${pin.ref}-injected-missing.${pin.ext}`;
    const res = await fetchUrl(url, { text: false });
    const base = { surface: 'installer archive', check: `${pin.installer} default archive`, url };
    if (res.status !== 200) add({ ...base, code: 'HTTP_STATUS', detail: res.error || `HTTP ${res.status}` });
    else if (res.sha256 !== expected) add({ ...base, code: 'CHECKSUM_MISMATCH', detail: `expected ${expected}, got ${res.sha256}` });
    else add({ ...base, detail: `sha256 ${res.sha256}` });
  }

  for (const pin of inputs.pins) {
    const url = `${RAW_MAIN}${pin.installer}`;
    const res = await fetchUrl(url, { text: true });
    const base = { surface: 'installers', check: `${pin.installer} served from main`, url };
    if (res.status !== 200) {
      add({ ...base, code: 'HTTP_STATUS', detail: res.error || `HTTP ${res.status}` });
      continue;
    }
    let served;
    try {
      served = readPin(pin.installer, res.text || '');
    } catch (err) {
      add({ ...base, code: 'SERVED_PIN_UNREADABLE', detail: err.message });
      continue;
    }
    if (served.ref !== pin.ref || served.sha256 !== pin.sha256) {
      add({ ...base, code: 'SERVED_PIN_DRIFT', detail: `served ${served.ref} ${served.sha256}, repository ${pin.ref} ${pin.sha256}` });
    } else {
      add({ ...base, detail: `pins ${served.ref}` });
    }
  }

  {
    const res = await fetchUrl(PAGES_URL, { text: true });
    const base = { surface: 'site', check: 'Pages site home', url: PAGES_URL };
    if (res.status !== 200) add({ ...base, code: 'HTTP_STATUS', detail: res.error || `HTTP ${res.status}` });
    else if (!String(res.text || '').includes(PAGES_MARKER)) add({ ...base, code: 'PAGES_CONTENT', detail: `page does not contain "${PAGES_MARKER}"` });
    else add({ ...base, detail: 'HTTP 200' });
  }

  const alreadyChecked = new Set([PAGES_URL, ...inputs.pins.map((p) => `${RAW_MAIN}${p.installer}`)]);
  for (const url of inputs.links.filter((u) => !alreadyChecked.has(u))) {
    const res = await fetchUrl(url, { text: false });
    const base = { surface: 'docs link', check: 'README link', url };
    if (res.status !== 200) add({ ...base, code: 'HTTP_STATUS', detail: res.error || `HTTP ${res.status}` });
    else add({ ...base, detail: 'HTTP 200' });
  }

  {
    const base = { surface: 'npm', check: `dist-tags of ${inputs.packageName}` };
    const npm = npmDistTags(inputs.packageName);
    const pkgVersion = parseVersion(inputs.packageVersion);
    if (!npm.ok) add({ ...base, code: 'NPM_VIEW_FAILED', detail: npm.error || 'npm view failed' });
    else if (!pkgVersion) add({ ...base, code: 'VERSION_UNPARSABLE', detail: `package.json version ${inputs.packageVersion}` });
    else {
      const tags = npm.tags || {};
      const latest = parseVersion(tags.latest);
      const problems = [];
      if (!latest) problems.push(['NPM_LATEST_INVALID', `latest is ${JSON.stringify(tags.latest)}`]);
      else if (latest.rc != null) problems.push(['NPM_LATEST_PRERELEASE', `latest ${tags.latest} is a release candidate`]);
      else if (compareVersions(latest, pkgVersion) > 0) {
        problems.push(['NPM_LATEST_AHEAD', `latest ${tags.latest} is newer than package.json ${inputs.packageVersion}`]);
      }
      if (tags.next != null) {
        const next = parseVersion(tags.next);
        if (!next || next.rc == null) problems.push(['NPM_NEXT_NOT_RC', `next ${tags.next} is not a release candidate`]);
        else if (compareVersions(next, pkgVersion) > 0) {
          problems.push(['NPM_NEXT_AHEAD', `next ${tags.next} is newer than package.json ${inputs.packageVersion}`]);
        }
      }
      const detail = Object.entries(tags).map(([k, v]) => `${k}=${v}`).join(', ');
      if (problems.length) for (const [code, why] of problems) add({ ...base, code, detail: `${why} (${detail})` });
      else add({ ...base, detail });
    }
  }

  return { ok: results.every((r) => r.ok), inject, checks: results };
}

/**
 * HTTP GET with redirects; one retry after a network error or 5xx.
 * @param {{ timeoutMs?: number, retryDelayMs?: number }} [opts]
 */
function makeLiveFetch(opts = {}) {
  const timeoutMs = opts.timeoutMs || FETCH_TIMEOUT_MS;
  const retryDelayMs = opts.retryDelayMs == null ? 5000 : opts.retryDelayMs;
  return async function fetchUrl(url, { text } = {}) {
    let last = null;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        const res = await fetch(url, {
          redirect: 'follow',
          signal: AbortSignal.timeout(timeoutMs),
          headers: { 'user-agent': 'agentic-swe-distribution-health' },
        });
        const buf = Buffer.from(await res.arrayBuffer());
        last = { status: res.status, sha256: sha256(buf) };
        if (text) last.text = buf.toString('utf8');
        if (res.status < 500) return last;
      } catch (err) {
        last = { status: 0, sha256: null, error: `${err.name}: ${err.message}` };
      }
      if (attempt === 1 && retryDelayMs > 0) await new Promise((r) => setTimeout(r, retryDelayMs));
    }
    return last;
  };
}

function liveNpmDistTags(name) {
  const r = spawnSync('npm', ['view', name, 'dist-tags', '--json'], {
    encoding: 'utf8',
    shell: false,
    timeout: NPM_TIMEOUT_MS,
    env: minimalChildEnv({
      npm_config_registry: 'https://registry.npmjs.org/',
      npm_config_update_notifier: 'false',
      npm_config_fund: 'false',
    }),
  });
  if (r.error) return { ok: false, error: r.error.message };
  if (r.status !== 0) return { ok: false, error: `npm view exit ${r.status}: ${String(r.stderr || '').trim().slice(0, 300)}` };
  try {
    const tags = JSON.parse(r.stdout);
    if (!tags || typeof tags !== 'object' || Array.isArray(tags)) return { ok: false, error: 'npm view returned no dist-tags object' };
    return { ok: true, tags };
  } catch (err) {
    return { ok: false, error: `npm view output is not JSON: ${err.message}` };
  }
}

function npmKey(name) {
  return `npm view ${name} dist-tags`;
}

/** Fetchers backed by <fixture>/responses.json. Unrecorded URLs fail. */
function loadFixture(dir) {
  const file = path.join(dir, 'responses.json');
  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    throw new HealthError('FIXTURE_INVALID', `${file}: ${err.message}`);
  }
  const responses = doc && doc.responses;
  if (!responses || typeof responses !== 'object') throw new HealthError('FIXTURE_INVALID', `${file}: no "responses" object`);
  return {
    repo: path.join(dir, 'repo'),
    fetchUrl: async (url) => {
      const r = responses[url];
      if (!r) return { status: 0, sha256: null, error: 'not recorded in fixture' };
      return { status: r.status, sha256: r.sha256 || null, text: r.text };
    },
    npmDistTags: (name) => {
      const r = responses[npmKey(name)];
      if (!r) return { ok: false, error: 'not recorded in fixture' };
      return r.ok ? { ok: true, tags: r.tags } : { ok: false, error: r.error || 'recorded failure' };
    },
  };
}

function parseArgs(argv) {
  const out = { dryRun: false, json: false, selfTest: false, fixture: null, record: null, inject: 'none', repo: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--dry-run') out.dryRun = true;
    else if (a === '--json') out.json = true;
    else if (a === '--self-test') out.selfTest = true;
    else if (a === '--fixture' || a === '--record' || a === '--inject' || a === '--repo') {
      const v = argv[i + 1];
      if (v == null || !String(v).trim() || String(v).startsWith('--')) throw new HealthError('ARG_MISSING', `${a} needs a value`);
      out[a.slice(2)] = String(v).trim();
      i += 1;
    } else throw new HealthError('ARG_UNKNOWN', `unknown argument ${JSON.stringify(a)}`);
  }
  if (!INJECT_MODES.includes(out.inject)) throw new HealthError('ARG_INVALID', `--inject must be one of ${INJECT_MODES.join(', ')}`);
  if (out.dryRun !== Boolean(out.fixture)) throw new HealthError('ARG_INVALID', '--dry-run and --fixture go together');
  if (out.record && (out.dryRun || out.inject !== 'none')) throw new HealthError('ARG_INVALID', '--record is for a clean live run');
  if (out.selfTest && (out.dryRun || out.record || out.inject !== 'none')) throw new HealthError('ARG_INVALID', '--self-test takes no other mode');
  return out;
}

const SELF_TEST_FIXTURE = path.join(__dirname, '..', 'test', 'fixtures', 'distribution-health');

/** Recorded fixture must pass; each injected failure must fail with its code. */
async function selfTest(fixtureDir = SELF_TEST_FIXTURE) {
  const fx = loadFixture(fixtureDir);
  const inputs = readRepoInputs(fx.repo);
  const cases = [
    ['none', null],
    ['checksum', 'CHECKSUM_MISMATCH'],
    ['url', 'HTTP_STATUS'],
  ];
  const out = [];
  for (const [inject, code] of cases) {
    const report = await runChecks({ inputs, fetchUrl: fx.fetchUrl, npmDistTags: fx.npmDistTags, inject });
    const codes = report.checks.filter((c) => !c.ok).map((c) => c.code);
    const pass = code == null ? report.ok : !report.ok && codes.length === 1 && codes[0] === code;
    out.push({ inject, expected: code || 'all checks pass', got: report.ok ? 'all checks pass' : codes.join(', '), pass });
  }
  return { ok: out.every((c) => c.pass), cases: out };
}

async function record(file, repo) {
  const inputs = readRepoInputs(repo);
  const live = makeLiveFetch();
  const responses = {};
  const fetchUrl = async (url, opts) => {
    const r = await live(url, opts);
    responses[url] = { status: r.status, sha256: r.sha256, ...(opts && opts.text && r.text != null ? { text: r.text } : {}) };
    return r;
  };
  const npmDistTags = (name) => {
    const r = liveNpmDistTags(name);
    responses[npmKey(name)] = r;
    return r;
  };
  const report = await runChecks({ inputs, fetchUrl, npmDistTags });
  const doc = { recorded_at: new Date().toISOString(), note: 'Live responses recorded by scripts/distribution-health.cjs --record.', responses };
  fs.writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`);
  return report;
}

function printReport(report) {
  const failed = report.checks.filter((c) => !c.ok);
  const head = report.ok ? `OK (${report.checks.length} checks)` : `FAIL (${failed.length} of ${report.checks.length} checks failed)`;
  console.log(`distribution-health: ${head}${report.inject !== 'none' ? ` [injected: ${report.inject}]` : ''}`);
  for (const c of report.checks) {
    console.log(`  ${c.ok ? 'ok  ' : `FAIL ${c.code}`} ${c.surface}: ${c.check}${c.url ? ` ${c.url}` : ''} — ${c.detail}`);
  }
  if (process.env.GITHUB_ACTIONS === 'true') {
    for (const c of failed) console.log(`::error title=${c.code}::${c.surface}: ${c.check}${c.url ? ` ${c.url}` : ''} — ${c.detail}`);
  }
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`distribution-health: ${err.code || 'ERROR'} ${err.message}`);
    console.error('usage: node scripts/distribution-health.cjs [--dry-run --fixture <dir>] [--inject none|checksum|url] [--json] | --self-test | --record <file>');
    process.exit(2);
  }
  try {
    if (opts.selfTest) {
      const r = await selfTest();
      if (opts.json) console.log(JSON.stringify(r, null, 2));
      else {
        console.log(`distribution-health self-test: ${r.ok ? 'OK' : 'FAIL'}`);
        for (const c of r.cases) console.log(`  ${c.pass ? 'ok  ' : 'FAIL'} inject=${c.inject}: expected ${c.expected}, got ${c.got}`);
      }
      process.exit(r.ok ? 0 : 1);
    }
    const repo = path.resolve(opts.repo || path.join(__dirname, '..'));
    let report;
    if (opts.record) {
      report = await record(path.resolve(opts.record), repo);
    } else if (opts.dryRun) {
      const fx = loadFixture(path.resolve(opts.fixture));
      report = await runChecks({ inputs: readRepoInputs(fx.repo), fetchUrl: fx.fetchUrl, npmDistTags: fx.npmDistTags, inject: opts.inject });
    } else {
      report = await runChecks({ inputs: readRepoInputs(repo), fetchUrl: makeLiveFetch(), npmDistTags: liveNpmDistTags, inject: opts.inject });
    }
    if (opts.json) console.log(JSON.stringify(report, null, 2));
    else printReport(report);
    process.exit(report.ok ? 0 : 1);
  } catch (err) {
    console.error(`distribution-health: FAIL code=${err.code || 'ERROR'} ${err.message}`);
    process.exit(1);
  }
}

if (require.main === module) main();

module.exports = {
  HealthError,
  INJECT_MODES,
  LINK_PREFIXES,
  PAGES_URL,
  archiveUrl,
  compareVersions,
  loadFixture,
  makeLiveFetch,
  parseArgs,
  parseVersion,
  readPin,
  readRepoInputs,
  readmeLinks,
  runChecks,
  selfTest,
};
