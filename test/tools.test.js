'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ToolRegistry, ToolRunner, createGitHubTools, createTestRunnerTool } = require('../scripts/lib/tools/index.cjs');
const { memoryCallJournal } = require('../scripts/lib/github/call-journal.cjs');
const { createGitHubConnector } = require('../scripts/lib/github/connector.cjs');
const { readJournal } = require('../scripts/lib/shared/journal.cjs');
const { spawnSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const manifest = (id, extra = {}) => ({
  id, version: '1.0.0', permissions: [], input_schema: { type: 'object' },
  side_effects: 'none', idempotency: 'idempotent', timeout_ms: 1000, ...extra,
});
const allowPdp = { evaluate: () => ({ decision: 'allow', rule_id: 'test.allow', policy_digest: 'a'.repeat(64), risk_class: 'low', reason: 'test' }) };
const denyPdp = { evaluate: () => ({ decision: 'deny', rule_id: 'test.deny', policy_digest: 'b'.repeat(64), risk_class: 'high', reason: 'denied', code: 'DENIED' }) };
function work() {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tool-runner-'));
  const workDir = path.join(rootDir, '.worklogs', 'item');
  fs.mkdirSync(workDir, { recursive: true });
  return { rootDir, workDir };
}

describe('AE-021a tool contract and runner', () => {
  it('1: rejects an invalid manifest and accepts schema-valid registered tools', () => {
    assert.throws(() => new ToolRegistry([{ manifest: { id: 'bad' }, execute() {} }]), /invalid tool manifest/);
    const registry = new ToolRegistry([{ manifest: manifest('fixture.read'), execute: async () => ({ data: 1 }) }]);
    assert.equal(registry.has('fixture.read'), true);
    assert.match(registry.digest(), /^[a-f0-9]{64}$/);
  });

  it('2: policy-denied tools never execute and journal policy.decided', async () => {
    const { rootDir, workDir } = work();
    let calls = 0;
    const registry = new ToolRegistry([{ manifest: manifest('fixture.side'), execute: async () => { calls++; } }]);
    const result = await new ToolRunner({ registry, workDir, pdp: denyPdp }).run('fixture.side', {});
    assert.equal(result.status, 'denied');
    assert.equal(calls, 0);
    const events = readJournal(workDir).events;
    assert.equal(events.filter((e) => e.type === 'policy.decided').length, 1);
    assert.equal(events.filter((e) => e.type === 'tool.completed').length, 1);
    fs.rmSync(rootDir, { recursive: true, force: true });
  });

  it('3: remote tools carry declared permissions and remain policy-gated', async () => {
    const { rootDir, workDir } = work();
    const registry = new ToolRegistry([{ manifest: manifest('remote.write', {
      permissions: ['github.pr.write'], side_effects: 'remote', idempotency: 'non-idempotent',
    }), execute: async () => ({ data: 'written', effects: 'applied' }) }]);
    const result = await new ToolRunner({ registry, workDir, pdp: denyPdp }).run('remote.write', {});
    assert.equal(result.status, 'denied');
    fs.rmSync(rootDir, { recursive: true, force: true });
  });

  it('4: timeout aborts execution and marks remote effects unknown', async () => {
    const { rootDir, workDir } = work();
    const registry = new ToolRegistry([{ manifest: manifest('slow.remote', {
      side_effects: 'remote', idempotency: 'non-idempotent', timeout_ms: 10,
    }), execute: (_, ctx) => new Promise((resolve) => {
      ctx.signal.addEventListener('abort', () => resolve({ status: 'timeout' }));
    }) }]);
    const result = await new ToolRunner({ registry, workDir, pdp: allowPdp }).run('slow.remote', {});
    assert.equal(result.status, 'timeout');
    assert.equal(result.effects, 'unknown');
    fs.rmSync(rootDir, { recursive: true, force: true });
  });

  it('5: GitHub and test runner adapters normalize results and redact output by reference', async () => {
    const { rootDir, workDir } = work();
    const requests = [];
    const connector = createGitHubConnector({
      token: 'ghp_test', journal: memoryCallJournal(),
      config: { api_base: 'https://api.github.test', authorization: { github_write: false }, permissions: { read: ['pull_requests:read'] } },
      transport: async ({ method, url }) => { requests.push({ method, url }); return { status: 200, data: { title: 'fixture' } }; },
    });
    const entries = [...createGitHubTools(connector), {
      manifest: manifest('fixture.secret', { timeout_ms: 1000 }),
      execute: async () => ({ stdout: 'token=ghp_12345678901234567890' }),
    }];
    const runner = new ToolRunner({ registry: new ToolRegistry(entries), workDir, pdp: allowPdp });
    const github = await runner.run('github.get_pull', { repo: 'acme/widgets', number: 42 });
    const secret = await runner.run('fixture.secret', {});
    assert.equal(github.status, 'ok');
    assert.equal(requests.length, 1);
    assert.match(secret.stdout_ref.path, /tool-output/);
    assert.doesNotMatch(fs.readFileSync(path.join(workDir, secret.stdout_ref.path), 'utf8'), /ghp_/);
    fs.rmSync(rootDir, { recursive: true, force: true });
  });

  it('5b: github.request_reviewers is a gated remote tool: denied without grant, applied with grant, bad input fails closed', async () => {
    const { rootDir, workDir } = work();
    const requests = [];
    const transport = async ({ method, url, body }) => { requests.push({ method, url, body }); return { status: 201, data: { requested_reviewers: [{ login: 'alice' }] } }; };
    const mk = (github_write) => createGitHubConnector({
      token: 'ghp_test', journal: memoryCallJournal(), transport,
      config: { api_base: 'https://api.github.test', authorization: { github_write }, permissions: { read: [] } },
    });
    const entries = (c) => createGitHubTools(c);
    const reg = new ToolRegistry(entries(mk(false)));
    assert.deepEqual(reg.get('github.request_reviewers').manifest.permissions, ['github.pr.write']);
    assert.equal(reg.get('github.request_reviewers').manifest.side_effects, 'remote');
    const input = { repo: 'acme/widgets', number: 42, reviewers: ['alice'] };
    // PDP denies (no human grant): never executes.
    const pdpDenied = await new ToolRunner({ registry: reg, workDir, pdp: denyPdp }).run('github.request_reviewers', input);
    assert.equal(pdpDenied.status, 'denied');
    // Connector flag off: executes but the connector refuses; no request leaves.
    const off = await new ToolRunner({ registry: reg, workDir, pdp: allowPdp }).run('github.request_reviewers', input, { idempotency_key: 'off' });
    assert.equal(off.status, 'error');
    assert.equal(off.error.code, 'DENIED_UNAUTHORIZED');
    assert.equal(requests.length, 0);
    // Caller-supplied grant fields are rejected.
    const injected = await new ToolRunner({ registry: reg, workDir, pdp: allowPdp }).run('github.request_reviewers', { ...input, authorized: ['github.pr.write'] });
    assert.equal(injected.status, 'denied');
    // Grant on: one POST.
    const on = new ToolRunner({ registry: new ToolRegistry(entries(mk(true))), workDir, pdp: allowPdp });
    const ok = await on.run('github.request_reviewers', input, { idempotency_key: 'on' });
    assert.equal(ok.status, 'ok');
    assert.equal(requests.length, 1);
    assert.match(requests[0].url, /\/repos\/acme\/widgets\/pulls\/42\/requested_reviewers$/);
    assert.deepEqual(requests[0].body, { reviewers: ['alice'], team_reviewers: [] });
    // Invalid input (schema or connector) never reaches the transport.
    const noReviewers = await on.run('github.request_reviewers', { repo: 'acme/widgets', number: 42, reviewers: [] }, { idempotency_key: 'empty' });
    assert.equal(noReviewers.status, 'error');
    const badType = await on.run('github.request_reviewers', { repo: 'acme/widgets', number: 42, reviewers: 'alice' }, { idempotency_key: 'type' });
    assert.equal(badType.status, 'error');
    assert.equal(requests.length, 1);
    fs.rmSync(rootDir, { recursive: true, force: true });
  });

  it('6: non-idempotent retries return the recorded result without executing twice', async () => {
    const { rootDir, workDir } = work();
    let calls = 0;
    const registry = new ToolRegistry([{ manifest: manifest('remote.once', { side_effects: 'remote', idempotency: 'non-idempotent' }), execute: async () => ({ data: ++calls, effects: 'applied' }) }]);
    const runner = new ToolRunner({ registry, workDir, pdp: allowPdp });
    const first = await runner.run('remote.once', {}, { idempotency_key: 'same' });
    const second = await runner.run('remote.once', {}, { idempotency_key: 'same' });
    assert.equal(calls, 1);
    assert.deepEqual(second, first);
    fs.rmSync(rootDir, { recursive: true, force: true });
  });

  it('7: test-runner executes argv without a shell and uses the shared normalized contract', async () => {
    const { rootDir, workDir } = work();
    const entry = createTestRunnerTool({ projectRoot: root });
    const runner = new ToolRunner({ registry: new ToolRegistry([entry]), workDir, pdp: allowPdp });
    const result = await runner.run('test.run', { command: [process.execPath, '--version'] });
    assert.equal(result.status, 'ok');
    assert.match(fs.readFileSync(path.join(workDir, result.stdout_ref.path), 'utf8'), /^v\d+/);
    fs.rmSync(rootDir, { recursive: true, force: true });
  });

  it('F-M2-01c: a crash after tool.requested never re-executes the side effect on retry', async () => {
    const { rootDir, workDir } = work();
    const counter = path.join(rootDir, 'effects.txt');
    const crashed = spawnSync(process.execPath, [path.join(__dirname, 'helpers', 'tool-crash-worker.cjs'), workDir, counter], { encoding: 'utf8' });
    assert.equal(crashed.status, 9, crashed.stderr);
    assert.equal(fs.readFileSync(counter, 'utf8'), 'x');
    const before = readJournal(workDir).events;
    assert.equal(before.filter((e) => e.type === 'tool.requested').length, 1);
    assert.equal(before.filter((e) => e.type === 'tool.completed').length, 0);

    let calls = 0;
    const registry = new ToolRegistry([{ manifest: manifest('remote.push', { side_effects: 'remote', idempotency: 'non-idempotent' }), execute: async () => { calls++; return { data: 'again' }; } }]);
    const runner = new ToolRunner({ registry, workDir, pdp: allowPdp });
    const retry = await runner.run('remote.push', {}, { idempotency_key: 'push-1' });
    assert.equal(calls, 0);
    assert.equal(retry.status, 'error');
    assert.equal(retry.effects, 'unknown');
    assert.equal(retry.error.code, 'TOOL_ORPHANED');
    const again = await runner.run('remote.push', {}, { idempotency_key: 'push-1' });
    assert.equal(calls, 0);
    assert.equal(again.error.code, 'TOOL_ORPHANED');
    const events = readJournal(workDir).events;
    assert.equal(events.filter((e) => e.type === 'tool.reconciled').length, 1);
    assert.equal(fs.readFileSync(counter, 'utf8'), 'x');
    fs.rmSync(rootDir, { recursive: true, force: true });
  });

  it('F-M2-01c: an orphaned read-only request may run again', async () => {
    const { rootDir, workDir } = work();
    const { appendEvent } = require('../scripts/lib/shared/journal.cjs');
    appendEvent(workDir, { type: 'tool.requested', payload: { tool_id: 'fixture.read' }, idempotency_key: 'requested:read-1' });
    let calls = 0;
    const registry = new ToolRegistry([{ manifest: manifest('fixture.read'), execute: async () => ({ data: ++calls }) }]);
    const result = await new ToolRunner({ registry, workDir, pdp: allowPdp }).run('fixture.read', {}, { idempotency_key: 'read-1' });
    assert.equal(result.status, 'ok');
    assert.equal(calls, 1);
    fs.rmSync(rootDir, { recursive: true, force: true });
  });
});
