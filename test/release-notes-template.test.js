'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { lintLine } = require('../scripts/claims-lint.cjs');
const { extractUnreleased } = require('../scripts/release-prepare.cjs');

const REPO_ROOT = path.resolve(__dirname, '..');
const TEMPLATE_REL = 'docs/ops/release-notes-template.md';
const FIXTURE_REPO = path.join(REPO_ROOT, 'test', 'fixtures', 'release-prepare', 'repo');
const SCRIPT = path.join(REPO_ROOT, 'scripts', 'release-prepare.cjs');
const posixOnly = { skip: process.platform === 'win32' ? 'release:prepare is POSIX-only' : false };

const REQUIRED_HEADINGS = [
  '# Agentic SWE <tag>',
  '## Highlights',
  '## Breaking changes',
  '## Upgrade notes',
  '## Changes',
  '## Evidence',
  '## Checksums (SHA256SUMS)',
  '## Known limits',
];
const EVIDENCE_BUNDLE_LINK = 'https://github.com/agentic-swe/agentic-swe/releases/download/<tag>/release-evidence.json';

function read(rel) {
  return fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
}

/** Body of the single ~~~markdown block. */
function templateBlock(md) {
  const m = /^~~~markdown\n([\s\S]*?)\n~~~$/m.exec(md);
  return m ? m[1] : null;
}

function sectionOf(block, heading) {
  const lines = block.split('\n');
  const start = lines.indexOf(heading);
  if (start === -1) return '';
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => /^#{1,2}\s/.test(l));
  return (end === -1 ? rest : rest.slice(0, end)).join('\n');
}

/** Problems with the template page; empty when it is fine. */
function templateProblems(md) {
  const block = templateBlock(md);
  if (block == null) return ['no ~~~markdown template block'];
  const problems = [];
  const lines = block.split('\n');
  for (const h of REQUIRED_HEADINGS) {
    if (!lines.includes(h)) problems.push(`missing section ${h}`);
  }
  const order = REQUIRED_HEADINGS.map((h) => lines.indexOf(h)).filter((i) => i !== -1);
  if (order.some((v, i) => i > 0 && v < order[i - 1])) problems.push('sections out of order');
  const evidence = sectionOf(block, '## Evidence');
  if (!evidence.includes(`(${EVIDENCE_BUNDLE_LINK})`)) problems.push('Evidence has no evidence-bundle link placeholder');
  if (!/\[`test \(22\)`\]\(https:\/\/github\.com\/agentic-swe\/agentic-swe\/actions\/runs\/<run id>\)/.test(evidence)) {
    problems.push('Evidence has no CI run link placeholder');
  }
  const sums = sectionOf(block, '## Checksums (SHA256SUMS)');
  for (const ext of ['tar.gz', 'zip']) {
    if (!sums.includes(`<sha256>  agentic-swe-<tag>.${ext}`)) problems.push(`Checksums has no placeholder for the .${ext} archive`);
  }
  if (!sums.includes('shasum -a 256 -c SHA256SUMS')) problems.push('Checksums has no verify command');
  const limits = sectionOf(block, '## Known limits');
  if (!/no agent task-success measurement/.test(limits)) problems.push('Known limits does not state "no agent task-success measurement"');
  if (!/process-level only/.test(limits)) problems.push('Known limits does not state the process-level sandbox limit');
  if (!/Planned — not implemented/.test(limits)) problems.push('Known limits does not label managed/hybrid "Planned — not implemented"');
  return problems;
}

/** Template line → regex: <placeholders> match any text; HTML comments are dropped. */
function linePattern(line) {
  const text = line.replace(/\s*<!--[\s\S]*?-->\s*$/, '');
  const parts = text.split(/<[^<>]+>/);
  return new RegExp(`^${parts.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.+')}$`);
}

/** Non-empty lines grouped by their `#`/`##` heading; lines before the first `##` go under '' (title block). */
function bySection(lines) {
  const out = new Map([['', []]]);
  let current = '';
  for (const line of lines) {
    if (!line.trim()) continue;
    if (/^##\s/.test(line)) {
      current = line;
      if (!out.has(current)) out.set(current, []);
      continue;
    }
    out.get(current).push(line);
  }
  return out;
}

function makeBundle(scratch, version, tag) {
  const repo = fs.mkdtempSync(path.join(scratch, 'repo-'));
  fs.cpSync(FIXTURE_REPO, repo, { recursive: true });
  const pkgPath = path.join(repo, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  pkg.version = version;
  fs.writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);
  const env = {
    PATH: process.env.PATH,
    HOME: scratch,
    TMPDIR: scratch,
    GIT_AUTHOR_NAME: 'Fixture',
    GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
    GIT_COMMITTER_NAME: 'Fixture',
    GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
  };
  for (const args of [['init', '-q', '-b', 'main'], ['add', '-A'], ['commit', '-q', '-m', 'fixture']]) {
    const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8', shell: false, env });
    assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  }
  const out = path.join(scratch, `out-${tag}`);
  const r = spawnSync(process.execPath, [SCRIPT, '--dry-run', '--tag', tag, '--repo', repo, '--out', out, '--json'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    shell: false,
    env,
  });
  assert.equal(r.status, 0, `release:prepare failed: ${r.stdout}${r.stderr}`);
  return {
    notes: fs.readFileSync(path.join(out, 'RELEASE-NOTES.md'), 'utf8'),
    changelog: fs.readFileSync(path.join(repo, 'CHANGELOG.md'), 'utf8'),
  };
}

const page = read(TEMPLATE_REL);

test('AE-046c: release notes template has every required section, including evidence-bundle link and checksum placeholders', () => {
  assert.deepStrictEqual(templateProblems(page), []);
});

test('AE-046c: template keeps every line release:prepare generates outside the CHANGELOG body (final and rc)', posixOnly, () => {
  const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'release-notes-template-')));
  try {
    const template = bySection(templateBlock(page).split('\n'));
    for (const [version, tag] of [['1.2.3', 'v1.2.3'], ['1.2.3-rc.1', 'v1.2.3-rc.1']]) {
      const { notes, changelog } = makeBundle(scratch, version, tag);
      const body = new Set(extractUnreleased(changelog).body.split('\n').map((l) => l.trim()).filter(Boolean));
      const generated = bySection(notes.split('\n')
        .filter((l) => !l.startsWith('> Draft generated by'))
        .filter((l) => !body.has(l.trim())));
      assert.ok(generated.has('## Evidence'), `${tag}: generator output has no Evidence section`);
      assert.ok(generated.has('## Checksums (SHA256SUMS)'), `${tag}: generator output has no Checksums section`);
      if (tag.includes('-rc.')) assert.ok(generated.get('').some((l) => /^Release candidate/.test(l)), 'rc notes carry the pre-release line');
      for (const [section, lines] of generated) {
        assert.ok(template.has(section), `${tag}: template has no section ${section || '(title block)'}`);
        const patterns = template.get(section).map(linePattern);
        for (const line of lines) {
          assert.ok(patterns.some((re) => re.test(line)), `${tag}: generated line in ${section || 'title block'} not covered by the template: ${line}`);
        }
      }
    }
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});

test('AE-046c: the evidence bundle the template links is attached by the documented draft-release command', () => {
  const checklist = read('docs/RELEASE-CHECKLIST.md');
  const create = /^\s*gh release create[\s\S]*?```/m.exec(checklist);
  assert.ok(create, 'RELEASE-CHECKLIST.md has no gh release create command');
  assert.match(create[0], /--draft/);
  for (const asset of ['release-evidence.json', 'SHA256SUMS', '.tar.gz', '.zip']) {
    assert.ok(create[0].includes(asset), `draft release command does not attach ${asset}`);
  }
  assert.match(page, /\(\.\.\/RELEASE-CHECKLIST\.md#versioning\)/);
  assert.match(checklist, /^## Versioning$/m);
});

test('AE-046c: template text passes every claims-lint rule', () => {
  const findings = [];
  let heading = '';
  page.split('\n').forEach((line, i) => {
    if (/^#{1,6}\s/.test(line)) heading = line;
    for (const f of lintLine({ line, heading, generatedBlock: false })) findings.push(`${i + 1} [${f.rule}] ${f.phrase}`);
  });
  assert.deepStrictEqual(findings, []);
});

test('AE-046c: template checks fail when a required part is removed (guards against a vacuous pass)', () => {
  const cases = [
    ['## Breaking changes\n', '', /missing section ## Breaking changes/],
    ['## Known limits\n', '', /missing section ## Known limits/],
    [`(${EVIDENCE_BUNDLE_LINK})`, '(release-evidence.json)', /evidence-bundle link/],
    ['<sha256>  agentic-swe-<tag>.zip', '', /\.zip archive/],
    ['There is no agent task-success measurement.', 'Fast.', /no agent task-success measurement/],
    ['~~~markdown', '```markdown', /no ~~~markdown template block/],
  ];
  for (const [from, to, re] of cases) {
    assert.ok(page.includes(from), `fixture string not in template: ${from}`);
    assert.match(templateProblems(page.replace(from, to)).join('\n'), re);
  }
  const swapped = page.replace('## Highlights', '## TMP').replace('## Upgrade notes', '## Highlights').replace('## TMP', '## Upgrade notes');
  assert.match(templateProblems(swapped).join('\n'), /out of order/);
  assert.ok(!linePattern('- Commit: `<commit sha>`').test('- Commit: ``'));
  assert.ok(linePattern('- Commit: `<commit sha>`').test('- Commit: `abc123`'));
});
