'use strict';

/**
 * Count lines, words, and characters the way `wc` does for UTF-8 text.
 * @param {string} text
 * @returns {{ lines: number, words: number, chars: number }}
 */
function count(text) {
  const lines = (text.match(/\n/g) || []).length;
  const words = text.split(/\s+/).filter(Boolean).length;
  const chars = [...text].length;
  return { lines, words, chars };
}

/**
 * @param {string[]} argv arguments after the command name
 * @returns {{ json: boolean, files: string[] } | { help: true } | { error: string }}
 */
function parseArgs(argv) {
  const out = { json: false, files: [] };
  for (const arg of argv) {
    if (arg === '--json') out.json = true;
    else if (arg === '--help' || arg === '-h') return { help: true };
    else if (arg.startsWith('-') && arg !== '-') return { error: `unknown option: ${arg}` };
    else out.files.push(arg);
  }
  return out;
}

module.exports = { count, parseArgs };
