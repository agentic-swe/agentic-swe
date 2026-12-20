#!/usr/bin/env node
/**
 * AE-045a: release evidence bundle (dry-run only).
 *
 * Usage:
 *   node scripts/release-prepare.cjs --dry-run [--tag vX.Y.Z[-rc.N]] [--out <dir>] [--repo <dir>] [--json]
 *   npm run release:prepare -- --dry-run [...]
 *
 * Writes RELEASE-NOTES.md, release-evidence.json, SHA256SUMS, the source
 * archives (.tar.gz, .zip of the commit) and redacted npm test / verify logs
 * to a fresh temp dir (or an empty, git-ignored / out-of-repo --out dir).
 * Notes come from the CHANGELOG `## [<version>]` section once the version
 * bump has moved the entries there, else from `[Unreleased]`.
 *
 * Tests and verify are RUN here (`npm test`, `npm run verify` at the commit),
 * not taken as recorded inputs, so the counts belong to the commit that is
 * archived. A failure is recorded in the bundle and the exit code is 1.
 *
 * Never creates tags, releases, or npm publishes: every child process goes
 * through assertAllowedCommand (read-only git subcommands + `npm test` /
 * `npm run verify`). No network, no shell, minimalChildEnv for children.
 * Refuses a dirty tree and fails closed on any missing input.
 */
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { spawnSync } = require('node:child_process');
const { minimalChildEnv } = require('./lib/shared/child-env.cjs');
const { redactSecrets } = require('./lib/shared/redact.cjs');

const SCHEMA_VERSION = 1;
const TAG_RE = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-rc\.([1-9]\d*))?$/;
const MAX_BUFFER = 256 * 1024 * 1024;

/** Read-only git subcommands this script may run. */
const ALLOWED_GIT = new Set(['rev-parse', 'status', 'show', 'archive', 'for-each-ref', 'check-ignore', '--version']);
/** Exact npm argv this script may run. */
const ALLOWED_NPM = [['test'], ['run', 'verify']];

/** Fixed git config so archives do not depend on the caller's gitconfig. */
const GIT_ARCHIVE_CONFIG = ['-c', 'core.autocrlf=false', '-c', 'tar.umask=0002'];

class ReleaseError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/**
 * Skip leading `-C <dir>` / `-c <k=v>` pairs and return the git subcommand.
 * @param {string[]} args
 */
function gitSubcommand(args) {
  let i = 0;
  while (i < args.length && (args[i] === '-C' || args[i] === '-c')) i += 2;
  return args[i];
}

/**
 * Throws COMMAND_NOT_ALLOWED for anything outside the read-only allowlist
 * (e.g. `git tag`, `git push`, `gh ...`, `npm publish`).
 * @param {string} cmd
 * @param {string[]} args
 */
function assertAllowedCommand(cmd, args) {
  const argv = Array.isArray(args) ? args.map(String) : [];
  const remoteOrWrite = argv.some((a) => /^--(?:remote|output|exec)\b/.test(a));
  if (cmd === 'git' && ALLOWED_GIT.has(gitSubcommand(argv)) && !remoteOrWrite) return;
  if (cmd === 'npm' && ALLOWED_NPM.some((a) => a.length === argv.length && a.every((x, i) => x === argv[i]))) return;
  throw new ReleaseError('COMMAND_NOT_ALLOWED', `refusing to run ${JSON.stringify([cmd, ...argv])}`);
}

/**
 * @param {string} cmd
 * @param {string[]} args
 * @param {{ cwd: string, encoding?: BufferEncoding|'buffer', env?: Record<string,string> }} opts
 */
function run(cmd, args, opts) {
  assertAllowedCommand(cmd, args);
  const started = Date.now();
  const r = spawnSync(cmd, args, {
    cwd: opts.cwd,
    encoding: opts.encoding === 'buffer' ? undefined : (opts.encoding || 'utf8'),
    shell: false,
    maxBuffer: MAX_BUFFER,
    env: minimalChildEnv(opts.env || {}),
  });
  if (r.error) {
    throw new ReleaseError('SPAWN_FAILED', `${cmd} ${args.join(' ')}: ${r.error.message}`);
  }
  return { status: r.status, signal: r.signal, stdout: r.stdout, stderr: r.stderr, duration_ms: Date.now() - started };
}

function git(repo, args, encoding) {
  const r = run('git', ['-C', repo, ...args], { cwd: repo, encoding });
  if (r.status !== 0) {
    const err = String(r.stderr || '').trim().slice(0, 500) || `exit ${r.status}`;
    throw new ReleaseError('GIT_FAILED', `git ${args.join(' ')}: ${err}`);
  }
  return r.stdout;
}

/**
 * @param {string[]} argv
 */
function parseArgs(argv) {
  const out = { dryRun: false, json: false, tag: null, out: null, repo: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--dry-run') out.dryRun = true;
    else if (a === '--json') out.json = true;
    else if (a === '--tag' || a === '--out' || a === '--repo') {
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
  return out;
}

/**
 * @param {string} tag
 * @returns {{ version: string, prerelease: boolean, npm_dist_tag: 'next'|'latest' }}
 */
function validateTag(tag) {
  const m = TAG_RE.exec(String(tag || ''));
  if (!m) {
    throw new ReleaseError('TAG_INVALID', `tag must be vMAJOR.MINOR.PATCH or vMAJOR.MINOR.PATCH-rc.N (got ${JSON.stringify(tag)})`);
  }
  const prerelease = m[4] != null;
  return { version: String(tag).slice(1), prerelease, npm_dist_tag: prerelease ? 'next' : 'latest' };
}

/**
 * Body of `## [Unreleased]` up to the next `## [` heading.
 * @param {string} changelog
 */
function extractUnreleased(changelog) {
  const lines = String(changelog || '').split(/\r?\n/);
  const start = lines.findIndex((l) => /^## \[Unreleased\]\s*$/.test(l));
  if (start === -1) {
    throw new ReleaseError('CHANGELOG_UNRELEASED_MISSING', 'CHANGELOG.md has no "## [Unreleased]" section');
  }
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i += 1) {
    if (/^## \[/.test(lines[i])) {
      end = i;
      break;
    }
  }
  const body = lines.slice(start + 1, end).join('\n').trim();
  const bullets = body.split('\n').filter((l) => /^\s*- \S/.test(l)).length;
  if (!bullets) {
    throw new ReleaseError('CHANGELOG_UNRELEASED_EMPTY', 'CHANGELOG.md [Unreleased] has no entries');
  }
  return { body, bullets };
}

/**
 * Release-notes source for `version`: its `## [<version>] ...` section after a
 * version bump, otherwise the `[Unreleased]` entries (before the bump).
 * `unreleased_entries` counts bullets still under `[Unreleased]`.
 * @param {string} changelog
 * @param {string} version
 */
function extractReleaseSection(changelog, version) {
  const lines = String(changelog || '').split(/\r?\n/);
  const escaped = String(version).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const heading = new RegExp(`^## \\[${escaped}\\](?:\\s.*)?$`);
  const starts = lines.reduce((acc, l, i) => (heading.test(l) ? [...acc, i] : acc), []);
  if (starts.length > 1) {
    throw new ReleaseError('CHANGELOG_SECTION_DUPLICATE', `CHANGELOG.md has ${starts.length} "## [${version}]" sections`);
  }
  if (!starts.length) {
    let u;
    try {
      u = extractUnreleased(changelog);
    } catch (err) {
      if (err instanceof ReleaseError) err.message += ` (and no "## [${version}]" section)`;
      throw err;
    }
    return { section: 'Unreleased', body: u.body, bullets: u.bullets, unreleased_entries: u.bullets };
  }
  let end = lines.length;
  for (let i = starts[0] + 1; i < lines.length; i += 1) {
    if (/^## \[/.test(lines[i])) {
      end = i;
      break;
    }
  }
  const body = lines.slice(starts[0] + 1, end).join('\n').trim();
  const bullets = body.split('\n').filter((l) => /^\s*- \S/.test(l)).length;
  if (!bullets) throw new ReleaseError('CHANGELOG_SECTION_EMPTY', `CHANGELOG.md [${version}] has no entries`);
  let pending = 0;
  try {
    pending = extractUnreleased(changelog).bullets;
  } catch (err) {
    if (err.code !== 'CHANGELOG_UNRELEASED_EMPTY' && err.code !== 'CHANGELOG_UNRELEASED_MISSING') throw err;
  }
  return { section: version, body, bullets, unreleased_entries: pending };
}

/**
 * Last node:test summary block in TAP (`# pass 3`) or spec (`ℹ pass 3`) output.
 * Returns null when tests/pass/fail are not all present.
 * @param {string} output
 */
function parseTestSummary(output) {
  const counts = {};
  const re = /^(?:#|ℹ)\s+(tests|suites|pass|fail|cancelled|skipped|todo)\s+(\d+)\s*$/gm;
  let m;
  while ((m = re.exec(String(output || ''))) !== null) counts[m[1]] = Number(m[2]);
  if (counts.tests == null || counts.pass == null || counts.fail == null) return null;
  for (const k of ['cancelled', 'skipped', 'todo']) if (counts[k] == null) counts[k] = 0;
  return counts;
}

/**
 * Gzip with a fixed header (mtime 0, OS byte 255) so the bytes depend only on
 * the input and the zlib build recorded in the evidence.
 * @param {Buffer} buf
 */
function gzipDeterministic(buf) {
  const gz = zlib.gzipSync(buf, { level: 9 });
  gz.writeUInt32LE(0, 4);
  gz[9] = 255;
  return gz;
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/**
 * `shasum -a 256 -c` compatible, sorted by file name.
 * @param {{ file: string, sha256: string }[]} entries
 */
function formatSha256Sums(entries) {
  return [...entries]
    .sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0))
    .map((e) => `${e.sha256}  ${e.file}\n`)
    .join('');
}

function isInside(parent, child) {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Empty dir under the temp path by default; an explicit --out must be empty
 * and either outside the repo or git-ignored.
 */
function resolveOutDir(repo, outArg, tag, shortSha) {
  if (!outArg) {
    return fs.mkdtempSync(path.join(os.tmpdir(), `agentic-swe-release-${tag}-${shortSha}-`));
  }
  const out = path.resolve(outArg);
  const existed = fs.existsSync(out);
  if (existed) {
    if (!fs.statSync(out).isDirectory()) throw new ReleaseError('OUT_NOT_DIR', `--out ${out} is not a directory`);
    if (fs.readdirSync(out).length) throw new ReleaseError('OUT_NOT_EMPTY', `--out ${out} is not empty`);
  }
  if (isInside(repo, out)) {
    const rel = path.relative(repo, out);
    if (!rel) throw new ReleaseError('OUT_IN_REPO', '--out must not be the repository root');
    // Directory-only ignore patterns (`dir/`) match only an existing directory.
    if (!existed) fs.mkdirSync(out, { recursive: true });
    const r = run('git', ['-C', repo, 'check-ignore', '-q', '--', rel], { cwd: repo });
    if (r.status !== 0) {
      if (!existed) fs.rmSync(out, { recursive: true, force: true });
      throw new ReleaseError('OUT_NOT_IGNORED', `--out ${rel} is inside the repo and not git-ignored`);
    }
  }
  fs.mkdirSync(out, { recursive: true });
  return out;
}

function statusPorcelain(repo) {
  return String(git(repo, ['status', '--porcelain=v1', '--untracked-files=normal'])).trim();
}

function tagRefs(repo) {
  return String(git(repo, ['for-each-ref', '--format=%(refname) %(objectname)', 'refs/tags'])).trim();
}

function readPackageJson(repo, sha) {
  let raw;
  try {
    raw = git(repo, ['show', `${sha}:package.json`]);
  } catch (err) {
    throw new ReleaseError('PACKAGE_JSON_MISSING', `package.json missing at ${sha}: ${err.message}`);
  }
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new ReleaseError('PACKAGE_JSON_INVALID', `package.json at ${sha} is not valid JSON: ${err.message}`);
  }
}

function runCheck(repo, outDir, npmArgs, logName) {
  const r = run('npm', npmArgs, {
    cwd: repo,
    env: { npm_config_update_notifier: 'false', npm_config_fund: 'false', npm_config_audit: 'false' },
  });
  const output = `${r.stdout || ''}${r.stderr ? `\n--- stderr ---\n${r.stderr}` : ''}`;
  fs.writeFileSync(path.join(outDir, logName), redactSecrets(output).redacted);
  return {
    command: ['npm', ...npmArgs],
    exit_code: r.status == null ? null : r.status,
    signal: r.signal || null,
    duration_ms: r.duration_ms,
    log: logName,
    output: r.stdout || '',
  };
}

function buildReleaseNotes(ev, unreleasedBody) {
  const lines = [`# Agentic SWE ${ev.tag}`, ''];
  if (ev.status !== 'READY') {
    lines.push(`> **NOT READY** — ${ev.blockers.map((b) => `${b.code}: ${b.message}`).join('; ')}`, '');
  }
  lines.push('> Draft generated by `npm run release:prepare` (dry-run). Not published.', '');
  if (ev.prerelease) {
    lines.push('Release candidate (GitHub pre-release; npm dist-tag `next` when published).', '');
  }
  lines.push(unreleasedBody, '', '## Evidence', '');
  lines.push(`- Commit: \`${ev.commit.sha}\``);
  const t = ev.tests;
  const counts = t.counts
    ? `${t.counts.pass} pass / ${t.counts.fail} fail / ${t.counts.skipped} skipped (of ${t.counts.tests})`
    : 'summary not found';
  lines.push(`- \`npm test\`: exit ${t.exit_code} — ${counts}`);
  lines.push(`- \`npm run verify\`: exit ${ev.verify.exit_code}`);
  lines.push(`- Tooling: node ${ev.tools.node}, ${ev.tools.git}, zlib ${ev.tools.zlib}`);
  lines.push('', '## Checksums (SHA256SUMS)', '', '```text', formatSha256Sums(ev.archives).trimEnd(), '```', '');
  lines.push('Verify a download with `shasum -a 256 -c SHA256SUMS` (or `sha256sum -c SHA256SUMS`).', '');
  return lines.join('\n');
}

/**
 * @param {{ dryRun: boolean, tag?: string|null, out?: string|null, repo?: string|null }} opts
 */
function prepareRelease(opts) {
  if (!opts.dryRun) {
    throw new ReleaseError('DRY_RUN_REQUIRED', 'only --dry-run is implemented; publishing is a founder action');
  }
  if (process.platform === 'win32') {
    throw new ReleaseError('PLATFORM_UNSUPPORTED', 'release:prepare runs on macOS/Linux only (npm without a shell)');
  }
  const repoArg = path.resolve(opts.repo || path.join(__dirname, '..'));
  if (!fs.existsSync(repoArg)) throw new ReleaseError('REPO_MISSING', `${repoArg} does not exist`);
  let repo;
  try {
    repo = String(git(repoArg, ['rev-parse', '--show-toplevel'])).trim();
  } catch (err) {
    throw new ReleaseError('REPO_MISSING', `${repoArg} is not a git work tree: ${err.message}`);
  }
  if (!repo) throw new ReleaseError('REPO_MISSING', `${repoArg} is not a git work tree`);

  const dirty = statusPorcelain(repo);
  if (dirty) {
    throw new ReleaseError('TREE_DIRTY', `working tree is not clean:\n${dirty.split('\n').slice(0, 20).join('\n')}`);
  }
  const sha = String(git(repo, ['rev-parse', '--verify', 'HEAD^{commit}'])).trim();
  if (!/^[0-9a-f]{40,64}$/.test(sha)) throw new ReleaseError('COMMIT_MISSING', `cannot resolve HEAD (${sha})`);
  const treeSha = String(git(repo, ['rev-parse', '--verify', `${sha}^{tree}`])).trim();

  const pkg = readPackageJson(repo, sha);
  const pkgVersion = typeof pkg.version === 'string' ? pkg.version.trim() : '';
  if (!pkgVersion) throw new ReleaseError('PACKAGE_VERSION_MISSING', 'package.json has no version');
  const tag = opts.tag || `v${pkgVersion}`;
  const tagInfo = validateTag(tag);

  let changelogRaw;
  try {
    changelogRaw = git(repo, ['show', `${sha}:CHANGELOG.md`]);
  } catch (err) {
    throw new ReleaseError('CHANGELOG_MISSING', `CHANGELOG.md missing at ${sha}: ${err.message}`);
  }
  const notes = extractReleaseSection(changelogRaw, tagInfo.version);

  const outDir = resolveOutDir(repo, opts.out, tag, sha.slice(0, 12));
  const tagsBefore = tagRefs(repo);
  const blockers = [];

  if (tagInfo.version !== pkgVersion) {
    blockers.push({ code: 'TAG_VERSION_MISMATCH', message: `tag ${tag} != package.json version ${pkgVersion}` });
  }
  if (notes.section !== 'Unreleased' && notes.unreleased_entries > 0) {
    blockers.push({
      code: 'CHANGELOG_UNRELEASED_NOT_EMPTY',
      message: `${notes.unreleased_entries} [Unreleased] entries are not in the [${notes.section}] section`,
    });
  }
  if (tagsBefore.split('\n').some((l) => l.split(' ')[0] === `refs/tags/${tag}`)) {
    blockers.push({ code: 'TAG_EXISTS', message: `tag ${tag} already exists locally` });
  }

  const tests = runCheck(repo, outDir, ['test'], 'npm-test.log');
  tests.counts = parseTestSummary(tests.output);
  delete tests.output;
  if (tests.exit_code !== 0) blockers.push({ code: 'TESTS_EXIT_NONZERO', message: `npm test exit ${tests.exit_code}` });
  if (!tests.counts) {
    blockers.push({ code: 'TEST_SUMMARY_MISSING', message: 'no node:test summary (tests/pass/fail) in npm test output' });
  } else if (tests.counts.fail > 0 || tests.counts.cancelled > 0 || tests.counts.tests === 0) {
    blockers.push({
      code: 'TESTS_FAILED',
      message: `tests ${tests.counts.tests}, fail ${tests.counts.fail}, cancelled ${tests.counts.cancelled}`,
    });
  }

  const verify = runCheck(repo, outDir, ['run', 'verify'], 'npm-verify.log');
  delete verify.output;
  if (verify.exit_code !== 0) blockers.push({ code: 'VERIFY_FAILED', message: `npm run verify exit ${verify.exit_code}` });

  const prefix = `agentic-swe-${tagInfo.version}/`;
  const tarBuf = git(repo, [...GIT_ARCHIVE_CONFIG, 'archive', '--format=tar', `--prefix=${prefix}`, sha], 'buffer');
  const zipBuf = git(repo, [...GIT_ARCHIVE_CONFIG, 'archive', '--format=zip', `--prefix=${prefix}`, sha], 'buffer');
  if (!tarBuf || !tarBuf.length || !zipBuf || !zipBuf.length) {
    throw new ReleaseError('ARCHIVE_EMPTY', 'git archive returned no bytes');
  }
  const archives = [];
  for (const [file, format, buf] of [
    [`agentic-swe-${tag}.tar.gz`, 'tar.gz', gzipDeterministic(tarBuf)],
    [`agentic-swe-${tag}.zip`, 'zip', zipBuf],
  ]) {
    fs.writeFileSync(path.join(outDir, file), buf);
    archives.push({ file, format, bytes: buf.length, sha256: sha256(buf) });
  }
  fs.writeFileSync(path.join(outDir, 'SHA256SUMS'), formatSha256Sums(archives));

  const headAfter = String(git(repo, ['rev-parse', '--verify', 'HEAD^{commit}'])).trim();
  if (headAfter !== sha) blockers.push({ code: 'HEAD_MOVED', message: `HEAD moved from ${sha} to ${headAfter} during the run` });
  if (statusPorcelain(repo)) {
    blockers.push({ code: 'TREE_DIRTY_AFTER_CHECKS', message: 'npm test / verify left tracked or untracked changes' });
  }
  const tagsAfter = tagRefs(repo);
  if (tagsAfter !== tagsBefore) blockers.push({ code: 'TAGS_CHANGED', message: 'refs/tags changed during the run' });

  const evidence = {
    schema_version: SCHEMA_VERSION,
    kind: 'agentic-swe-release-evidence',
    mode: 'dry-run',
    status: blockers.length ? 'NOT_READY' : 'READY',
    blockers,
    tag,
    version: tagInfo.version,
    package_version: pkgVersion,
    prerelease: tagInfo.prerelease,
    npm_dist_tag: tagInfo.npm_dist_tag,
    commit: { sha, tree: treeSha },
    changelog: { section: notes.section, entries: notes.bullets },
    tests,
    verify,
    archives,
    sha256sums: 'SHA256SUMS',
    tags_unchanged: tagsAfter === tagsBefore,
    tools: {
      node: process.version,
      git: String(git(repo, ['--version'])).trim(),
      zlib: process.versions.zlib,
      platform: `${process.platform}-${process.arch}`,
    },
    generated_at: new Date().toISOString(),
  };
  fs.writeFileSync(path.join(outDir, 'RELEASE-NOTES.md'), buildReleaseNotes(evidence, notes.body));
  // The evidence file is a release asset; the local output path stays out of it.
  fs.writeFileSync(path.join(outDir, 'release-evidence.json'), `${JSON.stringify(evidence, null, 2)}\n`);
  return { ...evidence, out_dir: outDir };
}

function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`release:prepare: FAIL code=${err.code || 'ERROR'} ${err.message}`);
    console.error('usage: node scripts/release-prepare.cjs --dry-run [--tag vX.Y.Z[-rc.N]] [--out <dir>] [--repo <dir>] [--json]');
    process.exit(2);
  }
  let ev;
  try {
    ev = prepareRelease(opts);
  } catch (err) {
    const out = { ok: false, code: err.code || 'ERROR', message: err.message };
    if (opts.json) console.log(JSON.stringify(out, null, 2));
    else console.error(`release:prepare: FAIL code=${out.code} ${out.message}`);
    process.exit(1);
  }
  if (opts.json) {
    console.log(JSON.stringify(ev, null, 2));
  } else {
    console.log(`release:prepare: ${ev.status} ${ev.tag} @ ${ev.commit.sha}`);
    for (const b of ev.blockers) console.log(`  blocker ${b.code}: ${b.message}`);
    const c = ev.tests.counts;
    console.log(`  npm test: exit ${ev.tests.exit_code}${c ? ` (${c.pass} pass / ${c.fail} fail / ${c.skipped} skipped)` : ''}`);
    console.log(`  npm run verify: exit ${ev.verify.exit_code}`);
    for (const a of ev.archives) console.log(`  ${a.sha256}  ${a.file}`);
    console.log(`  out: ${ev.out_dir}`);
  }
  process.exit(ev.status === 'READY' ? 0 : 1);
}

if (require.main === module) main();

module.exports = {
  ALLOWED_GIT,
  ALLOWED_NPM,
  ReleaseError,
  assertAllowedCommand,
  extractReleaseSection,
  extractUnreleased,
  formatSha256Sums,
  gitSubcommand,
  gzipDeterministic,
  parseArgs,
  parseTestSummary,
  prepareRelease,
  validateTag,
};
