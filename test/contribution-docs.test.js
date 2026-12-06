'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { minimalChildEnv } = require('../scripts/lib/shared/child-env.cjs');

const REPO_ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');

const CONTRIBUTION_DOCS = [
  'CONTRIBUTING.md',
  'DCO.md',
  'README.md',
  'docs/branch-workflow.md',
  'docs/skill-contribution.md',
  '.opencode/INSTALL.md',
];
const DISCUSSIONS_URL = 'https://github.com/agentic-swe/agentic-swe/discussions';

function stripCodeFences(md) {
  return md.replace(/^\s*```[\s\S]*?^\s*```/gm, '');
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

function relativeLinks(md) {
  const out = [];
  for (const m of stripCodeFences(md).matchAll(/\]\(([^)\s]+)\)/g)) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(m[1])) continue;
    out.push(m[1]);
  }
  for (const m of stripCodeFences(md).matchAll(/href="([^"]+)"/g)) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(m[1])) continue;
    out.push(m[1]);
  }
  return out;
}

function brokenLinks(rel) {
  const broken = [];
  for (const link of relativeLinks(read(rel))) {
    const [file, anchor] = link.split('#');
    const targetRel = file ? path.normalize(path.join(path.dirname(rel), file)) : rel;
    if (!fs.existsSync(path.join(REPO_ROOT, targetRel))) {
      broken.push(`${link} (no file ${targetRel})`);
      continue;
    }
    if (anchor && targetRel.endsWith('.md') && !headingSlugs(read(targetRel)).has(anchor)) {
      broken.push(`${link} (no #${anchor} in ${targetRel})`);
    }
  }
  return broken;
}

function sourceCodes(rel) {
  return [...read(rel).matchAll(/code:\s*'([A-Z_]+)'/g)].map((m) => m[1]);
}

test('relative links and anchors in contribution docs and README resolve', () => {
  for (const rel of CONTRIBUTION_DOCS) {
    assert.deepEqual(brokenLinks(rel), [], `${rel} has broken links`);
  }
});

test('link checker reports a missing file and a missing anchor', () => {
  const dir = fs.mkdtempSync(path.join(REPO_ROOT, 'test', '_tmp-contrib-links-'));
  try {
    const rel = path.relative(REPO_ROOT, path.join(dir, 'doc.md'));
    fs.writeFileSync(path.join(dir, 'doc.md'), '# Real heading\n\n[a](nope.md) [b](#missing) [c](#real-heading)\n');
    const broken = brokenLinks(rel);
    assert.equal(broken.length, 2, broken.join('\n'));
    assert.match(broken[0], /no file/);
    assert.match(broken[1], /no #missing/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('README links every community file and Discussions', () => {
  const readme = read('README.md');
  for (const rel of ['GOVERNANCE.md', 'SUPPORT.md', 'SECURITY.md', 'CODE_OF_CONDUCT.md', 'CONTRIBUTING.md']) {
    assert.ok(readme.includes(`](${rel})`), `README does not link ${rel}`);
  }
  assert.ok(readme.includes(`](${DISCUSSIONS_URL})`), 'README does not link GitHub Discussions');
});

test('CONTRIBUTING links community files, Discussions, branch workflow, and the skill guide', () => {
  const md = read('CONTRIBUTING.md');
  for (const rel of [
    'CODE_OF_CONDUCT.md',
    'GOVERNANCE.md',
    'SUPPORT.md',
    'SECURITY.md',
    'DCO.md',
    'docs/branch-workflow.md',
    'docs/skill-contribution.md',
  ]) {
    assert.ok(md.includes(`](${rel})`), `CONTRIBUTING does not link ${rel}`);
  }
  assert.ok(md.includes(DISCUSSIONS_URL), 'CONTRIBUTING does not link Discussions');
  const prefixes = [...read('docs/branch-workflow.md').matchAll(/^\| \w+ \| `(\w+)\/</gm)].map((m) => `${m[1]}/`);
  assert.ok(prefixes.length >= 4, `branch-workflow prefix table not found (${prefixes})`);
  for (const p of ['feature/', 'bugfix/', 'chore/', 'hotfix/']) {
    assert.ok(prefixes.includes(p), `branch-workflow no longer defines ${p}`);
    assert.ok(md.includes(`\`${p}\``), `CONTRIBUTING does not name branch prefix ${p}`);
  }
});

test('CONTRIBUTING documents every DCO failure code that dco-check can emit', () => {
  const md = read('CONTRIBUTING.md');
  const codes = new Set([...sourceCodes('scripts/lib/skills/dco-check.cjs'), ...sourceCodes('scripts/dco-check.cjs')]);
  assert.ok(codes.size >= 8, `expected the dco-check failure codes, found ${[...codes]}`);
  for (const code of codes) {
    assert.ok(md.includes(`\`${code}\``), `CONTRIBUTING does not document dco-check code ${code}`);
  }
});

test('CONTRIBUTING describes the rules dco-check applies', () => {
  const md = read('CONTRIBUTING.md');
  const lib = require('../scripts/lib/skills/dco-check.cjs');
  const msg = 'feat: x\n\nSigned-off-by: A <Alice@Example.com>';

  assert.equal(lib.checkCommitDco({ authorEmail: 'alice@example.com', message: msg, parentCount: 1 }).ok, true);
  assert.match(md, /sign-off email must match the commit author email/i);
  assert.match(md, /comparison ignores case/i);

  assert.equal(lib.checkCommitDco({ authorEmail: 'bob@example.com', message: msg, parentCount: 1 }).code, 'DCO_EMAIL_MISMATCH');
  assert.equal(lib.checkCommitDco({ authorEmail: '', message: msg, parentCount: 1 }).code, 'AUTHOR_EMAIL_BLANK');
  assert.match(md, /blank author email fails/i);

  assert.equal(lib.checkCommitDco({ authorEmail: 'x@example.com', message: 'merge', parentCount: 2 }).skipped, true);
  assert.match(md, /Merge commits \(two or more parents\) are skipped/);

  assert.equal(lib.checkCommitsDco([], { requireNonEmpty: true }).ok, false);
  assert.match(md, /zero\*\* non-merge commits fails closed/);

  const ci = read('.github/workflows/ci.yml');
  assert.match(ci, /node scripts\/dco-check\.cjs --require-commits /, 'ci.yml no longer runs dco-check with --require-commits');
  assert.match(md, /node scripts\/dco-check\.cjs --require-commits <base>\.\.<head>/);
});

test('the documented sign-off fix makes dco-check pass on a real commit', () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'dco-doc-'));
  const env = minimalChildEnv({ GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1' });
  const git = (...args) => {
    const r = spawnSync(
      'git',
      ['-C', repo, '-c', 'user.name=Doc Tester', '-c', 'user.email=doc@example.com', '-c', 'commit.gpgsign=false', ...args],
      { encoding: 'utf8', shell: false, env },
    );
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  const dco = () =>
    spawnSync(process.execPath, [path.join(REPO_ROOT, 'scripts', 'dco-check.cjs'), '--plugin-root', repo, 'base..HEAD'], {
      encoding: 'utf8',
      shell: false,
      env,
    });
  const md = read('CONTRIBUTING.md');
  try {
    git('init', '-q');
    fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n');
    git('add', 'a.txt');
    git('commit', '-q', '-m', 'base');
    git('tag', 'base');
    fs.writeFileSync(path.join(repo, 'b.txt'), 'b\n');
    git('add', 'b.txt');
    git('commit', '-q', '-m', 'unsigned change');

    const before = dco();
    assert.equal(before.status, 1);
    assert.match(before.stdout, /code=DCO_MISSING/);

    assert.ok(md.includes('git commit --amend --no-edit -s'), 'CONTRIBUTING no longer documents the amend fix');
    git('commit', '--amend', '--no-edit', '-s', '-q');
    const after = dco();
    assert.equal(after.status, 0, after.stdout + after.stderr);
    assert.match(after.stdout, /dco-check: PASS \(checked=1/);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test('branch workflow names only required checks that CI produces', () => {
  const ci = read('.github/workflows/ci.yml');
  const matrix = ci.match(/node-version:\s*\[([^\]]*)\]/);
  assert.ok(matrix, 'ci.yml node-version matrix not found');
  const versions = new Set(matrix[1].split(',').map((v) => v.trim().replace(/['"]/g, '')));
  for (const rel of ['docs/branch-workflow.md', 'CONTRIBUTING.md']) {
    for (const m of read(rel).matchAll(/`test \((\d+)\)`/g)) {
      assert.ok(versions.has(m[1]), `${rel} names check test (${m[1]}) but ci.yml tests Node ${[...versions]}`);
    }
  }
});

// Node 18 was the 3.x floor. These files describe that history and are exempt.
const NODE18_EXEMPT = {
  'CHANGELOG.md': 'released-version history (3.x entries)',
  'docs/RELEASE-CHECKLIST.md': 'records that 3.4.0 declared >=18',
  'docs/adr/0002-node-typescript.md': 'ADR context records the prior engines.node',
  'docs/plans/2026-05-17-positioning-and-receipt.md': 'dated historical plan',
  'docs/superpowers/plans/2026-09-03-multi-team-productization.md': 'dated historical plan',
  'docs/superpowers/plans/2026-09-26-control-plane-adoption.md': 'dated historical plan',
};
// Persona prompts under skills/ and agents/ name third-party framework versions, not the pack floor.
const NODE18_SCAN_ROOTS = ['.', 'docs', 'references', '.opencode', 'integrations', 'commands', 'phases', 'templates', 'examples'];
const NODE18_RE = /(?:>=|≥)\s*18\b|\bnode(?:\.js)?\s+18\+|%3E%3D18\b|\bnode-18\b/i;

function publicMarkdown() {
  const out = new Set();
  const walk = (rel, recurse) => {
    const abs = path.join(REPO_ROOT, rel);
    if (!fs.existsSync(abs)) return;
    for (const ent of fs.readdirSync(abs, { withFileTypes: true })) {
      const child = rel === '.' ? ent.name : `${rel}/${ent.name}`;
      if (ent.isDirectory()) {
        if (recurse && ent.name !== 'node_modules') walk(child, true);
      } else if (ent.name.endsWith('.md')) {
        out.add(child);
      }
    }
  };
  for (const root of NODE18_SCAN_ROOTS) walk(root, root !== '.');
  return [...out].sort();
}

test('public docs carry no Node 18 floor outside the listed historical files', () => {
  const files = publicMarkdown();
  assert.ok(files.includes('README.md') && files.includes('.opencode/INSTALL.md') && files.includes('references/defense-in-depth.md'));
  const offenders = files.filter((rel) => !NODE18_EXEMPT[rel] && NODE18_RE.test(read(rel)));
  assert.deepEqual(offenders, [], 'Node 18 literal in public docs');
  for (const rel of Object.keys(NODE18_EXEMPT)) {
    assert.ok(NODE18_RE.test(read(rel)), `${rel} no longer mentions Node 18; drop its exemption`);
  }
});

test('OpenCode install guide states the engines.node floor', () => {
  const engines = JSON.parse(read('package.json')).engines.node;
  assert.ok(read('.opencode/INSTALL.md').includes(`Node.js ${engines}`.replace('>=', '>= ')), `.opencode/INSTALL.md must state Node.js ${engines}`);
});
