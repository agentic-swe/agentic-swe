#!/usr/bin/env node
/**
 * AE-043b: rewrite the generated blocks of the per-host install guides.
 *
 * Marker convention:
 *   <!-- host-docs:start kind=<matrix|install|facts> [host=<host>] -->
 *   ...auto-generated content...
 *   <!-- host-docs:end -->
 *
 * Sources: SUPPORTED_HOSTS (scripts/lib/install-state/hosts.cjs), host-parity
 * status and config/host-adapters.json, the plan `setup --dry-run --host <h>`
 * prints, and the Node floor. The install text describes install.sh /
 * install.ps1 behaviour without naming the release tag, so pinning a new
 * release does not change it; installerFacts() fails the run when the
 * installers stop behaving as described.
 *
 * Usage:
 *   node scripts/render-host-docs.cjs            # rewrite docs/hosts/*.md
 *   node scripts/render-host-docs.cjs --check    # exit 1 if any block would change
 */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { SUPPORTED_HOSTS } = require('./lib/install-state/hosts.cjs');
const { reportHostParity } = require('./lib/host-parity/report.cjs');
const { NODE_FLOOR_LABEL } = require('./lib/shared/node-version.cjs');
const { setup } = require('./setup.cjs');

const REPO_ROOT = path.resolve(__dirname, '..');
const HOSTS_DIR = 'docs/hosts';
const INDEX_REL = `${HOSTS_DIR}/README.md`;
const RAW_BASE = 'https://raw.githubusercontent.com/agentic-swe/agentic-swe/main';

const HOST_NAMES = {
  'claude-code': 'Claude Code',
  cursor: 'Cursor',
  vscode: 'VS Code',
  codex: 'Codex',
  opencode: 'OpenCode',
  antigravity: 'Antigravity',
  windsurf: 'Windsurf',
  kiro: 'Kiro',
  copilot: 'GitHub Copilot',
};

const MAIN_WARNING = 'AGENTIC_SWE_REF=main installs unreleased code that has no published checksum';
const MARKER_RE = /<!-- host-docs:start kind=([\w-]+)(?: host=([\w-]+))? -->\n([\s\S]*?)<!-- host-docs:end -->/g;

function guideRel(host) {
  return `${HOSTS_DIR}/${host}.md`;
}

function hostName(host) {
  const name = HOST_NAMES[host];
  if (!name) throw new Error(`no display name for host ${host}`);
  return name;
}

function capture(text, re, what) {
  const m = re.exec(text);
  if (!m) throw new Error(`${what} not found`);
  return m[1];
}

/**
 * Installer defaults, read from both scripts. Fails closed when the two
 * disagree or the behaviour the guides describe is missing.
 * @param {string} root
 */
function installerFacts(root = REPO_ROOT) {
  const sh = fs.readFileSync(path.join(root, 'install.sh'), 'utf8');
  const ps = fs.readFileSync(path.join(root, 'install.ps1'), 'utf8');
  const ref = capture(sh, /^DEFAULT_REF="([^"\n]+)"$/m, 'install.sh DEFAULT_REF');
  const psRef = capture(ps, /^\$DefaultRef = "([^"\n]+)"$/m, 'install.ps1 $DefaultRef');
  if (ref !== psRef) throw new Error(`installer defaults disagree: install.sh ${ref}, install.ps1 ${psRef}`);
  if (!/^v\d+\.\d+\.\d+$/.test(ref)) throw new Error(`installer default ${ref} is not a release tag`);
  capture(sh, /^DEFAULT_SHA256="([0-9a-f]{64})"$/m, 'install.sh DEFAULT_SHA256');
  capture(ps, /^\$DefaultSha256 = "([0-9a-f]{64})"$/m, 'install.ps1 $DefaultSha256');
  for (const [name, text] of [['install.sh', sh], ['install.ps1', ps]]) {
    if (!text.includes(MAIN_WARNING)) throw new Error(`${name} no longer warns: ${MAIN_WARNING}`);
    for (const env of ['AGENTIC_SWE_REF', 'AGENTIC_SWE_SHA256', 'AGENTIC_SWE_HOME', 'AGENTIC_SWE_BIN_DIR']) {
      if (!text.includes(env)) throw new Error(`${name} no longer reads ${env}`);
    }
  }
  return { ref };
}

/**
 * Plan lines `setup --dry-run --host <host>` prints, with the repository shown
 * as `<repo>` and the home directory as `~`.
 * @param {string} host
 * @param {string} root
 */
function dryRunPlan(host, root = REPO_ROOT) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'host-docs-'));
  try {
    const target = path.join(base, 'repo');
    const home = path.join(base, 'home');
    fs.mkdirSync(target);
    fs.mkdirSync(home);
    const result = setup({ hosts: [host], target, dryRun: true, allowNonGit: true }, { packRoot: root, home });
    return result.changes.map((line) => normalizePlanLine(line, { target, home }));
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
}

/**
 * @param {string} line
 * @param {{ target: string, home: string }} dirs
 */
function normalizePlanLine(line, { target, home }) {
  return line
    .split(target).join('<repo>')
    .split(home).join('~')
    .replace(/(<repo>|~)([^\s]*)/g, (_, head, rest) => head + rest.split('\\').join('/'));
}

/** Short label for one plan line: the path it touches, or what it installs. */
function planLabel(line) {
  const m = /(?:: | into )((?:<repo>|~)\/\S+)$/.exec(line);
  if (m) return `\`${m[1].replace(/^<repo>\//, '')}\``;
  return line.replace(/^Would (?:install|merge|prepare|update) (?:the )?/, '');
}

function hostRows(root = REPO_ROOT) {
  const parity = new Map(reportHostParity().map((row) => [row.host, row]));
  return SUPPORTED_HOSTS.map((host) => ({
    host,
    name: hostName(host),
    parity: parity.get(host),
    plan: dryRunPlan(host, root),
  }));
}

function renderMatrix(rows) {
  const lines = [
    '| Host | `--host` | Lifecycle hooks | Policy hook | What setup writes |',
    '|------|----------|-----------------|-------------|-------------------|',
  ];
  for (const { host, name, parity, plan } of rows) {
    lines.push(
      `| [${name}](${host}.md) | \`${host}\` | ${parity.status} | ${parity.policy_hook ? 'yes' : 'no'} | ${plan.map(planLabel).join(', ')} |`,
    );
  }
  lines.push(
    '',
    '`<repo>` is the repository you run setup in; `~` is your home directory. Lifecycle hooks: `stable` means the host runs the',
    'shared session start and stop steps natively; `partial` means some host surfaces are not covered (see the host guide).',
    'Policy hook: whether setup registers a pre-tool hook that checks tool calls against the project policy. Generated by',
    '`node scripts/render-host-docs.cjs` from `scripts/lib/install-state/hosts.cjs`, `config/host-adapters.json`, and',
    '`agentic-swe setup --dry-run --host <host>`; do not edit by hand.',
  );
  return `${lines.join('\n')}\n`;
}

function renderInstall() {
  const lines = [
    `Install the \`agentic-swe\` command (requires Node.js ${NODE_FLOOR_LABEL} or newer, npm, and git).`,
    '',
    'macOS and Linux:',
    '',
    '```bash',
    `curl -fsSL ${RAW_BASE}/install.sh | bash`,
    '```',
    '',
    'Windows PowerShell:',
    '',
    '```powershell',
    `irm ${RAW_BASE}/install.ps1 | iex`,
    '```',
    '',
    'The script comes from `main`, but it installs the latest published release (the tag in `DEFAULT_REF` at the top of',
    '`install.sh`) and checks the download against the SHA-256 written into the script. On a mismatch it stops before',
    'installing anything.',
    '',
    '- To install unreleased code from `main`, set `AGENTIC_SWE_REF=main`. That code has no published checksum, so the',
    '  installer prints a warning that the download is not verified.',
    '- To install a specific release, set `AGENTIC_SWE_REF` to its tag and `AGENTIC_SWE_SHA256` to the SHA-256 of the archive',
    '  the script downloads (`.tar.gz` for `install.sh`, `.zip` for `install.ps1`).',
    '- The pack goes to `~/.local/share/agentic-swe` and the command to `~/.local/bin` (`AGENTIC_SWE_HOME` and',
    '  `AGENTIC_SWE_BIN_DIR` change them). Add `~/.local/bin` to `PATH` if the installer asks you to.',
    '',
    'This guide describes `main`, which can be ahead of the latest release; the [Unreleased](../../CHANGELOG.md#unreleased)',
    'section of the changelog lists the difference. If `agentic-swe version` prints an older version and its output differs',
    'from this guide, install `main` as above or wait for the next release.',
  ];
  return `${lines.join('\n')}\n`;
}

function renderFacts({ host, parity, plan }) {
  return [
    `\`agentic-swe setup --dry-run --host ${host}\` prints this plan and writes nothing:`,
    '',
    '```text',
    ...plan.map((line) => `- ${line}`),
    '```',
    '',
    `- **Lifecycle hooks:** ${parity.status}. ${parity.reason}`,
    parity.policy_hook
      ? `- **Policy hook:** yes. ${parity.policy_hook_reason}`
      : '- **Policy hook:** no. See Limits below.',
    '',
  ].join('\n');
}

/**
 * Rewrite every generated block in one file.
 * @param {string} text
 * @param {{ host?: string, render: Record<string, (host?: string) => string>, required: string[] }} spec
 */
function rewriteBlocks(text, { host, render, required }) {
  const seen = [];
  const after = text.replace(MARKER_RE, (whole, kind, blockHost) => {
    if (!render[kind]) throw new Error(`unknown host-docs block kind=${kind}`);
    if ((blockHost || undefined) !== host) {
      throw new Error(`kind=${kind} block names host=${blockHost || '(none)'}, expected ${host || '(none)'}`);
    }
    seen.push(kind);
    const open = `<!-- host-docs:start kind=${kind}${host ? ` host=${host}` : ''} -->`;
    return `${open}\n${render[kind](host)}<!-- host-docs:end -->`;
  });
  const missing = required.filter((kind) => !seen.includes(kind));
  return { after, missing };
}

function targets(root = REPO_ROOT) {
  const rows = hostRows(root);
  installerFacts(root);
  const install = renderInstall();
  const byHost = new Map(rows.map((row) => [row.host, row]));
  return [
    {
      rel: INDEX_REL,
      spec: { render: { matrix: () => renderMatrix(rows), install: () => install }, required: ['matrix', 'install'] },
    },
    ...SUPPORTED_HOSTS.map((host) => ({
      rel: guideRel(host),
      spec: {
        host,
        render: { install: () => install, facts: () => renderFacts(byHost.get(host)) },
        required: ['install', 'facts'],
      },
    })),
  ];
}

function run({ check, root = REPO_ROOT, out = process.stdout, err = process.stderr }) {
  let problems = 0;
  for (const { rel, spec } of targets(root)) {
    const abs = path.join(root, rel);
    if (!fs.existsSync(abs)) {
      err.write(`MISSING: ${rel}\n`);
      problems += 1;
      continue;
    }
    const before = fs.readFileSync(abs, 'utf8');
    const { after, missing } = rewriteBlocks(before, spec);
    if (missing.length) {
      err.write(`NO-MARKER: ${rel} (kind=${missing.join(', kind=')})\n`);
      problems += 1;
      continue;
    }
    if (after === before) continue;
    if (check) {
      err.write(`DRIFT: ${rel}\n`);
      problems += 1;
    } else {
      fs.writeFileSync(abs, after);
      out.write(`UPDATED: ${rel}\n`);
    }
  }
  if (check && problems) err.write('\nFix with: node scripts/render-host-docs.cjs\n');
  return problems;
}

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    process.stdout.write('Usage: node scripts/render-host-docs.cjs [--check]\n');
    process.exit(0);
  }
  const unknown = args.filter((a) => a !== '--check');
  if (unknown.length) {
    process.stderr.write(`unknown option: ${unknown[0]}\n`);
    process.exit(2);
  }
  try {
    process.exit(run({ check: args.includes('--check') }) ? 1 : 0);
  } catch (error) {
    process.stderr.write(`Error: ${error.message}\n`);
    process.exit(1);
  }
}

module.exports = {
  HOST_NAMES,
  MAIN_WARNING,
  guideRel,
  installerFacts,
  dryRunPlan,
  normalizePlanLine,
  planLabel,
  renderInstall,
  rewriteBlocks,
  run,
};
