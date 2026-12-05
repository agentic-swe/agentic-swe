'use strict';

const fs = require('node:fs');

if (fs.existsSync('fail-verify')) {
  console.error('verify: FAIL (fixture)');
  process.exit(1);
}
console.log('verify: OK (fixture)');
