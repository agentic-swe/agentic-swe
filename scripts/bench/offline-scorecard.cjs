#!/usr/bin/env node
/**
 * AE-045g: dated offline scorecard.
 *
 * Runs the offline fixture suites in a clean checkout and writes a Markdown
 * scorecard with the date, commit, exact command lines, results, and a Limits
 * section. It measures fixture validation and the deterministic harness only:
 * no agent task-success measurement (PD-64 / PD-70), and no token, cost,
 * accuracy, or timing figures. Skill-routing metric values stay in that
 * command's own output; the scorecard records whether the committed
 * thresholds were met.
 *
 * Usage:
 *   node scripts/bench/offline-scorecard.cjs [--repo <clean checkout>] [--out <file>|-] [--date YYYY-MM-DD]
 *   npm run bench:scorecard -- [...]
 *
 * Default --repo is this checkout; default --out is
 * bench/scorecards/offline-<date>.md here. Refuses a dirty --repo, and fails
 * if a suite changes the tree or HEAD. No network, no shell, minimal child env.
 */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { minimalChildEnv } = require('../lib/shared/child-env.cjs');

const LIMIT_PHRASE = 'no agent task-success measurement';
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const HOLDOUT_OUT = 'holdout-offline-scorecard.json';
const TMP_PLACEHOLDER = '<tmp>';

/** The offline suites, in report order. `{tmp}` is a fresh temp dir per run. */
const SUITES = [
  {
    id: 'bench-tasks',
    title: 'Bench tasks and eval manifests',
    npm: 'npm run bench:validate',
    argv: ['scripts/bench/run.cjs', 'validate', '--all'],
    parse: parseValidate,
  },
  {
    id: 'corpus',
    title: 'Bench corpus',
    npm: 'npm run bench:corpus (validate step only; the build step is not run)',
    argv: ['scripts/bench/run.cjs', 'validate', '--corpus'],
    parse: parseValidate,
  },
  {
    id: 'skill-route',
    title: 'Skill routing fixture',
    npm: 'npm run bench:skill-route',
    argv: ['scripts/skill-route-bench.cjs', '--json'],
    parse: parseSkillRoute,
  },
  {
    id: 'holdout',
    title: 'Fixture holdout (deterministic fixture adapter)',
    npm: 'npm run bench:holdout',
    argv: ['scripts/bench/run-holdout.cjs', '--out', `{tmp}/${HOLDOUT_OUT}`],
    parse: parseHoldout,
  },
];

class ScorecardError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** `[PASS] id` / `[FAIL] id` lines (with indented ERROR lines) and the summary line. */
function parseValidate(stdout) {
  const items = [];
  for (const line of String(stdout).split('\n')) {
    const m = /^\[(PASS|FAIL)\]\s+(.+?)\s*$/.exec(line);
    if (m) items.push({ id: m[2], pass: m[1] === 'PASS', errors: [] });
    else if (items.length && /^\s+ERROR:\s+/.test(line)) items[items.length - 1].errors.push(line.replace(/^\s+ERROR:\s+/, '').trim());
  }
  const summary = (String(stdout).match(/^Validated .+$/m) || [null])[0];
  if (!items.length || !summary) throw new ScorecardError('OUTPUT_UNPARSED', 'no [PASS]/[FAIL] lines or "Validated" summary');
  const failed = items.filter((i) => !i.pass);
  return {
    summary,
    counts: { total: items.length, pass: items.length - failed.length, fail: failed.length },
    failures: failed.map((f) => ({ id: f.id, errors: f.errors })),
  };
}

/** Pass/fail against the committed thresholds; the metric values are not carried over. */
function parseSkillRoute(stdout) {
  let j;
  try {
    j = JSON.parse(stdout);
  } catch (err) {
    throw new ScorecardError('OUTPUT_UNPARSED', `skill-route output is not JSON: ${err.message}`);
  }
  if (typeof j.pass !== 'boolean' || !j.metrics || !Number.isInteger(j.metrics.n)) {
    throw new ScorecardError('OUTPUT_UNPARSED', 'skill-route output has no pass flag or query count');
  }
  return {
    summary: j.pass ? 'every committed threshold met' : 'a committed threshold was not met',
    counts: { queries: j.metrics.n, k: j.metrics.k },
    thresholds_met: j.pass,
    failures: (j.failures || []).map((f) => ({ id: typeof f === 'string' ? f : f.id || JSON.stringify(f), errors: [] })),
    offline: j.offline === true,
    paid_llm: j.paid_llm === true,
  };
}

/** Harness completeness from the holdout report; its pass rate is not carried over. */
function parseHoldout(stdout, ctx) {
  let j;
  try {
    j = JSON.parse(stdout);
  } catch (err) {
    throw new ScorecardError('OUTPUT_UNPARSED', `holdout output is not JSON: ${err.message}`);
  }
  if (j.ok !== true) throw new ScorecardError('OUTPUT_UNPARSED', 'holdout reported ok=false');
  let report = {};
  try {
    report = JSON.parse(fs.readFileSync(path.join(ctx.tmp, HOLDOUT_OUT), 'utf8'));
  } catch (err) {
    throw new ScorecardError('OUTPUT_UNPARSED', `holdout report not readable: ${err.message}`);
  }
  const tasks = report.summary && report.summary.tasks;
  if (!Number.isInteger(tasks)) throw new ScorecardError('OUTPUT_UNPARSED', 'holdout report has no task count');
  return {
    summary: `${j.reached_validation} of ${tasks} tasks reached the validation state; ${j.negatives_retained} retained negatives`,
    counts: { tasks, reached_validation: j.reached_validation, negatives_retained: j.negatives_retained },
    provider: report.provider || null,
    label: j.label,
    sole_e8_proof: j.sole_e8_proof === true,
    limitations: Array.isArray(report.limitations) ? report.limitations : [],
    failures: [],
  };
}

function git(repo, args) {
  const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', shell: false, env: minimalChildEnv() });
  if (r.error || r.status !== 0) throw new ScorecardError('GIT_FAILED', `git ${args.join(' ')}: ${(r.stderr || (r.error && r.error.message) || '').trim()}`);
  return r.stdout.trim();
}

function repoState(repo) {
  return {
    sha: git(repo, ['rev-parse', '--verify', 'HEAD^{commit}']),
    tree: git(repo, ['rev-parse', '--verify', 'HEAD^{tree}']),
    status: git(repo, ['status', '--porcelain=v1', '--untracked-files=normal']),
  };
}

/**
 * Run every suite in `repo` and return the scorecard data.
 * @param {{ repo: string, date: string, runNode?: Function }} opts
 */
function collect(opts) {
  const repo = path.resolve(opts.repo);
  const before = repoState(repo);
  if (before.status) throw new ScorecardError('TREE_DIRTY', `--repo has local changes:\n${before.status.split('\n').slice(0, 10).join('\n')}`);
  const runNode =
    opts.runNode ||
    ((argv) =>
      spawnSync(process.execPath, argv, {
        cwd: repo,
        encoding: 'utf8',
        shell: false,
        maxBuffer: 64 * 1024 * 1024,
        env: minimalChildEnv({ npm_config_update_notifier: 'false' }),
      }));

  const suites = [];
  for (const s of SUITES) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `agentic-swe-scorecard-${s.id}-`));
    try {
      const argv = s.argv.map((a) => a.replace('{tmp}', tmp));
      const r = runNode(argv);
      if (r.error) throw new ScorecardError('SPAWN_FAILED', `${s.id}: ${r.error.message}`);
      let parsed;
      let parseError = null;
      try {
        parsed = s.parse(r.stdout || '', { tmp });
      } catch (err) {
        parseError = err.message;
      }
      suites.push({
        id: s.id,
        title: s.title,
        npm: s.npm,
        command: ['node', ...s.argv.map((a) => a.replace('{tmp}', TMP_PLACEHOLDER))].join(' '),
        exit_code: r.status,
        parse_error: parseError,
        ...(parsed || {}),
      });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }

  const after = repoState(repo);
  if (after.sha !== before.sha) throw new ScorecardError('HEAD_MOVED', `HEAD moved from ${before.sha} to ${after.sha}`);
  if (after.status) throw new ScorecardError('TREE_DIRTY_AFTER', `a suite changed the checkout:\n${after.status.split('\n').slice(0, 10).join('\n')}`);
  return {
    date: opts.date,
    commit: before.sha,
    tree: before.tree,
    node: process.version,
    platform: `${process.platform}-${process.arch}`,
    suites,
  };
}

function resultLine(s) {
  if (s.parse_error) return `exit ${s.exit_code}; output not understood (${s.parse_error})`;
  const c = s.counts || {};
  if (s.id === 'skill-route') return `exit ${s.exit_code}; ${c.queries} fixture queries (k=${c.k}); ${s.summary}`;
  if (s.id === 'holdout') return `exit ${s.exit_code}; ${s.summary}`;
  return `exit ${s.exit_code}; ${c.pass} of ${c.total} pass, ${c.fail} fail (\`${s.summary}\`)`;
}

function render(card) {
  const L = [];
  L.push(`# Offline scorecard — ${card.date}`, '');
  L.push(`Offline fixture suites only; ${LIMIT_PHRASE}. Generated by \`npm run bench:scorecard\` ([\`scripts/bench/offline-scorecard.cjs\`](../../scripts/bench/offline-scorecard.cjs)). Not a capability or performance result.`, '');
  L.push('| | |', '|---|---|');
  L.push(`| Date (UTC) | ${card.date} |`);
  L.push(`| Commit | \`${card.commit}\` |`);
  L.push(`| Tree | \`${card.tree}\` |`);
  L.push(`| Node.js | ${card.node} (${card.platform}) |`);
  L.push('| Checkout | clean before and after every suite |', '');
  L.push('## Commands and results', '');
  L.push(`Each command ran from the repository root at the commit above. \`${TMP_PLACEHOLDER}\` is a fresh temporary directory.`, '');
  L.push('| Suite | Command | Result |', '|---|---|---|');
  for (const s of card.suites) L.push(`| ${s.title} | \`${s.command}\` | ${resultLine(s)} |`);
  L.push('');
  const failing = card.suites.filter((s) => s.exit_code !== 0 || s.parse_error || (s.failures && s.failures.length));
  if (failing.length) {
    L.push('### Failures', '');
    for (const s of failing) {
      if (s.parse_error) L.push(`- ${s.title}: ${s.parse_error}`);
      for (const f of s.failures || []) L.push(`- ${s.title}: \`${f.id}\`${f.errors.length ? ` — ${f.errors.join('; ')}` : ''}`);
      if (!s.parse_error && !(s.failures || []).length) L.push(`- ${s.title}: exit ${s.exit_code}`);
    }
    L.push('');
  }
  L.push('## What each suite checks', '');
  L.push('- **Bench tasks and eval manifests:** structure only. Each task under `bench/tasks/` has the required files, a `task.json` with the required fields, a `scoring.json` whose dimension weights sum to 1, and an `expected/patterns.json` with a `required_patterns` list; each eval manifest under `bench/manifests/` passes its schema and semantic checks. Acceptance tests are not run.');
  L.push('- **Bench corpus:** the same structural task checks for each task under `bench/corpus/`.');
  L.push('- **Skill routing fixture:** the offline router ranks skills for the fixed queries in `config/skill-routing-benchmark.json`; the run passes when every threshold committed in that file is met. The metric values are printed by the command itself and are not repeated here.');
  const holdout = card.suites.find((s) => s.id === 'holdout');
  L.push(`- **Fixture holdout:** the work engine drives each task in \`bench/manifests/public-holdout.json\` through the lean track with the deterministic fixture adapter${holdout && holdout.provider ? ` (provider \`${holdout.provider}\`)` : ''}, which applies the recorded fixture solution. It shows that the harness reaches validation; it does not show that an agent can solve the task.`);
  L.push('');
  L.push('## Limits', '');
  L.push(`- **${LIMIT_PHRASE[0].toUpperCase()}${LIMIT_PHRASE.slice(1)}** (PD-64, PD-70). No agent, model, or provider was run; nothing here says how often an agent completes real work.`);
  L.push('- Fixture and offline only: committed fixtures, no network, no paid model calls (PD-9).');
  L.push('- No token, cost, accuracy, or timing figures. Do not cite this file as a capability, performance, or quality result.');
  L.push('- Other `bench:*` scripts (for example token, warm/cold, descent, portfolio, and fleet runs) are not part of this scorecard.');
  L.push('- A result describes the commit above only. Rerun the command at a later commit for a new dated file.');
  L.push('');
  L.push('## Reproduce', '');
  L.push('```bash');
  L.push(`git checkout ${card.commit}`);
  L.push('npm ci --ignore-scripts');
  for (const s of card.suites) L.push(s.command.replace(TMP_PLACEHOLDER, '"$(mktemp -d)"'));
  L.push('```', '');
  return L.join('\n');
}

function parseArgs(argv) {
  const out = { repo: null, out: null, date: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--repo' || a === '--out' || a === '--date') {
      const v = argv[i + 1];
      if (v == null || !String(v).trim() || (String(v).startsWith('--') && v !== '-')) throw new ScorecardError('ARG_MISSING', `${a} needs a value`);
      out[a.slice(2)] = String(v).trim();
      i += 1;
    } else throw new ScorecardError('ARG_UNKNOWN', `unknown argument ${JSON.stringify(a)}`);
  }
  if (out.date && !DATE_RE.test(out.date)) throw new ScorecardError('ARG_INVALID', '--date must be YYYY-MM-DD');
  return out;
}

function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`offline-scorecard: ${err.code} ${err.message}`);
    console.error('usage: node scripts/bench/offline-scorecard.cjs [--repo <clean checkout>] [--out <file>|-] [--date YYYY-MM-DD]');
    process.exit(2);
  }
  try {
    const date = opts.date || new Date().toISOString().slice(0, 10);
    const card = collect({ repo: opts.repo || path.join(__dirname, '..', '..'), date });
    const md = render(card);
    if (opts.out === '-') process.stdout.write(md);
    else {
      const out = path.resolve(opts.out || path.join(__dirname, '..', '..', 'bench', 'scorecards', `offline-${date}.md`));
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, md);
      console.log(`offline-scorecard: wrote ${out} (commit ${card.commit})`);
      for (const s of card.suites) console.log(`  ${s.id}: ${resultLine(s)}`);
    }
  } catch (err) {
    console.error(`offline-scorecard: FAIL code=${err.code || 'ERROR'} ${err.message}`);
    process.exit(1);
  }
}

if (require.main === module) main();

module.exports = { LIMIT_PHRASE, SUITES, ScorecardError, collect, parseArgs, parseHoldout, parseSkillRoute, parseValidate, render, resultLine };
