#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const { count, parseArgs } = require('../src/count.js');

const USAGE = 'Usage: wordcount [--json] [file ...]   (reads stdin when no file is given, or for "-")\n';

function main(argv) {
  const opts = parseArgs(argv);
  if (opts.help) {
    process.stdout.write(USAGE);
    return 0;
  }
  if (opts.error) {
    process.stderr.write(`wordcount: ${opts.error}\n${USAGE}`);
    return 2;
  }
  const inputs = opts.files.length ? opts.files : ['-'];
  const rows = [];
  let status = 0;
  for (const name of inputs) {
    let text;
    try {
      text = fs.readFileSync(name === '-' ? 0 : name, 'utf8');
    } catch (err) {
      process.stderr.write(`wordcount: ${name}: ${err.code === 'ENOENT' ? 'no such file' : err.message}\n`);
      status = 1;
      continue;
    }
    rows.push({ name, ...count(text) });
  }
  if (opts.json) {
    process.stdout.write(`${JSON.stringify(rows)}\n`);
  } else {
    for (const r of rows) process.stdout.write(`${r.lines}\t${r.words}\t${r.chars}\t${r.name}\n`);
  }
  return status;
}

process.exitCode = main(process.argv.slice(2));
