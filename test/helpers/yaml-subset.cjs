'use strict';

/**
 * Strict parser for the YAML subset used by GitHub issue forms and
 * `.github/ISSUE_TEMPLATE/config.yml`: block mappings, block sequences,
 * plain / quoted scalars, `|` and `|-` literal blocks, and `true` / `false`.
 *
 * Anything a full YAML parser could read differently from what the author
 * meant is rejected instead of guessed: tabs, document markers, anchors,
 * aliases, tags, flow collections, duplicate keys, inline comments,
 * YAML 1.1 booleans (yes/no/on/off), null, and unquoted numbers.
 *
 * `{ integers: true }` additionally reads plain decimal integers (`0`, `2`,
 * `15`) as numbers, for files such as `.github/dependabot.yml` whose schema
 * requires them. Other numeric-looking scalars are still rejected.
 */

const KEY_RE = /^([A-Za-z_][A-Za-z0-9_-]*):(?: (.*))?$/;
const AMBIGUOUS_PLAIN = /^(?:yes|no|on|off|y|n|null|~)$/i;
const NUMERIC_PLAIN = /^[-+]?(?:\d|\.\d)|^0[xob]/i;
const DECIMAL_INT = /^(?:0|[1-9]\d{0,8})$/;
const INDICATOR_START = /^[[\]{}&*!|>%@`#?,'"]|^- |^-$/;

class YamlSubsetError extends Error {
  constructor(file, lineNo, message) {
    super(`${file}:${lineNo}: ${message}`);
    this.lineNo = lineNo;
  }
}

function parseYamlSubset(text, file = '<input>', options = {}) {
  const integers = options.integers === true;
  const raw = text.replace(/\r\n/g, '\n').split('\n');
  const lines = raw.map((s, idx) => {
    const indent = s.match(/^ */)[0].length;
    return { n: idx + 1, raw: s, indent, content: s.slice(indent).replace(/\s+$/, '') };
  });
  let i = 0;

  const fail = (line, msg) => {
    throw new YamlSubsetError(file, line ? line.n : raw.length, msg);
  };

  for (const line of lines) {
    if (line.raw.includes('\t')) fail(line, 'tab character');
  }

  function isSkippable(line) {
    return line.content === '' || line.content.startsWith('#');
  }

  function peek() {
    while (i < lines.length && isSkippable(lines[i])) i += 1;
    return i < lines.length ? lines[i] : null;
  }

  function scalar(value, line) {
    if (value.startsWith('"')) {
      if (!/^"(?:[^"\\]|\\.)*"$/.test(value)) fail(line, 'unterminated or trailing text after double-quoted scalar');
      try {
        return JSON.parse(value);
      } catch {
        return fail(line, 'unsupported escape in double-quoted scalar');
      }
    }
    if (value.startsWith("'")) {
      if (!/^'(?:[^']|'')*'$/.test(value)) fail(line, 'unterminated or trailing text after single-quoted scalar');
      return value.slice(1, -1).replace(/''/g, "'");
    }
    if (INDICATOR_START.test(value)) fail(line, `unsupported YAML syntax at start of value: ${JSON.stringify(value)}`);
    if (value.includes(': ') || value.endsWith(':')) fail(line, 'unquoted ": " in value; quote the value');
    if (value.includes(' #')) fail(line, 'inline comment or unquoted " #" in value; quote the value');
    if (value === 'true') return true;
    if (value === 'false') return false;
    if (AMBIGUOUS_PLAIN.test(value)) fail(line, `ambiguous plain scalar ${JSON.stringify(value)}; quote it`);
    if (integers && DECIMAL_INT.test(value)) return Number(value);
    if (NUMERIC_PLAIN.test(value)) fail(line, `numeric-looking plain scalar ${JSON.stringify(value)}; quote it`);
    return value;
  }

  function literalBlock(parentIndent, header, line) {
    if (header !== '|' && header !== '|-') fail(line, `unsupported block scalar header ${JSON.stringify(header)}`);
    i += 1;
    let blockIndent = null;
    const out = [];
    while (i < lines.length) {
      const l = lines[i];
      if (l.raw.trim() === '') {
        out.push('');
        i += 1;
        continue;
      }
      if (blockIndent === null) {
        if (l.indent <= parentIndent) break;
        blockIndent = l.indent;
      }
      if (l.indent < blockIndent) {
        if (l.indent > parentIndent) fail(l, 'literal block line is less indented than the block');
        break;
      }
      out.push(l.raw.slice(blockIndent).replace(/\s+$/, ''));
      i += 1;
    }
    if (blockIndent === null) fail(line, 'empty literal block');
    while (out.length && out[out.length - 1] === '') out.pop();
    const body = out.join('\n');
    return header === '|-' ? body : `${body}\n`;
  }

  function node(minIndent, owner) {
    const line = peek();
    if (!line || line.indent < minIndent) fail(owner, 'missing value (null is not allowed)');
    if (line.content === '-' || line.content.startsWith('- ')) return sequence(line.indent);
    return mapping(line.indent);
  }

  function mapping(indent) {
    const out = {};
    for (let line = peek(); line && line.indent >= indent; line = peek()) {
      if (line.indent > indent) fail(line, 'unexpected indentation');
      if (line.content === '---' || line.content === '...') fail(line, 'document markers are not supported');
      if (line.content === '-' || line.content.startsWith('- ')) fail(line, 'sequence item where a mapping key was expected');
      const m = line.content.match(KEY_RE);
      if (!m) fail(line, `expected "key: value", got ${JSON.stringify(line.content)}`);
      const [, key, value] = m;
      if (Object.prototype.hasOwnProperty.call(out, key)) fail(line, `duplicate key "${key}"`);
      if (value === undefined || value === '') {
        i += 1;
        const next = peek();
        if (next && next.indent === indent && (next.content === '-' || next.content.startsWith('- '))) {
          fail(next, 'sequence must be indented under its key');
        }
        out[key] = node(indent + 1, line);
      } else if (value.startsWith('|') || value.startsWith('>')) {
        out[key] = literalBlock(indent, value, line);
      } else {
        out[key] = scalar(value, line);
        i += 1;
      }
    }
    return out;
  }

  function sequence(indent) {
    const out = [];
    for (let line = peek(); line && line.indent >= indent; line = peek()) {
      if (line.indent > indent) fail(line, 'unexpected indentation');
      if (line.content !== '-' && !line.content.startsWith('- ')) fail(line, 'mapping key where a sequence item was expected');
      if (line.content === '-') {
        i += 1;
        out.push(node(indent + 1, line));
        continue;
      }
      const rest = line.content.slice(2);
      if (rest.startsWith(' ')) fail(line, 'use exactly one space after "-"');
      if (KEY_RE.test(rest)) {
        lines[i] = { ...line, indent: indent + 2, content: rest };
        out.push(mapping(indent + 2));
      } else {
        if (rest.startsWith('|') || rest.startsWith('>')) fail(line, 'block scalars as sequence items are not supported');
        out.push(scalar(rest, line));
        i += 1;
      }
    }
    return out;
  }

  const first = peek();
  if (!first) fail(null, 'empty document');
  if (first.indent !== 0) fail(first, 'document must start at column 0');
  if (first.content.startsWith('- ') || first.content === '-') fail(first, 'top level must be a mapping');
  const doc = mapping(0);
  const leftover = peek();
  if (leftover) fail(leftover, 'unexpected content after the top-level mapping');
  return doc;
}

module.exports = { parseYamlSubset, YamlSubsetError };
