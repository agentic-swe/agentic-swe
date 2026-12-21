'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const {
  parseUnifiedDiff,
  computeRiskFlags,
  collectRiskFlags,
  DIFF_ARGS,
} = require('../scripts/lib/approval/risk-flags.cjs');

const fixtures = path.join(__dirname, 'fixtures', 'approval');
const riskyDiff = fs.readFileSync(path.join(fixtures, 'risky.diff'), 'utf8');
const manifests = {
  'package.json': {
    before: fs.readFileSync(path.join(fixtures, 'package.before.json'), 'utf8'),
    after: fs.readFileSync(path.join(fixtures, 'package.after.json'), 'utf8'),
  },
};

function flagsOf(result, kind) {
  return result.flags.filter((f) => f.kind === kind);
}

describe('approval risk flags', () => {
  it('parses files, statuses and mode changes from a unified diff', () => {
    const files = parseUnifiedDiff(riskyDiff);
    assert.deepEqual(
      files.map((f) => f.path),
      [
        'src/auth/session.js',
        '.github/workflows/ci.yml',
        'scripts/deploy.sh',
        'agents/developer-agent.md',
        'package.json',
        'requirements.txt',
        'README.md',
      ]
    );
    const deploy = files.find((f) => f.path === 'scripts/deploy.sh');
    assert.equal(deploy.oldMode, '100644');
    assert.equal(deploy.newMode, '100755');
    const session = files.find((f) => f.path === 'src/auth/session.js');
    assert.equal(session.status, 'modified');
    assert.deepEqual(session.added, ['const SKIP_CHECK = true;', 'module.exports = { TTL, SKIP_CHECK };']);
  });

  it('flags security-sensitive paths', () => {
    const r = computeRiskFlags(parseUnifiedDiff(riskyDiff), { manifests });
    const paths = flagsOf(r, 'security_sensitive_path').map((f) => f.path);
    assert.ok(paths.includes('src/auth/session.js'));
    assert.ok(paths.includes('.github/workflows/ci.yml'));
    assert.ok(!paths.includes('README.md'));
  });

  it('flags new dependencies but not version bumps', () => {
    const r = computeRiskFlags(parseUnifiedDiff(riskyDiff), { manifests });
    const deps = flagsOf(r, 'new_dependency').map((f) => f.detail);
    assert.ok(deps.some((d) => d.includes('left-pad')), JSON.stringify(deps));
    assert.ok(deps.some((d) => d.includes('pyyaml')), JSON.stringify(deps));
    assert.ok(!deps.some((d) => d.includes('ajv')), 'ajv bump must not be flagged');
    assert.ok(!deps.some((d) => d.includes('requests')), 'requests bump must not be flagged');
  });

  it('flags permission changes (exec bit, workflow permissions, agent tools)', () => {
    const r = computeRiskFlags(parseUnifiedDiff(riskyDiff), { manifests });
    const perm = flagsOf(r, 'permission_change').map((f) => f.path);
    assert.ok(perm.includes('scripts/deploy.sh'));
    assert.ok(perm.includes('.github/workflows/ci.yml'));
    assert.ok(perm.includes('agents/developer-agent.md'));
    assert.equal(r.level, 'high');
    assert.equal(r.counts.permission_change, perm.length);
  });

  it('reports level none for a benign diff', () => {
    const benign = riskyDiff.slice(riskyDiff.indexOf('diff --git a/README.md'));
    const r = computeRiskFlags(parseUnifiedDiff(benign));
    assert.equal(r.level, 'none');
    assert.equal(r.flags.length, 0);
  });

  it('treats a newly added package.json as all-new dependencies', () => {
    const diff = [
      'diff --git a/package.json b/package.json',
      'new file mode 100644',
      '--- /dev/null',
      '+++ b/package.json',
      '@@ -0,0 +1,3 @@',
      '+{',
      '+  "dependencies": { "express": "^4.0.0" }',
      '+}',
      '',
    ].join('\n');
    const r = computeRiskFlags(parseUnifiedDiff(diff), {
      manifests: { 'package.json': { before: null, after: '{"dependencies":{"express":"^4.0.0"}}' } },
    });
    assert.deepEqual(flagsOf(r, 'new_dependency').map((f) => f.detail), ['express (dependencies)']);
  });

  it('collectRiskFlags reads a real git range', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'asi09-git-'));
    const git = (...a) => {
      const r = spawnSync('git', a, { cwd: tmp, encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr);
      return r.stdout.trim();
    };
    try {
      git('init', '-q');
      git('config', 'user.email', 't@example.com');
      git('config', 'user.name', 'T');
      fs.copyFileSync(path.join(fixtures, 'package.before.json'), path.join(tmp, 'package.json'));
      git('add', '.');
      git('commit', '-qm', 'base');
      const base = git('rev-parse', 'HEAD');
      fs.copyFileSync(path.join(fixtures, 'package.after.json'), path.join(tmp, 'package.json'));
      fs.mkdirSync(path.join(tmp, 'src', 'auth'), { recursive: true });
      fs.writeFileSync(path.join(tmp, 'src', 'auth', 'token.js'), 'module.exports = 1;\n');
      git('add', '.');
      git('commit', '-qm', 'change');
      const r = collectRiskFlags({ cwd: tmp, base });
      assert.equal(r.ok, true, r.message);
      assert.deepEqual(flagsOf(r, 'new_dependency').map((f) => f.detail), ['left-pad (dependencies)']);
      assert.deepEqual(flagsOf(r, 'security_sensitive_path').map((f) => f.path), ['src/auth/token.js']);
      assert.equal(r.base, base);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  describe('diff prefix configuration does not hide flags', () => {
    const configs = {
      'diff.noprefix=true': [['diff.noprefix', 'true']],
      'diff.mnemonicPrefix=true': [['diff.mnemonicPrefix', 'true']],
      'custom diff.srcPrefix/dstPrefix': [['diff.srcPrefix', 'before/'], ['diff.dstPrefix', 'after/']],
      'noprefix + mnemonicPrefix + color.diff=always + renames=copies': [
        ['diff.noprefix', 'true'],
        ['diff.mnemonicPrefix', 'true'],
        ['color.diff', 'always'],
        ['diff.renames', 'copies'],
      ],
    };

    for (const [label, settings] of Object.entries(configs)) {
      it(`collectRiskFlags still flags a CI workflow change with ${label}`, () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'asi09-prefix-'));
        const git = (...a) => {
          const r = spawnSync('git', a, { cwd: tmp, encoding: 'utf8' });
          assert.equal(r.status, 0, r.stderr);
          return r.stdout.trim();
        };
        try {
          git('init', '-q');
          git('config', 'user.email', 't@example.com');
          git('config', 'user.name', 'T');
          fs.mkdirSync(path.join(tmp, '.github', 'workflows'), { recursive: true });
          fs.writeFileSync(path.join(tmp, '.github', 'workflows', 'ci.yml'), 'name: ci\non: push\n');
          fs.writeFileSync(path.join(tmp, 'README.md'), 'hi\n');
          git('add', '.');
          git('commit', '-qm', 'base');
          const base = git('rev-parse', 'HEAD');
          for (const [k, v] of settings) git('config', k, v);
          fs.writeFileSync(path.join(tmp, '.github', 'workflows', 'ci.yml'), 'name: ci\non: push\npermissions:\n  contents: write\n');
          fs.writeFileSync(path.join(tmp, 'README.md'), 'hello\n');
          git('add', '.');
          git('commit', '-qm', 'change');
          const r = collectRiskFlags({ cwd: tmp, base });
          assert.equal(r.ok, true, r.message);
          assert.equal(r.files_changed, 2);
          assert.deepEqual(flagsOf(r, 'security_sensitive_path').map((f) => f.path), ['.github/workflows/ci.yml']);
          assert.ok(flagsOf(r, 'permission_change').some((f) => f.path === '.github/workflows/ci.yml'));
        } finally {
          fs.rmSync(tmp, { recursive: true, force: true });
        }
      });
    }

    it('collectRiskFlags honours diff.noprefix set in the global config too', () => {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'asi09-global-'));
      const globalCfg = path.join(tmp, 'gitconfig');
      fs.writeFileSync(globalCfg, '[diff]\n\tnoprefix = true\n');
      const repo = path.join(tmp, 'repo');
      fs.mkdirSync(repo);
      const env = { ...process.env, GIT_CONFIG_GLOBAL: globalCfg, GIT_CONFIG_NOSYSTEM: '1' };
      const git = (...a) => {
        const r = spawnSync('git', a, { cwd: repo, encoding: 'utf8', env });
        assert.equal(r.status, 0, r.stderr);
        return r.stdout.trim();
      };
      const saved = { g: process.env.GIT_CONFIG_GLOBAL, s: process.env.GIT_CONFIG_NOSYSTEM };
      try {
        git('init', '-q');
        git('config', 'user.email', 't@example.com');
        git('config', 'user.name', 'T');
        fs.writeFileSync(path.join(repo, 'a.txt'), '1\n');
        git('add', '.');
        git('commit', '-qm', 'base');
        const base = git('rev-parse', 'HEAD');
        fs.mkdirSync(path.join(repo, '.github', 'workflows'), { recursive: true });
        fs.writeFileSync(path.join(repo, '.github', 'workflows', 'release.yml'), 'name: r\n');
        git('add', '.');
        git('commit', '-qm', 'wf');
        // Sanity: the raw user config really does strip the prefixes.
        assert.match(git('diff', base, 'HEAD'), /^diff --git \.github\/workflows\/release\.yml \.github\/workflows\/release\.yml/m);
        process.env.GIT_CONFIG_GLOBAL = globalCfg;
        process.env.GIT_CONFIG_NOSYSTEM = '1';
        const r = collectRiskFlags({ cwd: repo, base });
        assert.equal(r.ok, true, r.message);
        assert.deepEqual(flagsOf(r, 'security_sensitive_path').map((f) => f.path), ['.github/workflows/release.yml']);
      } finally {
        for (const [k, v] of [['GIT_CONFIG_GLOBAL', saved.g], ['GIT_CONFIG_NOSYSTEM', saved.s]]) {
          if (v === undefined) delete process.env[k];
          else process.env[k] = v;
        }
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    });

    it('DIFF_ARGS pins prefixes and disables external diff, textconv and color', () => {
      for (const a of ['--src-prefix=a/', '--dst-prefix=b/', '--no-ext-diff', '--no-textconv', '--no-color']) {
        assert.ok(DIFF_ARGS.includes(a), `missing ${a}`);
      }
      assert.ok(DIFF_ARGS.join(' ').includes('diff.noprefix=false'));
    });

    it('parseUnifiedDiff reads prefix-less headers (diff.noprefix=true)', () => {
      const diff = [
        'diff --git .github/workflows/ci.yml .github/workflows/ci.yml',
        'index 111..222 100644',
        '--- .github/workflows/ci.yml',
        '+++ .github/workflows/ci.yml',
        '@@ -1 +1,2 @@',
        ' name: ci',
        '+permissions: write-all',
        'diff --git scripts/deploy.sh scripts/deploy.sh',
        'old mode 100644',
        'new mode 100755',
        'diff --git new.txt new.txt',
        'new file mode 100644',
        '--- /dev/null',
        '+++ new.txt',
        '@@ -0,0 +1 @@',
        '+x',
        '',
      ].join('\n');
      const files = parseUnifiedDiff(diff);
      assert.deepEqual(files.map((f) => f.path), ['.github/workflows/ci.yml', 'scripts/deploy.sh', 'new.txt']);
      assert.equal(files[2].status, 'added');
      assert.deepEqual(files[0].added, ['permissions: write-all']);
      assert.equal(computeRiskFlags(files).flags.some((f) => f.kind === 'security_sensitive_path'), true);
    });

    it('parseUnifiedDiff reads mnemonic prefixes (c/ w/ i/ o/)', () => {
      const diff = [
        'diff --git c/.github/workflows/ci.yml w/.github/workflows/ci.yml',
        '--- c/.github/workflows/ci.yml',
        '+++ w/.github/workflows/ci.yml',
        '@@ -1 +1 @@',
        '-a',
        '+b',
        '',
      ].join('\n');
      const [f] = parseUnifiedDiff(diff);
      assert.equal(f.path, '.github/workflows/ci.yml');
      assert.equal(f.oldPath, '.github/workflows/ci.yml');
    });

    it('parseUnifiedDiff does not strip a real top-level a/ or b/ directory when prefix-less', () => {
      const diff = 'diff --git a/x.js a/x.js\n--- a/x.js\n+++ a/x.js\n@@ -1 +1 @@\n-1\n+2\n';
      assert.equal(parseUnifiedDiff(diff)[0].path, 'a/x.js');
    });

    it('parseUnifiedDiff takes rename paths from rename lines (with and without prefixes)', () => {
      for (const [from, to] of [['a/old/ci.yml', 'b/new/ci.yml'], ['old/ci.yml', 'new/ci.yml']]) {
        const diff = [`diff --git ${from} ${to}`, 'similarity index 100%', 'rename from old/ci.yml', 'rename to new/ci.yml', ''].join('\n');
        const [f] = parseUnifiedDiff(diff);
        assert.equal(f.status, 'renamed');
        assert.equal(f.oldPath, 'old/ci.yml');
        assert.equal(f.path, 'new/ci.yml');
      }
    });

    it('parseUnifiedDiff handles quoted paths and paths with spaces', () => {
      const quoted = 'diff --git "a/we\\"ird\\\\name.txt" "b/we\\"ird\\\\name.txt"\n--- "a/we\\"ird\\\\name.txt"\n+++ "b/we\\"ird\\\\name.txt"\n@@ -1 +1 @@\n-1\n+2\n';
      assert.equal(parseUnifiedDiff(quoted)[0].path, 'we"ird\\name.txt');
      const spaced = 'diff --git a/my dir/ci file.yml b/my dir/ci file.yml\n@@ -1 +1 @@\n-1\n+2\n';
      assert.equal(parseUnifiedDiff(spaced)[0].path, 'my dir/ci file.yml');
      const spacedNoPrefix = 'diff --git my dir/ci file.yml my dir/ci file.yml\n@@ -1 +1 @@\n-1\n+2\n';
      assert.equal(parseUnifiedDiff(spacedNoPrefix)[0].path, 'my dir/ci file.yml');
    });

    it('parseUnifiedDiff tolerates CRLF line endings', () => {
      const diff = 'diff --git a/x b/x\r\nnew file mode 100644\r\n@@ -0,0 +1 @@\r\n+x\r\n';
      const [f] = parseUnifiedDiff(diff);
      assert.equal(f.path, 'x');
      assert.equal(f.status, 'added');
    });
  });

  it('collectRiskFlags fails cleanly on an unknown base', () => {
    const r = collectRiskFlags({ cwd: os.tmpdir(), base: 'no-such-ref-xyz' });
    assert.equal(r.ok, false);
    assert.equal(r.code, 'GIT_DIFF_FAILED');
  });
});
