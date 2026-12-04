'use strict';

/**
 * Skips must be explicit. A bare `{ skip: true }` / `{ skip: <boolean> }` shows up in the
 * TAP output as `# SKIP` with no reason, so a reader of a green CI log cannot tell whether the
 * live-smoke test, a missing CLI, or a platform gate is the cause. Every conditional skip
 * must carry a reason string; `describe.skip` / `it.skip` / `test.skip` must be given a
 * reason in the test name (brainstorm-server does) and `t.skip(...)` must pass one.
 */

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const testDir = __dirname;
const SELF = path.basename(__filename);

function testFiles() {
  return fs.readdirSync(testDir).filter((f) => f.endsWith('.test.js') && f !== SELF);
}

/** Text of the value after `skip:` up to the end of the option (balanced to the first top-level , or }). */
function skipValues(src) {
  const out = [];
  const re = /\bskip:\s*/g;
  let m;
  while ((m = re.exec(src))) {
    let depth = 0;
    let i = re.lastIndex;
    let quote = null;
    let value = '';
    for (; i < src.length; i++) {
      const c = src[i];
      if (quote) {
        value += c;
        if (c === '\\') { value += src[++i]; continue; }
        if (c === quote) quote = null;
        continue;
      }
      if (c === '"' || c === "'" || c === '`') { quote = c; value += c; continue; }
      if (c === '(' || c === '[' || c === '{') depth++;
      if (c === ')' || c === ']' || c === '}') {
        if (depth === 0) break;
        depth--;
      }
      if (c === ',' && depth === 0) break;
      value += c;
    }
    out.push({ value: value.trim(), line: src.slice(0, m.index).split('\n').length });
  }
  return out;
}

/** A reason is a string literal, or a ternary whose branch is a string literal. */
function hasReason(value) {
  if (/^(['"`])[\s\S]*\1$/.test(value)) return value.length > 2;
  return /\?/.test(value) && /['"`]/.test(value);
}

describe('test skips carry an explicit reason', () => {
  it('every `skip:` option is a reason string or a `cond ? \'why\' : false` ternary', () => {
    const bare = [];
    for (const file of testFiles()) {
      const src = fs.readFileSync(path.join(testDir, file), 'utf8');
      for (const { value, line } of skipValues(src)) {
        if (!hasReason(value)) bare.push(`${file}:${line} skip: ${value}`);
      }
    }
    assert.deepEqual(bare, [], "give each conditional skip a reason: { skip: cond ? 'why' : false }");
  });

  it('every t.skip / describe.skip / it.skip call passes a reason', () => {
    const missing = [];
    for (const file of testFiles()) {
      const src = fs.readFileSync(path.join(testDir, file), 'utf8');
      const re = /\b(?:t|describe|it|test)\.skip\(\s*([^)]*)\)/g;
      let m;
      while ((m = re.exec(src))) {
        if (!/['"`]/.test(m[1])) missing.push(`${file}:${src.slice(0, m.index).split('\n').length}`);
      }
    }
    assert.deepEqual(missing, []);
  });

  it('the detector rejects bare, boolean and comparison-only skips (no vacuous scan)', () => {
    const v = (src) => skipValues(src)[0].value;
    assert.equal(hasReason(v("test('x', { skip: someFlag }, () => {});")), false);
    assert.equal(hasReason(v("test('x', { skip: true }, () => {});")), false);
    assert.equal(hasReason(v("test('x', { skip: process.platform === 'win32' }, () => {});")), false);
    assert.equal(hasReason(v("test('x', { skip: '' }, () => {});")), false);
    assert.equal(hasReason(v("test('x', { skip: 'no network' }, () => {});")), true);
    assert.equal(hasReason(v("test('x', { skip: flag ? 'why' : false }, () => {});")), true);
    assert.equal(hasReason(v("test('x', { skip: a === 'b' ? 'why' : (c ? 'other' : false) }, () => {});")), true);
  });
});
