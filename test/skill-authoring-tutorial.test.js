'use strict';

/**
 * AE-043d: docs/skill-authoring-tutorial.md runs as written.
 *
 * Every ```bash block is concatenated, in order, into one bash script and run in a scratch HOME and
 * TMPDIR. Every line of every ```text block must appear in the output. The single ```bash human
 * block (`work approve`) must refuse a non-interactive run; the test then makes the library call
 * `work approve` makes after its prompt. No network: the publish uses a `work:` approval reference.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const ROOT = path.resolve(__dirname, '..');
const DOC = 'docs/skill-authoring-tutorial.md';
const WORK_MARKER = 'TUTORIAL_WORK=';

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function fencedBlocks(md) {
  return [...md.matchAll(/^```([^\n]*)\n([\s\S]*?)^```$/gm)].map((m) => ({ info: m[1].trim(), body: m[2] }));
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

function brokenLinks(rel) {
  const md = read(rel);
  const broken = [];
  for (const [, target] of stripCodeFences(md).matchAll(/\]\(([^)\s]+)\)/g)) {
    if (/^(?:https?:|mailto:)/.test(target)) continue;
    const [file, anchor] = target.split('#');
    const abs = file ? path.resolve(path.dirname(path.join(ROOT, rel)), file) : path.join(ROOT, rel);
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

const blocks = fencedBlocks(read(DOC));

/** What `work approve` does after the human types the work id (see scripts/work-engine.cjs approve). */
const APPROVE_STAND_IN = `node -e '
const { recordApproval } = require(process.env.PACK + "/scripts/lib/work-engine/record-approval.cjs");
const r = recordApproval({
  workDir: process.argv[1],
  pluginRoot: process.env.PACK,
  decision: "approved",
  identity: { name: "Ada Human", email: "ada@example.com", os_user: "ada", actor: "user:ada@example.com" },
  risk: { ok: true, level: "none", counts: {}, flags: [] },
});
if (!r.ok) { console.error(r.message); process.exit(1); }
' "$REVIEW"`;

function tutorialScript() {
  const parts = ['set -euo pipefail'];
  for (const b of blocks) {
    if (b.info === 'bash') parts.push(b.body);
    else if (b.info === 'bash human') {
      parts.push(
        `set +e\n( ${b.body.trim()} ) </dev/null\nrc=$?\nset -e\n` +
          `[ "$rc" = 3 ] || { echo "work approve exited $rc without a TTY; expected 3" >&2; exit 1; }`,
      );
      parts.push(APPROVE_STAND_IN);
    }
  }
  parts.push(`printf '\\n${WORK_MARKER}%s\\n' "$WORK"`);
  return `${parts.join('\n')}\n`;
}

test('tutorial blocks are bash, one human step, or expected output', () => {
  const kinds = blocks.map((b) => b.info);
  assert.deepEqual([...new Set(kinds)].sort(), ['bash', 'bash human', 'text']);
  const human = blocks.filter((b) => b.info === 'bash human');
  assert.equal(human.length, 1);
  assert.match(human[0].body, /\bswe work approve --work-dir "\$REVIEW" --decision approved\b/);
  for (const b of blocks.filter((x) => x.info.startsWith('bash'))) {
    for (const [, rel] of b.body.matchAll(/"\$PACK\/([^"]+)"/g)) {
      assert.ok(fs.existsSync(path.join(ROOT, rel)), `${DOC} runs missing ${rel}`);
    }
  }
});

test('tutorial and skill-contribution guide link each other and resolve', () => {
  assert.match(read(DOC), /\]\(skill-contribution\.md\)/);
  assert.match(read('docs/skill-contribution.md'), /\]\(skill-authoring-tutorial\.md\)/);
  assert.deepEqual(brokenLinks(DOC), [], DOC);
});

test('the work subcommands the tutorial uses exist', () => {
  const workHelp = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'work-engine.cjs'), 'help'], { encoding: 'utf8' });
  const help = workHelp.stdout + workHelp.stderr;
  const subs = new Set(blocks.flatMap((b) => [...b.body.matchAll(/\bswe work ([a-z-]+)/g)].map((m) => m[1])));
  assert.deepEqual([...subs].sort(), ['approve', 'init', 'transition']);
  for (const sub of subs) assert.match(help, new RegExp(`^\\s+${sub}\\b`, 'm'), `work help lacks ${sub}`);
});

test('the tutorial runs as written and prints what it shows', {
  skip: process.platform === 'win32' ? 'the tutorial is written for bash' : false,
  timeout: 180_000,
}, () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-tutorial-'));
  try {
    const home = path.join(tmp, 'home');
    fs.mkdirSync(home);
    const scriptFile = path.join(tmp, 'tutorial.sh');
    fs.writeFileSync(scriptFile, tutorialScript());
    const env = {
      HOME: home,
      PATH: `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH || '/usr/bin:/bin'}`,
      TMPDIR: tmp,
      LANG: 'C',
      GIT_CONFIG_NOSYSTEM: '1',
    };
    const r = spawnSync('bash', [scriptFile], { cwd: ROOT, env, encoding: 'utf8', input: '' });
    const out = `${r.stdout}\n${r.stderr}`;
    assert.equal(r.status, 0, out);

    const marker = r.stdout.split('\n').find((l) => l.startsWith(WORK_MARKER));
    assert.ok(marker, out);
    const work = marker.slice(WORK_MARKER.length);
    assert.ok(work.startsWith(tmp), `WORK=${work} is outside the scratch TMPDIR`);
    assert.equal(fs.existsSync(work), false, 'the clean-up step must remove $WORK');
    assert.equal(fs.existsSync(path.join(ROOT, '.worklogs', 'publish-release-notes-check')), false);

    const realWork = path.join(fs.realpathSync(tmp), path.relative(tmp, work));
    const normalized = out.split(realWork).join('$WORK').split(work).join('$WORK');
    for (const b of blocks.filter((x) => x.info === 'text')) {
      for (const line of b.body.split('\n').map((l) => l.trim()).filter(Boolean)) {
        assert.ok(normalized.includes(line), `tutorial output lacks: ${line}\n---\n${normalized}`);
      }
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
