'use strict';

const assert = require('node:assert/strict');
const { describe, it, before, after } = require('node:test');
const { createServer, MAX_BODY_BYTES } = require('../src/server.js');

// Loopback only: the server listens on 127.0.0.1 with an ephemeral port.
describe('notes API', () => {
  let server;
  let base;

  before(async () => {
    server = createServer();
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
  });

  after(() => new Promise((resolve) => server.close(resolve)));

  const post = (body) => fetch(`${base}/notes`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

  it('GET /health reports ok', async () => {
    const res = await fetch(`${base}/health`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true });
  });

  it('creates, reads, lists, and deletes a note', async () => {
    const created = await post({ text: '  buy milk  ' });
    assert.equal(created.status, 201);
    const note = await created.json();
    assert.equal(note.text, 'buy milk');

    const one = await fetch(`${base}/notes/${note.id}`);
    assert.deepEqual(await one.json(), note);

    const list = await (await fetch(`${base}/notes`)).json();
    assert.ok(list.some((n) => n.id === note.id));

    const del = await fetch(`${base}/notes/${note.id}`, { method: 'DELETE' });
    assert.equal(del.status, 204);
    assert.equal((await fetch(`${base}/notes/${note.id}`)).status, 404);
  });

  it('rejects a missing or blank text with 400', async () => {
    assert.equal((await post({})).status, 400);
    assert.equal((await post({ text: '   ' })).status, 400);
  });

  it('rejects invalid JSON with 400 and an oversized body with 413', async () => {
    const bad = await post('{not json');
    assert.equal(bad.status, 400);
    assert.deepEqual(await bad.json(), { error: 'body is not valid JSON' });
    const big = await post({ text: 'x'.repeat(MAX_BODY_BYTES + 1) });
    assert.equal(big.status, 413);
  });

  it('returns 404 for unknown routes', async () => {
    assert.equal((await fetch(`${base}/nope`)).status, 404);
  });
});
