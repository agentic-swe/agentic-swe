'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { minimalChildEnv } = require('../scripts/lib/shared/child-env.cjs');
const { SUPPORTED_HOSTS } = require('../scripts/lib/install-state/hosts.cjs');
const HOST_ADAPTERS = require('../config/host-adapters.json');
const { NODE_FLOOR_LABEL } = require('../scripts/lib/shared/node-version.cjs');
const { setup } = require('../scripts/setup.cjs');
const { uninstall } = require('../scripts/lib/install-state/lifecycle.cjs');
const {
  HOST_NAMES,
  MAIN_WARNING,
  guideRel,
  installerFacts,
  dryRunPlan,
  normalizePlanLine,
  planLabel,
  run,
} = require('../scripts/render-host-docs.cjs');

const REPO_ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
const RAW_BASE = 'https://raw.githubusercontent.com/agentic-swe/agentic-swe/main';
const GUIDE_SECTIONS = ['Before you start', 'Install the CLI', 'Configure your repository', 'Verify', 'Limits', 'Uninstall', 'Troubleshooting'];
const CHILD_ENV = { GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1' };

function tmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function gitRepo(dir) {
  fs.mkdirSync(dir, { recursive: true });
  assert.equal(spawnSync('git', ['-C', dir, 'init', '-q'], { env: minimalChildEnv(CHILD_ENV) }).status, 0);
  return dir;
}

function listFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { recursive: true }).filter((rel) => fs.statSync(path.join(dir, rel)).isFile()).sort();
}

function block(text, kind, host) {
  const open = `<!-- host-docs:start kind=${kind}${host ? ` host=${host}` : ''} -->\n`;
  const start = text.indexOf(open);
  assert.ok(start >= 0, `missing ${open.trim()}`);
  const end = text.indexOf('<!-- host-docs:end -->', start);
  return text.slice(start + open.length, end);
}

function stripCodeFences(md) {
  return md.replace(/^\s*```[\s\S]*?^\s*```/gm, '');
}

function githubSlug(heading) {
  return heading.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');
}

function headingSlugs(md) {
  return new Set([...stripCodeFences(md).matchAll(/^#{1,6} (.+)$/gm)].map((m) => githubSlug(m[1])));
}

/** Relative links and anchors in `rel` that do not resolve. */
function brokenLinks(rel, root = REPO_ROOT) {
  const md = fs.readFileSync(path.join(root, rel), 'utf8');
  const broken = [];
  for (const [, target] of stripCodeFences(md).matchAll(/\]\(([^)\s]+)\)/g)) {
    if (/^(?:https?:|mailto:)/.test(target)) continue;
    const [file, anchor] = target.split('#');
    const abs = file ? path.resolve(path.dirname(path.join(root, rel)), file) : path.join(root, rel);
    if (!fs.existsSync(abs)) {
      broken.push(`${target} (no file)`);
      continue;
    }
    if (anchor && abs.endsWith('.md') && !headingSlugs(fs.readFileSync(abs, 'utf8')).has(anchor)) {
      broken.push(`${target} (no anchor)`);
    }
  }
  return broken;
}

function readmeSection(readme, heading) {
  const start = readme.indexOf(`\n## ${heading}\n`);
  assert.ok(start >= 0, `README section "${heading}" missing`);
  const end = readme.indexOf('\n## ', start + 1);
  return readme.slice(start, end < 0 ? undefined : end);
}

test('docs/hosts has exactly one guide per setup host plus the index', () => {
  const files = fs.readdirSync(path.join(REPO_ROOT, 'docs', 'hosts')).sort();
  assert.deepEqual(files, ['README.md', ...SUPPORTED_HOSTS.map((h) => `${h}.md`)].sort());
  assert.deepEqual(Object.keys(HOST_NAMES).sort(), [...SUPPORTED_HOSTS].sort(), 'display name per host');
  for (const host of SUPPORTED_HOSTS) {
    const guide = read(guideRel(host));
    assert.match(guide, new RegExp(`^# ${HOST_NAMES[host]}\\n`), `${host} title`);
    for (const heading of GUIDE_SECTIONS) assert.ok(guide.includes(`\n## ${heading}\n`), `${host}: missing "## ${heading}"`);
    assert.ok(guide.includes(`agentic-swe setup --host ${host} --dry-run`), `${host}: dry-run command`);
    for (const [, other] of guide.matchAll(/--host ([a-z][\w-]*)/g)) assert.equal(other, host, `${host} guide names --host ${other}`);
  }
});

test('generated host docs are fresh (render-host-docs --check)', () => {
  const res = spawnSync(process.execPath, ['scripts/render-host-docs.cjs', '--check'], {
    cwd: REPO_ROOT, encoding: 'utf8', env: minimalChildEnv(CHILD_ENV),
  });
  assert.equal(res.status, 0, `render-host-docs --check failed:\n${res.stderr}`);
});

test('render-host-docs --check reports drift, a missing marker, and a missing guide, and a rewrite fixes drift', () => {
  const root = tmp('host-docs-root-');
  try {
    for (const rel of ['install.sh', 'install.ps1']) fs.copyFileSync(path.join(REPO_ROOT, rel), path.join(root, rel));
    fs.cpSync(path.join(REPO_ROOT, 'docs', 'hosts'), path.join(root, 'docs', 'hosts'), { recursive: true });
    const quiet = { write() {} };
    const capture = () => { const lines = []; return { lines, write: (s) => lines.push(s) }; };
    assert.equal(run({ check: true, root, out: quiet, err: quiet }), 0);

    // A release pin (npm run installer:pin) moves both defaults together; the docs stay fresh.
    const pin = (rel, re, line) => {
      const abs = path.join(root, rel);
      fs.writeFileSync(abs, fs.readFileSync(abs, 'utf8').replace(re, line));
    };
    pin('install.sh', /^DEFAULT_REF="[^"]+"$/m, 'DEFAULT_REF="v4.0.0"');
    pin('install.sh', /^DEFAULT_SHA256="[0-9a-f]+"$/m, `DEFAULT_SHA256="${'a'.repeat(64)}"`);
    pin('install.ps1', /^\$DefaultRef = "[^"]+"$/m, '$DefaultRef = "v4.0.0"');
    pin('install.ps1', /^\$DefaultSha256 = "[0-9a-f]+"$/m, `$DefaultSha256 = "${'b'.repeat(64)}"`);
    assert.equal(run({ check: true, root, out: quiet, err: quiet }), 0, 'a release pin must not stale the host docs');

    const kiro = path.join(root, guideRel('kiro'));
    const original = fs.readFileSync(kiro, 'utf8');
    fs.writeFileSync(kiro, original.replace('- **Policy hook:** yes.', '- **Policy hook:** no.'));
    let err = capture();
    assert.equal(run({ check: true, root, out: quiet, err }), 1);
    assert.match(err.lines.join(''), /DRIFT: docs\/hosts\/kiro\.md/);
    assert.equal(run({ check: false, root, out: quiet, err: quiet }), 0);
    assert.equal(fs.readFileSync(kiro, 'utf8'), original);

    fs.writeFileSync(kiro, original.replace(/<!-- host-docs:start kind=facts host=kiro -->[\s\S]*?<!-- host-docs:end -->/, ''));
    err = capture();
    assert.equal(run({ check: true, root, out: quiet, err }), 1);
    assert.match(err.lines.join(''), /NO-MARKER: docs\/hosts\/kiro\.md \(kind=facts\)/);

    fs.writeFileSync(kiro, original.replace('kind=facts host=kiro', 'kind=facts host=cursor'));
    assert.throws(() => run({ check: true, root, out: quiet, err: quiet }), /host=cursor, expected kiro/);

    fs.rmSync(kiro);
    err = capture();
    assert.equal(run({ check: true, root, out: quiet, err }), 1);
    assert.match(err.lines.join(''), /MISSING: docs\/hosts\/kiro\.md/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('setup --dry-run --host <h> runs for every host, writes nothing, and prints the plan in its guide', () => {
  const base = tmp('host-guides-dry-run-');
  try {
    for (const host of SUPPORTED_HOSTS) {
      const target = gitRepo(path.join(base, host, 'repo'));
      const home = path.join(base, host, 'home');
      fs.mkdirSync(home);
      const res = spawnSync(process.execPath, [path.join(REPO_ROOT, 'bin', 'agentic-swe.cjs'), 'setup', '--dry-run', '--host', host, '--target', target], {
        cwd: target, encoding: 'utf8', env: minimalChildEnv({ ...CHILD_ENV, HOME: home, USERPROFILE: home }),
      });
      assert.equal(res.status, 0, `${host}: ${res.stderr}`);
      const lines = res.stdout.trim().split('\n');
      assert.equal(lines[0], `Dry run, nothing written. Would configure: ${host}`);
      const plan = lines.slice(1).map((line) => normalizePlanLine(line.replace(/^- /, ''), { target, home }));
      assert.ok(plan.length > 0, `${host}: empty plan`);
      const documented = block(read(guideRel(host)), 'facts', host).match(/```text\n([\s\S]*?)\n```/)[1]
        .split('\n').map((line) => line.replace(/^- /, ''));
      assert.deepEqual(plan, documented, `${host}: guide plan differs from setup --dry-run`);
      assert.deepEqual(listFiles(target).filter((f) => !f.startsWith('.git/')), [], `${host}: dry run wrote into the repository`);
      assert.deepEqual(listFiles(home), [], `${host}: dry run wrote into HOME`);
    }
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('matrix rows follow SUPPORTED_HOSTS and host-adapters.json', () => {
  const matrix = block(read('docs/hosts/README.md'), 'matrix');
  const rows = [...matrix.matchAll(/^\| \[([^\]]+)\]\(([\w-]+)\.md\) \| `([\w-]+)` \| (stable|partial|instruction-only) \| (yes|no) \|/gm)];
  assert.deepEqual(rows.map((r) => r[3]), SUPPORTED_HOSTS);
  for (const [, name, file, host, , hook] of rows) {
    assert.equal(file, host);
    assert.equal(name, HOST_NAMES[host]);
    assert.equal(hook === 'yes', HOST_ADAPTERS[host].policy_hook === true, `${host} policy hook`);
  }
});

test('install text matches the merged installers (default release, checksum, AGENTIC_SWE_REF=main warning)', () => {
  assert.match(installerFacts().ref, /^v\d+\.\d+\.\d+$/);
  const install = block(read('docs/hosts/README.md'), 'install');
  assert.match(install, /installs the latest published release \(the tag in `DEFAULT_REF` at the top of\s+`install\.sh`\) and checks the download against the SHA-256/);
  assert.match(install, /`AGENTIC_SWE_REF=main`[\s\S]*no published checksum[\s\S]*warning that the download is not verified/);
  assert.match(install, /`AGENTIC_SWE_REF` to its tag and `AGENTIC_SWE_SHA256`/);
  assert.doesNotMatch(install, /\bv\d+\.\d+\.\d+\b/, 'install text must not name a release tag (installer:pin would leave it stale)');
  for (const script of ['install.sh', 'install.ps1']) {
    assert.match(read(script), /download not verified/i, `${script} unverified-download warning`);
  }
  assert.ok(install.includes(`Node.js ${NODE_FLOOR_LABEL} or newer`));
  assert.equal(`>=${NODE_FLOOR_LABEL}`, JSON.parse(read('package.json')).engines.node);
  for (const script of ['install.sh', 'install.ps1']) {
    assert.ok(read(script).includes(`Node.js ${NODE_FLOOR_LABEL} or newer`), `${script} Node floor`);
  }
  for (const host of SUPPORTED_HOSTS) {
    assert.equal(block(read(guideRel(host)), 'install', host), install, `${host}: install block differs from the index`);
  }

  const quickstart = readmeSection(read('README.md'), 'Quickstart');
  assert.ok(quickstart.includes(`curl -fsSL ${RAW_BASE}/install.sh | bash`));
  assert.ok(quickstart.includes(`irm ${RAW_BASE}/install.ps1 | iex`));
  assert.ok(install.includes(`curl -fsSL ${RAW_BASE}/install.sh | bash`));
  assert.ok(install.includes(`irm ${RAW_BASE}/install.ps1 | iex`));
  assert.match(quickstart, /installs the latest published release and checks the download against the SHA-256/);
  assert.match(quickstart, /`AGENTIC_SWE_REF=main`[^.]*no published checksum/);
  assert.match(quickstart, /\]\(docs\/hosts\/README\.md#install-the-cli\)/);
  assert.doesNotMatch(read('README.md'), /agentic-swe\.github\.io\/agentic-swe\/docs\/installation/, 'README still sends installs to the external site');
});

test('installerFacts fails closed when the installers disagree or drop the main warning', () => {
  const root = tmp('host-docs-installers-');
  try {
    const sh = read('install.sh');
    const ps = read('install.ps1');
    const write = (shText, psText) => {
      fs.writeFileSync(path.join(root, 'install.sh'), shText);
      fs.writeFileSync(path.join(root, 'install.ps1'), psText);
    };
    write(sh, ps);
    assert.equal(installerFacts(root).ref, installerFacts().ref);
    write(sh.replace(/^DEFAULT_REF="[^"]+"$/m, 'DEFAULT_REF="v9.9.9"'), ps);
    assert.throws(() => installerFacts(root), /installers? defaults? disagree/);
    write(sh, ps.split(MAIN_WARNING).join('installing main'));
    assert.throws(() => installerFacts(root), /install\.ps1 no longer warns/);
    write(sh.replace(/^DEFAULT_SHA256="[0-9a-f]+"$/m, 'DEFAULT_SHA256=""'), ps);
    assert.throws(() => installerFacts(root), /DEFAULT_SHA256 not found/);
    write(sh.replace(/^DEFAULT_REF="[^"]+"$/m, 'DEFAULT_REF="main"'), ps.replace(/^\$DefaultRef = "[^"]+"$/m, '$DefaultRef = "main"'));
    assert.throws(() => installerFacts(root), /not a release tag/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('plan normalization and labels', () => {
  const dirs = { target: 'C:\\t\\repo', home: 'C:\\t\\home' };
  assert.equal(normalizePlanLine('Would merge Codex hooks: C:\\t\\repo\\.codex\\hooks.json', dirs), 'Would merge Codex hooks: <repo>/.codex/hooks.json');
  assert.equal(normalizePlanLine('Would install Cursor plugin: C:\\t\\home\\.cursor\\plugins\\local\\agentic-swe', dirs), 'Would install Cursor plugin: ~/.cursor/plugins/local/agentic-swe');
  assert.equal(planLabel('Would merge policy into <repo>/CLAUDE.md'), '`CLAUDE.md`');
  assert.equal(planLabel('Would install Cursor plugin: ~/.cursor/plugins/local/agentic-swe'), '`~/.cursor/plugins/local/agentic-swe`');
  assert.equal(planLabel('Would install Claude Code plugin'), 'Claude Code plugin');
  assert.deepEqual(dryRunPlan('kiro').slice(0, 1), ['Would merge policy into <repo>/CLAUDE.md']);
});

test('Claude Code guide names the plugin commands setup runs', () => {
  const body = read('scripts/setup.cjs').match(/function runClaudeInstall[\s\S]*?const commands = \[([\s\S]*?)\n {2}\];/);
  assert.ok(body, 'runClaudeInstall commands not found');
  const commands = [...body[1].matchAll(/\[([^\]]+)\]/g)].map((m) => [...m[1].matchAll(/'([^']+)'/g)].map((a) => a[1]).join(' '));
  assert.equal(commands.length, 2);
  const guide = read(guideRel('claude-code'));
  for (const command of commands) {
    assert.ok(guide.replace(/\n/g, ' ').includes(`\`claude ${command}\``), `guide missing \`claude ${command}\``);
    assert.ok(guide.includes(`\n/${command}\n`), `guide missing /${command}`);
  }
});

test('uninstall guidance matches lifecycle behaviour', () => {
  const portable = SUPPORTED_HOSTS.filter((host) => dryRunPlan(host).some((line) => line.includes('<repo>/.agentic-swe')));
  assert.deepEqual(SUPPORTED_HOSTS.filter((h) => !portable.includes(h)), ['claude-code', 'cursor']);
  for (const host of SUPPORTED_HOSTS) {
    const section = read(guideRel(host)).split('\n## Uninstall\n')[1].split('\n## ')[0];
    if (portable.includes(host)) {
      assert.ok(section.includes('agentic-swe uninstall --dry-run\nagentic-swe uninstall\n'), `${host}: uninstall commands`);
      assert.match(section, /`\.agentic-swe\/` directory,? (?:which )?still holds files the manifest does not track/, `${host}: leftover note`);
      assert.match(section, /lists under\s+`untracked`/, `${host}: untracked note`);
      assert.match(section, /3\.4\.0 or earlier did not record `scripts\/lib\/skills\/`/, `${host}: legacy manifest note`);
    } else {
      assert.match(
        section,
        /`agentic-swe uninstall` does not apply\. It\s+fails with\s+\[`SETUP_MANIFEST_NOT_FOUND`\]\(\.\.\/troubleshooting\.md#setup_manifest_not_found\)/,
        `${host}: plugin-only note`,
      );
      assert.doesNotMatch(section, /corrupt manifest/, `${host}: stale corrupt-manifest wording`);
    }
  }
  assert.match(read(guideRel('vscode')), /listed under `manual` in the output/);

  const base = tmp('host-guides-uninstall-');
  try {
    // Plugin-only installs leave no repo manifest; the guides tell users so.
    const bare = gitRepo(path.join(base, 'bare'));
    const res = spawnSync(process.execPath, [path.join(REPO_ROOT, 'bin', 'agentic-swe.cjs'), 'uninstall', '--target', bare], {
      encoding: 'utf8', env: minimalChildEnv(CHILD_ENV),
    });
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /^code: SETUP_MANIFEST_NOT_FOUND \(see docs\/troubleshooting\.md#setup_manifest_not_found\)$/m);
    assert.doesNotMatch(res.stderr, /corrupt manifest/);

    for (const host of ['codex', 'vscode']) {
      const target = gitRepo(path.join(base, host, 'repo'));
      const home = path.join(base, host, 'home');
      fs.mkdirSync(home);
      setup({ hosts: [host], target, dryRun: false, gitignore: true }, { packRoot: REPO_ROOT, home, skipDependencyInstall: true });
      const result = uninstall({ destination: path.join(target, '.agentic-swe'), dryRun: false });
      assert.deepEqual(result.drifted, []);
      assert.ok(result.changes.includes('reverse ../.gitignore'), `${host}: .gitignore edit reversed`);
      for (const rel of ['CLAUDE.md', 'AGENTS.md', '.codex/hooks.json']) assert.ok(!fs.existsSync(path.join(target, rel)), `${host}: ${rel} left`);
      assert.ok(fs.existsSync(path.join(target, '.agentic-swe')), `${host}: .agentic-swe/ removed (update the guides)`);
      const left = listFiles(path.join(target, '.agentic-swe'));
      assert.ok(left.length > 0, `${host}: .agentic-swe/ empty (update the guides)`);
      assert.deepEqual(result.untracked, [], `${host}: a fresh manifest leaves nothing untracked`);
      // node_modules, .git, and install-receipts are skipped by the manifest walker, same as on a
      // CI checkout where npm ci has already installed a nested package.
      const skipped = (rel) => rel.split(path.sep).some((part) => part === 'node_modules' || part === '.git' || part === 'install-receipts');
      assert.deepEqual(left.filter((rel) => !rel.startsWith(`skills${path.sep}`) && !skipped(rel)), [], `${host}: only the skills/ tree should remain`);
      if (host === 'vscode') {
        assert.equal(result.manual.length, 1);
        assert.match(result.manual[0], /^vscode:.*agentic-swe\.agentic-swe-lifecycle-/);
      }
    }
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('host guides, the troubleshooting doc, and README links resolve', () => {
  const files = ['README.md', 'docs/troubleshooting.md', 'docs/hosts/README.md', ...SUPPORTED_HOSTS.map(guideRel)];
  for (const rel of files) assert.deepEqual(brokenLinks(rel), [], `${rel} has broken links`);
  assert.ok(read('README.md').includes('](docs/hosts/README.md)'), 'README links the host guides');
  assert.match(read('docs/troubleshooting.md'), /added after release 3\.4\.0[\s\S]*\(hosts\/README\.md#install-the-cli\)/);
});

test('link checker reports a missing file and a missing anchor', () => {
  const root = tmp('host-guides-links-');
  try {
    fs.writeFileSync(path.join(root, 'a.md'), '# A\n\n## Real heading\n\n[ok](#real-heading) [bad](#nope) [gone](missing.md) [x](b.md#nope)\n');
    fs.writeFileSync(path.join(root, 'b.md'), '# B\n');
    assert.deepEqual(brokenLinks('a.md', root), ['#nope (no anchor)', 'missing.md (no file)', 'b.md#nope (no anchor)']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
