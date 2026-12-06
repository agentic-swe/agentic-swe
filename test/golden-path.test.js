'use strict';

/**
 * AE-043c: the engine side of docs/golden-path.md, scripted end to end in an isolated HOME.
 *
 * install.sh (archive of this checkout, checksum verified) → setup --host codex → doctor →
 * work init → transitions with fixture artifacts → human gate → receipt + receipt verify.
 *
 * No network: the archive is served over file://, and a fake `npm` copies this checkout's
 * node_modules instead of downloading. Codex is configured because its setup path writes files
 * only (the Claude Code path shells out to the `claude` CLI, which contacts GitHub).
 * The coding step a host agent performs is not automated (PD-9): the test applies a recorded fix.
 */

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { describe, it, before, after } = require('node:test');

const ROOT = path.resolve(__dirname, '..');
const FIXTURES = path.join(__dirname, 'fixtures', 'golden-path');
const DEMO = path.join(ROOT, 'examples', 'golden-path-demo');
const WORK_ID = 'golden-path-demo';
const LEAN_PATH = [
  'initialized',
  'feasibility',
  'lean-track-check',
  'lean-track-implementation',
  'validation',
  'pr-creation',
  'approval-wait',
  'completed',
];

/**
 * Files in this checkout's git index (working-tree contents), minus the test tree. Untracked files
 * are left out because other suites create and delete scratch files in the repo while this runs;
 * `git add` a new file to include it.
 */
function checkoutFiles() {
  const r = spawnSync('git', ['-C', ROOT, 'ls-files', '-z', '--cached'], {
    encoding: 'utf8',
  });
  if (r.status !== 0) return null;
  return r.stdout
    .split('\0')
    .filter(Boolean)
    .filter((f) => !f.startsWith('test/'))
    .filter((f) => {
      try {
        return fs.lstatSync(path.join(ROOT, f)).isFile();
      } catch {
        return false;
      }
    });
}

/** Archive the checkout under one top-level directory, as install.sh expects (--strip-components=1). */
function packCheckout(work) {
  const files = checkoutFiles();
  if (!files) return null;
  const stage = path.join(work, 'stage');
  fs.mkdirSync(stage);
  fs.symlinkSync(ROOT, path.join(stage, 'agentic-swe'), 'dir');
  const list = path.join(work, 'files.txt');
  fs.writeFileSync(list, `${files.map((f) => `agentic-swe/${f}`).join('\n')}\n`);
  const archive = path.join(work, 'agentic-swe-local.tar.gz');
  const r = spawnSync('tar', ['-czf', archive, '-C', stage, '-T', list], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const sha256 = crypto.createHash('sha256').update(fs.readFileSync(archive)).digest('hex');
  return { archive, sha256 };
}

describe('golden path (engine side, isolated HOME)', {
  skip: process.platform === 'win32' ? 'install.sh is the Unix installer; Windows uses install.ps1' : false,
  timeout: 300_000,
}, () => {
  let work;
  let home;
  let project;
  let installDir;
  let cli;
  let workDir;
  let env;
  let packed;

  const run = (file, args, opts = {}) =>
    spawnSync(file, args, { encoding: 'utf8', env, input: '', ...opts });
  const swe = (args, opts = {}) => run(cli, args, { cwd: project, ...opts });
  const transition = (to, reason, evidence) => {
    const args = ['work', 'transition', '--work-dir', workDir, '--to', to, '--actor', 'hypervisor', '--reason', reason, '--json'];
    if (evidence) args.push('--evidence', evidence);
    return swe(args);
  };
  const currentState = () => JSON.parse(fs.readFileSync(path.join(workDir, 'state.json'), 'utf8')).current_state;
  const writeArtifact = (name) => fs.copyFileSync(path.join(FIXTURES, 'artifacts', name), path.join(workDir, name));
  const demoTest = () => run(process.execPath, ['test/counter.test.js'], { cwd: project });

  before(() => {
    work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agentic-swe-golden-')));
    home = path.join(work, 'home');
    project = path.join(work, WORK_ID);
    installDir = path.join(home, '.local', 'share', 'agentic-swe');
    cli = path.join(home, '.local', 'bin', 'agentic-swe');
    workDir = path.join(project, '.worklogs', WORK_ID);
    fs.mkdirSync(home);

    const fakeBin = path.join(work, 'fake-bin');
    fs.mkdirSync(fakeBin);
    fs.writeFileSync(
      path.join(fakeBin, 'npm'),
      [
        '#!/bin/sh',
        '# Offline stand-in for `npm install`: copy the checkout\'s node_modules into the target.',
        'dest="$PWD"',
        'while [ $# -gt 0 ]; do',
        '  if [ "$1" = "--prefix" ]; then dest="$2"; shift; fi',
        '  shift',
        'done',
        'rm -rf "$dest/node_modules" && cp -R "$GOLDEN_PATH_NODE_MODULES" "$dest/node_modules"',
        '',
      ].join('\n'),
      { mode: 0o755 },
    );

    env = {
      HOME: home,
      PATH: [fakeBin, path.dirname(process.execPath), process.env.PATH].join(path.delimiter),
      TMPDIR: work,
      LANG: 'C',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'Ada Human',
      GIT_AUTHOR_EMAIL: 'ada@example.com',
      GIT_COMMITTER_NAME: 'Ada Human',
      GIT_COMMITTER_EMAIL: 'ada@example.com',
      GOLDEN_PATH_NODE_MODULES: path.join(ROOT, 'node_modules'),
    };

    packed = packCheckout(work);
    assert.ok(packed, `git ls-files failed in ${ROOT}; run from a git checkout`);

    fs.cpSync(DEMO, project, { recursive: true });
    for (const args of [['init', '-q'], ['add', '-A'], ['commit', '-q', '-m', 'chore: golden-path-demo scaffold']]) {
      const r = run('git', args, { cwd: project });
      assert.equal(r.status, 0, r.stderr);
    }
  });

  after(() => {
    if (work) fs.rmSync(work, { recursive: true, force: true });
  });

  it('installs from this checkout with a verified SHA-256', () => {
    const r = run('bash', [path.join(ROOT, 'install.sh')], {
      cwd: work,
      env: {
        ...env,
        AGENTIC_SWE_REF: 'local-checkout',
        AGENTIC_SWE_ARCHIVE_URL: `file://${packed.archive}`,
        AGENTIC_SWE_SHA256: packed.sha256,
        AGENTIC_SWE_HOME: installDir,
        AGENTIC_SWE_BIN_DIR: path.dirname(cli),
      },
    });
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.match(r.stdout, new RegExp(`Verified SHA-256 ${packed.sha256}`));
    assert.doesNotMatch(r.stderr, /not verified/);
    const version = swe(['version'], { cwd: work });
    assert.equal(version.status, 0, version.stderr);
    assert.equal(version.stdout.trim(), JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version);
    assert.equal(fs.realpathSync(swe(['path'], { cwd: work }).stdout.trim()), installDir);
  });

  it('setup --host codex configures the project from the installed pack', () => {
    const r = swe(['setup', '--host', 'codex', '--target', project, '--yes']);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.match(r.stdout, /configured for: codex/);
    for (const rel of ['CLAUDE.md', 'AGENTS.md', '.codex/hooks.json', '.agentic-swe/install-state.json', '.agentic-swe/phases']) {
      assert.ok(fs.existsSync(path.join(project, rel)), `${rel} missing after setup`);
    }
    assert.match(fs.readFileSync(path.join(project, '.gitignore'), 'utf8'), /^\.worklogs\/$/m);
  });

  it('doctor passes every check, with the install manifest and Codex detected', () => {
    fs.mkdirSync(path.join(home, '.codex'), { recursive: true });
    const r = swe(['doctor', '--target', project, '--json']);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const report = JSON.parse(r.stdout);
    assert.equal(report.ok, true);
    const failing = report.checks.filter((c) => !c.ok).map((c) => c.code);
    assert.deepEqual(failing, []);
    assert.ok(report.hosts.includes('codex'), JSON.stringify(report.hosts));
    assert.equal(report.manifest.present, true);
    const packRoot = report.checks.find((c) => c.code === 'DOCTOR_PACK_ROOT');
    assert.equal(fs.realpathSync(packRoot.detail), installDir);
  });

  it('work init starts a lean work item', () => {
    assert.notEqual(demoTest().status, 0, 'golden-path-demo must fail before the fix');
    const r = swe(['work', 'init', '--id', WORK_ID, '--task', 'Fix countItems in src/counter.js so npm test passes', '--work-root', project, '--budget-profile', 'lean', '--json']);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.equal(fs.realpathSync(JSON.parse(r.stdout).workDir), workDir);
    const state = JSON.parse(fs.readFileSync(path.join(workDir, 'state.json'), 'utf8'));
    assert.equal(state.current_state, 'initialized');
    assert.equal(state.pipeline.track, 'lean');
  });

  it('walks the lean track to approval-wait with fixture artifacts', () => {
    const step = (to, evidence) => {
      const r = transition(to, `golden path: ${to}`, evidence);
      assert.equal(r.status, 0, `${to}: ${r.stderr}${r.stdout}`);
      assert.equal(JSON.parse(r.stdout).current_state, to);
    };

    step('feasibility');
    writeArtifact('feasibility.md');
    step('lean-track-check', 'feasibility.md');
    writeArtifact('lean-track-check.md');
    step('lean-track-implementation', 'lean-track-check.md');

    // The host agent's edit, replaced by a recorded fix (PD-9: coding is not automated here).
    fs.copyFileSync(path.join(FIXTURES, 'counter.fixed.js'), path.join(project, 'src', 'counter.js'));
    writeArtifact('implementation.md');
    writeArtifact('review-pass.md');
    step('validation', 'implementation.md');

    const refused = transition('pr-creation', 'no validation evidence yet');
    assert.notEqual(refused.status, 0, 'validation → pr-creation must require validation-results.md');
    assert.equal(JSON.parse(refused.stdout).ok, false);
    assert.equal(currentState(), 'validation');

    const green = demoTest();
    assert.equal(green.status, 0, green.stderr);
    fs.writeFileSync(
      path.join(workDir, 'validation-results.md'),
      `# Validation — ${WORK_ID}\n\n- Command: \`node test/counter.test.js\`\n- Exit code: ${green.status}\n`,
    );
    step('pr-creation', 'validation-results.md');
    writeArtifact('cicd.md');
    writeArtifact('pr-link.txt');
    step('approval-wait', 'cicd.md');
  });

  it('stops at approval-wait until a human approves', () => {
    const agent = transition('completed', 'agent tries to close');
    assert.equal(agent.status, 1);
    assert.equal(JSON.parse(agent.stdout).code, 'HUMAN_APPROVAL_REQUIRED');

    const noTty = swe(['work', 'approve', '--work-dir', workDir, '--decision', 'approved', '--json']);
    assert.equal(noTty.status, 3, noTty.stderr + noTty.stdout);
    assert.equal(JSON.parse(noTty.stdout).code, 'AGENT_CONTEXT');
    assert.equal(currentState(), 'approval-wait');
    assert.equal(fs.existsSync(path.join(workDir, 'approval-record.json')), false);

    // Stand-in for the human: `work approve` calls recordApproval after its TTY prompt.
    const { recordApproval } = require(path.join(installDir, 'scripts', 'lib', 'work-engine', 'record-approval.cjs'));
    const r = recordApproval({
      workDir,
      pluginRoot: installDir,
      decision: 'approved',
      identity: { name: 'Ada Human', email: 'ada@example.com', os_user: 'ada', actor: 'user:ada@example.com' },
      risk: { ok: true, level: 'none', counts: {}, flags: [] },
    });
    assert.equal(r.ok, true, r.message);
    assert.equal(currentState(), 'completed');
  });

  it('renders a receipt for the completed item and verifies its journal', () => {
    const md = swe(['receipt', '--work-dir', workDir]);
    assert.equal(md.status, 0, md.stderr);
    assert.match(md.stdout, new RegExp(`^# /work ${WORK_ID}`, 'm'));
    assert.match(md.stdout, /\| Status \| completed \|/);
    assert.match(md.stdout, /\| Track \| lean \|/);
    for (let i = 1; i < LEAN_PATH.length; i += 1) {
      assert.ok(md.stdout.includes(`${LEAN_PATH[i - 1]} → ${LEAN_PATH[i]}`), `receipt lacks ${LEAN_PATH[i - 1]} → ${LEAN_PATH[i]}`);
    }
    assert.match(md.stdout, /## Human gates respected/);

    const json = JSON.parse(swe(['receipt', '--work-dir', workDir, '--format', 'json']).stdout);
    assert.equal(json.workId, WORK_ID);

    const verify = swe(['receipt', 'verify', '--work-dir', workDir]);
    assert.equal(verify.status, 0, verify.stderr + verify.stdout);
    const result = JSON.parse(verify.stdout);
    assert.equal(result.ok, true);
    assert.equal(result.integrity, 'verified');
  });
});
