'use strict';

/**
 * Risk flags for the approval-wait human gate (OWASP ASI09).
 * Flags are review prompts for the human, not verdicts: a flagged diff can be fine,
 * and an unflagged diff is not proven safe.
 */

const { spawnSync } = require('node:child_process');

const SECURITY_PATH_PATTERNS = [
  { re: /(^|\/)(auth|authn|authz|security|crypto|secrets?|credentials?|oauth|sso|iam)(\/|\.|_|-|$)/i, detail: 'auth / security / crypto area' },
  { re: /(^|\/)\.env(\.|$)/i, detail: 'environment file' },
  { re: /\.(pem|key|p12|pfx|jks|keystore)$/i, detail: 'key or certificate material' },
  { re: /(^|\/)\.github\/workflows\//, detail: 'CI workflow' },
  { re: /(^|\/)hooks\//, detail: 'hook script' },
  { re: /(^|\/)CODEOWNERS$/, detail: 'code ownership' },
  { re: /(^|\/)(\.agentic-swe\/policy|config\/default-policy)\.json$/, detail: 'agentic-swe policy' },
  { re: /(^|\/)Dockerfile[^/]*$/, detail: 'container build' },
  { re: /(^|\/)\.claude\/settings(\.local)?\.json$/, detail: 'agent host settings' },
];

const DEP_SECTIONS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];

/** Undo git's C-style quoting of a path (escaped quotes, backslashes, octal bytes); null if not quoted. */
function unquoteGitPath(token) {
  if (!(token.length >= 2 && token.startsWith('"') && token.endsWith('"'))) return null;
  const bytes = [];
  const body = Array.from(token.slice(1, -1)); // code points, so astral characters stay whole
  const esc = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, '\\': 92 };
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (ch !== '\\') {
      bytes.push(...Buffer.from(ch, 'utf8'));
      continue;
    }
    const oct = /^[0-7]{1,3}/.exec(body.slice(i + 1).join(''));
    if (oct) {
      bytes.push(parseInt(oct[0], 8));
      i += oct[0].length;
    } else {
      bytes.push(esc[body[i + 1]] != null ? esc[body[i + 1]] : (body[i + 1] || '\\').charCodeAt(0));
      i += 1;
    }
  }
  return Buffer.from(bytes).toString('utf8');
}

const QUOTED = '"((?:[^"\\\\]|\\\\.)*)"';
const HEADER_RE = new RegExp(`^(?:${QUOTED}|(\\S.*?)) (?:${QUOTED}|(\\S.*))$`);

/**
 * Split the `<old> <new>` part of a `diff --git` header. Handles quoted paths, paths with spaces
 * (both sides are equal length when the file is not renamed), and headers with no prefix.
 */
function parseDiffGitHeader(rest) {
  if (!rest.includes('"') && rest.length % 2 === 1) {
    const mid = (rest.length - 1) / 2;
    const l = rest.slice(0, mid);
    const r = rest.slice(mid + 1);
    if (rest[mid] === ' ' && l && r && (l === r || l.replace(/^[^/]+\//, '') === r.replace(/^[^/]+\//, ''))) {
      return { oldRaw: l, newRaw: r };
    }
  }
  const m = HEADER_RE.exec(rest);
  if (!m) return null;
  return {
    oldRaw: m[1] != null ? unquoteGitPath(`"${m[1]}"`) : m[2],
    newRaw: m[3] != null ? unquoteGitPath(`"${m[3]}"`) : m[4],
  };
}

/**
 * Work out the prefixes of a `diff --git` header. Git's default is `a/` and `b/`; `diff.noprefix`
 * removes them, and `diff.mnemonicPrefix` / custom prefixes use others (`i/`, `w/`, `c/`, `o/`, ...).
 * A modified, added or deleted file has the same path on both sides, so when the two sides differ
 * only in their first segment, those segments are the prefixes. Renames are corrected afterwards
 * from the `rename from` / `rename to` lines, which never carry a prefix.
 */
function detectPrefixes(oldRaw, newRaw) {
  const o = /^([^/]+\/)(.+)$/.exec(oldRaw);
  const n = /^([^/]+\/)(.+)$/.exec(newRaw);
  if (o && n && o[1] !== n[1] && o[2] === n[2]) return { oldPrefix: o[1], newPrefix: n[1] };
  if (o && n && o[1] === 'a/' && n[1] === 'b/') return { oldPrefix: 'a/', newPrefix: 'b/' };
  return { oldPrefix: '', newPrefix: '' };
}

function stripPrefix(p, prefix) {
  return prefix && p.startsWith(prefix) ? p.slice(prefix.length) : p;
}

/**
 * Parse a unified diff into per-file records.
 *
 * Does not depend on the `a/` / `b/` prefixes: `diff.noprefix=true` and the mnemonic or custom
 * prefix settings all change the header. Real paths come from the header (prefix detected as
 * above) and are refined by `rename` lines and `---` / `+++` lines when present.
 */
function parseUnifiedDiff(text) {
  const files = [];
  let cur = null;
  let inHunk = false;
  let oldPrefix = '';
  let newPrefix = '';
  for (const line of String(text || '').replace(/\r\n/g, '\n').split('\n')) {
    const head = line.startsWith('diff --git ') ? parseDiffGitHeader(line.slice('diff --git '.length)) : null;
    if (head) {
      ({ oldPrefix, newPrefix } = detectPrefixes(head.oldRaw, head.newRaw));
      cur = {
        path: stripPrefix(head.newRaw, newPrefix),
        oldPath: stripPrefix(head.oldRaw, oldPrefix),
        status: 'modified',
        oldMode: null,
        newMode: null,
        added: [],
        removed: [],
      };
      files.push(cur);
      inHunk = false;
      continue;
    }
    if (!cur) continue;
    if (!inHunk) {
      let m;
      if ((m = /^new file mode (\d+)/.exec(line))) {
        cur.status = 'added';
        cur.newMode = m[1];
      } else if ((m = /^deleted file mode (\d+)/.exec(line))) {
        cur.status = 'deleted';
        cur.oldMode = m[1];
      } else if ((m = /^old mode (\d+)/.exec(line))) cur.oldMode = m[1];
      else if ((m = /^new mode (\d+)/.exec(line))) cur.newMode = m[1];
      else if ((m = /^rename from (.+)$/.exec(line))) {
        cur.status = 'renamed';
        cur.oldPath = unquoteGitPath(m[1]) || m[1];
      } else if ((m = /^rename to (.+)$/.exec(line))) {
        cur.status = 'renamed';
        cur.path = unquoteGitPath(m[1]) || m[1];
      } else if (line.startsWith('@@')) inHunk = true;
      continue;
    }
    if (line.startsWith('@@')) continue;
    if (line.startsWith('+')) cur.added.push(line.slice(1));
    else if (line.startsWith('-')) cur.removed.push(line.slice(1));
  }
  return files;
}

function depKeys(jsonText) {
  if (!jsonText) return new Map();
  let obj;
  try {
    obj = JSON.parse(jsonText);
  } catch {
    return new Map();
  }
  const out = new Map();
  for (const section of DEP_SECTIONS) {
    for (const name of Object.keys((obj && obj[section]) || {})) out.set(`${section}:${name}`, { name, section });
  }
  return out;
}

function requirementName(line) {
  const t = line.trim();
  if (!t || t.startsWith('#') || t.startsWith('-')) return null;
  const m = /^([A-Za-z0-9_.-]+)/.exec(t);
  return m ? m[1].toLowerCase() : null;
}

function goModuleName(line) {
  const m = /^\s*(?:require\s+)?([\w.-]+\.[\w.\-/]+)\s+v\d/.exec(line);
  return m ? m[1] : null;
}

function newNames(file, nameOf) {
  const before = new Set(file.removed.map(nameOf).filter(Boolean));
  return [...new Set(file.added.map(nameOf).filter(Boolean))].filter((n) => !before.has(n));
}

function dependencyFlags(file, manifests) {
  const base = file.path.split('/').pop();
  if (base === 'package.json') {
    const m = manifests && manifests[file.path];
    if (m) {
      const before = depKeys(m.before);
      return [...depKeys(m.after)]
        .filter(([k]) => !before.has(k))
        .map(([, v]) => `${v.name} (${v.section})`);
    }
    return newNames(file, (l) => {
      const km = /^\s*"([^"]+)"\s*:\s*"/.exec(l);
      return km ? km[1] : null;
    }).map((n) => `${n} (from diff; verify section)`);
  }
  if (/^requirements.*\.txt$/.test(base)) return newNames(file, requirementName);
  if (base === 'go.mod') return newNames(file, goModuleName);
  return [];
}

function permissionDetails(file) {
  const details = [];
  const changed = [...file.added, ...file.removed];
  const isExec = (mode) => /755$/.test(mode || '');
  if (isExec(file.newMode) && !isExec(file.oldMode)) details.push('executable bit set');
  if (/(^|\/)\.github\/workflows\/[^/]+\.ya?ml$/.test(file.path) &&
      changed.some((l) => /^\s*permissions\s*:|^\s*[a-z-]+\s*:\s*(write|read|none)\s*$/.test(l))) {
    details.push('workflow token permissions changed');
  }
  if (/(^|\/)\.claude\/settings(\.local)?\.json$/.test(file.path) &&
      changed.some((l) => /"(allow|deny|ask|permissions|defaultMode)"/.test(l))) {
    details.push('agent host permission rules changed');
  }
  if (/(^|\/)agents\/.+\.md$/.test(file.path) &&
      changed.some((l) => /^(tools|allowed-tools|allowed_tools)\s*:/.test(l))) {
    details.push('agent tool grant changed');
  }
  if (/(^|\/)CODEOWNERS$/.test(file.path)) details.push('code ownership changed');
  if (/(^|\/)(\.agentic-swe\/policy|config\/default-policy)\.json$/.test(file.path)) details.push('policy changed');
  return details;
}

/**
 * @param {ReturnType<typeof parseUnifiedDiff>} files
 * @param {{ manifests?: Record<string, { before: string|null, after: string|null }>, extraSecurityPatterns?: RegExp[] }} [opts]
 */
function computeRiskFlags(files, opts = {}) {
  const patterns = [
    ...SECURITY_PATH_PATTERNS,
    ...(opts.extraSecurityPatterns || []).map((re) => ({ re, detail: 'repo-configured sensitive path' })),
  ];
  const flags = [];
  for (const file of files) {
    const hit = patterns.find((p) => p.re.test(file.path) || p.re.test(file.oldPath || ''));
    if (hit) flags.push({ kind: 'security_sensitive_path', path: file.path, detail: hit.detail });
    for (const dep of dependencyFlags(file, opts.manifests)) {
      flags.push({ kind: 'new_dependency', path: file.path, detail: dep });
    }
    for (const d of permissionDetails(file)) flags.push({ kind: 'permission_change', path: file.path, detail: d });
  }
  const counts = { security_sensitive_path: 0, new_dependency: 0, permission_change: 0 };
  for (const f of flags) counts[f.kind] += 1;
  let level = 'none';
  if (flags.length) {
    level =
      counts.permission_change > 0 || (counts.new_dependency > 0 && counts.security_sensitive_path > 0)
        ? 'high'
        : 'review';
  }
  return { level, counts, flags, files_changed: files.length };
}

/**
 * Pin every user-configurable knob that changes diff output. Without these, a user's
 * `diff.noprefix`, `diff.mnemonicPrefix`, `diff.srcPrefix`/`dstPrefix`, external diff drivers,
 * textconv filters, `color.diff=always` or `diff.renames` change the header shape and the parser
 * silently finds zero files (so no risk flags).
 */
const DIFF_ARGS = [
  '-c', 'diff.noprefix=false',
  '-c', 'diff.mnemonicPrefix=false',
  '-c', 'core.quotePath=false',
  'diff',
  '--src-prefix=a/',
  '--dst-prefix=b/',
  '--no-ext-diff',
  '--no-textconv',
  '--no-color',
  '-M',
];

function git(cwd, args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return { ok: r.status === 0, stdout: r.stdout || '', stderr: (r.stderr || '').trim() };
}

/**
 * Diff `base...head` in a git checkout and compute risk flags.
 * @param {{ cwd: string, base?: string, head?: string, extraSecurityPatterns?: RegExp[] }} opts
 */
function collectRiskFlags(opts) {
  const cwd = opts.cwd;
  const baseRef = opts.base || 'origin/main';
  const headRef = opts.head || 'HEAD';
  const fail = (message) => ({ ok: false, code: 'GIT_DIFF_FAILED', message });
  const base = git(cwd, ['rev-parse', '--verify', `${baseRef}^{commit}`]);
  if (!base.ok) return fail(`cannot resolve base ${baseRef}: ${base.stderr}`);
  const head = git(cwd, ['rev-parse', '--verify', `${headRef}^{commit}`]);
  if (!head.ok) return fail(`cannot resolve head ${headRef}: ${head.stderr}`);
  const mb = git(cwd, ['merge-base', base.stdout.trim(), head.stdout.trim()]);
  if (!mb.ok) return fail(`no merge base for ${baseRef} and ${headRef}`);
  const mergeBase = mb.stdout.trim();
  const diff = git(cwd, [...DIFF_ARGS, mergeBase, head.stdout.trim()]);
  if (!diff.ok) return fail(`git diff failed: ${diff.stderr}`);
  const files = parseUnifiedDiff(diff.stdout);
  // Fail closed: a non-empty diff that parses to zero files means the parser did not understand
  // the output, and "no flags" would be a false all-clear.
  if (diff.stdout.trim() && files.length === 0) return fail('git diff produced output that could not be parsed');
  const manifests = {};
  for (const f of files) {
    if (f.path.split('/').pop() !== 'package.json') continue;
    const before = f.status === 'added' ? null : git(cwd, ['show', `${mergeBase}:${f.oldPath}`]);
    const after = f.status === 'deleted' ? null : git(cwd, ['show', `${head.stdout.trim()}:${f.path}`]);
    manifests[f.path] = {
      before: before && before.ok ? before.stdout : null,
      after: after && after.ok ? after.stdout : null,
    };
  }
  return {
    ok: true,
    base: base.stdout.trim(),
    base_ref: baseRef,
    merge_base: mergeBase,
    head: head.stdout.trim(),
    ...computeRiskFlags(files, { manifests, extraSecurityPatterns: opts.extraSecurityPatterns }),
  };
}

function formatRiskFlags(r) {
  const lines = [`Risk level: ${r.level.toUpperCase()} (${r.files_changed} files changed)`];
  const labels = {
    security_sensitive_path: 'Security-sensitive paths',
    new_dependency: 'New dependencies',
    permission_change: 'Permission changes',
  };
  for (const kind of Object.keys(labels)) {
    const items = r.flags.filter((f) => f.kind === kind);
    lines.push(`${labels[kind]}: ${items.length}`);
    for (const f of items) lines.push(`  - ${f.path} — ${f.detail}`);
  }
  return lines.join('\n');
}

module.exports = {
  SECURITY_PATH_PATTERNS,
  DIFF_ARGS,
  parseUnifiedDiff,
  computeRiskFlags,
  collectRiskFlags,
  formatRiskFlags,
};
