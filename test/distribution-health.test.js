'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const dh = require('../scripts/distribution-health.cjs');
const { parseYamlSubset } = require('./helpers/yaml-subset.cjs');

const ROOT = path.resolve(__dirname, '..');
const SCRIPT = path.join(ROOT, 'scripts', 'distribution-health.cjs');
const FIXTURE = path.join(ROOT, 'test', 'fixtures', 'distribution-health');
const WORKFLOW = '.github/workflows/distribution-health.yml';
const MONITORING_DOC = 'docs/ops/monitoring.md';
const REQUIRED_CHECKS = ['test (22)', 'main-merge-source'];

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function cli(args) {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, encoding: 'utf8', shell: false, env: { PATH: process.env.PATH } });
  let json = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    /* text output */
  }
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, json };
}

function failures(report) {
  return report.checks.filter((c) => !c.ok);
}

/** Fixture fetchers with per-test overrides of recorded responses. */
function fixtureRun({ responses = {}, inputs: patchInputs, inject } = {}) {
  const recorded = JSON.parse(fs.readFileSync(path.join(FIXTURE, 'responses.json'), 'utf8')).responses;
  const all = { ...recorded, ...responses };
  const inputs = { ...dh.readRepoInputs(path.join(FIXTURE, 'repo')), ...(patchInputs || {}) };
  return dh.runChecks({
    inputs,
    inject,
    fetchUrl: async (url) => (all[url] ? { ...all[url] } : { status: 0, sha256: null, error: 'not recorded' }),
    npmDistTags: (name) => all[`npm view ${name} dist-tags`] || { ok: false, error: 'not recorded' },
  });
}

const NPM_KEY = 'npm view @agentic-swe/agentic-swe dist-tags';
const SH_ARCHIVE = 'https://github.com/agentic-swe/agentic-swe/archive/v3.4.0.tar.gz';
const RAW_SH = 'https://raw.githubusercontent.com/agentic-swe/agentic-swe/main/install.sh';

test('recorded fixture: dry-run passes every check on every surface (no network)', () => {
  const r = cli(['--dry-run', '--fixture', FIXTURE, '--json']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.json.ok, true);
  assert.equal(r.json.inject, 'none');
  const surfaces = new Set(r.json.checks.map((c) => c.surface));
  for (const s of ['installers', 'installer archive', 'site', 'docs link', 'npm']) assert.ok(surfaces.has(s), `surface ${s} checked`);
  assert.equal(r.json.checks.filter((c) => c.surface === 'installer archive').length, 2, 'both installer archives checked');
});

test('injected bad checksum makes the dry-run exit non-zero', () => {
  const r = cli(['--dry-run', '--fixture', FIXTURE, '--inject', 'checksum', '--json']);
  assert.equal(r.status, 1);
  assert.equal(r.json.ok, false);
  const f = failures(r.json);
  assert.equal(f.length, 1);
  assert.equal(f[0].code, 'CHECKSUM_MISMATCH');
  assert.equal(f[0].url, SH_ARCHIVE);
});

test('injected bad URL makes the dry-run exit non-zero', () => {
  const r = cli(['--dry-run', '--fixture', FIXTURE, '--inject', 'url']);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /FAIL \(1 of \d+ checks failed\) \[injected: url\]/);
  assert.match(r.stdout, /FAIL HTTP_STATUS installer archive: install\.sh default archive \S+-injected-missing\.tar\.gz/);
});

test('--self-test passes: clean fixture is green, each injection fails with its code', () => {
  const r = cli(['--self-test', '--json']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(
    r.json.cases.map((c) => [c.inject, c.pass]),
    [
      ['none', true],
      ['checksum', true],
      ['url', true],
    ],
  );
});

test('usage errors exit 2', () => {
  assert.equal(cli(['--inject', 'bogus']).status, 2);
  assert.equal(cli(['--dry-run']).status, 2);
  assert.equal(cli(['--fixture', FIXTURE]).status, 2);
  assert.equal(cli(['--record', '/tmp/x.json', '--inject', 'url']).status, 2);
  assert.equal(cli(['--self-test', '--inject', 'checksum']).status, 2);
  assert.equal(cli(['--nope']).status, 2);
});

test('archive bytes that no longer match the pinned SHA-256 fail', async () => {
  const report = await fixtureRun({ responses: { [SH_ARCHIVE]: { status: 200, sha256: 'a'.repeat(64) } } });
  assert.deepEqual(failures(report).map((c) => c.code), ['CHECKSUM_MISMATCH']);
});

test('an unreachable archive, Pages site, or README link fails', async () => {
  const archive = await fixtureRun({ responses: { [SH_ARCHIVE]: { status: 404, sha256: null } } });
  assert.deepEqual(failures(archive).map((c) => [c.code, c.url]), [['HTTP_STATUS', SH_ARCHIVE]]);

  const pages = await fixtureRun({ responses: { [dh.PAGES_URL]: { status: 503, sha256: null } } });
  assert.deepEqual(failures(pages).map((c) => [c.code, c.surface]), [['HTTP_STATUS', 'site']]);

  const link = 'https://agentic-swe.github.io/agentic-swe/docs/usage';
  const docs = await fixtureRun({ responses: { [link]: { status: 404, sha256: null } } });
  assert.deepEqual(failures(docs).map((c) => [c.code, c.url]), [['HTTP_STATUS', link]]);
});

test('a Pages site without the project name fails', async () => {
  const report = await fixtureRun({ responses: { [dh.PAGES_URL]: { status: 200, sha256: null, text: '<h1>Site not found</h1>' } } });
  assert.deepEqual(failures(report).map((c) => c.code), ['PAGES_CONTENT']);
});

test('installers served from main must carry the repository pins', async () => {
  const recorded = JSON.parse(fs.readFileSync(path.join(FIXTURE, 'responses.json'), 'utf8')).responses[RAW_SH];
  const drifted = recorded.text.replace(/^DEFAULT_REF="[^"]*"$/m, 'DEFAULT_REF="v3.3.1"');
  const report = await fixtureRun({ responses: { [RAW_SH]: { ...recorded, text: drifted } } });
  assert.deepEqual(failures(report).map((c) => c.code), ['SERVED_PIN_DRIFT']);

  const garbled = await fixtureRun({ responses: { [RAW_SH]: { status: 200, sha256: null, text: '<html>rate limited</html>' } } });
  assert.deepEqual(failures(garbled).map((c) => c.code), ['SERVED_PIN_UNREADABLE']);
});

test('installers that disagree on the default ref fail', async () => {
  const inputs = dh.readRepoInputs(path.join(FIXTURE, 'repo'));
  const pins = [inputs.pins[0], { ...inputs.pins[1], ref: 'v3.3.1' }];
  const report = await fixtureRun({ inputs: { pins } });
  assert.ok(failures(report).some((c) => c.code === 'PIN_REF_MISMATCH'));
});

test('npm dist-tags: failed lookup, bad latest, ahead of package.json, or non-rc next fail', async () => {
  const cases = [
    [{ ok: false, error: 'E404' }, 'NPM_VIEW_FAILED'],
    [{ ok: true, tags: {} }, 'NPM_LATEST_INVALID'],
    [{ ok: true, tags: { latest: '4.0.0-rc.1' } }, 'NPM_LATEST_PRERELEASE'],
    [{ ok: true, tags: { latest: '3.5.0' } }, 'NPM_LATEST_AHEAD'],
    [{ ok: true, tags: { latest: '3.3.0', next: '3.4.0' } }, 'NPM_NEXT_NOT_RC'],
    [{ ok: true, tags: { latest: '3.3.0', next: '4.0.0-rc.1' } }, 'NPM_NEXT_AHEAD'],
  ];
  for (const [npm, code] of cases) {
    const report = await fixtureRun({ responses: { [NPM_KEY]: npm } });
    assert.deepEqual(failures(report).map((c) => c.code), [code], JSON.stringify(npm));
  }
  const rc = await fixtureRun({ responses: { [NPM_KEY]: { ok: true, tags: { latest: '3.3.0', next: '4.0.0-rc.1' } } }, inputs: { packageVersion: '4.0.0-rc.1' } });
  assert.equal(rc.ok, true, 'rc on next with a matching package.json passes');
});

test('pins are read from the real installers', () => {
  const inputs = dh.readRepoInputs(ROOT);
  const [sh, ps] = inputs.pins;
  assert.equal(sh.installer, 'install.sh');
  assert.equal(ps.installer, 'install.ps1');
  assert.equal(sh.ref, ps.ref, 'both installers name the same default ref');
  assert.match(sh.sha256, /^[0-9a-f]{64}$/);
  assert.match(ps.sha256, /^[0-9a-f]{64}$/);
  assert.notEqual(sh.sha256, ps.sha256, '.tar.gz and .zip checksums differ');
  assert.ok(read('install.sh').includes(`DEFAULT_SHA256="${sh.sha256}"`));
  assert.ok(read('install.ps1').includes(`$DefaultSha256 = "${ps.sha256}"`));
  assert.equal(inputs.packageName, JSON.parse(read('package.json')).name);
});

test('readPin rejects a missing, duplicated, or malformed pin', () => {
  const ok = 'DEFAULT_REF="v3.4.0"\nDEFAULT_SHA256="' + 'b'.repeat(64) + '"\n';
  assert.equal(dh.readPin('install.sh', ok).ref, 'v3.4.0');
  assert.throws(() => dh.readPin('install.sh', 'DEFAULT_REF="v3.4.0"\n'), { code: 'PIN_UNREADABLE' });
  assert.throws(() => dh.readPin('install.sh', ok + ok), { code: 'PIN_UNREADABLE' });
  assert.throws(() => dh.readPin('install.sh', ok.replace('b'.repeat(64), 'B'.repeat(64))), { code: 'PIN_UNREADABLE' });
  assert.throws(() => dh.readPin('install.sh', ok.replace('v3.4.0', '')), { code: 'PIN_UNREADABLE' });
});

test('archive URLs follow the installers: release asset from v4.0.0, source archive before', () => {
  const R = 'https://github.com/agentic-swe/agentic-swe';
  assert.equal(dh.archiveUrl('v3.4.0', 'tar.gz'), `${R}/archive/v3.4.0.tar.gz`);
  assert.equal(dh.archiveUrl('main', 'zip'), `${R}/archive/main.zip`);
  assert.equal(dh.archiveUrl('v4.0.0-rc.1', 'tar.gz'), `${R}/releases/download/v4.0.0-rc.1/agentic-swe-v4.0.0-rc.1.tar.gz`);
  assert.equal(dh.archiveUrl('v10.0.0', 'zip'), `${R}/releases/download/v10.0.0/agentic-swe-v10.0.0.zip`);
  const sh = read('install.sh');
  assert.ok(sh.includes('releases/download/${REF}/agentic-swe-${REF}.tar.gz'));
  assert.ok(sh.includes('archive/${REF}.tar.gz'));
  assert.ok(sh.includes('BASH_REMATCH[1] >= 4'));
  const ps = read('install.ps1');
  assert.ok(ps.includes('releases/download/$Ref/agentic-swe-$Ref.zip'));
  assert.ok(ps.includes('archive/$Ref.zip'));
  assert.ok(ps.includes('-ge 4'));
});

test('README project links are checked; other hosts are not', () => {
  const md = '[a](https://agentic-swe.github.io/agentic-swe/docs/x) [b](https://nodejs.org/) [c](https://github.com/agentic-swe/agentic-swe/issues) [a2](https://agentic-swe.github.io/agentic-swe/docs/x) <https://github.com/agentic-swe/agentic-swe/discussions> [d](https://github.com/other/repo)';
  assert.deepEqual(dh.readmeLinks(md), [
    'https://agentic-swe.github.io/agentic-swe/docs/x',
    'https://github.com/agentic-swe/agentic-swe/issues',
    'https://github.com/agentic-swe/agentic-swe/discussions',
  ]);
  const real = dh.readmeLinks(read('README.md'));
  assert.ok(real.includes(dh.PAGES_URL), 'README links the Pages site');
  assert.ok(real.length >= 5, `README project links: ${real.join(', ')}`);
});

test('version comparison orders an rc before its release', () => {
  const v = (s) => dh.parseVersion(s);
  assert.ok(dh.compareVersions(v('4.0.0-rc.1'), v('4.0.0')) < 0);
  assert.ok(dh.compareVersions(v('4.0.0-rc.2'), v('4.0.0-rc.1')) > 0);
  assert.ok(dh.compareVersions(v('3.4.0'), v('3.10.0')) < 0);
  assert.equal(dh.compareVersions(v('3.3.0'), v('3.3.0')), 0);
  assert.equal(dh.parseVersion('4.0.0-beta.1'), null);
  assert.equal(dh.parseVersion(undefined), null);
});

test('live fetch over loopback: status, SHA-256 of the body, one retry on 5xx, connection errors', async (t) => {
  const body = Buffer.from('archive bytes');
  let flaky = 0;
  const server = http.createServer((req, res) => {
    if (req.url === '/ok') return res.end(body);
    if (req.url === '/flaky') {
      flaky += 1;
      res.statusCode = flaky === 1 ? 503 : 200;
      return res.end(flaky === 1 ? 'busy' : 'Agentic SWE');
    }
    if (req.url === '/down') {
      res.statusCode = 503;
      return res.end();
    }
    res.statusCode = 404;
    res.end('missing');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const fetchUrl = dh.makeLiveFetch({ retryDelayMs: 0, timeoutMs: 5000 });

  const ok = await fetchUrl(`${base}/ok`, { text: false });
  assert.equal(ok.status, 200);
  assert.equal(ok.sha256, crypto.createHash('sha256').update(body).digest('hex'));
  assert.equal(ok.text, undefined);

  assert.equal((await fetchUrl(`${base}/missing`)).status, 404);
  const flakyRes = await fetchUrl(`${base}/flaky`, { text: true });
  assert.equal(flakyRes.status, 200);
  assert.equal(flakyRes.text, 'Agentic SWE');
  assert.equal(flaky, 2, 'retried once');
  assert.equal((await fetchUrl(`${base}/down`)).status, 503, 'a second 5xx is reported');

  const closed = http.createServer();
  await new Promise((r) => closed.listen(0, '127.0.0.1', r));
  const port = closed.address().port;
  await new Promise((r) => closed.close(r));
  const refused = await fetchUrl(`http://127.0.0.1:${port}/`);
  assert.equal(refused.status, 0);
  assert.ok(refused.error);
});

test('the script only reads: no write methods, one child process (npm view), no shell', () => {
  const src = read('scripts/distribution-health.cjs');
  assert.doesNotMatch(src, /method\s*:/, 'no non-GET HTTP method');
  assert.doesNotMatch(src, /shell:\s*true/);
  assert.doesNotMatch(src, /GITHUB_TOKEN|GH_TOKEN|NPM_TOKEN|authorization/i, 'no credentials');
  const spawns = [...src.matchAll(/spawnSync\(([^)]*)\)?/g)];
  assert.equal(spawns.length, 1);
  assert.match(src, /spawnSync\('npm', \['view', name, 'dist-tags', '--json'\]/);
});

test('workflow: schedule + manual only, read-only permissions, SHA-pinned actions/*, no secrets', () => {
  const text = read(WORKFLOW);
  // The strict parser rejects inline comments; drop only the `# vX.Y.Z` pin comments (test/workflow-pinning.test.js).
  const wf = parseYamlSubset(text.replace(/^(\s*- uses: \S+) # v\d+(?:\.\d+)*$/gm, '$1'), WORKFLOW, { integers: true });
  assert.deepEqual(Object.keys(wf.on).sort(), ['schedule', 'workflow_dispatch'], 'never a push/pull_request check, so never required');
  assert.ok(Array.isArray(wf.on.schedule) && wf.on.schedule.length === 1 && /^[\d*/,-]+( [\d*/,-]+){4}$/.test(wf.on.schedule[0].cron));
  assert.deepEqual(wf.permissions, { contents: 'read' });

  const jobs = Object.entries(wf.jobs);
  assert.equal(jobs.length, 1);
  for (const [id, job] of jobs) {
    assert.ok(!('permissions' in job), `job ${id} must not widen permissions`);
    assert.ok(!REQUIRED_CHECKS.includes(job.name || id), `job ${id} must not share a required check name`);
    assert.ok(job['timeout-minutes'] > 0);
    const uses = job.steps.filter((s) => s.uses).map((s) => s.uses);
    assert.ok(uses.length >= 2);
    for (const u of uses) assert.match(u, /^actions\/[a-z0-9-]+@[0-9a-f]{40}$/, `SHA-pinned actions/* only: ${u}`);
    const checkout = job.steps.find((s) => String(s.uses).startsWith('actions/checkout@'));
    assert.equal(checkout.with['persist-credentials'], false);
    const runs = job.steps.filter((s) => s.run).map((s) => s.run);
    assert.ok(runs.some((r) => r.includes('scripts/distribution-health.cjs --self-test')));
    assert.ok(runs.some((r) => /scripts\/distribution-health\.cjs --inject "\$\{INJECT:-none\}"/.test(r)));
    for (const r of runs) assert.ok(!r.includes('${{'), 'no expression interpolated into a run script');
  }
  assert.doesNotMatch(text, /secrets\.|github\.token|GITHUB_TOKEN|id-token|write/i);

  const inject = wf.on.workflow_dispatch.inputs.inject;
  assert.equal(inject.type, 'choice');
  assert.deepEqual(inject.options, dh.INJECT_MODES);
  assert.equal(inject.default, 'none');
});

test('workflow uses the same action pins as ci.yml', () => {
  const pins = (f) => [...read(f).matchAll(/uses: (actions\/[a-z0-9-]+)@([0-9a-f]{40})/g)].map((m) => `${m[1]}@${m[2]}`);
  const ci = new Set(pins('.github/workflows/ci.yml'));
  for (const p of pins(WORKFLOW)) assert.ok(ci.has(p), `${p} is not the pin ci.yml uses`);
});

test('monitoring doc says what is checked, what is not, and how the alert works', () => {
  const md = read(MONITORING_DOC);
  for (const ref of ['.github/workflows/distribution-health.yml', 'scripts/distribution-health.cjs']) {
    assert.ok(md.includes(ref), `doc names ${ref}`);
  }
  for (const s of ['installer archive', 'Pages', 'npm', 'README']) assert.match(md, new RegExp(s, 'i'));
  assert.match(md, /^## What is not checked$/m);
  assert.match(md, /no running service/i);
  assert.match(md, /telemetry/i);
  assert.match(md, /no SLA/i);
  assert.match(md, /--inject checksum/);
  assert.match(md, /--self-test/);
  assert.doesNotMatch(md, /\b\d+(\.\d+)?\s?%|\buptime\b|24\/7|real[- ]time/i, 'no availability or uptime claims');
  for (const m of md.matchAll(/\]\(([^)\s]+)\)/g)) {
    const link = m[1];
    if (/^[a-z]+:/i.test(link)) continue;
    const target = path.normalize(path.join(path.dirname(MONITORING_DOC), link.split('#')[0]));
    assert.ok(fs.existsSync(path.join(ROOT, target)), `${link} resolves`);
  }
});
