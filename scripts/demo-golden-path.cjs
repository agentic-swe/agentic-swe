#!/usr/bin/env node
'use strict';

/**
 * AE-046d: recorded golden-path demo, reproduced from committed fixtures.
 *
 * Runs install → setup → doctor → work init → lean-track transitions → human gate → receipt in a
 * throwaway HOME, offline, and writes a normalized transcript plus an asciinema v2 cast derived
 * from it. Same flow as test/golden-path.test.js (AE-043c) and the same fixtures
 * (test/fixtures/golden-path/, examples/golden-path-demo/).
 *
 * Offline: install.sh downloads a file:// archive of this checkout's git index (checksum
 * verified) and a stand-in `npm` copies this checkout's node_modules. Two steps are stand-ins and
 * the transcript says so: the coding step (a recorded fix; PD-9) and the person answering the
 * `work approve` terminal prompt (record-approval.cjs with a fixed identity).
 *
 * Usage:
 *   node scripts/demo-golden-path.cjs            # print the transcript
 *   node scripts/demo-golden-path.cjs --write    # regenerate docs/launch/demo/golden-path.{transcript.txt,cast}
 *   node scripts/demo-golden-path.cjs --check    # exit 1 if the committed files differ
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { minimalChildEnv } = require('./lib/shared/child-env.cjs');

const ROOT = path.resolve(__dirname, '..');
const FIXTURES = path.join(ROOT, 'test', 'fixtures', 'golden-path');
const DEMO_PROJECT = path.join(ROOT, 'examples', 'golden-path-demo');
const OUT_DIR = path.join(ROOT, 'docs', 'launch', 'demo');
const TRANSCRIPT_PATH = path.join(OUT_DIR, 'golden-path.transcript.txt');
const CAST_PATH = path.join(OUT_DIR, 'golden-path.cast');
const WORK_ID = 'golden-path-demo';
const WORK_DIR_REL = `.worklogs/${WORK_ID}`;
const TASK = 'Fix countItems in src/counter.js so npm test passes';
const HUMAN = Object.freeze({ name: 'Ada Human', email: 'ada@example.com', os_user: 'ada', actor: 'user:ada@example.com' });

const CAST_WIDTH = 100;
const CAST_HEIGHT = 32;

function fail(message) {
  const err = new Error(message);
  err.code = 'DEMO_FAILED';
  throw err;
}

/** Files in this checkout's git index, minus the test tree (what install.sh would unpack). */
function checkoutFiles() {
  const r = spawnSync('git', ['-C', ROOT, 'ls-files', '-z', '--cached'], { encoding: 'utf8' });
  if (r.status !== 0) fail(`git ls-files failed in ${ROOT}; run from a git checkout`);
  return r.stdout.split('\0').filter(Boolean)
    .filter((f) => !f.startsWith('test/'))
    .filter((f) => {
      try {
        return fs.lstatSync(path.join(ROOT, f)).isFile();
      } catch {
        return false;
      }
    });
}

function packCheckout(work) {
  const stage = path.join(work, 'stage');
  fs.mkdirSync(stage);
  fs.symlinkSync(ROOT, path.join(stage, 'agentic-swe'), 'dir');
  const list = path.join(work, 'files.txt');
  fs.writeFileSync(list, `${checkoutFiles().map((f) => `agentic-swe/${f}`).join('\n')}\n`);
  const archive = path.join(work, 'agentic-swe-local.tar.gz');
  const r = spawnSync('tar', ['-czf', archive, '-C', stage, '-T', list], { encoding: 'utf8' });
  if (r.status !== 0) fail(`tar failed: ${r.stderr}`);
  return { archive, sha256: crypto.createHash('sha256').update(fs.readFileSync(archive)).digest('hex') };
}

/**
 * Stand-in bin dir: `npm` copies node_modules offline, `node` links to this Node. The real Node
 * bin dir stays off PATH because global installs there (e.g. `claude`, `codex`) change which
 * hosts doctor detects, and with them the transcript.
 */
function writeFakeBin(dir) {
  fs.mkdirSync(dir);
  fs.symlinkSync(process.execPath, path.join(dir, 'node'));
  fs.writeFileSync(path.join(dir, 'npm'), [
    '#!/bin/sh',
    '# Offline stand-in for `npm install`: copy the checkout\'s node_modules into the target.',
    'dest="$PWD"',
    'while [ $# -gt 0 ]; do',
    '  if [ "$1" = "--prefix" ]; then dest="$2"; shift; fi',
    '  shift',
    'done',
    'rm -rf "$dest/node_modules" && cp -R "$DEMO_NODE_MODULES" "$dest/node_modules"',
    '',
  ].join('\n'), { mode: 0o755 });
}

function quoteArg(a) {
  return /^[\w@%+=:,./-]+$/.test(a) ? a : `"${a.replace(/(["\\$`])/g, '\\$1')}"`;
}

/**
 * Replace run-specific values so two runs on different machines produce the same text.
 * @param {string} text
 * @param {{ work: string, version: string, sha256?: string }} ctx
 */
function normalize(text, ctx) {
  let out = String(text).replace(/\r\n/g, '\n');
  const roots = [...new Set([ctx.work, fs.existsSync(ctx.work) ? fs.realpathSync(ctx.work) : ctx.work])]
    .sort((a, b) => b.length - a.length);
  for (const r of roots) {
    out = out.split(path.join(r, 'home')).join('~');
    out = out.split(r).join('<demo>');
  }
  if (ctx.sha256) out = out.split(ctx.sha256).join('<sha256>');
  if (ctx.version) out = out.split(ctx.version).join('<version>');
  return out
    .replace(/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})\b/g, '<time>')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<uuid>')
    .replace(/\b[0-9a-f]{64}\b/g, '<sha256>')
    .replace(/\b[0-9a-f]{40}\b/g, '<sha1>')
    .replace(/(Node\.js:\s*)v\d+\.\d+\.\d+/g, '$1<node-version>')
    .replace(/^(\| Duration \| ).*( \|)$/gm, '$1<duration>$2')
    .replace(/[ \t]+$/gm, '');
}

/**
 * Run the demo and return the normalized transcript.
 * @param {{ keep?: boolean }} [opts]
 */
function runDemo(opts = {}) {
  for (const p of [FIXTURES, DEMO_PROJECT, path.join(ROOT, 'install.sh')]) {
    if (!fs.existsSync(p)) fail(`missing ${path.relative(ROOT, p)}; run from a full agentic-swe checkout`);
  }
  const version = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
  const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agentic-swe-demo-')));
  const home = path.join(work, 'home');
  const project = path.join(work, WORK_ID);
  const binDir = path.join(home, '.local', 'bin');
  const installDir = path.join(home, '.local', 'share', 'agentic-swe');
  const workDir = path.join(project, WORK_DIR_REL);
  const fakeBin = path.join(work, 'fake-bin');
  const lines = [];
  const ctx = { work, version };

  try {
    fs.mkdirSync(home);
    fs.mkdirSync(path.join(home, '.codex'));
    writeFakeBin(fakeBin);
    const env = minimalChildEnv({
      HOME: home,
      PATH: [binDir, fakeBin, '/usr/bin', '/bin'].join(path.delimiter),
      TMPDIR: work,
      LANG: 'C',
      NO_COLOR: '1',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: HUMAN.name,
      GIT_AUTHOR_EMAIL: HUMAN.email,
      GIT_COMMITTER_NAME: HUMAN.name,
      GIT_COMMITTER_EMAIL: HUMAN.email,
      DEMO_NODE_MODULES: path.join(ROOT, 'node_modules'),
    });
    // The demo project's own `node test/...` run must not inherit node:test's child mode.
    delete env.NODE_TEST_CONTEXT;

    const say = (...text) => lines.push(...text);
    const section = (title) => say('', `## ${title}`);
    /**
     * @param {string[]} argv  what runs (argv[0] resolved on PATH)
     * @param {{ cwd?: string, display?: string[], envShown?: Record<string,string>, extraEnv?: Record<string,string>,
     *   expect?: number, keep?: (line: string) => boolean, showExit?: boolean }} [o]
     */
    const sh = (argv, o = {}) => {
      const shown = [
        ...Object.entries(o.envShown || {}).map(([k, v]) => `${k}=${quoteArg(v)}`),
        ...(o.display || argv).map(quoteArg),
      ].join(' ');
      say(`$ ${shown}`);
      const r = spawnSync(argv[0], argv.slice(1), {
        cwd: o.cwd || project,
        env: { ...env, ...(o.envShown || {}), ...(o.extraEnv || {}) },
        encoding: 'utf8',
        input: '',
        timeout: 120_000,
      });
      if (r.error) fail(`${shown}: ${r.error.message}`);
      let output = `${r.stdout || ''}${r.stderr || ''}`;
      if (o.keep) output = output.split('\n').filter(o.keep).join('\n');
      output = output.replace(/\n+$/, '');
      if (output) say(output);
      const expect = o.expect ?? 0;
      if (r.status !== expect) fail(`${shown}: exit ${r.status}, expected ${expect}\n${r.stdout}${r.stderr}`);
      if (expect !== 0 || o.showExit) say(`[exit ${r.status}]`);
      return r;
    };
    const transition = (to, evidence, expect = 0) => sh(
      ['agentic-swe', 'work', 'transition', '--work-dir', WORK_DIR_REL, '--to', to, '--actor', 'hypervisor',
        '--reason', `golden path: ${to}`, ...(evidence ? ['--evidence', evidence] : [])],
      { expect },
    );
    const artifact = (name) => {
      fs.copyFileSync(path.join(FIXTURES, 'artifacts', name), path.join(workDir, name));
      say(`# wrote ${WORK_DIR_REL}/${name} (fixture)`);
    };
    const assertion = (l) => /AssertionError|should return/.test(l);

    say(
      '# Agentic SWE golden-path demo',
      '# Generated by `node scripts/demo-golden-path.cjs` from committed fixtures; do not edit by hand.',
      '# Offline, in a throwaway HOME. <demo> is the temporary directory, ~ is its HOME;',
      '# timestamps, hashes, and versions are normalized.',
    );

    section('1. Install the CLI (checksum verified)');
    say('# Offline: install.sh from this checkout downloads a local archive of the checkout instead of a release.');
    const packed = packCheckout(work);
    ctx.sha256 = packed.sha256;
    sh(['bash', path.join(ROOT, 'install.sh')], {
      cwd: work,
      display: ['bash', 'install.sh'],
      envShown: {
        AGENTIC_SWE_REF: 'local-checkout',
        AGENTIC_SWE_ARCHIVE_URL: `file://${packed.archive}`,
        AGENTIC_SWE_SHA256: packed.sha256,
      },
    });
    sh(['agentic-swe', 'version'], { cwd: work });

    section('2. A demo repository with a failing test');
    fs.cpSync(DEMO_PROJECT, project, { recursive: true });
    for (const args of [['init', '-q'], ['add', '-A'], ['commit', '-q', '-m', 'chore: golden-path-demo scaffold']]) {
      const r = spawnSync('git', args, { cwd: project, env, encoding: 'utf8' });
      if (r.status !== 0) fail(`git ${args.join(' ')}: ${r.stderr}`);
    }
    say(`# copied examples/golden-path-demo to <demo>/${WORK_ID} and committed it`);
    say(`$ cd ${WORK_ID}`);
    sh(['node', 'test/counter.test.js'], { expect: 1, keep: assertion });

    section('3. Set up the project for a host and check it');
    sh(['agentic-swe', 'setup', '--host', 'codex', '--target', '.', '--yes']);
    sh(['agentic-swe', 'doctor', '--target', '.']);

    section('4. Start a work item');
    sh(['agentic-swe', 'work', 'init', '--id', WORK_ID, '--task', TASK, '--work-root', '.', '--budget-profile', 'lean']);

    section('5. Walk the lean track; each step needs its evidence');
    transition('feasibility');
    artifact('feasibility.md');
    transition('lean-track-check', 'feasibility.md');
    artifact('lean-track-check.md');
    transition('lean-track-implementation', 'lean-track-check.md');
    fs.copyFileSync(path.join(FIXTURES, 'counter.fixed.js'), path.join(project, 'src', 'counter.js'));
    say('# stand-in for the coding agent: apply the recorded fix to src/counter.js (PD-9: coding is not automated here)');
    artifact('implementation.md');
    artifact('review-pass.md');
    transition('validation', 'implementation.md');
    say('# the engine refuses pr-creation until validation evidence exists:');
    transition('pr-creation', undefined, 1);
    sh(['node', 'test/counter.test.js'], { keep: assertion, showExit: true });
    fs.writeFileSync(
      path.join(workDir, 'validation-results.md'),
      `# Validation — ${WORK_ID}\n\n- Command: \`node test/counter.test.js\`\n- Exit code: 0\n`,
    );
    say(`# wrote ${WORK_DIR_REL}/validation-results.md (command and exit code above)`);
    transition('pr-creation', 'validation-results.md');
    artifact('cicd.md');
    artifact('pr-link.txt');
    transition('approval-wait', 'cicd.md');

    section('6. The human gate');
    say('# the agent cannot close the item:');
    transition('completed', undefined, 1);
    say('# and `work approve` refuses to run without a person at a terminal:');
    sh(['agentic-swe', 'work', 'approve', '--work-dir', WORK_DIR_REL, '--decision', 'approved'], { expect: 3 });
    say(
      '# A person now runs `agentic-swe work approve` in a terminal and confirms the prompt.',
      `# Stand-in: this demo records the same approval with record-approval.cjs as "${HUMAN.name}".`,
    );
    const { recordApproval } = require(path.join(installDir, 'scripts', 'lib', 'work-engine', 'record-approval.cjs'));
    const approved = recordApproval({
      workDir,
      pluginRoot: installDir,
      decision: 'approved',
      identity: { ...HUMAN },
      risk: { ok: true, level: 'none', counts: {}, flags: [] },
    });
    if (!approved || approved.ok !== true) fail(`recordApproval: ${approved && approved.message}`);
    const state = JSON.parse(fs.readFileSync(path.join(workDir, 'state.json'), 'utf8'));
    say(`[stand-in] approval recorded for ${HUMAN.actor}; current_state=${state.current_state}`);

    section('7. Receipt');
    sh(['agentic-swe', 'receipt', '--work-dir', WORK_DIR_REL]);
    say('# Cost is $0.00 because no model ran in this demo; it is not a cost figure for real work.');
    sh(['agentic-swe', 'receipt', 'verify', '--work-dir', WORK_DIR_REL]);

    return `${normalize(lines.join('\n'), ctx).replace(/\n+$/, '')}\n`;
  } finally {
    if (!opts.keep) fs.rmSync(work, { recursive: true, force: true });
  }
}

/**
 * asciinema v2 cast of a transcript with synthetic, fixed timing (deterministic).
 * @param {string} transcript
 */
function castFromTranscript(transcript) {
  const header = {
    version: 2,
    width: CAST_WIDTH,
    height: CAST_HEIGHT,
    title: 'Agentic SWE golden-path demo (generated by scripts/demo-golden-path.cjs)',
    env: { SHELL: '/bin/bash', TERM: 'xterm-256color' },
  };
  const events = [];
  let t = 0;
  const emit = (dt, data) => {
    t = Math.round((t + dt) * 1000) / 1000;
    events.push(JSON.stringify([t, 'o', data]));
  };
  for (const line of transcript.replace(/\n$/, '').split('\n')) {
    if (line.startsWith('$ ')) {
      emit(0.6, '$ ');
      emit(0.4, line.slice(2));
      emit(0.3, '\r\n');
    } else if (line.startsWith('## ')) {
      emit(0.8, `${line}\r\n`);
    } else {
      emit(0.04, `${line}\r\n`);
    }
  }
  return `${[JSON.stringify(header), ...events].join('\n')}\n`;
}

function main(argv = process.argv.slice(2)) {
  const transcript = runDemo({ keep: argv.includes('--keep') });
  const cast = castFromTranscript(transcript);
  if (argv.includes('--write')) {
    fs.mkdirSync(OUT_DIR, { recursive: true });
    fs.writeFileSync(TRANSCRIPT_PATH, transcript);
    fs.writeFileSync(CAST_PATH, cast);
    process.stdout.write(`wrote ${path.relative(ROOT, TRANSCRIPT_PATH)} and ${path.relative(ROOT, CAST_PATH)}\n`);
    return 0;
  }
  if (argv.includes('--check')) {
    const stale = [[TRANSCRIPT_PATH, transcript], [CAST_PATH, cast]]
      .filter(([p, body]) => !fs.existsSync(p) || fs.readFileSync(p, 'utf8') !== body)
      .map(([p]) => path.relative(ROOT, p));
    if (stale.length) {
      process.stderr.write(`demo-golden-path: stale ${stale.join(', ')}; run node scripts/demo-golden-path.cjs --write\n`);
      return 1;
    }
    process.stdout.write('demo-golden-path: OK (committed transcript and cast match a fresh run)\n');
    return 0;
  }
  process.stdout.write(transcript);
  return 0;
}

if (require.main === module) {
  try {
    process.exitCode = main();
  } catch (err) {
    process.stderr.write(`demo-golden-path: ${err.message}\n`);
    process.exitCode = 1;
  }
}

module.exports = {
  runDemo, castFromTranscript, normalize, TRANSCRIPT_PATH, CAST_PATH, WORK_ID,
};
