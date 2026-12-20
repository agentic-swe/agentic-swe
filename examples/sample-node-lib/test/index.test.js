'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { slugify, truncate } = require('../src/index.js');

test('slugify lowercases, strips accents, and joins words', () => {
  assert.equal(slugify('Hello, World!'), 'hello-world');
  assert.equal(slugify('  Crème Brûlée  '), 'creme-brulee');
  assert.equal(slugify('v2.0 release notes', { separator: '_' }), 'v2_0_release_notes');
});

test('slugify trims a trailing separator after maxLength', () => {
  assert.equal(slugify('one two three', { maxLength: 8 }), 'one-two');
  assert.equal(slugify('one two three', { maxLength: 0 }), '');
});

test('slugify rejects bad input', () => {
  assert.throws(() => slugify(42), TypeError);
  assert.throws(() => slugify('x', { separator: '/' }), RangeError);
});

test('truncate keeps short text and cuts long text with an ellipsis', () => {
  assert.equal(truncate('short', 10), 'short');
  assert.equal(truncate('a long sentence here', 8), 'a long…');
  assert.throws(() => truncate('x', 0), RangeError);
});
