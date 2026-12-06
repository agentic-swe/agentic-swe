'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { lintLine } = require('../scripts/claims-lint.cjs');
const { computeCatalogCounts } = require('../scripts/lib/catalog/counts.cjs');

const REPO_ROOT = path.resolve(__dirname, '..');
const ROADMAP_REL = 'docs/roadmap.md';
const STATUSES = new Set(['Available', 'Planned', 'Planned — not implemented']);
const PR_URL = /^https:\/\/github\.com\/agentic-swe\/agentic-swe\/pull\/[1-9]\d*$/;
const DISCUSSIONS_URL = 'https://github.com/agentic-swe/agentic-swe/discussions';

const MONTHS = 'january|february|march|april|may|june|july|august|september|october|november|december'
  + '|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec';
const SCHEDULE = [
  /\b(?:19|20)\d{2}\b/,
  /\b\d{4}-\d{2}(?:-\d{2})?\b/,
  new RegExp(`\\b(?:${MONTHS})\\b\\.?\\s+\\d`, 'i'),
  /\b[QH][1-4]\b/,
  /\b(?:quarter|semester|deadline|eta|timeline)\b/i,
  /\b(?:this|next|by (?:the )?end of)\s+(?:week|month|quarter|year)\b/i,
  /\bwithin\s+\d+\s+(?:days?|weeks?|months?)\b/i,
  /\b(?:coming\s+soon|soon|shortly|imminent)\b/i,
];
const PRICING = [
  /[$€£]\s?\d/,
  /\b(?:price|pricing|priced|cost per|per seat|per user|subscription|license fee|paid tier|free tier|premium|waitlist|early access|beta access)\b/i,
];
const COMMITMENT = [
  /\b(?:will ship|will be (?:released|available|shipped)|we commit|committed to|guarantee[sd]?|promise[sd]?)\b/i,
];

function read(rel) {
  return fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
}

function cells(line) {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
}

/** Every table row in the roadmap, with the header it sits under. */
function parseRows(md) {
  const rows = [];
  let header = null;
  let heading = '';
  md.split('\n').forEach((line, i) => {
    if (/^#{1,6}\s/.test(line)) heading = line.replace(/^#+\s+/, '');
    if (!line.trim().startsWith('|')) { header = null; return; }
    const c = cells(line);
    if (!header) { header = c; return; }
    if (c.every((x) => /^:?-{3,}:?$/.test(x))) return;
    rows.push({ lineNo: i + 1, heading, header, cells: c, line });
  });
  return rows;
}

function links(text) {
  return [...text.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1]);
}

function rowStatus(row) {
  const m = /^\*\*(.+)\*\*$/.exec(row.cells[0] || '');
  return m ? m[1] : null;
}

/** Problems with one row; empty when the row is fine. */
function rowProblems(row, { root = REPO_ROOT, docDir = 'docs' } = {}) {
  const problems = [];
  if (row.header.join('|') !== 'Status|Item|Evidence') problems.push(`table header must be Status | Item | Evidence, got ${row.header.join(' | ')}`);
  if (row.cells.length !== 3) problems.push(`expected 3 cells, got ${row.cells.length}`);
  const status = rowStatus(row);
  if (!STATUSES.has(status)) problems.push(`status must be **Available** or **Planned**, got ${row.cells[0]}`);
  const [, item = '', evidence = ''] = row.cells;
  if (!item.trim()) problems.push('item is blank');
  if (status === 'Available') {
    const ev = links(evidence);
    if (ev.length === 0) problems.push('Available entry has no evidence link');
    for (const target of ev) {
      if (/^[a-z][a-z0-9+.-]*:/i.test(target)) {
        if (!PR_URL.test(target)) problems.push(`evidence URL is not a pull request on this repo: ${target}`);
      } else {
        const rel = path.normalize(path.join(docDir, target.split('#')[0]));
        if (!target.split('#')[0] || !fs.existsSync(path.join(root, rel))) problems.push(`evidence path does not exist: ${target}`);
      }
    }
  }
  if (status && status.startsWith('Planned')) {
    const text = `${item} ${evidence}`;
    for (const re of [...SCHEDULE, ...PRICING, ...COMMITMENT]) {
      const m = re.exec(text);
      if (m) problems.push(`Planned entry has a date, price, or commitment: "${m[0]}"`);
    }
    if (/\bmanaged\b|\bhybrid\b/i.test(item) && status !== 'Planned — not implemented') {
      problems.push('managed or hybrid entries must be labelled "Planned — not implemented"');
    }
  }
  return problems;
}

function claimFindings(md, catalogTotal) {
  const out = [];
  let heading = '';
  let fenced = false;
  md.split('\n').forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    if (!fenced && /^#{1,6}\s/.test(line)) heading = line;
    for (const f of lintLine({ line, heading, generatedBlock: false, catalogTotal })) {
      out.push(`${ROADMAP_REL}:${i + 1} [${f.rule}] "${f.phrase}"`);
    }
  });
  return out;
}

const roadmap = read(ROADMAP_REL);
const rows = parseRows(roadmap);

test('AE-046b: every roadmap entry is labelled Available or Planned under a Status | Item | Evidence table', () => {
  assert.ok(rows.filter((r) => rowStatus(r) === 'Available').length >= 10, 'expected the shipped capabilities to be listed');
  assert.ok(rows.filter((r) => rowStatus(r)?.startsWith('Planned')).length >= 5, 'expected Planned entries');
  const problems = rows.flatMap((r) => rowProblems(r).map((p) => `line ${r.lineNo}: ${p}`));
  assert.deepStrictEqual(problems, []);
});

test('AE-046b: every Available entry links evidence that resolves (repo path exists or PR URL on this repo)', () => {
  for (const r of rows.filter((x) => rowStatus(x) === 'Available')) {
    const ev = links(r.cells[2]);
    assert.ok(ev.length > 0, `line ${r.lineNo}: no evidence`);
  }
  for (const target of links(roadmap)) {
    if (target === DISCUSSIONS_URL) continue;
    if (/^[a-z][a-z0-9+.-]*:/i.test(target)) {
      assert.match(target, PR_URL, `unexpected external link ${target}`);
    } else {
      const rel = path.normalize(path.join('docs', target.split('#')[0]));
      assert.ok(fs.existsSync(path.join(REPO_ROOT, rel)), `broken link ${target}`);
    }
  }
});

test('AE-046b: Planned entries carry no dates, pricing, or commitments, and the page has none anywhere', () => {
  const definition = /^- \*\*Planned\*\* means .*$/m;
  assert.match(roadmap, definition, 'the Planned definition bullet is missing');
  const body = roadmap.replace(definition, '');
  for (const re of [...SCHEDULE, ...PRICING]) {
    const m = re.exec(body);
    assert.equal(m, null, `roadmap contains a date or price: "${m && m[0]}"`);
  }
});

test('AE-046b: Stage 1 is Agentic SWE; AutoEng, managed, and hybrid appear only as labelled direction or Planned — not implemented', () => {
  assert.match(roadmap, /^## Stage 1: the Agentic SWE engine$/m);
  assert.match(roadmap, /MIT license/);
  assert.match(roadmap, /AutoEng, built on the open-source Agentic SWE engine\./);
  for (const r of rows) {
    if (/AutoEng/.test(r.cells[1])) {
      assert.ok(rowStatus(r).startsWith('Planned') && /direction/i.test(r.cells[1]), `line ${r.lineNo}: AutoEng must be labelled direction`);
    }
    if (/\bmanaged\b|\bhybrid\b/i.test(r.cells[1]) && !/self-hosted/i.test(r.cells[1])) {
      assert.equal(rowStatus(r), 'Planned — not implemented', `line ${r.lineNo}: managed/hybrid must be Planned — not implemented`);
    }
  }
  assert.match(roadmap, /Licensing for any future modules has not been decided\./);
  assert.match(roadmap, /no agent task-success measurement/);
  assert.match(roadmap, /process-level only, not OS or container isolation/);
});

test('AE-046b: roadmap text passes every claims-lint rule (no banned phrasing, no performance numbers)', () => {
  const total = computeCatalogCounts(path.join(REPO_ROOT, 'agents', 'subagents')).total;
  assert.deepStrictEqual(claimFindings(roadmap, total), []);
});

test('AE-046b: the row checks fail on bad entries (guards against a vacuous pass)', () => {
  const header = ['Status', 'Item', 'Evidence'];
  const row = (status, item, evidence) => ({ lineNo: 0, header, cells: [status, item, evidence] });
  const bad = [
    [row('Done', 'x', '—'), /status must be/],
    [row('**Available**', 'x', '—'), /no evidence link/],
    [row('**Available**', 'x', '[t](../test/does-not-exist.test.js)'), /does not exist/],
    [row('**Available**', 'x', '[pr](https://example.com/pull/1)'), /not a pull request on this repo/],
    [row('**Planned**', 'Hosted registry in Q3 2027', '—'), /date, price, or commitment/],
    [row('**Planned**', 'Team plan at $49 per seat', '—'), /date, price, or commitment/],
    [row('**Planned**', 'Coming soon: catalog page', '—'), /date, price, or commitment/],
    [row('**Planned**', 'Waitlist for early access', '—'), /date, price, or commitment/],
    [row('**Planned**', 'We will ship the catalog page', '—'), /date, price, or commitment/],
    [row('**Planned**', 'Managed control plane', '—'), /Planned — not implemented/],
    [{ lineNo: 0, header: ['Feature', 'Status'], cells: ['**Available**', 'x', '[pr](https://github.com/agentic-swe/agentic-swe/pull/1)'] }, /table header/],
  ];
  for (const [r, re] of bad) {
    assert.match(rowProblems(r).join('\n'), re, `expected ${re} for ${r.cells.join(' | ')}`);
  }
  const good = row('**Available**', 'x', '[pr](https://github.com/agentic-swe/agentic-swe/pull/122), [t](../test/roadmap.test.js)');
  assert.deepStrictEqual(rowProblems(good), []);
  const findings = claimFindings('| **Available** | Unlimited skills, 40% faster, fully sandboxed execution. | — |', 100);
  assert.ok(findings.some((f) => f.includes('[unlimited]')));
  assert.ok(findings.some((f) => f.includes('[performance-number]')));
  assert.ok(findings.some((f) => f.includes('[sandbox-overclaim]')));
});
