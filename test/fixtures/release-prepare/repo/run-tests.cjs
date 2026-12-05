'use strict';

// Stand-in for `node --test`: prints a TAP summary. Marker files committed in
// the temp repo switch the outcome.
const fs = require('node:fs');

if (fs.existsSync('dirty-tests')) fs.appendFileSync('CHANGELOG.md', '\nmutated by tests\n');
const fail = fs.existsSync('fail-tests') ? 1 : 0;
console.log('TAP version 13');
console.log('1..4');
console.log('# tests 4');
console.log('# suites 1');
console.log(`# pass ${3 - fail}`);
console.log(`# fail ${fail}`);
console.log('# cancelled 0');
console.log('# skipped 1');
console.log('# todo 0');
process.exit(fail);
