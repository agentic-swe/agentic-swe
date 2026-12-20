'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const POLICY = 'docs/ops/dependency-and-patch-policy.md';

function read(rel) {
  return fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
}

function stripCodeFences(md) {
  return md.replace(/^```[\s\S]*?^```/gm, '');
}

function githubSlug(heading) {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s/g, '-');
}

function headingSlugs(md) {
  return new Set(
    stripCodeFences(md)
      .split('\n')
      .filter((l) => /^#{1,6}\s/.test(l))
      .map((l) => githubSlug(l.replace(/^#{1,6}\s+/, '').replace(/`/g, ''))),
  );
}

function links(md) {
  return [...stripCodeFences(md).matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1]);
}

test('dependency and patch policy exists', () => {
  assert.ok(fs.existsSync(path.join(REPO_ROOT, POLICY)), `${POLICY} is missing`);
});

test('every relative link and anchor in the policy resolves', () => {
  const md = read(POLICY);
  const rel = links(md).filter((l) => !/^[a-z][a-z0-9+.-]*:/i.test(l));
  assert.ok(rel.length >= 5, 'policy links its sources');
  for (const link of rel) {
    const [file, anchor] = link.split('#');
    const target = file ? path.normalize(path.join(path.dirname(POLICY), file)) : POLICY;
    assert.ok(fs.existsSync(path.join(REPO_ROOT, target)), `${link} -> ${target} does not exist`);
    if (anchor && target.endsWith('.md')) {
      assert.ok(headingSlugs(read(target)).has(anchor), `${link}: no heading #${anchor} in ${target}`);
    }
  }
  for (const url of links(md).filter((l) => /^https?:/i.test(l))) {
    assert.match(url, /^https:\/\/github\.com\/agentic-swe\/agentic-swe\/pull\/\d+$/, `unexpected external link ${url}`);
  }
});

test('policy keeps DCO strict and claims no bot exemption', () => {
  const md = read(POLICY);
  assert.match(md, /^## DCO stays strict$/m);
  assert.match(md, /no bot exemption/i);
  assert.match(md, /PD-72/);
  const lines = stripCodeFences(md).split('\n');
  for (const line of lines.filter((l) => /\b(exempt\w*|bypass\w*|allowlist\w*|skip\w*)\b/i.test(l))) {
    assert.match(line, /\b(no|not|never|none|instead of|do not)\b/i, `affirmative exemption/bypass wording: ${line.trim()}`);
  }
  assert.doesNotMatch(md, /--no-verify|core\.hooksPath|HUSKY=0/, 'no hook bypass instructions');

  const dcoSources = ['scripts/dco-check.cjs', 'scripts/lib/skills/dco-check.cjs'].map(read).join('\n');
  assert.doesNotMatch(dcoSources, /dependabot|\[bot\]/i, 'dco-check has no bot special case');
});

test('policy covers the redo procedure, security updates, audit gate, timing, and owner', () => {
  const md = read(POLICY);
  const body = stripCodeFences(md);
  for (const heading of ['Who decides', 'Redoing a Dependabot pull request', 'Security updates', 'Timing']) {
    assert.match(md, new RegExp(`^##+ ${heading}$`, 'm'), `missing section: ${heading}`);
  }
  assert.match(md, /gh pr diff/, 'match the bot diff');
  assert.match(md, /dist\.integrity/, 'lockfile integrity checked against the registry');
  assert.match(md, /npm audit signatures/);
  assert.match(md, /npm test --prefix agents\/plugin-runtime\/brainstorm-server/, 'sub-package tests');
  assert.match(md, /gh pr close/, 'bot PR closed with a link');
  assert.match(md, /git\/refs\/heads\/\$B/, 'dependabot branch deleted when still present');
  assert.match(md, /echo 404/, 'branch deletion confirmed by a 404');
  assert.match(md, /git commit -s/);
  assert.match(body, /no SLA/i);
  assert.doesNotMatch(body, /\bwithin \d+ (hours?|days?|business days?)\b/i, 'no time guarantee');
  assert.match(body, /founder/i);
});

test('policy matches the repository it describes', () => {
  const md = read(POLICY);
  const ci = read('.github/workflows/ci.yml');
  const audit = 'npm audit --omit=dev --audit-level=high';
  assert.ok(ci.includes(audit), 'ci.yml runs the audit gate');
  assert.ok(md.includes(audit), 'policy quotes the exact audit gate command');

  const pkg = JSON.parse(read('package.json'));
  for (const dep of Object.keys(pkg.dependencies || {})) assert.ok(md.includes(`\`${dep}\``), `runtime dependency ${dep} listed`);
  for (const dep of Object.keys(pkg.devDependencies || {})) assert.ok(md.includes(`\`${dep}\``), `devDependency ${dep} listed`);
  const brainstorm = JSON.parse(read('agents/plugin-runtime/brainstorm-server/package.json'));
  assert.ok(brainstorm.scripts && brainstorm.scripts.test, 'brainstorm-server has an npm test script');
  for (const dep of Object.keys(brainstorm.dependencies || {})) assert.ok(md.includes(`\`${dep}\``), `brainstorm-server dependency ${dep} listed`);
  assert.ok(fs.existsSync(path.join(REPO_ROOT, 'test', 'brainstorm-server.test.js')));

  const dependabotConfig = ['.github/dependabot.yml', '.github/dependabot.yaml'].some((f) => fs.existsSync(path.join(REPO_ROOT, f)));
  if (!dependabotConfig) {
    assert.match(md, /no `\.github\/dependabot\.yml`/i, 'policy states there is no dependabot.yml');
  } else {
    assert.doesNotMatch(md, /no `\.github\/dependabot\.yml`/i, 'policy does not claim the file is absent');
    assert.ok(md.includes('](../../.github/dependabot.yml)'), 'policy links .github/dependabot.yml');
    assert.match(md, /PD-75/, 'policy names the approving decision');
    assert.match(md, /open-pull-requests-limit: 0/, 'policy states version updates are off');
    for (const dir of ['/bench/corpus/*/repo', '/bench/tasks/*/repo', '/test/fixtures/**']) {
      assert.ok(md.includes(`\`${dir}\``), `policy lists ignored fixture directory ${dir}`);
    }
  }
});
