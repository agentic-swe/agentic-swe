'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { minimalChildEnv } = require('../scripts/lib/shared/child-env.cjs');
const {
  TROUBLESHOOTING_DOC,
  SETUP_FALLBACK_CODE,
  setupError,
  setupErrorCode,
  troubleshootingRef,
} = require('../scripts/lib/install-state/setup-errors.cjs');
const { resolveProfile } = require('../scripts/lib/install-state/profiles.cjs');
const { readManifest } = require('../scripts/lib/install-state/manifest.cjs');
const { inspect } = require('../scripts/doctor.cjs');

const REPO_ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');

const INSTALL_STATE_DIR = 'scripts/lib/install-state';
// Files whose errors reach the `setup` CLI; none may throw an uncoded Error.
const SETUP_PATH_FILES = [
  'scripts/setup.cjs',
  'scripts/merge-claude-policy.js',
  `${INSTALL_STATE_DIR}/profiles.cjs`,
  `${INSTALL_STATE_DIR}/manifest.cjs`,
  `${INSTALL_STATE_DIR}/lifecycle.cjs`,
];
const CODE_SOURCES = [
  ...SETUP_PATH_FILES,
  'scripts/doctor.cjs',
  ...fs
    .readdirSync(path.join(REPO_ROOT, INSTALL_STATE_DIR))
    .filter((f) => f.endsWith('.cjs'))
    .map((f) => `${INSTALL_STATE_DIR}/${f}`),
];
const CODE_LITERAL_RE = /'((?:SETUP|DOCTOR)_[A-Z][A-Z_]*)'/g;

function emittedCodes() {
  const codes = new Set();
  for (const rel of new Set(CODE_SOURCES)) {
    for (const m of read(rel).matchAll(CODE_LITERAL_RE)) codes.add(m[1]);
  }
  return codes;
}

function stripCodeFences(md) {
  return md.replace(/^\s*```[\s\S]*?^\s*```/gm, '');
}

// GitHub heading anchors keep letters, digits, spaces→hyphens, hyphens, and underscores.
function githubSlug(heading) {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s/g, '-');
}

function sections(md) {
  const out = new Map();
  const body = stripCodeFences(md);
  const parts = body.split(/^### /m).slice(1);
  for (const part of parts) {
    const [heading, ...rest] = part.split('\n');
    out.set(heading.trim(), rest.join('\n').split(/^## /m)[0]);
  }
  return out;
}

const DOC = read(TROUBLESHOOTING_DOC);
const DOC_SECTIONS = sections(DOC);

test('codes are enumerated from setup and doctor source', () => {
  const codes = emittedCodes();
  assert.ok(codes.has(SETUP_FALLBACK_CODE), 'fallback code not found in source');
  assert.ok([...codes].filter((c) => c.startsWith('SETUP_')).length >= 20, `setup codes: ${[...codes]}`);
  assert.ok([...codes].filter((c) => c.startsWith('DOCTOR_')).length >= 13, `doctor codes: ${[...codes]}`);
});

test('every setup and doctor code has a troubleshooting anchor with cause and resolution', () => {
  const missing = [];
  for (const code of emittedCodes()) {
    const section = DOC_SECTIONS.get(code);
    if (!section) {
      missing.push(code);
      continue;
    }
    assert.match(section, /\*\*Cause(?: \([a-z]+\))?:\*\* \S/, `${code}: no cause`);
    assert.match(section, /\*\*Resolution:\*\* \S/, `${code}: no resolution`);
    const anchor = troubleshootingRef(code).split('#')[1];
    assert.equal(githubSlug(code), anchor, `${code}: printed anchor does not match the heading slug`);
  }
  assert.deepEqual(missing, [], `codes without a section in ${TROUBLESHOOTING_DOC}`);
});

test('troubleshooting documents no code that source no longer emits', () => {
  const codes = emittedCodes();
  const stale = [...DOC_SECTIONS.keys()].filter((h) => /^(?:SETUP|DOCTOR)_/.test(h) && !codes.has(h));
  assert.deepEqual(stale, [], 'documented codes missing from source');
});

test('links and anchors in the troubleshooting doc resolve', () => {
  const slugs = new Set([...DOC_SECTIONS.keys()].map(githubSlug));
  for (const m of stripCodeFences(DOC).matchAll(/\]\(([^)\s]+)\)/g)) {
    const link = m[1];
    if (/^https?:/.test(link)) continue;
    const [file, anchor] = link.split('#');
    if (!file) {
      assert.ok(slugs.has(anchor), `missing anchor #${anchor}`);
      continue;
    }
    const targetRel = path.normalize(path.join(path.dirname(TROUBLESHOOTING_DOC), file));
    assert.ok(fs.existsSync(path.join(REPO_ROOT, targetRel)), `broken link ${link}`);
    if (anchor) {
      const headings = stripCodeFences(read(targetRel))
        .split('\n')
        .filter((l) => /^#{1,6}\s/.test(l))
        .map((l) => githubSlug(l.replace(/^#{1,6}\s+/, '').replace(/`/g, '')));
      assert.ok(headings.includes(anchor), `missing anchor #${anchor} in ${targetRel}`);
    }
  }
});

test('setup-path files throw only coded errors', () => {
  for (const rel of SETUP_PATH_FILES) {
    assert.doesNotMatch(read(rel), /throw new Error\(/, `${rel} throws an uncoded Error; use setupError(code, message)`);
  }
});

test('every doctor check passes a code literal first', () => {
  const src = read('scripts/doctor.cjs');
  const calls = [...src.matchAll(/(?<![\w.])add\(\s*([^,\s)]+)/g)].map((m) => m[1]);
  assert.ok(calls.length >= 13, `found ${calls.length} doctor add() calls`);
  for (const first of calls) assert.match(first, /^'DOCTOR_[A-Z_]+'$/, `doctor check without a code: add(${first}, …)`);
});

test('setupErrorCode keeps setup codes and falls back for everything else', () => {
  assert.equal(setupErrorCode(setupError('SETUP_NOT_GIT_REPO', 'x')), 'SETUP_NOT_GIT_REPO');
  assert.equal(setupErrorCode(new Error('boom')), SETUP_FALLBACK_CODE);
  assert.equal(setupErrorCode(Object.assign(new Error('denied'), { code: 'EACCES' })), SETUP_FALLBACK_CODE);
  assert.equal(setupErrorCode(Object.assign(new Error('x'), { code: '' })), SETUP_FALLBACK_CODE);
  assert.equal(setupErrorCode(Object.assign(new Error('x'), { code: 'SETUP_' })), SETUP_FALLBACK_CODE);
  assert.equal(setupErrorCode(null), SETUP_FALLBACK_CODE);
  assert.equal(setupErrorCode('string error'), SETUP_FALLBACK_CODE);
});

test('library errors on the setup path carry their codes', () => {
  assert.throws(() => resolveProfile({ profile: 'nope', packRoot: REPO_ROOT }), { code: 'SETUP_UNKNOWN_PROFILE' });
  assert.throws(() => resolveProfile({ profile: 'core', withCapabilities: ['nope'], packRoot: REPO_ROOT }), {
    code: 'SETUP_UNKNOWN_CAPABILITY',
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'troubleshoot-manifest-'));
  try {
    fs.writeFileSync(path.join(dir, 'install-state.json'), '{not json');
    assert.throws(() => readManifest(dir), { code: 'SETUP_CORRUPT_MANIFEST', message: 'corrupt manifest' });
    fs.writeFileSync(path.join(dir, 'install-state.json'), '{"schema_version":2,"files":[]}');
    assert.throws(() => readManifest(dir), { code: 'SETUP_CORRUPT_MANIFEST' });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function runCli(script, args, cwd) {
  return spawnSync(process.execPath, [path.join(REPO_ROOT, 'scripts', script), ...args], {
    cwd,
    encoding: 'utf8',
    shell: false,
    env: minimalChildEnv({ GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1' }),
    input: '',
  });
}

function assertCodeLine(output, code) {
  assert.ok(
    output.includes(`code: ${code} (see ${TROUBLESHOOTING_DOC}#${code.toLowerCase()})`),
    `expected ${code} with its doc anchor in:\n${output}`,
  );
  assert.ok(DOC_SECTIONS.has(code), `${code} printed but not documented`);
}

test('setup CLI prints the code and anchor for real failures', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'troubleshoot-setup-'));
  try {
    const host = runCli('setup.cjs', ['--host', 'bogus', '--dry-run'], dir);
    assert.equal(host.status, 1);
    assert.match(host.stderr, /^error: unsupported host: bogus$/m);
    assertCodeLine(host.stderr, 'SETUP_UNSUPPORTED_HOST');

    const plain = path.join(dir, 'plain');
    fs.mkdirSync(plain);
    const nonGit = runCli('setup.cjs', ['--host', 'cursor', '--dry-run', '--target', plain], dir);
    assert.equal(nonGit.status, 1);
    assertCodeLine(nonGit.stderr, 'SETUP_NOT_GIT_REPO');

    const repo = path.join(dir, 'repo');
    fs.mkdirSync(repo);
    assert.equal(spawnSync('git', ['-C', repo, 'init', '-q'], { env: minimalChildEnv() }).status, 0);
    const sub = path.join(repo, 'sub');
    fs.mkdirSync(sub);
    const notRoot = runCli('setup.cjs', ['--host', 'cursor', '--dry-run', '--target', sub], dir);
    assert.equal(notRoot.status, 1);
    assertCodeLine(notRoot.stderr, 'SETUP_NOT_REPO_ROOT');

    const noTty = runCli('setup.cjs', ['--host', 'cursor', '--target', repo], dir);
    assert.equal(noTty.status, 1);
    assertCodeLine(noTty.stderr, 'SETUP_NO_TTY');
    assert.deepEqual(fs.readdirSync(repo).sort(), ['.git', 'sub'], 'setup wrote files without confirmation');

    const option = runCli('setup.cjs', ['--frobnicate'], dir);
    assert.equal(option.status, 1);
    assertCodeLine(option.stderr, 'SETUP_UNKNOWN_OPTION');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('doctor prints codes for failed checks and in JSON', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'troubleshoot-doctor-'));
  try {
    const usage = runCli('doctor.cjs', ['--target'], dir);
    assert.equal(usage.status, 1);
    assertCodeLine(usage.stderr, 'DOCTOR_USAGE');

    const missing = path.join(dir, 'absent');
    const human = runCli('doctor.cjs', ['--target', missing], dir);
    assert.equal(human.status, 1);
    assert.match(human.stdout, /^✗ Target repository: /m);
    assertCodeLine(human.stdout, 'DOCTOR_TARGET_REPOSITORY');
    assert.doesNotMatch(human.stdout, /code: DOCTOR_PACK_ROOT/, 'passing checks must not print a code');

    const result = inspect({ target: dir, verifyPack: true }, { home: dir, env: {} });
    assert.ok(result.checks.length >= 10);
    for (const check of result.checks) {
      assert.match(check.code, /^DOCTOR_[A-Z_]+$/, `${check.name} has no code`);
      assert.ok(DOC_SECTIONS.has(check.code), `${check.code} not documented`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('README points to the troubleshooting doc', () => {
  assert.ok(read('README.md').includes(`](${TROUBLESHOOTING_DOC})`), 'README does not link docs/troubleshooting.md');
});
