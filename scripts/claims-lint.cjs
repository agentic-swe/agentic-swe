#!/usr/bin/env node
'use strict';

/**
 * AE-046f claims lint (PD-70 / PD-64 / PD-31 / PD-62 C3).
 *
 * Reads docs/claims-register.json and checks every public surface it lists:
 *   1. banned phrasing (rules below, each documented in the register);
 *   2. every register claim still quotes its surface and its evidence resolves;
 *   3. every claim candidate on a surface (bold-lead README bullets, CHANGELOG
 *      entries in scanned sections, manifest descriptions) is mapped to a claim;
 *   4. every exemption is narrow, has a reason, and still matches something;
 *   5. a line citing the offline scorecard says "no agent task-success
 *      measurement" and makes no performance or capability claim (AE-045g;
 *      not exemptable).
 *
 * Launch copy (AE-046d, PD-71) is scanned too: every `*.md` directly under
 * docs/launch/ and docs/launch/drafts/ gets rule 1 without claim mapping, and
 * each draft must open with a DRAFT banner (the founder posts, agents draft).
 *
 * Usage:
 *   node scripts/claims-lint.cjs            # human-readable report, exit 1 on any problem
 *   node scripts/claims-lint.cjs --json     # machine-readable report
 */

const fs = require('node:fs');
const path = require('node:path');
const { computeCatalogCounts } = require('./lib/catalog/counts.cjs');

const ROOT = path.join(__dirname, '..');
const REGISTER_REL = 'docs/claims-register.json';
const LAUNCH_DIRS = Object.freeze([
  { dir: 'docs/launch', draft: false },
  { dir: 'docs/launch/drafts', draft: true },
]);
const DRAFT_BANNER = /^>\s*\*\*DRAFT\b/;

const VISION_LINE = 'One Dev Model. Unlimited Skills. Autonomous Agents.';
const LABEL = /\b(?:direction|vision|planned|not (?:yet )?(?:available|implemented))\b/i;
const PLANNED_LABEL = /\b(?:planned|not (?:yet )?implemented)\b/i;
const NEGATED_BEFORE = /(?:\b(?:not|no|never|without|cannot)\s+(?:[\w-]+\s+){0,2}|n't\s+(?:[\w-]+\s+){0,2})$/i;
const LIMITED_BEFORE = /(?:\b(?:not|no|never|without|blocks?|prevents?|refuses?)\s+(?:[\w-]+\s+)?|\bnon-)$/i;
const PERF_WORDS = /\b(?:faster|slower|quicker|speed(?:s|up|-up)?|latency|throughput|cheaper|costs?|sav(?:e|es|ed|ing|ings)|reduc(?:e|es|ed|ing|tion)|fewer|less|lower|tokens?|accura(?:te|cy)|precision|recall|success(?:ful)?|pass(?:es|ing)? rate|win rate|improve(?:s|d|ment)?|better|efficien(?:t|cy)|productiv(?:e|ity)|wall[- ]clock)\b/i;
const SAVING_WORDS = /\b(?:sav(?:e|es|ed|ing|ings)|cheaper|less|lower|reduc\w*|cut(?:s|ting)?|fraction)\b/i;

function before(text, index) {
  return text.slice(0, index);
}

function labelled(ctx) {
  return LABEL.test(ctx.line.replace(VISION_LINE, '')) || LABEL.test(ctx.heading || '');
}

function plannedLabel(ctx) {
  return PLANNED_LABEL.test(ctx.line) || PLANNED_LABEL.test(ctx.heading || '');
}

function visionLineAllowed(ctx, index) {
  const at = ctx.line.indexOf(VISION_LINE);
  return at !== -1 && index >= at && index < at + VISION_LINE.length && labelled(ctx);
}

function findAll(re, text) {
  const flags = re.flags.includes('g') ? re.flags : `${re.flags}g`;
  const g = new RegExp(re.source, flags);
  const out = [];
  let m;
  while ((m = g.exec(text)) !== null) {
    out.push({ index: m.index, text: m[0], groups: m.slice(1) });
    if (m[0] === '') g.lastIndex += 1;
  }
  return out;
}

function sentences(line) {
  const out = [];
  let offset = 0;
  for (const part of line.split(/(?<=[.!?;])\s+/)) {
    const index = line.indexOf(part, offset);
    out.push({ index, text: part });
    offset = index + part.length;
  }
  return out;
}

/**
 * Each rule returns [{ index, phrase }] for one line of surface text.
 * ctx = { line, heading, generatedBlock, catalogTotal }
 */
const RULES = {
  unlimited: {
    check(ctx) {
      return findAll(/\b(?:unlimited|limitless)\b/i, ctx.line)
        .filter((m) => !visionLineAllowed(ctx, m.index))
        .map((m) => ({ index: m.index, phrase: m.text }));
    },
  },

  'autonomous-capability': {
    check(ctx) {
      return findAll(/\bautonom(?:ous|ously|y)\b/i, ctx.line)
        .filter((m) => !visionLineAllowed(ctx, m.index))
        .filter((m) => !LIMITED_BEFORE.test(before(ctx.line, m.index)))
        .map((m) => ({ index: m.index, phrase: m.text }));
    },
  },

  'absolute-guarantee': {
    check(ctx) {
      const hits = [];
      const always = [
        /\bnothing\s+(?:ships|merges|lands|deploys|goes out|is merged|gets merged)\s+without\b/i,
        /\b(?:zero|no)[- ]risk\b/i,
        /\brisk[- ]free\b/i,
        /\b100\s?%\s+(?:safe|secure|accurate|reliable|correct)\b/i,
        /\bnever\s+(?:fails?|leaks?|breaks?|hallucinates?)\b/i,
        /\b(?:cannot|can't|can not)\s+be\s+bypassed\b/i,
        /\bimpossible\s+to\s+bypass\b/i,
        /\bno\s+hallucinat\w*/i,
        /\b(?:bullet|tamper|fool)[- ]?proof\b/i,
        /\bfully\s+(?:secure|safe)\b/i,
        /\bcatch(?:es)?\s+(?:all|every)\s+(?:bugs?|vulnerabilit\w+|issues?|errors?)\b/i,
      ];
      for (const re of always) {
        for (const m of findAll(re, ctx.line)) hits.push({ index: m.index, phrase: m.text });
      }
      for (const m of findAll(/\bguarantee(?:s|d)?\b/i, ctx.line)) {
        if (!NEGATED_BEFORE.test(before(ctx.line, m.index))) hits.push({ index: m.index, phrase: m.text });
      }
      return hits;
    },
  },

  'performance-number': {
    check(ctx) {
      const hits = [];
      for (const m of findAll(/(?<![\w.])~?\d[\d,]*(?:\.\d+)?\s?[kKmM]?\s?-?tokens?\b/, ctx.line)) {
        hits.push({ index: m.index, phrase: m.text });
      }
      for (const s of sentences(ctx.line)) {
        const numeric = [
          ...findAll(/(?<![\w%])\d+(?:\.\d+)?\s?(?:%(?![0-9A-Fa-f]{2})|percent\b)/i, s.text),
          ...findAll(/(?<![\w.])\d+(?:\.\d+)?\s?[x×](?!\w)/, s.text),
          ...findAll(/\b(?:\d+|two|three|four|five|ten)\s+times\s+(?:faster|cheaper|quicker|more efficient)\b/i, s.text),
        ];
        if (numeric.length && PERF_WORDS.test(s.text)) {
          for (const m of numeric) hits.push({ index: s.index + m.index, phrase: m.text });
        }
        if (SAVING_WORDS.test(s.text)) {
          for (const m of findAll(/\$\s?\d[\d,]*(?:\.\d+)?/, s.text)) hits.push({ index: s.index + m.index, phrase: m.text });
        }
      }
      const seen = new Set();
      return hits.filter((h) => !seen.has(h.index) && seen.add(h.index));
    },
  },

  'sandbox-overclaim': {
    check(ctx) {
      if (plannedLabel(ctx)) return [];
      const res = [
        /\b(?:container|docker|vm|virtual[- ]machine|micro-?vm|os|kernel|hardware|gvisor|firecracker)[- ](?:level[- ])?(?:isolation|isolated|sandbox(?:ed|ing|es)?)\b/i,
        /\bsandboxed\s+(?:execution|environments?|runtimes?|containers?)\b/i,
        /\b(?:fully|completely|strongly|hermetically)\s+(?:sandboxed|isolated)\b/i,
        /\bisolated\s+(?:containers?|vms?|environments?|sandbox(?:es)?)\b/i,
        /\bsecure\s+sandbox\b/i,
      ];
      const hits = [];
      for (const re of res) {
        for (const m of findAll(re, ctx.line)) {
          if (!NEGATED_BEFORE.test(before(ctx.line, m.index))) hits.push({ index: m.index, phrase: m.text });
        }
      }
      return hits;
    },
  },

  'managed-plane': {
    check(ctx) {
      if (plannedLabel(ctx)) return [];
      const res = [
        /\bcontrol[- ]plane\b/i,
        /\b(?:managed|hybrid)\s+(?:plane|service|offering|deployment|mode|cloud|tier|version|platform|saas)\b/i,
        /\bSaaS\b/,
        /(?<!self-)\bhosted\s+(?:by us|for you|saas|cloud|offering|service)\b/i,
      ];
      const hits = [];
      for (const re of res) {
        for (const m of findAll(re, ctx.line)) {
          if (!NEGATED_BEFORE.test(before(ctx.line, m.index))) hits.push({ index: m.index, phrase: m.text });
        }
      }
      return hits;
    },
  },

  'autoeng-unlabelled': {
    check(ctx) {
      if (labelled(ctx)) return [];
      return findAll(/\bauto-?eng\b/i, ctx.line).map((m) => ({ index: m.index, phrase: m.text }));
    },
  },

  'stale-catalog-count': {
    check(ctx) {
      if (ctx.generatedBlock || !Number.isInteger(ctx.catalogTotal)) return [];
      const res = [
        /\b(\d+)\+\s+(?:specialist\s+)?(?:sub-?agents?|specialists?|agents?|prompts?)\b/i,
        /\b(\d+)\s+specialist\s+(?:sub-?agents?|agents|prompts)\b/i,
      ];
      const hits = [];
      for (const re of res) {
        for (const m of findAll(re, ctx.line)) {
          if (Number(m.groups[0]) !== ctx.catalogTotal) {
            hits.push({ index: m.index, phrase: m.text, detail: `generated total is ${ctx.catalogTotal}` });
          }
        }
      }
      return hits;
    },
  },
};

function lintLine(ctx) {
  const findings = [];
  for (const [rule, def] of Object.entries(RULES)) {
    for (const hit of def.check(ctx)) findings.push({ rule, ...hit });
  }
  return findings;
}

const SCORECARD_RULE = 'scorecard-citation';
const SCORECARD_MENTION = /\bbench\/scorecards\b|\bbench:scorecard\b|(?<!token[ -])\b(?:offline[ -])?score-?cards?\b/i;
const SCORECARD_LIMIT = /\bno agent task-success measurement\b/gi;
const SCORECARD_CAPABILITY = /\b(?:capabilit(?:y|ies)|prove[sn]?|proof|demonstrat(?:e|es|ed|ion)|outperform\w*|state[- ]of[- ]the[- ]art|sota|leaderboard|beats?|production[- ]ready|benchmark results?)\b/i;
const SCORECARD_FIGURE = /\d[\d.,]*\s*%|[$€£]\s*\d|\b\d[\d.,]*\s*(?:ms|s|sec(?:ond)?s?|min(?:ute)?s?|tokens?)\b/i;

/**
 * AE-045g: the offline scorecard is fixture validation, not a capability
 * result. Any surface line that cites it must carry the limit phrase and no
 * performance, capability, or figure wording.
 */
function scorecardCitation(line) {
  const mention = SCORECARD_MENTION.exec(line);
  if (!mention) return [];
  const hits = [];
  const rest = line.replace(SCORECARD_LIMIT, (m) => ' '.repeat(m.length));
  if (rest === line) {
    hits.push({ index: mention.index, phrase: mention[0], detail: 'a line citing the offline scorecard must say "no agent task-success measurement"' });
  }
  for (const re of [PERF_WORDS, SCORECARD_CAPABILITY]) {
    for (const m of findAll(re, rest)) {
      if (!NEGATED_BEFORE.test(before(rest, m.index))) {
        hits.push({ index: m.index, phrase: m.text, detail: 'the offline scorecard cannot be cited as capability or performance' });
      }
    }
  }
  for (const m of findAll(SCORECARD_FIGURE, rest)) {
    hits.push({ index: m.index, phrase: m.text, detail: 'no figures next to an offline scorecard citation' });
  }
  return hits;
}

function compareVersions(a, b) {
  const pa = a.split(/[.-]/).map((x) => (/^\d+$/.test(x) ? Number(x) : x));
  const pb = b.split(/[.-]/).map((x) => (/^\d+$/.test(x) ? Number(x) : x));
  for (let i = 0; i < 3; i += 1) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

/**
 * Split a surface into scannable units: { line, lineNo, heading, generatedBlock, candidate }.
 * candidate = true for lines that state a claim and must be mapped in the register.
 */
function unitsFor(surface, text) {
  const lines = text.split(/\r?\n/);
  if (surface.kind === 'json') {
    const json = JSON.parse(text);
    const out = [];
    const usedLines = new Set();
    for (const field of surface.fields || []) {
      for (const value of resolveField(json, field)) {
        if (typeof value !== 'string') continue;
        const needle = JSON.stringify(value).slice(1, -1);
        let idx = lines.findIndex((l, i) => !usedLines.has(i) && l.includes(needle));
        if (idx === -1) idx = lines.findIndex((l) => l.includes(needle));
        if (idx !== -1) usedLines.add(idx);
        out.push({ line: value, lineNo: idx + 1, heading: '', generatedBlock: false, candidate: true, field });
      }
    }
    return out;
  }

  const out = [];
  let heading = '';
  let fenced = false;
  let generated = false;
  let section = null;
  const historicalThrough = surface.historicalThroughVersion;
  lines.forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    if (/<!--\s*catalog-counts:start/.test(line)) generated = true;
    let isGenerated = generated;
    if (/<!--\s*catalog-counts:end/.test(line)) {
      generated = false;
      isGenerated = line.replace(/<!--[\s\S]*?-->/g, '').trim() === '';
    }
    if (!fenced && /^#{1,6}\s/.test(line)) heading = line;

    if (surface.kind === 'changelog') {
      const m = /^##\s+\[([^\]]+)\]/.exec(line);
      if (m) section = m[1];
      if (section === null) return;
      if (section !== 'Unreleased' && /^\d+\.\d+\.\d+/.test(section) && historicalThrough
          && compareVersions(section, historicalThrough) <= 0) return;
    }

    const candidate = !fenced && surface.mapClaims !== false && (surface.kind === 'changelog'
      ? /^-\s+\S/.test(line)
      : /^\s*[-*]\s+\*\*/.test(line));
    out.push({ line, lineNo: i + 1, heading, generatedBlock: isGenerated, candidate });
  });
  return out;
}

function resolveField(obj, field) {
  let cur = [obj];
  for (const part of field.split('.')) {
    const arr = part.endsWith('[]');
    const key = arr ? part.slice(0, -2) : part;
    const next = [];
    for (const c of cur) {
      if (c == null || typeof c !== 'object') continue;
      const v = c[key];
      if (v === undefined) continue;
      if (arr) { if (Array.isArray(v)) next.push(...v); } else next.push(v);
    }
    cur = next;
  }
  return cur;
}

function normalize(s) {
  return String(s).replace(/\s+/g, ' ').trim();
}

/**
 * Launch copy surfaces found on disk (not listed in the register).
 * @returns {{ path: string, kind: 'markdown', mapClaims: false, draft: boolean }[]}
 */
function launchSurfaces(root) {
  const out = [];
  for (const { dir, draft } of LAUNCH_DIRS) {
    const abs = path.join(root, dir);
    if (!fs.existsSync(abs)) continue;
    for (const e of fs.readdirSync(abs, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.isFile() && e.name.endsWith('.md')) {
        out.push({ path: `${dir}/${e.name}`, kind: 'markdown', mapClaims: false, draft });
      }
    }
  }
  return out;
}

function loadRegister(root) {
  const p = path.join(root, REGISTER_REL);
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

function validateRegister(register, root) {
  const errors = [];
  const ruleIds = new Set(Object.keys(RULES));
  const documented = new Set((register.rules || []).map((r) => r.id));
  for (const id of ruleIds) if (!documented.has(id)) errors.push(`rule ${id} is implemented but not documented in the register`);
  for (const r of register.rules || []) {
    if (!ruleIds.has(r.id)) errors.push(`register documents unknown rule ${r.id}`);
    for (const k of ['summary', 'rationale', 'authority']) {
      if (!r[k] || !String(r[k]).trim()) errors.push(`rule ${r.id} is missing ${k}`);
    }
  }

  const sIds = new Map();
  for (const s of register.sIds || []) {
    sIds.set(s.id, s);
    if (!s.title || !Array.isArray(s.files) || s.files.length === 0) errors.push(`${s.id} needs a title and files`);
    for (const f of s.files || []) {
      if (!fs.existsSync(path.join(root, f))) errors.push(`${s.id} evidence file missing: ${f}`);
    }
  }

  const surfaces = new Map((register.surfaces || []).map((s) => [s.path, s]));
  const seenClaims = new Set();
  for (const c of register.claims || []) {
    if (seenClaims.has(c.id)) errors.push(`duplicate claim id ${c.id}`);
    seenClaims.add(c.id);
    if (!surfaces.has(c.surface)) errors.push(`claim ${c.id} names unknown surface ${c.surface}`);
    if (!c.quote || !String(c.quote).trim()) errors.push(`claim ${c.id} has a blank quote`);
    if (!['supported', 'partial'].includes(c.status)) errors.push(`claim ${c.id} status must be supported or partial`);
    if (c.status === 'partial' && !(c.gap && String(c.gap).trim())) errors.push(`claim ${c.id} is partial but has no gap`);
    if (!Array.isArray(c.evidence) || c.evidence.length === 0) errors.push(`claim ${c.id} has no evidence`);
    for (const e of c.evidence || []) {
      if (e.type === 's-id') {
        if (!sIds.has(e.ref)) errors.push(`claim ${c.id} cites unknown ${e.ref}`);
      } else if (e.type === 'test' || e.type === 'file') {
        const abs = path.join(root, e.ref || '');
        if (!e.ref || !fs.existsSync(abs)) {
          errors.push(`claim ${c.id} evidence missing: ${e.ref}`);
        } else if (e.type === 'test' && e.name && !fs.readFileSync(abs, 'utf8').includes(e.name)) {
          errors.push(`claim ${c.id} test name not found in ${e.ref}: ${e.name}`);
        }
      } else {
        errors.push(`claim ${c.id} has evidence of unknown type ${e.type}`);
      }
    }
  }

  const seenEx = new Set();
  for (const ex of register.exemptions || []) {
    if (seenEx.has(ex.id)) errors.push(`duplicate exemption id ${ex.id}`);
    seenEx.add(ex.id);
    if (!ruleIds.has(ex.rule)) errors.push(`exemption ${ex.id} names unknown rule ${ex.rule}`);
    if (!surfaces.has(ex.file)) errors.push(`exemption ${ex.id} names unknown surface ${ex.file}`);
    if (!ex.contains || String(ex.contains).trim().length < 12) errors.push(`exemption ${ex.id} needs a specific 'contains' (>= 12 chars)`);
    if (!ex.reason || !String(ex.reason).trim()) errors.push(`exemption ${ex.id} has no reason`);
  }
  return errors;
}

function run({ root = ROOT, register } = {}) {
  const reg = register || loadRegister(root);
  const errors = validateRegister(reg, root);
  const violations = [];
  const unmapped = [];
  const staleClaims = [];
  const usedExemptions = new Set();
  let catalogTotal;
  const subagentsRoot = path.join(root, 'agents', 'subagents');
  if (fs.existsSync(subagentsRoot)) {
    try {
      catalogTotal = computeCatalogCounts(subagentsRoot).total;
    } catch (err) {
      errors.push(`cannot compute generated catalog total: ${err.message}`);
    }
    if (catalogTotal !== undefined && (!Number.isInteger(catalogTotal) || catalogTotal <= 0)) {
      errors.push(`generated catalog total is not a positive integer: ${catalogTotal}`);
      catalogTotal = undefined;
    }
  }

  const scanned = [];
  const registered = new Set((reg.surfaces || []).map((s) => s.path));
  const allSurfaces = [...(reg.surfaces || []), ...launchSurfaces(root).filter((s) => !registered.has(s.path))];
  for (const surface of allSurfaces) {
    const abs = path.join(root, surface.path);
    if (!fs.existsSync(abs)) {
      if (!surface.optional) errors.push(`required surface missing: ${surface.path}`);
      continue;
    }
    scanned.push(surface.path);
    const text = fs.readFileSync(abs, 'utf8');
    if (surface.draft) {
      const first = text.split(/\r?\n/).find((l) => l.trim() !== '');
      if (!first || !DRAFT_BANNER.test(first)) {
        errors.push(`${surface.path}: launch draft must open with a "> **DRAFT" banner (agents draft, the founder posts; PD-71)`);
      }
    }
    let units;
    try {
      units = unitsFor(surface, text);
    } catch (err) {
      errors.push(`cannot parse surface ${surface.path}: ${err.message}`);
      continue;
    }
    const claims = (reg.claims || []).filter((c) => c.surface === surface.path);
    const normText = normalize(text.replace(/\\"/g, '"'));
    for (const c of claims) {
      const q = normalize(c.quote);
      if (q && !normText.includes(q)) staleClaims.push({ id: c.id, surface: surface.path, quote: c.quote });
    }

    for (const u of units) {
      for (const f of lintLine({ ...u, catalogTotal })) {
        const ex = (reg.exemptions || []).find((e) => e.file === surface.path && e.rule === f.rule
          && e.contains && u.line.includes(e.contains));
        if (ex) { usedExemptions.add(ex.id); continue; }
        violations.push({ file: surface.path, line: u.lineNo, rule: f.rule, phrase: f.phrase,
          detail: f.detail, text: u.line.trim().slice(0, 200) });
      }
      for (const f of scorecardCitation(u.line)) {
        violations.push({ file: surface.path, line: u.lineNo, rule: SCORECARD_RULE, phrase: f.phrase,
          detail: f.detail, text: u.line.trim().slice(0, 200) });
      }
      if (u.candidate) {
        const nl = normalize(u.line);
        const mapped = claims.some((c) => c.quote && nl.includes(normalize(c.quote)));
        if (!mapped) unmapped.push({ file: surface.path, line: u.lineNo, text: u.line.trim().slice(0, 200) });
      }
    }
  }
  for (const ex of reg.exemptions || []) {
    if (!usedExemptions.has(ex.id)) errors.push(`exemption ${ex.id} no longer matches anything; remove it`);
  }

  const ok = errors.length === 0 && violations.length === 0 && unmapped.length === 0 && staleClaims.length === 0;
  return { ok, scanned, catalogTotal, violations, unmapped, staleClaims, errors };
}

function main(argv = process.argv.slice(2)) {
  const report = run();
  if (argv.includes('--json')) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    process.exit(report.ok ? 0 : 1);
  }
  if (report.ok) {
    console.log(`claims-lint: OK (${report.scanned.length} surfaces, every candidate claim mapped, no banned phrasing)`);
    return;
  }
  console.error('claims-lint: FAIL');
  for (const e of report.errors) console.error(`  error: ${e}`);
  for (const v of report.violations) {
    console.error(`  ${v.file}:${v.line} [${v.rule}] "${v.phrase}"${v.detail ? ` (${v.detail})` : ''}`);
  }
  for (const u of report.unmapped) console.error(`  ${u.file}:${u.line} [unmapped-claim] ${u.text}`);
  for (const s of report.staleClaims) console.error(`  ${s.surface} [stale-claim] ${s.id}: quote not found: ${s.quote}`);
  process.exit(1);
}

if (require.main === module) main();

module.exports = {
  RULES, VISION_LINE, SCORECARD_RULE, lintLine, scorecardCitation, unitsFor, validateRegister, run, compareVersions,
  launchSurfaces, REGISTER_REL, LAUNCH_DIRS,
};
