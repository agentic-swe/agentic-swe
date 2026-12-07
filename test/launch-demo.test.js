'use strict';

/**
 * AE-046d: demo artifacts reproduce from committed fixtures/scripts; launch drafts are DRAFT-marked
 * and covered by the claims lint (PD-71: agents draft, the founder posts; PD-70 claims rules).
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { describe, it, after } = require('node:test');
const {
  runDemo, castFromTranscript, normalize, TRANSCRIPT_PATH, CAST_PATH,
} = require('../scripts/demo-golden-path.cjs');
const { run, launchSurfaces, RULES } = require('../scripts/claims-lint.cjs');

const ROOT = path.join(__dirname, '..');
const DRAFTS_DIR = path.join(ROOT, 'docs', 'launch', 'drafts');
const REQUIRED_DRAFTS = [
  'release-announcement.md',
  'readme-blurb.md',
  'site-blurb.md',
  'linkedin.md',
  'x-thread.md',
  'show-hn.md',
];
const committedTranscript = () => fs.readFileSync(TRANSCRIPT_PATH, 'utf8');

describe('AE-046d demo transcript', () => {
  it('regenerates from committed fixtures and matches the committed copy', {
    skip: process.platform === 'win32' ? 'install.sh is the Unix installer' : false,
    timeout: 300_000,
  }, () => {
    const fresh = runDemo();
    assert.equal(
      fresh,
      committedTranscript(),
      'docs/launch/demo/golden-path.transcript.txt is stale. Review the CLI output change, then run ' +
        '`node scripts/demo-golden-path.cjs --write` and commit both demo files.',
    );
  });

  it('the committed cast is derived from the committed transcript (asciinema v2, fixed timing)', () => {
    const transcript = committedTranscript();
    const cast = fs.readFileSync(CAST_PATH, 'utf8');
    assert.equal(cast, castFromTranscript(transcript), 'cast is stale; run node scripts/demo-golden-path.cjs --write');

    const [headerLine, ...eventLines] = cast.trimEnd().split('\n');
    const header = JSON.parse(headerLine);
    assert.equal(header.version, 2);
    assert.ok(header.width > 0 && header.height > 0);
    assert.equal(header.timestamp, undefined, 'no wall-clock timestamp in the header');
    let last = 0;
    const played = [];
    for (const line of eventLines) {
      const [t, kind, data] = JSON.parse(line);
      assert.equal(kind, 'o');
      assert.ok(t > last, `event times must increase (${t} after ${last})`);
      last = t;
      played.push(data);
    }
    assert.equal(played.join('').replace(/\r\n/g, '\n'), transcript, 'playing the cast reproduces the transcript');
  });

  it('shows the full flow, marks every stand-in, and stops at the human gate', () => {
    const t = committedTranscript();
    for (const step of [
      /\$ AGENTIC_SWE_REF=local-checkout .* bash install\.sh\nDownloading .*\nVerified SHA-256 <sha256>/,
      /\$ agentic-swe setup --host codex/,
      /\$ agentic-swe doctor/,
      /\$ agentic-swe work init --id golden-path-demo/,
      /--to approval-wait .*\nOK approval-wait/,
      /\$ agentic-swe receipt --work-dir/,
      /"integrity": "verified"/,
    ]) assert.match(t, step);
    assert.match(t, /missing or empty artifacts required before leaving validation: validation-results\.md\n\[exit 1\]/);
    assert.match(t, /--to completed .*\n.*needs a human decision.*\n\[exit 1\]/);
    assert.match(t, /stdin is not a TTY.*\n\[exit 3\]/);
    assert.match(t, /stand-in for the coding agent/);
    assert.match(t, /Stand-in: this demo records the same approval/);
    assert.match(t, /no model ran in this demo/);
    assert.match(t, /\| Status \| completed \|/);
  });

  it('contains no machine-specific values', () => {
    const t = committedTranscript();
    assert.ok(!t.includes(os.tmpdir()), 'temp dir leaked');
    assert.ok(!t.includes(ROOT), 'checkout path leaked');
    assert.doesNotMatch(t, /\/(?:Users|home|private|var\/folders|tmp)\//);
    assert.doesNotMatch(t, /\b[0-9a-f]{40,64}\b/);
    assert.doesNotMatch(t, /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/);
    assert.doesNotMatch(t, /\bv\d+\.\d+\.\d+\b/);
    const version = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
    assert.ok(!t.includes(version), 'pack version must be normalized so a version bump does not stale the demo');
  });

  it('normalize replaces paths, hashes, times, versions, and durations', () => {
    const work = path.join(os.tmpdir(), 'demo-normalize-xyz');
    const sha = 'a'.repeat(64);
    const raw = [
      `Installed: ${work}/home/.local/bin/agentic-swe`,
      `target ${work}/proj`,
      `Verified SHA-256 ${sha}`,
      'head b'.concat('b'.repeat(39)),
      'at 2026-12-06T13:46:13.123Z',
      'id 123e4567-e89b-12d3-a456-426614174000',
      '✓ Node.js: v22.23.1 (requires >=22.13)',
      '| Duration | 3 sec |',
      'pack 9.9.9-rc.1   ',
    ].join('\r\n');
    assert.equal(normalize(raw, { work, version: '9.9.9-rc.1', sha256: sha }), [
      'Installed: ~/.local/bin/agentic-swe',
      'target <demo>/proj',
      'Verified SHA-256 <sha256>',
      'head <sha1>',
      'at <time>',
      'id <uuid>',
      '✓ Node.js: <node-version> (requires >=22.13)',
      '| Duration | <duration> |',
      'pack <version>',
    ].join('\n'));
  });
});

describe('AE-046d launch drafts', () => {
  it('a draft exists for every PD-71 channel and each opens with the DRAFT banner', () => {
    const present = fs.readdirSync(DRAFTS_DIR).filter((f) => f.endsWith('.md')).sort();
    for (const f of REQUIRED_DRAFTS) assert.ok(present.includes(f), `missing draft ${f}`);
    for (const f of present) {
      const text = fs.readFileSync(path.join(DRAFTS_DIR, f), 'utf8');
      assert.match(text.split('\n')[0], /^> \*\*DRAFT\b/, `${f} must open with the DRAFT banner`);
      assert.match(text.split('\n')[0], /founder/i, `${f} banner must say the founder posts or applies it`);
    }
  });

  it('drafts use placeholders, not hand-typed versions or counts, and name Agentic SWE', () => {
    for (const f of REQUIRED_DRAFTS) {
      const text = fs.readFileSync(path.join(DRAFTS_DIR, f), 'utf8');
      assert.doesNotMatch(text, /\bv?\d+\.\d+\.\d+(?:-rc\.\d+)?\b/, `${f}: use [VERSION], not a hand-typed version`);
      assert.doesNotMatch(text, /\b\d+\+?\s+(?:sub-?agents?|specialists?|skills?|prompts?)\b/i, `${f}: no hand-typed counts`);
      assert.match(text, /Agentic SWE/, `${f}: Stage 1 brand`);
    }
  });

  it('npm run claims:lint scans every launch file and passes on this repo', () => {
    const report = run();
    assert.deepEqual(
      { errors: report.errors, violations: report.violations, unmapped: report.unmapped },
      { errors: [], violations: [], unmapped: [] },
    );
    for (const f of ['docs/launch/README.md', ...REQUIRED_DRAFTS.map((d) => `docs/launch/drafts/${d}`)]) {
      assert.ok(report.scanned.includes(f), `claims lint does not scan ${f}`);
    }
  });

  describe('claims lint on a temporary repo', () => {
    const tmps = [];
    after(() => { for (const t of tmps) fs.rmSync(t, { recursive: true, force: true }); });

    const register = {
      surfaces: [{ path: 'README.md', kind: 'markdown' }],
      rules: Object.keys(RULES).map((id) => ({ id, summary: 's', rationale: 'r', authority: 'PD-70' })),
      structuralExemptions: [],
      exemptions: [],
      sIds: [],
      claims: [],
    };
    const BANNER = '> **DRAFT — not posted.** Agents draft; the founder posts.\n\n';
    function makeRepo(files) {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'launch-lint-'));
      tmps.push(root);
      for (const [rel, body] of Object.entries({ 'README.md': '# Demo\n', ...files })) {
        fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
        fs.writeFileSync(path.join(root, rel), body);
      }
      return root;
    }

    it('finds launch files on disk, drafts flagged, non-markdown and nested dirs ignored', () => {
      const root = makeRepo({
        'docs/launch/README.md': '# Kit\n',
        'docs/launch/demo/golden-path.transcript.txt': 'unlimited\n',
        'docs/launch/drafts/b.md': BANNER,
        'docs/launch/drafts/a.md': BANNER,
        'docs/launch/drafts/notes.txt': 'unlimited\n',
      });
      assert.deepEqual(launchSurfaces(root).map((s) => [s.path, s.draft]), [
        ['docs/launch/README.md', false],
        ['docs/launch/drafts/a.md', true],
        ['docs/launch/drafts/b.md', true],
      ]);
      assert.equal(run({ root, register }).ok, true);
    });

    it('a draft without the DRAFT banner fails, even when blank lines precede the text', () => {
      const root = makeRepo({ 'docs/launch/drafts/post.md': '\n\n# Post\n\nAgentic SWE is out.\n' });
      const r = run({ root, register });
      assert.equal(r.ok, false);
      assert.ok(r.errors.some((e) => e.startsWith('docs/launch/drafts/post.md: launch draft must open with')), r.errors.join('\n'));
    });

    it('banned phrasing in a draft or the kit README is reported with file and line', () => {
      const root = makeRepo({
        'docs/launch/README.md': '# Kit\n\nUnlimited skills.\n',
        'docs/launch/drafts/post.md': `${BANNER}Fully autonomous agents, 3x faster and 40% cheaper.\n`,
      });
      const r = run({ root, register });
      assert.equal(r.ok, false);
      const got = r.violations.map((v) => `${v.file}:${v.line}:${v.rule}`).sort();
      assert.deepEqual(got, [
        'docs/launch/README.md:3:unlimited',
        'docs/launch/drafts/post.md:3:autonomous-capability',
        'docs/launch/drafts/post.md:3:performance-number',
        'docs/launch/drafts/post.md:3:performance-number',
      ]);
    });

    it('bold-lead bullets in launch copy are not treated as unmapped register claims', () => {
      const root = makeRepo({ 'docs/launch/drafts/post.md': `${BANNER}- **Receipts** — rendered from the files\n` });
      const r = run({ root, register });
      assert.deepEqual(r.unmapped, []);
      assert.equal(r.ok, true);
    });
  });
});
