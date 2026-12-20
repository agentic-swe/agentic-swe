'use strict';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const {
  assertAllowedCommand,
  extractReleaseSection,
  extractUnreleased,
  formatSha256Sums,
  gzipDeterministic,
  parseArgs,
  parseTestSummary,
  validateTag,
} = require('../scripts/release-prepare.cjs');

const root = path.resolve(__dirname, '..');
const script = path.join(root, 'scripts', 'release-prepare.cjs');
const fixtureRepo = path.join(root, 'test', 'fixtures', 'release-prepare', 'repo');
const posixOnly = { skip: process.platform === 'win32' ? 'release:prepare is POSIX-only' : false };

const GIT_ENV = {
  GIT_AUTHOR_NAME: 'Fixture',
  GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
  GIT_AUTHOR_DATE: '2026-01-02T03:04:05Z',
  GIT_COMMITTER_NAME: 'Fixture',
  GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
  GIT_COMMITTER_DATE: '2026-01-02T03:04:05Z',
};

let scratch;

/** The fixture CHANGELOG after a version bump moved the [Unreleased] entries into `## [version]`. */
const POST_BUMP_CHANGELOG = (version) => [
  '# Changelog',
  '',
  '## [Unreleased]',
  '',
  `## [${version}] - 2026-01-03`,
  '',
  '### Changed',
  '',
  '- **Moved breaking change:** the fixture now needs a newer runtime.',
  '',
  '### Fixed',
  '',
  '- Moved bug fix entry.',
  '',
  '## [1.2.2] - 2026-01-01',
  '',
  '### Fixed',
  '',
  '- Older entry that must not appear in the release notes.',
  '',
].join('\n');

function postBump(version, extra = (s) => s) {
  return (dir) => {
    fs.writeFileSync(path.join(dir, 'CHANGELOG.md'), extra(POST_BUMP_CHANGELOG(version)));
    const p = path.join(dir, 'package.json');
    fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace('"1.2.3"', JSON.stringify(version)));
  };
}

function gitIn(cwd, args) {
  const r = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    shell: false,
    env: { PATH: process.env.PATH, HOME: scratch, ...GIT_ENV },
  });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

/**
 * Temp git repo from the committed fixture, one commit with fixed identity and
 * dates (same inputs → same commit SHA), plus a pre-existing tag.
 * @param {{ markers?: string[], mutate?: (dir: string) => void }} [opts]
 */
function makeRepo(opts = {}) {
  const dir = fs.mkdtempSync(path.join(scratch, 'repo-'));
  fs.cpSync(fixtureRepo, dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '.gitignore'), '/out-ignored/\n');
  for (const m of opts.markers || []) fs.writeFileSync(path.join(dir, m), '');
  if (opts.mutate) opts.mutate(dir);
  gitIn(dir, ['init', '-q', '-b', 'main']);
  gitIn(dir, ['add', '-A']);
  gitIn(dir, ['commit', '-q', '-m', 'fixture']);
  gitIn(dir, ['tag', 'v1.2.2']);
  return dir;
}

function which(bin) {
  for (const d of String(process.env.PATH || '').split(path.delimiter)) {
    const p = path.join(d, bin);
    try {
      fs.accessSync(p, fs.constants.X_OK);
      return p;
    } catch {
      /* next */
    }
  }
  throw new Error(`${bin} not on PATH`);
}

/** PATH shims that log every git/npm/gh argv to `log`, then exec the real binary (gh: never). */
function makeShims(log) {
  const dir = fs.mkdtempSync(path.join(scratch, 'shims-'));
  for (const bin of ['git', 'npm']) {
    const real = which(bin);
    fs.writeFileSync(
      path.join(dir, bin),
      `#!/bin/sh\nprintf '%s\\n' "${bin} $*" >> '${log}'\nexec '${real}' "$@"\n`,
      { mode: 0o755 }
    );
  }
  fs.writeFileSync(path.join(dir, 'gh'), `#!/bin/sh\nprintf '%s\\n' "gh $*" >> '${log}'\nexit 1\n`, { mode: 0o755 });
  return dir;
}

function runPrepare(args, { pathPrefix } = {}) {
  const env = {
    PATH: pathPrefix ? `${pathPrefix}${path.delimiter}${process.env.PATH}` : process.env.PATH,
    HOME: scratch,
    TMPDIR: scratch,
  };
  const r = spawnSync(process.execPath, [script, ...args, '--json'], {
    cwd: root,
    encoding: 'utf8',
    shell: false,
    env,
  });
  let json = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    json = null;
  }
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, json };
}

function outPath(name) {
  return path.join(scratch, `out-${name}-${crypto.randomUUID().slice(0, 8)}`);
}

function sha256File(p) {
  return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
}

before(() => {
  scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'release-prepare-test-')));
});

after(() => {
  if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
});

describe('AE-045a release:prepare pure helpers', () => {
  it('command allowlist refuses tag, push, gh, and npm publish paths', () => {
    for (const [cmd, args] of [
      ['git', ['tag', 'v1.0.0']],
      ['git', ['-C', '/repo', 'tag', '-a', 'v1.0.0', '-m', 'x']],
      ['git', ['-C', '/repo', '-c', 'a=b', 'push', 'origin', 'v1.0.0']],
      ['git', ['push', '--tags']],
      ['git', ['update-ref', 'refs/tags/v1.0.0', 'HEAD']],
      ['git', ['archive', '--remote=https://example.invalid/repo.git', 'HEAD']],
      ['git', ['-C', '/repo', 'archive', '--output', '/tmp/x.tar', 'HEAD']],
      ['git', ['archive', '--exec=/bin/sh', 'HEAD']],
      ['gh', ['release', 'create', 'v1.0.0']],
      ['gh', ['api', 'repos/x/y/git/refs']],
      ['npm', ['publish']],
      ['npm', ['dist-tag', 'add', 'x@1.0.0', 'latest']],
      ['npm', ['run', 'release:prepare']],
      ['npm', ['test', '--', '--foo']],
      ['sh', ['-c', 'git tag v1']],
    ]) {
      assert.throws(() => assertAllowedCommand(cmd, args), (e) => e.code === 'COMMAND_NOT_ALLOWED', `${cmd} ${args.join(' ')}`);
    }
    assertAllowedCommand('git', ['-C', '/repo', 'status', '--porcelain=v1']);
    assertAllowedCommand('git', ['-C', '/repo', '-c', 'core.autocrlf=false', 'archive', '--format=tar', 'abc']);
    assertAllowedCommand('npm', ['test']);
    assertAllowedCommand('npm', ['run', 'verify']);
  });

  it('parses node:test TAP and spec summaries; missing counts → null', () => {
    assert.deepEqual(parseTestSummary('# tests 5\n# pass 4\n# fail 0\n# skipped 1\n'), {
      tests: 5, pass: 4, fail: 0, skipped: 1, cancelled: 0, todo: 0,
    });
    assert.equal(parseTestSummary('ℹ tests 3\nℹ pass 2\nℹ fail 1\n').fail, 1);
    assert.equal(parseTestSummary('# tests 3\n# pass 3\n'), null);
    assert.equal(parseTestSummary(''), null);
    assert.equal(parseTestSummary(null), null);
  });

  it('extracts only the [Unreleased] body; missing or empty section fails closed', () => {
    const body = extractUnreleased(fs.readFileSync(path.join(fixtureRepo, 'CHANGELOG.md'), 'utf8'));
    assert.equal(body.bullets, 2);
    assert.match(body.body, /Fixture breaking change/);
    assert.doesNotMatch(body.body, /Older entry/);
    assert.throws(() => extractUnreleased('# Changelog\n\n## [1.0.0]\n- x\n'), (e) => e.code === 'CHANGELOG_UNRELEASED_MISSING');
    assert.throws(() => extractUnreleased('## [Unreleased]\n\n### Added\n\n## [1.0.0]\n- x\n'), (e) => e.code === 'CHANGELOG_UNRELEASED_EMPTY');
    assert.throws(() => extractUnreleased(''), (e) => e.code === 'CHANGELOG_UNRELEASED_MISSING');
  });

  it('uses the ## [version] section after a bump, else [Unreleased]; counts leftover [Unreleased] entries', () => {
    const pre = extractReleaseSection(fs.readFileSync(path.join(fixtureRepo, 'CHANGELOG.md'), 'utf8'), '1.2.3');
    assert.deepEqual([pre.section, pre.bullets, pre.unreleased_entries], ['Unreleased', 2, 2]);

    const post = extractReleaseSection(POST_BUMP_CHANGELOG('1.2.3'), '1.2.3');
    assert.deepEqual([post.section, post.bullets, post.unreleased_entries], ['1.2.3', 2, 0]);
    assert.match(post.body, /Moved breaking change/);
    assert.doesNotMatch(post.body, /Older entry/);

    const noUnreleased = extractReleaseSection('# Changelog\n\n## [1.2.3]\n\n- only\n', '1.2.3');
    assert.deepEqual([noUnreleased.section, noUnreleased.bullets, noUnreleased.unreleased_entries], ['1.2.3', 1, 0]);

    const leftover = extractReleaseSection(POST_BUMP_CHANGELOG('1.2.3').replace('## [Unreleased]\n', '## [Unreleased]\n\n- Late entry.\n'), '1.2.3');
    assert.equal(leftover.unreleased_entries, 1);
    assert.doesNotMatch(leftover.body, /Late entry/);
  });

  it('matches the exact version heading only and fails closed on empty or duplicate sections', () => {
    const rc = '## [Unreleased]\n\n## [4.0.0-rc.10]\n\n- ten\n\n## [4.0.0-rc.1] - 2026-12-06\n\n- one\n';
    assert.match(extractReleaseSection(rc, '4.0.0-rc.1').body, /^- one$/);
    assert.throws(() => extractReleaseSection('## [Unreleased]\n\n## [4.0.0-rc.1]\n\n- rc\n', '4.0.0'), (e) => e.code === 'CHANGELOG_UNRELEASED_EMPTY');
    assert.equal(extractReleaseSection('## [Unreleased]\n\n- x\n\n## [4x0x0]\n\n- y\n', '4.0.0').section, 'Unreleased', 'dots are literal');
    assert.throws(
      () => extractReleaseSection('## [Unreleased]\n\n## [1.2.3] - 2026-01-03\n\n### Fixed\n\n## [1.2.2]\n\n- old\n', '1.2.3'),
      (e) => e.code === 'CHANGELOG_SECTION_EMPTY'
    );
    assert.throws(
      () => extractReleaseSection('## [1.2.3]\n\n- a\n\n## [1.2.3]\n\n- b\n', '1.2.3'),
      (e) => e.code === 'CHANGELOG_SECTION_DUPLICATE'
    );
    assert.throws(
      () => extractReleaseSection('# Changelog\n\n## [1.2.2]\n\n- old\n', '1.2.3'),
      (e) => e.code === 'CHANGELOG_UNRELEASED_MISSING' && /no "## \[1\.2\.3\]" section/.test(e.message)
    );
  });

  it('accepts vX.Y.Z and vX.Y.Z-rc.N only; rc maps to npm dist-tag next', () => {
    assert.deepEqual(validateTag('v4.0.0-rc.1'), { version: '4.0.0-rc.1', prerelease: true, npm_dist_tag: 'next' });
    assert.deepEqual(validateTag('v4.0.0'), { version: '4.0.0', prerelease: false, npm_dist_tag: 'latest' });
    for (const bad of ['4.0.0', 'v4.0', 'v4.0.0-beta.1', 'v4.0.0-rc.0', 'v04.0.0', '', null, 'v4.0.0;rm']) {
      assert.throws(() => validateTag(bad), (e) => e.code === 'TAG_INVALID', String(bad));
    }
  });

  it('args fail closed on unknown flags and blank values', () => {
    assert.throws(() => parseArgs(['--publish']), (e) => e.code === 'ARG_UNKNOWN');
    assert.throws(() => parseArgs(['--tag']), (e) => e.code === 'ARG_MISSING');
    assert.throws(() => parseArgs(['--out', '  ']), (e) => e.code === 'ARG_MISSING');
    assert.throws(() => parseArgs(['--tag', '--dry-run']), (e) => e.code === 'ARG_MISSING');
    assert.deepEqual(parseArgs(['--dry-run', '--dry-run', '--tag', 'v1.0.0']).tag, 'v1.0.0');
  });

  it('gzip header is fixed and SHA256SUMS is sorted shasum format', () => {
    const a = gzipDeterministic(Buffer.from('same bytes'));
    const b = gzipDeterministic(Buffer.from('same bytes'));
    assert.deepEqual(a, b);
    assert.equal(a.readUInt32LE(4), 0);
    assert.equal(a[9], 255);
    assert.equal(
      formatSha256Sums([{ file: 'b.zip', sha256: 'bb' }, { file: 'a.tar.gz', sha256: 'aa' }]),
      'aa  a.tar.gz\nbb  b.zip\n'
    );
  });

  it('package.json exposes release:prepare as dry-run; script spawns only through the allowlist', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    assert.equal(pkg.scripts['release:prepare'], 'node scripts/release-prepare.cjs --dry-run');
    const src = fs.readFileSync(script, 'utf8');
    assert.equal((src.match(/spawnSync\(/g) || []).length, 1, 'single spawn site');
    assert.doesNotMatch(src, /shell\s*:\s*true/);
    assert.deepEqual(src.match(/require\('node:child_process'\)/g), ["require('node:child_process')"]);
    assert.match(src, /const \{ spawnSync \} = require\('node:child_process'\);/);
    assert.match(src, /minimalChildEnv\(/);
    assert.doesNotMatch(src, /require\(['"]node:(?:https?|net|dns|tls)['"]\)/);
  });
});

describe('AE-045a release:prepare --dry-run (temp repo fixture)', posixOnly, () => {
  it('produces release notes, test counts, verify result, SHA256s and the commit SHA', () => {
    const repo = makeRepo();
    const sha = gitIn(repo, ['rev-parse', 'HEAD']);
    const out = outPath('ok');
    const r = runPrepare(['--dry-run', '--repo', repo, '--out', out]);
    assert.equal(r.status, 0, r.stderr || r.stdout);
    const ev = r.json;
    assert.equal(ev.status, 'READY');
    assert.deepEqual(ev.blockers, []);
    assert.equal(ev.mode, 'dry-run');
    assert.equal(ev.tag, 'v1.2.3');
    assert.equal(ev.commit.sha, sha);
    assert.deepEqual(ev.tests.command, ['npm', 'test']);
    assert.equal(ev.tests.exit_code, 0);
    assert.deepEqual(ev.tests.counts, { tests: 4, suites: 1, pass: 3, fail: 0, cancelled: 0, skipped: 1, todo: 0 });
    assert.deepEqual(ev.verify.command, ['npm', 'run', 'verify']);
    assert.equal(ev.verify.exit_code, 0);
    assert.equal(ev.tags_unchanged, true);
    assert.deepEqual(ev.changelog, { section: 'Unreleased', entries: 2 });

    for (const f of ['RELEASE-NOTES.md', 'release-evidence.json', 'SHA256SUMS', 'npm-test.log', 'npm-verify.log']) {
      assert.ok(fs.existsSync(path.join(out, f)), f);
    }
    const written = JSON.parse(fs.readFileSync(path.join(out, 'release-evidence.json'), 'utf8'));
    assert.deepEqual(written.commit, ev.commit);
    assert.deepEqual(written.tests, ev.tests);
    assert.equal(written.out_dir, undefined, 'release asset carries no local path');
    assert.equal(ev.out_dir, out);

    const sums = fs.readFileSync(path.join(out, 'SHA256SUMS'), 'utf8');
    const lines = sums.trim().split('\n');
    assert.deepEqual(lines.map((l) => l.split('  ')[1]), ['agentic-swe-v1.2.3.tar.gz', 'agentic-swe-v1.2.3.zip']);
    for (const l of lines) {
      const [hex, file] = l.split('  ');
      assert.equal(sha256File(path.join(out, file)), hex, file);
    }

    const notes = fs.readFileSync(path.join(out, 'RELEASE-NOTES.md'), 'utf8');
    assert.match(notes, /^# Agentic SWE v1\.2\.3/);
    assert.match(notes, /Fixture breaking change/);
    assert.doesNotMatch(notes, /Older entry/);
    assert.ok(notes.includes(sha));
    assert.match(notes, /3 pass \/ 0 fail \/ 1 skipped \(of 4\)/);
    assert.match(notes, /`npm run verify`: exit 0/);
    assert.ok(notes.includes(lines[0]));
    assert.doesNotMatch(notes, /NOT READY/);

    const listing = spawnSync('tar', ['-tzf', path.join(out, 'agentic-swe-v1.2.3.tar.gz')], { encoding: 'utf8', shell: false });
    assert.equal(listing.status, 0, listing.stderr);
    assert.match(listing.stdout, /^agentic-swe-1\.2\.3\/package\.json$/m);
  });

  it('after a version bump (empty [Unreleased]) takes the notes from the ## [version] section, final and rc', () => {
    for (const [version, tag] of [['1.2.3', 'v1.2.3'], ['1.2.3-rc.1', 'v1.2.3-rc.1']]) {
      const repo = makeRepo({ mutate: postBump(version) });
      const out = outPath(`post-${version}`);
      const r = runPrepare(['--dry-run', '--repo', repo, '--tag', tag, '--out', out]);
      assert.equal(r.status, 0, r.stderr || r.stdout);
      assert.equal(r.json.status, 'READY');
      assert.deepEqual(r.json.blockers, []);
      assert.deepEqual(r.json.changelog, { section: version, entries: 2 });
      const notes = fs.readFileSync(path.join(out, 'RELEASE-NOTES.md'), 'utf8');
      assert.match(notes, /Moved breaking change/);
      assert.match(notes, /Moved bug fix entry/);
      assert.doesNotMatch(notes, /Older entry/);
      assert.doesNotMatch(notes, /^## \[/m, 'section headings are not copied into the notes');
    }
  });

  it('flags [Unreleased] entries left behind after the bump as NOT_READY', () => {
    const repo = makeRepo({ mutate: postBump('1.2.3', (s) => s.replace('## [Unreleased]\n', '## [Unreleased]\n\n- Late entry.\n')) });
    const r = runPrepare(['--dry-run', '--repo', repo, '--out', outPath('leftover')]);
    assert.equal(r.status, 1);
    assert.deepEqual(r.json.blockers.map((b) => b.code), ['CHANGELOG_UNRELEASED_NOT_EMPTY']);
    assert.deepEqual(r.json.changelog, { section: '1.2.3', entries: 2 });
  });

  it('defaults to a fresh temp out dir and accepts a git-ignored --out inside the repo', () => {
    const repo = makeRepo();
    const tmp = runPrepare(['--dry-run', '--repo', repo]);
    assert.equal(tmp.status, 0, tmp.stderr);
    assert.ok(tmp.json.out_dir.startsWith(scratch), tmp.json.out_dir);
    assert.ok(fs.existsSync(path.join(tmp.json.out_dir, 'SHA256SUMS')));

    const ignored = runPrepare(['--dry-run', '--repo', repo, '--out', path.join(repo, 'out-ignored')]);
    assert.equal(ignored.status, 0, ignored.stderr || ignored.stdout);
    assert.equal(ignored.json.status, 'READY');
    assert.equal(gitIn(repo, ['status', '--porcelain']), '');
  });

  it('refuses a dirty tree (modified, staged, or untracked) and writes nothing', () => {
    const cases = [
      ['modified', (d) => fs.appendFileSync(path.join(d, 'CHANGELOG.md'), '\nedit\n')],
      ['staged', (d) => {
        fs.writeFileSync(path.join(d, 'new.txt'), 'x');
        gitIn(d, ['add', 'new.txt']);
      }],
      ['untracked', (d) => fs.writeFileSync(path.join(d, 'stray.json'), '{}')],
    ];
    for (const [name, dirty] of cases) {
      const repo = makeRepo();
      dirty(repo);
      const out = outPath(`dirty-${name}`);
      const r = runPrepare(['--dry-run', '--repo', repo, '--out', out]);
      assert.equal(r.status, 1, name);
      assert.equal(r.json.ok, false, name);
      assert.equal(r.json.code, 'TREE_DIRTY', name);
      assert.equal(fs.existsSync(out), false, `${name}: no output dir`);
    }
  });

  it('never runs git tag/push, gh, or npm publish, and leaves refs/tags unchanged', () => {
    const repo = makeRepo();
    const tagsBefore = gitIn(repo, ['for-each-ref', '--format=%(refname) %(objectname)', 'refs/tags']);
    const log = path.join(scratch, `calls-${crypto.randomUUID().slice(0, 8)}.log`);
    const shims = makeShims(log);
    const r = runPrepare(['--dry-run', '--repo', repo, '--out', outPath('shims'), '--tag', 'v1.2.3'], { pathPrefix: shims });
    assert.equal(r.status, 0, r.stderr || r.stdout);

    const calls = fs.readFileSync(log, 'utf8').trim().split('\n');
    assert.ok(calls.some((c) => c.startsWith('git ') && / archive /.test(c)), 'shim saw git archive');
    assert.ok(calls.includes('npm test') && calls.includes('npm run verify'), calls.join('\n'));
    assert.equal(calls.filter((c) => c.startsWith('gh ')).length, 0, 'gh never invoked');
    for (const c of calls) {
      assert.doesNotMatch(c, /^git (?:-[Cc] \S+ )*(?:tag|push|update-ref|fetch|remote|commit)\b/, c);
      assert.doesNotMatch(c, /^npm (?:publish|dist-tag|deprecate|unpublish)\b/, c);
    }
    assert.equal(gitIn(repo, ['for-each-ref', '--format=%(refname) %(objectname)', 'refs/tags']), tagsBefore);
    assert.equal(gitIn(repo, ['tag', '-l']), 'v1.2.2');
  });

  it('checksums are deterministic for the same commit (re-run and rebuilt repo)', () => {
    const repoA = makeRepo();
    const repoB = makeRepo();
    assert.equal(gitIn(repoA, ['rev-parse', 'HEAD']), gitIn(repoB, ['rev-parse', 'HEAD']), 'fixture commits identical');
    const outs = [outPath('det1'), outPath('det2'), outPath('det3')];
    for (const [repo, out] of [[repoA, outs[0]], [repoA, outs[1]], [repoB, outs[2]]]) {
      const r = runPrepare(['--dry-run', '--repo', repo, '--out', out]);
      assert.equal(r.status, 0, r.stderr || r.stdout);
    }
    const sums = outs.map((o) => fs.readFileSync(path.join(o, 'SHA256SUMS'), 'utf8'));
    assert.equal(sums[0], sums[1]);
    assert.equal(sums[0], sums[2]);
    for (const f of ['agentic-swe-v1.2.3.tar.gz', 'agentic-swe-v1.2.3.zip']) {
      assert.deepEqual(fs.readFileSync(path.join(outs[0], f)), fs.readFileSync(path.join(outs[1], f)), f);
    }
  });

  it('records failing tests or verify as NOT_READY with exit 1 (failures are not hidden)', () => {
    const failTests = makeRepo({ markers: ['fail-tests'] });
    const t = runPrepare(['--dry-run', '--repo', failTests, '--out', outPath('failtests')]);
    assert.equal(t.status, 1);
    assert.equal(t.json.status, 'NOT_READY');
    assert.equal(t.json.tests.exit_code, 1);
    assert.equal(t.json.tests.counts.fail, 1);
    assert.deepEqual(t.json.blockers.map((b) => b.code), ['TESTS_EXIT_NONZERO', 'TESTS_FAILED']);
    assert.match(fs.readFileSync(path.join(t.json.out_dir, 'RELEASE-NOTES.md'), 'utf8'), /NOT READY.*TESTS_EXIT_NONZERO/);

    const failVerify = makeRepo({ markers: ['fail-verify'] });
    const v = runPrepare(['--dry-run', '--repo', failVerify, '--out', outPath('failverify')]);
    assert.equal(v.status, 1);
    assert.equal(v.json.verify.exit_code, 1);
    assert.deepEqual(v.json.blockers.map((b) => b.code), ['VERIFY_FAILED']);
    assert.match(fs.readFileSync(path.join(v.json.out_dir, 'npm-verify.log'), 'utf8'), /verify: FAIL/);

    const noSummary = makeRepo({
      mutate: (d) => fs.writeFileSync(path.join(d, 'run-tests.cjs'), "console.log('ok');\n"),
    });
    const n = runPrepare(['--dry-run', '--repo', noSummary, '--out', outPath('nosummary')]);
    assert.equal(n.status, 1);
    assert.equal(n.json.tests.counts, null);
    assert.deepEqual(n.json.blockers.map((b) => b.code), ['TEST_SUMMARY_MISSING']);
  });

  it('flags a tree dirtied by the checks, an existing tag, and a tag/version mismatch', () => {
    const dirtied = makeRepo({ markers: ['dirty-tests'] });
    const d = runPrepare(['--dry-run', '--repo', dirtied, '--out', outPath('dirtied')]);
    assert.equal(d.status, 1);
    assert.deepEqual(d.json.blockers.map((b) => b.code), ['TREE_DIRTY_AFTER_CHECKS']);

    const existing = makeRepo({
      mutate: (dir) => {
        const p = path.join(dir, 'package.json');
        fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace('"1.2.3"', '"1.2.2"'));
      },
    });
    const e = runPrepare(['--dry-run', '--repo', existing, '--out', outPath('exists')]);
    assert.equal(e.status, 1);
    // v1.2.2 already has a CHANGELOG section, so the fixture's [Unreleased] entries are also flagged.
    assert.deepEqual(e.json.blockers.map((b) => b.code), ['CHANGELOG_UNRELEASED_NOT_EMPTY', 'TAG_EXISTS']);
    assert.equal(e.json.tags_unchanged, true);

    const mismatch = makeRepo();
    const m = runPrepare(['--dry-run', '--repo', mismatch, '--out', outPath('mismatch'), '--tag', 'v4.0.0-rc.1']);
    assert.equal(m.status, 1);
    assert.deepEqual(m.json.blockers.map((b) => b.code), ['TAG_VERSION_MISMATCH']);
    assert.equal(m.json.npm_dist_tag, 'next');
  });

  it('fails closed on missing inputs and unsafe output dirs', () => {
    const noChangelog = makeRepo({ mutate: (d) => fs.rmSync(path.join(d, 'CHANGELOG.md')) });
    assert.equal(runPrepare(['--dry-run', '--repo', noChangelog]).json.code, 'CHANGELOG_MISSING');

    const emptyUnreleased = makeRepo({
      mutate: (d) => fs.writeFileSync(path.join(d, 'CHANGELOG.md'), '# Changelog\n\n## [Unreleased]\n\n## [1.2.2]\n\n- old\n'),
    });
    assert.equal(runPrepare(['--dry-run', '--repo', emptyUnreleased]).json.code, 'CHANGELOG_UNRELEASED_EMPTY');

    const emptySection = makeRepo({
      mutate: (d) => fs.writeFileSync(path.join(d, 'CHANGELOG.md'), '# Changelog\n\n## [Unreleased]\n\n## [1.2.3] - 2026-01-03\n\n## [1.2.2]\n\n- old\n'),
    });
    assert.equal(runPrepare(['--dry-run', '--repo', emptySection]).json.code, 'CHANGELOG_SECTION_EMPTY');

    const noVersion = makeRepo({
      mutate: (d) => fs.writeFileSync(path.join(d, 'package.json'), '{"name":"x","scripts":{}}\n'),
    });
    assert.equal(runPrepare(['--dry-run', '--repo', noVersion]).json.code, 'PACKAGE_VERSION_MISSING');

    const noPkg = makeRepo({ mutate: (d) => fs.rmSync(path.join(d, 'package.json')) });
    assert.equal(runPrepare(['--dry-run', '--repo', noPkg]).json.code, 'PACKAGE_JSON_MISSING');

    const repo = makeRepo();
    assert.equal(runPrepare(['--repo', repo]).json.code, 'DRY_RUN_REQUIRED');
    assert.equal(runPrepare(['--dry-run', '--repo', repo, '--tag', 'v1.2.3-beta']).json.code, 'TAG_INVALID');
    assert.equal(runPrepare(['--dry-run', '--repo', path.join(scratch, 'nope')]).json.code, 'REPO_MISSING');
    const notRepo = fs.mkdtempSync(path.join(scratch, 'plain-'));
    assert.equal(runPrepare(['--dry-run', '--repo', notRepo]).json.code, 'REPO_MISSING');

    const unignored = path.join(repo, 'evidence-out');
    assert.equal(runPrepare(['--dry-run', '--repo', repo, '--out', unignored]).json.code, 'OUT_NOT_IGNORED');
    assert.equal(fs.existsSync(unignored), false);
    assert.equal(runPrepare(['--dry-run', '--repo', repo, '--out', repo]).json.code, 'OUT_NOT_EMPTY');

    const full = outPath('full');
    fs.mkdirSync(full);
    fs.writeFileSync(path.join(full, 'stale.txt'), 'old');
    assert.equal(runPrepare(['--dry-run', '--repo', repo, '--out', full]).json.code, 'OUT_NOT_EMPTY');

    const usage = runPrepare(['--dry-run', '--publish']);
    assert.equal(usage.status, 2);
    assert.match(usage.stderr, /ARG_UNKNOWN/);
  });
});

describe('AE-045a release policy docs', () => {
  const checklist = fs.readFileSync(path.join(root, 'docs', 'RELEASE-CHECKLIST.md'), 'utf8');
  const publishing = fs.readFileSync(path.join(root, 'docs', 'PUBLISHING.md'), 'utf8');

  it('RELEASE-CHECKLIST states the 4.0.0 rc sequence, roles, evidence and SHA256SUMS', () => {
    for (const needle of [
      'v4.0.0-rc.1',
      '`next`',
      'npm run release:prepare',
      'SHA256SUMS',
      '--draft',
      'Publish',
      '>=22.13',
      'HUMAN_APPROVAL_REQUIRED',
      'node:sqlite',
      'Rollback',
    ]) {
      assert.ok(checklist.includes(needle), needle);
    }
    assert.doesNotMatch(checklist, /agentic-swe-site\/blob\/main\/src\/content\/docs\/release-checklist/);
  });

  it('PUBLISHING does not tell maintainers to push tags or npm publish by hand', () => {
    assert.doesNotMatch(publishing, /git push origin v/);
    assert.doesNotMatch(publishing, /^git tag /m);
    assert.doesNotMatch(publishing, /^npm publish/m);
    assert.match(publishing, /RELEASE-CHECKLIST\.md/);
  });
});
