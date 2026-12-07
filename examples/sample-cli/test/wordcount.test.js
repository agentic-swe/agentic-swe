'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { count, parseArgs } = require('../src/count.js');

const BIN = path.join(__dirname, '..', 'bin', 'wordcount.js');

function run(args, input) {
  return spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', input });
}

test('count matches wc semantics for lines, words, and characters', () => {
  assert.deepEqual(count('one two\nthree\n'), { lines: 2, words: 3, chars: 14 });
  assert.deepEqual(count(''), { lines: 0, words: 0, chars: 0 });
  assert.deepEqual(count('héllo'), { lines: 0, words: 1, chars: 5 });
});

test('parseArgs separates flags from files and rejects unknown options', () => {
  assert.deepEqual(parseArgs(['--json', 'a.txt', '-']), { json: true, files: ['a.txt', '-'] });
  assert.deepEqual(parseArgs(['--verbose']), { error: 'unknown option: --verbose' });
});

test('CLI reads stdin and prints tab-separated counts', () => {
  const r = run([], 'a b\nc\n');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '2\t3\t6\t-\n');
});

test('CLI prints JSON for files and exits 1 when one is missing', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wordcount-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'notes.txt');
  fs.writeFileSync(file, 'x y z\n');
  const r = run(['--json', file, path.join(dir, 'missing.txt')]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /missing\.txt: no such file/);
  assert.deepEqual(JSON.parse(r.stdout), [{ name: file, lines: 1, words: 3, chars: 6 }]);
});

test('CLI exits 2 with usage on an unknown option', () => {
  const r = run(['--nope']);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /Usage: wordcount/);
});
