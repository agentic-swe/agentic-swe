'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const SCRIPT = path.join(ROOT, 'scripts', 'bench', 'offline-scorecard.cjs');
const SCORECARDS = path.join(ROOT, 'bench', 'scorecards');
const sc = require(SCRIPT);
const claims = require('../scripts/claims-lint.cjs');

/** Figures that must never appear in a scorecard: percentages, money, durations, token counts, fractions. */
const FIGURES = /\d\s*%|[$€£]\s*\d|\b\d+(?:\.\d+)?\s*(?:ms|sec(?:ond)?s?|min(?:ute)?s?|tokens?)\b|\b0\.\d+\b|\bduration\b/i;
const METRIC_KEYS = /hit_at_|precision|recall|pass_rate|cost_usd|wall_clock/i;

const VALIDATE_OUT = [
  'Validating bench tasks...',
  '[PASS] alpha',
  '[FAIL] beta',
  '       ERROR: expected/patterns.json must have a required_patterns array',
  '       WARN:  something minor',
  '[PASS] eval-manifest public.json',
  '',
  'Validated 2 task(s) + 1 eval manifest(s). Some failed.',
].join('\n');

const SKILL_OUT = JSON.stringify({
  offline: true,
  paid_llm: false,
  metrics: { n: 20, k: 5, hit_at_1: 0.85, hit_at_3: 1, hit_at_k: 1, precision_at_k: 0.2, recall_at_k: 1 },
  thresholds: { hit_at_1: 0.7 },
  pass: true,
  failures: [],
  queries: [],
});

function holdoutRun(tmp, overrides = {}) {
  fs.writeFileSync(
    path.join(tmp, 'holdout-offline-scorecard.json'),
    JSON.stringify({ provider: 'fixture', summary: { tasks: 3, pass_rate: 1 }, limitations: ['fixture only'] }),
  );
  return JSON.stringify({ ok: true, label: 'fixture-holdout', sole_e8_proof: false, delivered: 3, reached_validation: 3, negatives_retained: 0, ...overrides });
}

function fakeRunner() {
  return (argv) => {
    const script = argv[0];
    if (script === 'scripts/bench/run.cjs') return { status: argv.includes('--corpus') ? 1 : 0, stdout: VALIDATE_OUT, stderr: '' };
    if (script === 'scripts/skill-route-bench.cjs') return { status: 0, stdout: SKILL_OUT, stderr: '' };
    if (script === 'scripts/bench/run-holdout.cjs') {
      const out = argv[argv.indexOf('--out') + 1];
      return { status: 0, stdout: holdoutRun(path.dirname(out)), stderr: '' };
    }
    throw new Error(`unexpected command ${argv.join(' ')}`);
  };
}

function git(cwd, args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}

/** A one-commit temp repo, built with plumbing so no hooks or identity config apply. */
function tempRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scorecard-repo-'));
  git(dir, ['init', '-q']);
  fs.writeFileSync(path.join(dir, 'README.md'), 'fixture\n');
  git(dir, ['add', 'README.md']);
  const tree = git(dir, ['write-tree']);
  const commit = spawnSync('git', ['commit-tree', tree, '-m', 'fixture'], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' },
  });
  assert.equal(commit.status, 0, commit.stderr);
  git(dir, ['update-ref', 'HEAD', commit.stdout.trim()]);
  return { dir, sha: commit.stdout.trim(), tree };
}

function card(overrides = {}) {
  const { dir } = tempRepo();
  try {
    return { ...sc.collect({ repo: dir, date: '2026-12-06', runNode: fakeRunner() }), ...overrides };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe('offline scorecard parsers', () => {
  it('parseValidate counts PASS/FAIL lines and keeps ERROR text, not warnings', () => {
    const r = sc.parseValidate(VALIDATE_OUT);
    assert.deepEqual(r.counts, { total: 3, pass: 2, fail: 1 });
    assert.equal(r.summary, 'Validated 2 task(s) + 1 eval manifest(s). Some failed.');
    assert.deepEqual(r.failures, [{ id: 'beta', errors: ['expected/patterns.json must have a required_patterns array'] }]);
  });

  it('parseValidate refuses output without result lines or a summary', () => {
    assert.throws(() => sc.parseValidate('Validated 0 task(s).'), { code: 'OUTPUT_UNPARSED' });
    assert.throws(() => sc.parseValidate('[PASS] alpha'), { code: 'OUTPUT_UNPARSED' });
  });

  it('parseSkillRoute keeps pass/fail and the query count, never the metric values', () => {
    const r = sc.parseSkillRoute(SKILL_OUT);
    assert.equal(r.thresholds_met, true);
    assert.deepEqual(r.counts, { queries: 20, k: 5 });
    assert.doesNotMatch(JSON.stringify(r), METRIC_KEYS);
    assert.doesNotMatch(JSON.stringify(r), /0\.85|0\.2\b/);
    assert.throws(() => sc.parseSkillRoute('not json'), { code: 'OUTPUT_UNPARSED' });
    assert.throws(() => sc.parseSkillRoute('{"metrics":{}}'), { code: 'OUTPUT_UNPARSED' });
  });

  it('parseHoldout reads the task count from the report and drops its pass rate', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scorecard-holdout-'));
    try {
      const r = sc.parseHoldout(holdoutRun(tmp), { tmp });
      assert.deepEqual(r.counts, { tasks: 3, reached_validation: 3, negatives_retained: 0 });
      assert.equal(r.provider, 'fixture');
      assert.doesNotMatch(JSON.stringify(r), METRIC_KEYS);
      assert.throws(() => sc.parseHoldout(holdoutRun(tmp, { ok: false }), { tmp }), { code: 'OUTPUT_UNPARSED' });
      fs.rmSync(path.join(tmp, 'holdout-offline-scorecard.json'));
      assert.throws(() => sc.parseHoldout(holdoutRun(fs.mkdtempSync(path.join(tmp, 'x-'))), { tmp }), { code: 'OUTPUT_UNPARSED' });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('offline scorecard collection and rendering', () => {
  it('records commit, tree, exact commands, and exit codes from a clean checkout', () => {
    const { dir, sha, tree } = tempRepo();
    try {
      const seen = [];
      const c = sc.collect({ repo: dir, date: '2026-12-06', runNode: (argv) => { seen.push(argv); return fakeRunner()(argv); } });
      assert.equal(c.commit, sha);
      assert.equal(c.tree, tree);
      assert.deepEqual(c.suites.map((s) => s.command), [
        'node scripts/bench/run.cjs validate --all',
        'node scripts/bench/run.cjs validate --corpus',
        'node scripts/skill-route-bench.cjs --json',
        'node scripts/bench/run-holdout.cjs --out <tmp>/holdout-offline-scorecard.json',
      ]);
      assert.deepEqual(c.suites.map((s) => s.exit_code), [0, 1, 0, 0]);
      const holdoutArgv = seen.find((a) => a[0] === 'scripts/bench/run-holdout.cjs');
      assert.ok(!fs.existsSync(path.dirname(holdoutArgv[holdoutArgv.indexOf('--out') + 1])), 'temp dir removed');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses a dirty checkout before running anything', () => {
    const { dir } = tempRepo();
    try {
      fs.writeFileSync(path.join(dir, 'stray.json'), '{}');
      let ran = false;
      assert.throws(() => sc.collect({ repo: dir, date: '2026-12-06', runNode: () => { ran = true; } }), { code: 'TREE_DIRTY' });
      assert.equal(ran, false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('fails when a suite leaves the checkout changed', () => {
    const { dir } = tempRepo();
    try {
      const base = fakeRunner();
      const runNode = (argv) => {
        if (argv[0] === 'scripts/skill-route-bench.cjs') fs.writeFileSync(path.join(dir, 'bench-output.json'), '{}');
        return base(argv);
      };
      assert.throws(() => sc.collect({ repo: dir, date: '2026-12-06', runNode }), { code: 'TREE_DIRTY_AFTER' });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('renders the Limits section, failure detail, and no figures or metric values', () => {
    const md = sc.render(card());
    assert.match(md, /^# Offline scorecard — 2026-12-06$/m);
    assert.match(md, /^## Limits$/m);
    assert.match(md, /\*\*No agent task-success measurement\*\* \(PD-64, PD-70\)/);
    assert.match(md, /Fixture and offline only/);
    assert.match(md, /^- Bench corpus: `beta` — expected\/patterns\.json must have a required_patterns array$/m);
    assert.match(md, /\| `node scripts\/bench\/run\.cjs validate --corpus` \| exit 1;/);
    assert.doesNotMatch(md, FIGURES);
    assert.doesNotMatch(md, METRIC_KEYS);
  });

  it('reports a suite whose output cannot be parsed instead of dropping it', () => {
    const { dir } = tempRepo();
    try {
      const base = fakeRunner();
      const runNode = (argv) => (argv[0] === 'scripts/skill-route-bench.cjs' ? { status: 1, stdout: 'boom', stderr: '' } : base(argv));
      const md = sc.render(sc.collect({ repo: dir, date: '2026-12-06', runNode }));
      assert.match(md, /\| Skill routing fixture \| .* \| exit 1; output not understood/);
      assert.match(md, /^- Skill routing fixture: skill-route output is not JSON/m);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('CLI rejects unknown and incomplete arguments with exit 2', () => {
    for (const args of [['--bogus'], ['--repo'], ['--out', '--date'], ['--date', '06-12-2026']]) {
      const r = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
      assert.equal(r.status, 2, `${args.join(' ')}: ${r.stderr}`);
      assert.match(r.stderr, /usage:/);
    }
  });

  it('runs suites without a shell and with a minimal child env', () => {
    const src = fs.readFileSync(SCRIPT, 'utf8');
    assert.doesNotMatch(src, /shell:\s*true|\bexecSync\b|require\(['"]node:(?:https?|net|dgram)['"]\)/);
    assert.match(src, /minimalChildEnv\(/);
  });

  it('npm run bench:scorecard runs this script', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    assert.equal(pkg.scripts['bench:scorecard'], 'node scripts/bench/offline-scorecard.cjs');
  });
});

describe('committed offline scorecards', () => {
  const files = fs.existsSync(SCORECARDS) ? fs.readdirSync(SCORECARDS).filter((f) => f.endsWith('.md')) : [];

  it('at least one dated scorecard is committed and every file is dated', () => {
    assert.ok(files.length >= 1);
    for (const f of files) assert.match(f, /^offline-\d{4}-\d{2}-\d{2}\.md$/);
  });

  it('each scorecard names its date, commit, commands, and limits, with no figures', () => {
    const expectedCommands = sc.SUITES.map((s) => `\`${['node', ...s.argv].join(' ').replace('{tmp}', '<tmp>')}\``);
    const shallow = spawnSync('git', ['rev-parse', '--is-shallow-repository'], { cwd: ROOT, encoding: 'utf8' });
    for (const f of files) {
      const md = fs.readFileSync(path.join(SCORECARDS, f), 'utf8');
      const date = f.slice('offline-'.length, -'.md'.length);
      assert.match(md, new RegExp(`^# Offline scorecard — ${date}$`, 'm'), f);
      assert.match(md, new RegExp(`^\\| Date \\(UTC\\) \\| ${date} \\|$`, 'm'), f);
      const sha = (/^\| Commit \| `([0-9a-f]{40})` \|$/m.exec(md) || [])[1];
      assert.ok(sha, `${f}: commit SHA`);
      assert.match(md, /^\| Tree \| `[0-9a-f]{40}` \|$/m, f);
      for (const cmd of expectedCommands) assert.ok(md.includes(cmd), `${f}: ${cmd}`);
      const limits = md.split(/^## Limits$/m)[1] || '';
      assert.match(limits, /No agent task-success measurement/, f);
      assert.match(limits, /Fixture and offline only/, f);
      assert.doesNotMatch(md, FIGURES, f);
      assert.doesNotMatch(md, METRIC_KEYS, f);
      if (shallow.status === 0 && shallow.stdout.trim() === 'false') {
        const anc = spawnSync('git', ['merge-base', '--is-ancestor', sha, 'HEAD'], { cwd: ROOT });
        assert.equal(anc.status, 0, `${f}: ${sha} is not an ancestor of HEAD`);
      }
    }
  });
});

describe('claims-lint: scorecard citations', () => {
  const cite = (line) => claims.scorecardCitation(line).map((h) => h.phrase);

  it('accepts a citation that carries the limit phrase', () => {
    assert.deepEqual(cite('See the [offline scorecard](bench/scorecards/offline-2026-12-06.md) (no agent task-success measurement).'), []);
    assert.deepEqual(cite('- **Offline scorecard:** `npm run bench:scorecard` writes a dated file; no agent task-success measurement, not a capability result.'), []);
  });

  it('flags a citation without the limit phrase', () => {
    assert.deepEqual(cite('See the offline scorecard for results.'), ['offline scorecard']);
    assert.deepEqual(cite('Results: bench/scorecards/offline-2026-12-06.md'), ['bench/scorecards']);
    assert.deepEqual(cite('Run `npm run bench:scorecard`.'), ['bench:scorecard']);
  });

  it('flags performance, capability, and figure wording next to a citation', () => {
    const base = 'Offline scorecard, no agent task-success measurement:';
    assert.deepEqual(cite(`${base} better routing accuracy.`), ['better', 'accuracy']);
    assert.deepEqual(cite(`${base} proves capability.`), ['proves', 'capability']);
    assert.deepEqual(cite(`${base} 95% of tasks in 30s.`), ['95%', '30s']);
    assert.deepEqual(cite(`${base} uses 1,200 tokens.`), ['tokens', '1,200 tokens']);
  });

  it('ignores lines that do not cite the offline scorecard', () => {
    assert.deepEqual(cite('The token-scorecard script reports figures.'), []);
    assert.deepEqual(cite('Better routing.'), []);
  });

  it('run() reports scorecard-citation violations on a surface and cannot be exempted', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'claims-scorecard-'));
    try {
      const real = JSON.parse(fs.readFileSync(path.join(ROOT, claims.REGISTER_REL), 'utf8'));
      const register = { ...real, surfaces: [{ path: 'README.md', kind: 'markdown' }], claims: [], exemptions: [], sIds: [] };
      fs.writeFileSync(path.join(root, 'README.md'), '# Demo\n\nThe offline scorecard shows better results.\n\nThe offline scorecard has no agent task-success measurement.\n');
      const report = claims.run({ root, register });
      assert.equal(report.ok, false);
      assert.deepEqual(report.violations.map((v) => [v.line, v.rule, v.phrase]), [
        [3, 'scorecard-citation', 'offline scorecard'],
        [3, 'scorecard-citation', 'better'],
      ]);

      const exempted = { ...register, exemptions: [{ id: 'X-1', rule: 'scorecard-citation', file: 'README.md', contains: 'shows better results', reason: 'try' }] };
      assert.ok(claims.run({ root, register: exempted }).errors.some((e) => /unknown rule scorecard-citation/.test(e)));

      fs.writeFileSync(path.join(root, 'README.md'), '# Demo\n\nThe offline scorecard has no agent task-success measurement.\n');
      assert.deepEqual(claims.run({ root, register }).violations, []);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
