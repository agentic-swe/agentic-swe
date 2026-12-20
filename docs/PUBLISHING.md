# Publishing & installation channels

This repo ships **one markdown pack** with multiple install surfaces: Claude Code (Git marketplace), optional **npm** tarball (**scoped** package), Cursor local plugins, and other hosts.

**Releases** (version choice, release candidates, draft GitHub releases, evidence bundle, `SHA256SUMS`, who publishes) follow **[`RELEASE-CHECKLIST.md`](RELEASE-CHECKLIST.md)**. Agents and scripts never create or push git tags, never publish a GitHub release, and never run `npm publish`; the founder publishes.

## Claude Code — custom Git marketplace

The canonical catalog lives in **`.claude-plugin/marketplace.json`** on **`main`** in **`agentic-swe/agentic-swe`**. Consumers add:

```text
/plugin marketplace add agentic-swe/agentic-swe
/plugin install agentic-swe@agentic-swe-catalog
```

**To ship an update:** the release PR keeps **`package.json`** and marketplace/plugin versions in sync (**`npm run version:bump`** / **`bash scripts/bump-version.sh bump <semver>`**) and merges to **`main`** with **`npm test`** and **`npm run verify`** green. Users refresh the marketplace and reinstall or pin **`agentic-swe@<version>`**.

**Git tags** are not required for Git marketplace discovery. A release tag (`vX.Y.Z`, `vX.Y.Z-rc.N`) is created only when the founder publishes the draft GitHub release; see [`RELEASE-CHECKLIST.md`](RELEASE-CHECKLIST.md#release-sequence).

## Claude Code — Anthropic plugin directory (optional)

Listing in Anthropic’s directory is separate from the Git marketplace. Follow current submission guidance: [Plugin marketplaces](https://code.claude.com/docs/en/plugin-marketplaces) and your Claude Code **Settings → Plugins → Submissions** flow.

## GitHub tool — primary distribution

The public repository is the source for both platform installers:

```bash
curl -fsSL https://raw.githubusercontent.com/agentic-swe/agentic-swe/main/install.sh | bash
```

```powershell
irm https://raw.githubusercontent.com/agentic-swe/agentic-swe/main/install.ps1 | iex
```

The installer scripts are served from `main`, but by default they install the **latest published release** (today `v3.4.0`) and check its SHA-256 before extracting. They install production dependencies under the user's home directory and create a durable `agentic-swe` command, without npm credentials. Merged changes on `main` reach installer users only after a release and the installer pin PR that follows it ([`RELEASE-CHECKLIST.md`](RELEASE-CHECKLIST.md#installer-pin)).

### Verified installs

Both installers check a SHA-256 of the downloaded archive before extracting it, and stop on a mismatch:

- With no environment variables, the installer downloads the default release tag and checks the built-in `DEFAULT_SHA256` (`install.sh`, `.tar.gz`) or `$DefaultSha256` (`install.ps1`, `.zip`).
- `AGENTIC_SWE_SHA256` checks any download (the `.tar.gz` for `install.sh`, the `.zip` for `install.ps1`).
- Any other ref without `AGENTIC_SWE_SHA256` installs with a warning that the download is not verified.

Install a specific release by ref and checksum:

```bash
AGENTIC_SWE_REF=v3.4.0 \
AGENTIC_SWE_SHA256=670fe955f33cd25303738cb69a6d2e1f9ac14f09b4577ccda11c795508991bbf \
  bash -c "$(curl -fsSL https://raw.githubusercontent.com/agentic-swe/agentic-swe/main/install.sh)"
```

Install unreleased `main` (not verified; the installer says so):

```bash
AGENTIC_SWE_REF=main bash -c "$(curl -fsSL https://raw.githubusercontent.com/agentic-swe/agentic-swe/main/install.sh)"
```

From `v4.0.0` on, a release tag installs the archive attached to the GitHub release (`agentic-swe-<tag>.tar.gz` / `.zip`), whose checksum is in that release's `SHA256SUMS`. Earlier tags install GitHub's generated source archive. After a final release is published, `npm run installer:pin -- --tag <tag> --sha256sums <SHA256SUMS>` moves both defaults in one change. The archive table, the recorded `v3.4.0` checksums, and the method are in [`RELEASE-CHECKLIST.md`](RELEASE-CHECKLIST.md#installer-pin).

### Workflow actions

Every `uses:` in `.github/workflows/` is pinned to a commit SHA with a `# vX.Y.Z` comment; `test/workflow-pinning.test.js` fails otherwise. To update an action, resolve the tag with `gh api repos/<owner>/<action>/commits/<tag> --jq .sha` and replace both the SHA and the comment.

## npm — `@agentic-swe/agentic-swe` (optional mirror)

### Local install / registry (E7)

This pack pins the public registry in the **repo-root `.npmrc`**:

```text
registry=https://registry.npmjs.org/
```

If your user `~/.npmrc` points at an internal mirror (for example Uber **unpm**), `npm install` / `npm ci` / `npm test` can resolve the wrong registry or fail on scoped packages. Prefer one of:

1. Work from a clone that includes the repo `.npmrc` (npm applies it for this project), or
2. Override for the shell session:

```bash
export npm_config_registry=https://registry.npmjs.org/
npm ci
npm run verify
npm test
```

Do **not** remove the repo `.npmrc` to “fix” a corporate mirror — keep public-registry installs reproducible for CI and contributors.

**New maintainers — read this first:** [First time on npm: create the scope](#first-time-on-npm-create-the-scope). The **`@agentic-swe`** org must exist on [npmjs.com](https://www.npmjs.com/) before the first publish; otherwise publishing fails with **`404 Scope not found`**.

The **unscoped** name **`agentic-swe`** on the public npm registry is **not** this project (different publisher). This pack is installed as:

```bash
npm install -g @agentic-swe/agentic-swe --registry=https://registry.npmjs.org/
```

### How npm releases are published

Nobody runs **`npm publish`** (or **`npm dist-tag`**, **`npm deprecate`**, **`npm unpublish`**) from a laptop or an agent session. npm releases are published only by a GitHub Actions **trusted-publishing** workflow (OIDC, with provenance, `actions/setup-node` only) that runs in a protected environment; the founder configures the npm trusted publisher and approves each run. Release candidates go to the dist-tag **`next`**, final releases to **`latest`**. The workflow is [`.github/workflows/npm-publish.yml`](../.github/workflows/npm-publish.yml); what it checks, and the founder's one-time setup (trusted publisher on npmjs.com and the `npm-publish` environment), are in [`RELEASE-CHECKLIST.md`](RELEASE-CHECKLIST.md#npm-trusted-publishing).

**`prepublishOnly`** runs **`version:check`** + **`verify`** (it does not run the full **`npm test`** suite; the release evidence bundle records the `npm test` result for the release commit).

### First time on npm: create the scope

A **scope** like **`@agentic-swe`** is backed by an **npm org** (or a user scope). Publishing a scoped package only works if that scope **already exists** and the publisher may **publish** to it. These are founder steps on [npmjs.com](https://www.npmjs.com/):

1. Log in with the account that owns the project.
2. **Create an organization** named **`agentic-swe`** (or use [npm’s org docs](https://docs.npmjs.com/creating-an-organization) if the name is taken — then you would need a different scope and a package rename; see below).
3. Configure the package's **trusted publisher** (this repository and the publishing workflow) instead of handing out publish tokens.

Until step 2 succeeds, a publish fails with:

```text
404 Scope not found — PUT ... /@agentic-swe%2fagentic-swe
```

That is **not** a bug in this repo; the registry had no **`@agentic-swe`** scope yet.

**If you cannot get the `agentic-swe` org name on npm:** choose another available scope (e.g. tied to your npm username), bump **`package.json`** **`name`** to **`@your-scope/agentic-swe`**, run **`scripts/bump-version.sh`** only if needed (name change does not affect version files), update **`README`** / **`docs/PUBLISHING.md`** install lines, and configure the trusted publisher for that scope.

The packed tarball **excludes** **`agents/plugin-runtime/brainstorm-server/node_modules`** (see **`package.json`** **`files`**). Install brainstorm deps when needed: **`npm ci --prefix agents/plugin-runtime/brainstorm-server`**.

After install, **`agentic-swe path`** prints the absolute pack root (same layout as a Git checkout). Use:

```bash
claude --plugin-dir "$(agentic-swe path)"
```

## Cursor — local plugin symlink

**Preferred:** install script clones or symlinks into **`~/.cursor/plugins/local/agentic-swe`**:

```bash
curl -fsSL https://raw.githubusercontent.com/agentic-swe/agentic-swe/main/scripts/install-cursor-plugin.sh | bash
```

**After npm global install**, point the script at the same tree:

```bash
export AGENTIC_SWE_PACK_ROOT="$(agentic-swe path)"
curl -fsSL https://raw.githubusercontent.com/agentic-swe/agentic-swe/main/scripts/install-cursor-plugin.sh | bash
```

See the site doc [Cursor plugin](https://agentic-swe.github.io/agentic-swe/docs/cursor-plugin) for **`CLAUDE.md`** merge options.

## Skill packages (not this document)

Pack marketplace / npm / install.sh channels above publish the **whole agentic-swe pack**. Per-skill contribution templates, DCO, CI validation, and governed external publication are documented in [`docs/skill-contribution.md`](skill-contribution.md) and [`CONTRIBUTING.md`](../CONTRIBUTING.md) (PD-36 / AE-028b).

## Version sync

All of these must match **`package.json`** **`version`**:

- **`.claude-plugin/plugin.json`**
- **`.claude-plugin/marketplace.json`** (`plugins[0].version`)
- **`.cursor-plugin/plugin.json`**
- **`gemini-extension.json`**

Run **`npm run version:check`** after edits. The README version badge is checked separately by `test/readme-version-badge.test.js`.
