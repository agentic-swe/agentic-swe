'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const { checkPublish, parseArgs } = require('../scripts/npm-publish-check.cjs');

const ROOT = path.resolve(__dirname, '..');
const WORKFLOW = path.join(ROOT, '.github', 'workflows', 'npm-publish.yml');
const CHECK_SCRIPT = path.join(ROOT, 'scripts', 'npm-publish-check.cjs');

/**
 * Parser for the YAML subset GitHub workflows here use: block mappings and sequences by
 * indentation, `|` / `>` block scalars, flow sequences `[a, b]`, quoted and plain scalars,
 * `#` comments. Anything else throws, so the test cannot pass on input it does not understand.
 */
function parseYaml(text) {
  const lines = text.split('\n').map((raw, n) => ({ raw, n: n + 1, indent: raw.length - raw.trimStart().length }));
  const meaningful = (l) => l.raw.trim() !== '' && !l.raw.trim().startsWith('#');

  function stripComment(s) {
    let q = null;
    for (let i = 0; i < s.length; i += 1) {
      const c = s[i];
      if (q) {
        if (c === q) q = null;
      } else if (c === '"' || c === "'") q = c;
      else if (c === '#' && (i === 0 || /\s/.test(s[i - 1]))) return s.slice(0, i).trimEnd();
    }
    return s.trimEnd();
  }

  function scalar(raw, n) {
    const s = stripComment(raw).trim();
    if (/^".*"$/.test(s) || /^'.*'$/.test(s)) return s.slice(1, -1);
    if (s.startsWith('[')) {
      if (!s.endsWith(']')) throw new Error(`line ${n}: unterminated flow sequence`);
      const inner = s.slice(1, -1).trim();
      return inner ? inner.split(',').map((x) => scalar(x, n)) : [];
    }
    if (/^[{&*!%@`]/.test(s)) throw new Error(`line ${n}: unsupported YAML ${s}`);
    if (s === 'true' || s === 'false') return s === 'true';
    return s;
  }

  function next(i) {
    while (i < lines.length && !meaningful(lines[i])) i += 1;
    return i;
  }

  function blockScalar(i, parentIndent, style) {
    const body = [];
    let indent = null;
    while (i < lines.length && (lines[i].raw.trim() === '' || lines[i].indent > parentIndent)) {
      if (lines[i].raw.trim() !== '' && indent === null) indent = lines[i].indent;
      body.push(lines[i].raw.slice(indent ?? 0));
      i += 1;
    }
    while (body.length && body[body.length - 1].trim() === '') body.pop();
    return [style.startsWith('>') ? body.join(' ') : `${body.join('\n')}\n`, i];
  }

  function value(rest, i, indent, n) {
    if (/^[|>][-+]?$/.test(rest.trim())) return blockScalar(i, indent, rest.trim());
    if (stripComment(rest).trim() !== '') return [scalar(rest, n), i];
    const j = next(i);
    if (j < lines.length && lines[j].indent > indent) return block(j, lines[j].indent);
    if (j < lines.length && lines[j].indent === indent && lines[j].raw.trimStart().startsWith('- ')) return block(j, indent);
    return [null, i];
  }

  function block(i, indent) {
    i = next(i);
    const first = lines[i].raw.trimStart();
    if (first.startsWith('- ') || first === '-') {
      const out = [];
      while ((i = next(i)) < lines.length && lines[i].indent === indent && lines[i].raw.trimStart().startsWith('-')) {
        const content = lines[i].raw.trimStart().slice(1);
        if (/^\s*[^\s#'"][^:]*:(\s|$)/.test(content)) {
          lines[i] = { ...lines[i], raw: `${' '.repeat(indent)} ${content}`, indent: indent + 1 + (content.length - content.trimStart().length) };
          const [m, j] = block(i, lines[i].indent);
          out.push(m);
          i = j;
        } else {
          const [v, j] = value(content, i + 1, indent, lines[i].n);
          out.push(v);
          i = j;
        }
      }
      return [out, i];
    }
    const out = {};
    while ((i = next(i)) < lines.length && lines[i].indent === indent) {
      const l = lines[i];
      const m = /^("[^"]*"|'[^']*'|[^\s#'"][^:]*?):(?:\s+(.*))?$/.exec(l.raw.trim());
      if (!m) throw new Error(`line ${l.n}: expected "key: value", got ${l.raw.trim()}`);
      const key = scalar(m[1], l.n);
      if (Object.prototype.hasOwnProperty.call(out, key)) throw new Error(`line ${l.n}: duplicate key ${key}`);
      const [v, j] = value(m[2] || '', i + 1, indent, l.n);
      out[key] = v;
      i = j;
    }
    if (i < lines.length && lines[i].indent > indent) throw new Error(`line ${lines[i].n}: unexpected indentation`);
    return [out, i];
  }

  return block(0, 0)[0];
}

const text = fs.readFileSync(WORKFLOW, 'utf8');
const wf = parseYaml(text);
const job = wf.jobs && wf.jobs.publish;
const steps = (job && job.steps) || [];
const stepIndex = (pred) => steps.findIndex(pred);
const runOf = (s) => (typeof s.run === 'string' ? s.run : '');

test('YAML subset parser reads the existing CI workflow', () => {
  const ci = parseYaml(fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8'));
  assert.deepEqual(ci.permissions, { contents: 'read' });
  assert.deepEqual(ci.jobs.test.strategy.matrix['node-version'], ['22']);
  assert.ok(ci.jobs.test.steps.some((s) => s.run === 'npm audit --omit=dev --audit-level=high'));
  assert.throws(() => parseYaml('a: 1\na: 2\n'), /duplicate key/);
  assert.throws(() => parseYaml('a: {b: 1}\n'), /unsupported/);
});

test('npm-publish runs only on a published release or a manual dispatch', () => {
  assert.deepEqual(Object.keys(wf.on).sort(), ['release', 'workflow_dispatch']);
  assert.deepEqual(wf.on.release, { types: ['published'] });
  assert.equal(wf.on.workflow_dispatch.inputs.tag.required, true);
  assert.equal(job.if, "github.repository == 'agentic-swe/agentic-swe'");
  assert.deepEqual(Object.keys(wf.jobs), ['publish'], 'one job, so every step runs in the protected environment');
});

test('npm-publish uses minimal permissions and the protected environment', () => {
  assert.deepEqual(wf.permissions, { contents: 'read' });
  assert.deepEqual(job.permissions, { contents: 'read', 'id-token': 'write' });
  assert.equal(job.environment, 'npm-publish');
});

test('npm-publish uses only SHA-pinned actions/checkout and actions/setup-node, same pins as ci.yml', () => {
  const ci = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
  const uses = steps.filter((s) => s.uses).map((s) => s.uses);
  assert.equal(uses.length, 2);
  for (const u of uses) {
    assert.match(u, /^actions\/(checkout|setup-node)@[0-9a-f]{40}$/, `unexpected action ${u}`);
    assert.ok(ci.includes(`uses: ${u}`), `${u} is not the pin used in ci.yml`);
  }
  const checkout = steps.find((s) => String(s.uses).startsWith('actions/checkout@'));
  assert.equal(checkout.with['persist-credentials'], false);
  assert.equal(checkout.with.ref, 'refs/tags/${{ env.RELEASE_TAG }}');
  const node = steps.find((s) => String(s.uses).startsWith('actions/setup-node@'));
  assert.equal(node.with['node-version'], '22');
  assert.equal(node.with['registry-url'], 'https://registry.npmjs.org');
  assert.equal(node.with['package-manager-cache'], false, 'no dependency cache in a release build');
  assert.equal(node.with.cache, undefined);
});

test('npm-publish references no secrets or npm tokens', () => {
  assert.doesNotMatch(text, /\bsecrets\./);
  assert.doesNotMatch(text, /NPM_TOKEN/);
  assert.doesNotMatch(text, /NODE_AUTH_TOKEN:\s*\$\{\{/);
  // authToken / NODE_AUTH_TOKEN may appear only when clearing setup-node's dummy auth
  assert.match(text, /unset NODE_AUTH_TOKEN/);
  assert.match(text, /sed -i '\/_authToken\/d'/);
  const tokens = [...text.matchAll(/\$\{\{\s*([^}]*)\}\}/g)].map((m) => m[1].trim());
  for (const expr of tokens) assert.doesNotMatch(expr, /secrets/, expr);
  assert.ok(tokens.includes('github.token'), 'gh uses the job token (contents: read) to read the release');
});

test('npm-publish checks the release before installing, testing, and publishing with provenance', () => {
  const fmt = stepIndex((s) => /RELEASE_TAG" =~/.test(runOf(s)));
  const checkout = stepIndex((s) => String(s.uses).startsWith('actions/checkout@'));
  const npmUpgrade = stepIndex((s) => /npm install -g npm@/.test(runOf(s)));
  const check = stepIndex((s) => s.id === 'check');
  const install = stepIndex((s) => /^npm ci /m.test(runOf(s)));
  const audit = stepIndex((s) => runOf(s).trim() === 'npm audit --omit=dev --audit-level=high');
  const ci = stepIndex((s) => runOf(s).trim() === 'npm run ci');
  const publish = stepIndex((s) => /npm publish/.test(runOf(s)));
  for (const [name, idx] of Object.entries({ fmt, checkout, npmUpgrade, check, install, audit, ci, publish })) {
    assert.ok(idx >= 0, `missing step: ${name}`);
  }
  assert.ok(fmt < checkout && checkout < check && npmUpgrade < install && check < install && install < audit && audit < ci && ci < publish);
  assert.equal(publish, steps.length - 1, 'publish is the last step');
  assert.equal(steps.filter((s) => /npm publish/.test(runOf(s))).length, 1);

  assert.match(runOf(steps[check]), /node "\$GATE\/scripts\/npm-publish-check\.cjs"/);
  assert.match(runOf(steps[check]), /--tag "\$RELEASE_TAG"/);
  assert.match(runOf(steps[check]), /--release-json "\$RUNNER_TEMP\/release\.json"/);
  assert.match(runOf(steps[check]), /--repo "\$GITHUB_WORKSPACE"/);
  assert.match(runOf(steps[check]), /GATE_SHA|GATE="\$RUNNER_TEMP\/npm-publish-gate"/);
  assert.match(runOf(steps[check]), /gh release view "\$RELEASE_TAG" --repo "\$GITHUB_REPOSITORY" --json tagName,isDraft,isPrerelease/);
  assert.match(text, /GATE_SHA: \$\{\{ github\.sha \}\}/);
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.scripts.ci, 'npm run verify && npm run version:check && npm test');

  const pub = steps[publish];
  assert.equal(pub.env.DIST_TAG, '${{ steps.check.outputs.dist_tag }}');
  assert.match(runOf(pub), /sed -i '\/_authToken\/d' "\$NPM_CONFIG_USERCONFIG"/);
  assert.match(runOf(pub), /^\s*unset NODE_AUTH_TOKEN$/m);
  assert.match(runOf(pub), /^\s*npm publish --provenance --access public --tag "\$DIST_TAG"$/m);
  assert.match(runOf(pub), /next\|latest\) ;;/, 'publish refuses a blank or unexpected dist-tag');
  assert.doesNotMatch(text, /npm (dist-tag|deprecate|unpublish)/);
});

test('npm-publish pins an npm CLI that supports trusted publishing', () => {
  const m = /npm install -g npm@(\d+)\.(\d+)\.(\d+) /.exec(text);
  assert.ok(m, 'npm is pinned to an exact version');
  const [major, minor, patch] = m.slice(1).map(Number);
  assert.equal(major, 11, 'npm 11.x (npm 12 changes install-script defaults)');
  assert.ok(minor > 5 || (minor === 5 && patch >= 1), 'trusted publishing needs npm >= 11.5.1');
});

test('workflow tag check accepts exactly vX.Y.Z and vX.Y.Z-rc.N', () => {
  const re = new RegExp(/=~ (\^v\S+\$) \]\]/.exec(text)[1]);
  for (const t of ['v4.0.0', 'v4.0.0-rc.1', 'v10.2.3-rc.12']) assert.match(t, re);
  for (const t of ['4.0.0', 'v4.0', 'v4.0.0-beta.1', 'v4.0.0-rc.0', 'v04.0.0', 'main', '', 'v4.0.0; rm -rf /']) assert.doesNotMatch(t, re);
  for (const s of steps) {
    for (const line of runOf(s).split('\n').filter((l) => /\becho\b/.test(l))) {
      assert.doesNotMatch(line, /\$RELEASE_TAG|\$\{\{/, `do not echo untrusted input into the log: ${line.trim()}`);
    }
    assert.doesNotMatch(runOf(s), /\$\{\{/, 'run scripts read inputs through env, not ${{ }} interpolation');
  }
});

const rel = (tagName, isPrerelease, isDraft = false) => ({ tagName, isPrerelease, isDraft });

function code(fn) {
  try {
    fn();
  } catch (err) {
    return err.code;
  }
  return 'NO_ERROR';
}

test('npm-publish-check maps a release candidate to next and a final release to latest', () => {
  assert.equal(checkPublish({ tag: 'v4.0.0-rc.1', packageVersion: '4.0.0-rc.1', release: rel('v4.0.0-rc.1', true) }).dist_tag, 'next');
  assert.equal(checkPublish({ tag: 'v4.0.0', packageVersion: '4.0.0', release: rel('v4.0.0', false) }).dist_tag, 'latest');
});

test('npm-publish-check fails closed on mismatches, drafts, and missing data', () => {
  assert.equal(code(() => checkPublish({ tag: 'v4.0.0', packageVersion: '4.0.1', release: rel('v4.0.0', false) })), 'TAG_VERSION_MISMATCH');
  assert.equal(code(() => checkPublish({ tag: 'v4.0.0', packageVersion: '', release: rel('v4.0.0', false) })), 'PACKAGE_VERSION_MISSING');
  assert.equal(code(() => checkPublish({ tag: 'v4.0.0', packageVersion: undefined, release: rel('v4.0.0', false) })), 'PACKAGE_VERSION_MISSING');
  assert.equal(code(() => checkPublish({ tag: '4.0.0', packageVersion: '4.0.0', release: rel('4.0.0', false) })), 'TAG_INVALID');
  assert.equal(code(() => checkPublish({ tag: 'v4.0.0-beta.1', packageVersion: '4.0.0-beta.1', release: rel('v4.0.0-beta.1', true) })), 'TAG_INVALID');
  assert.equal(code(() => checkPublish({ tag: 'v4.0.0', packageVersion: '4.0.0', release: null })), 'RELEASE_MISSING');
  assert.equal(code(() => checkPublish({ tag: 'v4.0.0', packageVersion: '4.0.0', release: rel('v4.0.1', false) })), 'RELEASE_TAG_MISMATCH');
  assert.equal(code(() => checkPublish({ tag: 'v4.0.0', packageVersion: '4.0.0', release: rel('v4.0.0', false, true) })), 'RELEASE_NOT_PUBLISHED');
  assert.equal(code(() => checkPublish({ tag: 'v4.0.0', packageVersion: '4.0.0', release: { tagName: 'v4.0.0', isPrerelease: false } })), 'RELEASE_NOT_PUBLISHED');
  assert.equal(code(() => checkPublish({ tag: 'v4.0.0', packageVersion: '4.0.0', release: { tagName: 'v4.0.0', isDraft: false } })), 'RELEASE_PRERELEASE_UNKNOWN');
  assert.equal(code(() => checkPublish({ tag: 'v4.0.0-rc.1', packageVersion: '4.0.0-rc.1', release: rel('v4.0.0-rc.1', false) })), 'RELEASE_PRERELEASE_MISMATCH');
  assert.equal(code(() => checkPublish({ tag: 'v4.0.0', packageVersion: '4.0.0', release: rel('v4.0.0', true) })), 'RELEASE_PRERELEASE_MISMATCH');
});

test('npm-publish-check CLI writes dist_tag to GITHUB_OUTPUT and exits 1 on failure', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentic-swe-npm-check-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"@agentic-swe/agentic-swe","version":"4.0.0-rc.1"}\n');
  const releaseJson = path.join(dir, 'release.json');
  const output = path.join(dir, 'out');
  const run = (release, tag = 'v4.0.0-rc.1') => {
    fs.writeFileSync(releaseJson, JSON.stringify(release));
    fs.rmSync(output, { force: true });
    return spawnSync(process.execPath, [CHECK_SCRIPT, '--tag', tag, '--release-json', releaseJson, '--repo', dir], {
      encoding: 'utf8',
      env: { ...process.env, GITHUB_OUTPUT: output },
    });
  };
  const ok = run(rel('v4.0.0-rc.1', true));
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(fs.readFileSync(output, 'utf8'), 'dist_tag=next\n');

  const draft = run(rel('v4.0.0-rc.1', true, true));
  assert.equal(draft.status, 1);
  assert.match(draft.stderr, /RELEASE_NOT_PUBLISHED/);
  assert.equal(fs.existsSync(output), false, 'no dist_tag output on failure');

  fs.writeFileSync(releaseJson, 'not json');
  const bad = spawnSync(process.execPath, [CHECK_SCRIPT, '--tag', 'v4.0.0-rc.1', '--release-json', releaseJson, '--repo', dir], { encoding: 'utf8' });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /RELEASE_JSON_INVALID/);

  assert.equal(code(() => parseArgs(['--tag', 'v4.0.0'])), 'ARG_MISSING');
  assert.equal(code(() => parseArgs(['--release-json', 'x'])), 'ARG_MISSING');
  assert.equal(code(() => parseArgs(['--tag', '--release-json', 'x'])), 'ARG_MISSING');
  assert.equal(code(() => parseArgs(['--tag', 'v4.0.0', '--release-json', 'x', '--publish'])), 'ARG_UNKNOWN');
});
