'use strict';

const { describe, it, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { RULES, VISION_LINE, lintLine, validateRegister, run, compareVersions } = require('../scripts/claims-lint.cjs');

const REPO_ROOT = path.resolve(__dirname, '..');
const REGISTER = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'docs/claims-register.json'), 'utf8'));
const REGISTER_MD = fs.readFileSync(path.join(REPO_ROOT, 'docs/claims-register.md'), 'utf8');

function rulesHit(line, extra = {}) {
  return [...new Set(lintLine({ line, heading: '', generatedBlock: false, catalogTotal: 138, ...extra }).map((f) => f.rule))];
}

describe('claims-lint rules (AE-046f, PD-70)', () => {
  it('every documented example fails or passes as the register says', () => {
    for (const r of REGISTER.rules) {
      assert.ok(r.examples && r.examples.fails.length && r.examples.passes.length, `${r.id} needs examples`);
      for (const bad of r.examples.fails) {
        const opts = r.id === 'stale-catalog-count' ? { catalogTotal: 138 } : {};
        assert.ok(rulesHit(bad, opts).includes(r.id), `${r.id} should flag: ${bad}`);
      }
      for (const good of r.examples.passes) {
        const opts = good.includes('catalog-counts block') ? { generatedBlock: true } : {};
        assert.ok(!rulesHit(good, opts).includes(r.id), `${r.id} should pass: ${good}`);
      }
    }
  });

  it('unlimited: only the labelled vision line passes', () => {
    assert.deepEqual(rulesHit('Unlimited skills, no limits.'), ['unlimited']);
    assert.deepEqual(rulesHit('A limitless catalog.'), ['unlimited']);
    const bare = rulesHit(VISION_LINE);
    assert.ok(bare.includes('unlimited') && bare.includes('autonomous-capability'), 'unlabelled vision line fails');
    assert.deepEqual(rulesHit(`Vision, not a capability: ${VISION_LINE}`), []);
    assert.deepEqual(rulesHit(VISION_LINE, { heading: '## Direction' }), []);
    assert.deepEqual(rulesHit('Direction: unlimited skills for everyone.'), ['unlimited'], 'label does not cover text outside the exact vision line');
  });

  it('autonomous-capability: capability use fails, limiting use passes', () => {
    for (const bad of ['An open-source autonomous SWE pipeline.', 'Autonomous SWE pipeline for Claude Code', 'Agents work autonomously.', 'Full autonomy, no human needed, fully autonomous.']) {
      assert.ok(rulesHit(bad).includes('autonomous-capability'), bad);
    }
    for (const good of ['A fail-closed eval gate blocks autonomous use of unevaluated skills.', 'This is not an autonomous agent.', 'A non-autonomous pipeline with human gates.', 'It never runs autonomously.']) {
      assert.ok(!rulesHit(good).includes('autonomous-capability'), good);
    }
  });

  it('absolute-guarantee: outcome guarantees fail, negated guarantees pass', () => {
    for (const bad of ['Nothing ships without a person.', 'Nothing merges without review.', 'Zero-risk merges.', 'Guaranteed safe merges.', 'It never fails.', 'The gate cannot be bypassed.', 'No hallucinated PRs.', 'Tamper-proof receipts.', 'The reviewer catches all vulnerabilities.', 'We guarantee correctness.']) {
      assert.ok(rulesHit(bad).includes('absolute-guarantee'), bad);
    }
    for (const good of ['generic IDE chat transcript capture is not guaranteed.', 'There is no guarantee the PR exists.', "This isn't guaranteed on every host.", 'approval-wait requires a human approval record.']) {
      assert.ok(!rulesHit(good).includes('absolute-guarantee'), good);
    }
  });

  it('performance-number: unmeasured numbers fail; cost reporting, badges, and durations pass', () => {
    for (const bad of ['Cuts token use by 40%.', '3x faster reviews.', 'Reviews are 2.5× cheaper.', 'L0 uses 0 tokens; L1 ~1.5K tokens.', 'A 200K-token budget.', 'Save $200 per PR.', 'Ten times faster than manual review.', '95% accuracy on the corpus.', 'Improves pass rate by 12 percent.']) {
      assert.ok(rulesHit(bad).includes('performance-number'), bad);
    }
    for (const good of ['**Cost-attributed decisions** — every phase has a dollar amount', '| Cost | $1.84 |', '1. **feasibility → lean-track-check** ($0.08) — lean signal', '<img src="https://img.shields.io/badge/subagents-138%2B-purple.svg" alt="Agents" />', '[Golden path (~15 min)](https://example.com)', 'Covers 100% of the canonical transitions.', 'token counts accumulate on the same scan', 'the standard track\'s 10 iterations are used up']) {
      assert.ok(!rulesHit(good).includes('performance-number'), good);
    }
  });

  it('sandbox-overclaim: isolation wording fails; process-level, negated, and Planned pass', () => {
    for (const bad of ['Every run executes in an isolated container.', 'Container isolation for every task.', 'OS-level isolation keeps agents apart.', 'Fully sandboxed agents.', 'A secure sandbox for tools.', 'Sandboxed execution of every command.']) {
      assert.ok(rulesHit(bad).includes('sandbox-overclaim'), bad);
    }
    for (const good of ['documented limits (cooperative policy hook, process-level sandbox)', 'This is not container isolation.', 'Planned: sandboxed execution environments for verification', 'No OS isolation is provided.']) {
      assert.ok(!rulesHit(good).includes('sandbox-overclaim'), good);
    }
    assert.deepEqual(rulesHit('Sandboxed execution environments', { heading: '## Planned (not available)' }), []);
  });

  it('managed-plane: managed/hybrid wording fails; self-hosted, hosted mode, negated, and Planned pass', () => {
    for (const bad of ['Run it on our managed control plane.', 'Try the hybrid deployment.', 'Agentic SWE SaaS.', 'A hosted service for teams.', 'Managed service with SSO.']) {
      assert.ok(rulesHit(bad).includes('managed-plane'), bad);
    }
    for (const good of ['Managed and hybrid modes: Planned — not implemented.', 'Self-hosted runners and a self-hosted service.', 'Hosted mode runs as a separate local OS user.', 'No hosted service sits between your repo and your changes.', 'The hosted runtime keeps the journal out of reach.']) {
      assert.ok(!rulesHit(good).includes('managed-plane'), good);
    }
  });

  it('autoeng-unlabelled: brand needs a direction/Planned label on the line or heading', () => {
    assert.deepEqual(rulesHit('AutoEng runs your agents.'), ['autoeng-unlabelled']);
    assert.deepEqual(rulesHit('See autoeng.dev for more.'), ['autoeng-unlabelled']);
    assert.deepEqual(rulesHit('AutoEng, built on the open-source Agentic SWE engine.'), ['autoeng-unlabelled'], 'canonical line alone is not a label');
    assert.deepEqual(rulesHit('Direction: AutoEng, built on the open-source Agentic SWE engine.'), []);
    assert.deepEqual(rulesHit('AutoEng, built on the open-source Agentic SWE engine.', { heading: '## Planned' }), []);
  });

  it('stale-catalog-count: hand-typed counts must equal the generated total', () => {
    assert.deepEqual(rulesHit('135+ specialist agents', { catalogTotal: 138 }), ['stale-catalog-count']);
    assert.deepEqual(rulesHit('All consult the **135+ subagent** catalog', { catalogTotal: 138 }), ['stale-catalog-count']);
    assert.deepEqual(rulesHit('138 specialist prompts with catalog lint', { catalogTotal: 139 }), ['stale-catalog-count']);
    assert.deepEqual(rulesHit('138+ specialist agents', { catalogTotal: 138 }), []);
    assert.deepEqual(rulesHit('135+ specialist agents', { catalogTotal: 138, generatedBlock: true }), []);
    assert.deepEqual(rulesHit('Three core agents and 2 agents per panel', { catalogTotal: 138 }), []);
    assert.deepEqual(rulesHit('135+ specialist agents', { catalogTotal: undefined }), [], 'no generated total → rule cannot compare');
  });

  it('compareVersions orders semver cores', () => {
    assert.equal(compareVersions('3.4.0', '3.4.0'), 0);
    assert.equal(compareVersions('4.0.0-rc.1', '3.4.0'), 1);
    assert.equal(compareVersions('3.3.1', '3.4.0'), -1);
    assert.equal(compareVersions('3.10.0', '3.9.9'), 1);
  });
});

describe('claims register integrity', () => {
  it('the repo register validates: rules documented, evidence resolves, exemptions narrow', () => {
    assert.deepEqual(validateRegister(REGISTER, REPO_ROOT), []);
  });

  it('every implemented rule is documented with rationale and authority, and vice versa', () => {
    assert.deepEqual(REGISTER.rules.map((r) => r.id).sort(), Object.keys(RULES).sort());
  });

  it('every claim cites an S-id, a test, or a source file', () => {
    for (const c of REGISTER.claims) {
      assert.ok(c.evidence.every((e) => ['s-id', 'test', 'file'].includes(e.type)), c.id);
    }
  });

  it('the markdown companion names every rule, structural exemption, and line exemption', () => {
    for (const r of REGISTER.rules) assert.ok(REGISTER_MD.includes(`\`${r.id}\``), `md missing rule ${r.id}`);
    for (const s of REGISTER.structuralExemptions) assert.ok(REGISTER_MD.includes(`\`${s.id}\``), `md missing ${s.id}`);
    for (const e of REGISTER.exemptions) assert.ok(REGISTER_MD.includes(`\`${e.id}\``), `md missing exemption ${e.id}`);
    if (REGISTER.exemptions.length === 0) assert.match(REGISTER_MD, /Line-level exemptions: none\./);
  });

  it('every structural exemption carries a reason', () => {
    for (const s of REGISTER.structuralExemptions) assert.ok(s.reason && s.reason.trim(), s.id);
  });
});

describe('claims-lint run() on a temporary repo', () => {
  const tmps = [];
  after(() => { for (const t of tmps) fs.rmSync(t, { recursive: true, force: true }); });

  function makeRepo(files) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'claims-lint-'));
    tmps.push(root);
    for (const [rel, body] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.writeFileSync(path.join(root, rel), body);
    }
    return root;
  }

  function baseRegister(over = {}) {
    return {
      surfaces: [
        { path: 'README.md', kind: 'markdown' },
        { path: 'docs/README.md', kind: 'markdown', optional: true },
        { path: 'CHANGELOG.md', kind: 'changelog', historicalThroughVersion: '3.4.0' },
        { path: 'plugin.json', kind: 'json', fields: ['description', 'plugins[].description'] },
      ],
      rules: Object.keys(RULES).map((id) => ({ id, summary: 's', rationale: 'r', authority: 'PD-70' })),
      structuralExemptions: [],
      exemptions: [],
      sIds: [{ id: 'S1', title: 'tracks', files: ['src/engine.cjs'] }],
      claims: [
        { id: 'r1', surface: 'README.md', quote: '**Tracks**', status: 'supported', evidence: [{ type: 's-id', ref: 'S1' }] },
        { id: 'c1', surface: 'CHANGELOG.md', quote: 'Added the engine', status: 'supported', evidence: [{ type: 'file', ref: 'src/engine.cjs' }] },
        { id: 'c2', surface: 'CHANGELOG.md', quote: 'New rc entry', status: 'supported', evidence: [{ type: 'test', ref: 'test/engine.test.js', name: 'engine works' }] },
        { id: 'p1', surface: 'plugin.json', quote: 'governed pipeline', status: 'supported', evidence: [{ type: 's-id', ref: 'S1' }] },
      ],
      ...over,
    };
  }

  const CLEAN = {
    'src/engine.cjs': '// engine\n',
    'test/engine.test.js': "test('engine works', () => {});\n",
    'README.md': '# Demo\n\n- **Tracks** — three tracks over one state machine\n\n```text\n| Cost | $1.84 |\n```\n',
    'CHANGELOG.md': '# Changelog\n\n## [Unreleased]\n\n- Added the engine\n\n## [4.0.0-rc.1] - 2026-12-10\n\n- New rc entry\n\n## [3.4.0] - 2026-10-03\n\n- Autonomous pipeline with unlimited skills (historical)\n',
    'plugin.json': `${JSON.stringify({ description: 'A governed pipeline', plugins: [{ description: 'A governed pipeline' }] }, null, 2)}\n`,
  };

  it('a clean repo passes and historical CHANGELOG sections are not scanned', () => {
    const root = makeRepo(CLEAN);
    const r = run({ root, register: baseRegister() });
    assert.deepEqual({ errors: r.errors, violations: r.violations, unmapped: r.unmapped, staleClaims: r.staleClaims },
      { errors: [], violations: [], unmapped: [], staleClaims: [] });
    assert.equal(r.ok, true);
    assert.ok(!r.scanned.includes('docs/README.md'), 'optional docs index absent is fine');
  });

  it('reports banned phrasing with file and line across markdown, changelog, and json', () => {
    const root = makeRepo({
      ...CLEAN,
      'README.md': '# Demo\n\n- **Tracks** — an autonomous pipeline\n',
      'CHANGELOG.md': '# Changelog\n\n## [Unreleased]\n\n- Added the engine, 3x faster\n\n## [4.0.0-rc.1] - 2026-12-10\n\n- New rc entry: nothing ships without review\n',
      'plugin.json': `${JSON.stringify({ description: 'A governed pipeline on a managed control plane', plugins: [{ description: 'A governed pipeline' }] }, null, 2)}\n`,
    });
    const r = run({ root, register: baseRegister() });
    assert.equal(r.ok, false);
    const got = r.violations.map((v) => `${v.file}:${v.line}:${v.rule}`).sort();
    assert.deepEqual(got, [
      'CHANGELOG.md:5:performance-number',
      'CHANGELOG.md:9:absolute-guarantee',
      'README.md:3:autonomous-capability',
      'plugin.json:2:managed-plane',
    ]);
  });

  it('identical manifest strings in two fields are reported on their own lines', () => {
    const desc = 'A governed autonomous pipeline';
    const root = makeRepo({ ...CLEAN, 'plugin.json': `${JSON.stringify({ description: desc, plugins: [{ description: desc }] }, null, 2)}\n` });
    const r = run({ root, register: baseRegister() });
    assert.deepEqual(r.violations.map((v) => `${v.file}:${v.line}:${v.rule}`), ['plugin.json:2:autonomous-capability', 'plugin.json:5:autonomous-capability']);
  });

  it('a docs index is scanned once it exists', () => {
    const root = makeRepo({ ...CLEAN, 'docs/README.md': '# Docs\n\nAutoEng runs everything.\n' });
    const r = run({ root, register: baseRegister() });
    assert.deepEqual(r.violations.map((v) => `${v.file}:${v.rule}`), ['docs/README.md:autoeng-unlabelled']);
  });

  it('an unmapped claim candidate fails (README bold bullet, changelog entry, manifest description)', () => {
    const root = makeRepo({
      ...CLEAN,
      'README.md': '# Demo\n\n- **Tracks** — three tracks\n- **Replay** — replays every transition\n',
      'CHANGELOG.md': '# Changelog\n\n## [Unreleased]\n\n- Added the engine\n- Unmapped new entry\n\n## [4.0.0-rc.1] - 2026-12-10\n\n- New rc entry\n',
      'plugin.json': `${JSON.stringify({ description: 'A governed pipeline', plugins: [{ description: 'Something else entirely' }] }, null, 2)}\n`,
    });
    const r = run({ root, register: baseRegister() });
    assert.deepEqual(r.unmapped.map((u) => `${u.file}:${u.line}`).sort(), ['CHANGELOG.md:6', 'README.md:4', 'plugin.json:5']);
    assert.equal(r.ok, false);
  });

  it('a claim whose quote disappeared from its surface is stale', () => {
    const root = makeRepo({ ...CLEAN, 'README.md': '# Demo\n\nNo bullets here.\n' });
    const r = run({ root, register: baseRegister() });
    assert.deepEqual(r.staleClaims.map((s) => s.id), ['r1']);
    assert.equal(r.ok, false);
  });

  it('an exemption suppresses only its line, and an unused exemption fails', () => {
    const files = { ...CLEAN, 'README.md': '# Demo\n\n- **Tracks** — three tracks\n\nQuoting the old line: "Nothing ships without a person" was retracted.\nNothing ships without a person.\n' };
    const ex = { id: 'retraction-quote', file: 'README.md', rule: 'absolute-guarantee', contains: 'Quoting the old line', reason: 'quotes the retracted claim' };
    const r = run({ root: makeRepo(files), register: baseRegister({ exemptions: [ex] }) });
    assert.deepEqual(r.violations.map((v) => v.line), [6]);
    assert.deepEqual(r.errors, []);

    const unused = run({ root: makeRepo(CLEAN), register: baseRegister({ exemptions: [ex] }) });
    assert.ok(unused.errors.some((e) => /retraction-quote no longer matches/.test(e)));
    assert.equal(unused.ok, false);
  });

  it('vague or reasonless exemptions are rejected', () => {
    const reg = baseRegister({ exemptions: [
      { id: 'too-broad', file: 'README.md', rule: 'unlimited', contains: 'the', reason: 'x' },
      { id: 'no-reason', file: 'README.md', rule: 'unlimited', contains: 'a specific substring', reason: ' ' },
      { id: 'bad-rule', file: 'README.md', rule: 'no-such-rule', contains: 'a specific substring', reason: 'x' },
    ] });
    const errors = validateRegister(reg, makeRepo(CLEAN));
    assert.ok(errors.some((e) => /too-broad needs a specific/.test(e)));
    assert.ok(errors.some((e) => /no-reason has no reason/.test(e)));
    assert.ok(errors.some((e) => /bad-rule names unknown rule/.test(e)));
  });

  it('broken evidence fails closed: missing file, unknown S-id, missing test name, blank quote, partial without gap', () => {
    const reg = baseRegister({ claims: [
      { id: 'e1', surface: 'README.md', quote: '**Tracks**', status: 'supported', evidence: [{ type: 'file', ref: 'src/missing.cjs' }] },
      { id: 'e2', surface: 'README.md', quote: '**Tracks**', status: 'supported', evidence: [{ type: 's-id', ref: 'S99' }] },
      { id: 'e3', surface: 'README.md', quote: '**Tracks**', status: 'supported', evidence: [{ type: 'test', ref: 'test/engine.test.js', name: 'no such test' }] },
      { id: 'e4', surface: 'README.md', quote: '  ', status: 'supported', evidence: [{ type: 's-id', ref: 'S1' }] },
      { id: 'e5', surface: 'README.md', quote: '**Tracks**', status: 'partial', evidence: [{ type: 's-id', ref: 'S1' }] },
      { id: 'e6', surface: 'README.md', quote: '**Tracks**', status: 'supported', evidence: [] },
      { id: 'e7', surface: 'README.md', quote: '**Tracks**', status: 'supported', evidence: [{ type: 'vibes', ref: 'x' }] },
    ] });
    const errors = validateRegister(reg, makeRepo(CLEAN));
    for (const re of [/e1 evidence missing/, /e2 cites unknown S99/, /e3 test name not found/, /e4 has a blank quote/, /e5 is partial but has no gap/, /e6 has no evidence/, /e7 has evidence of unknown type/]) {
      assert.ok(errors.some((e) => re.test(e)), String(re));
    }
  });

  it('a missing required surface or an undocumented rule fails closed', () => {
    const root = makeRepo({ ...CLEAN });
    fs.rmSync(path.join(root, 'CHANGELOG.md'));
    const r = run({ root, register: baseRegister() });
    assert.ok(r.errors.includes('required surface missing: CHANGELOG.md'));
    const reg = baseRegister();
    reg.rules = reg.rules.filter((x) => x.id !== 'unlimited');
    assert.ok(validateRegister(reg, root).includes('rule unlimited is implemented but not documented in the register'));
  });

  it('an agents/subagents tree that yields no generated total is an error, not a disabled rule', () => {
    const root = makeRepo(CLEAN);
    fs.mkdirSync(path.join(root, 'agents', 'subagents'), { recursive: true });
    const r = run({ root, register: baseRegister() });
    assert.ok(r.errors.some((e) => /generated catalog total is not a positive integer/.test(e)));
    assert.equal(r.ok, false);
  });

  it('an unparseable manifest is an error, not a silent pass', () => {
    const root = makeRepo({ ...CLEAN, 'plugin.json': '{ not json' });
    const r = run({ root, register: baseRegister() });
    assert.ok(r.errors.some((e) => /cannot parse surface plugin.json/.test(e)));
    assert.equal(r.ok, false);
  });
});

describe('claims-lint on this repository', () => {
  it('every public surface passes: no banned phrasing, every claim mapped and current', () => {
    const r = run();
    const lines = [
      ...r.errors.map((e) => `error: ${e}`),
      ...r.violations.map((v) => `${v.file}:${v.line} [${v.rule}] "${v.phrase}"`),
      ...r.unmapped.map((u) => `${u.file}:${u.line} [unmapped-claim] ${u.text}`),
      ...r.staleClaims.map((s) => `${s.surface} [stale-claim] ${s.id}`),
    ];
    assert.deepEqual(lines, [], `claims-lint findings:\n${lines.join('\n')}`);
    assert.equal(r.ok, true);
  });

  it('the stale-count rule is armed with the generated total on this repo', () => {
    const { catalogTotal } = run();
    assert.ok(Number.isInteger(catalogTotal) && catalogTotal > 0);
  });

  it('package.json exposes npm run claims:lint and keeps it out of verify (npm test enforces it)', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
    assert.equal(pkg.scripts['claims:lint'], 'node scripts/claims-lint.cjs');
    assert.ok(!pkg.scripts.verify.includes('claims-lint'));
  });

  it('the CLI exit code and --json report agree with run()', () => {
    const res = spawnSync(process.execPath, [path.join(REPO_ROOT, 'scripts/claims-lint.cjs'), '--json'], { cwd: REPO_ROOT, encoding: 'utf8' });
    const report = JSON.parse(res.stdout);
    assert.equal(res.status, report.ok ? 0 : 1);
    assert.ok(report.scanned.includes('README.md'));
  });
});
