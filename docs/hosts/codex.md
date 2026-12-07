# Codex

Setup installs the portable pack into your repository, adds an `AGENTS.md` policy file, and merges the Agentic SWE hooks
into `.codex/hooks.json`.

All hosts: [host guides and compatibility matrix](README.md).

## Before you start

- Codex.
- Node.js, npm, and git (versions below). Setup runs `npm install` for the pack's runtime dependencies, so npm needs
  access to its registry.
- A git repository to configure.

## Install the CLI

<!-- host-docs:start kind=install host=codex -->
Install the `agentic-swe` command (requires Node.js 22.13 or newer, npm, and git).

macOS and Linux:

```bash
curl -fsSL https://raw.githubusercontent.com/agentic-swe/agentic-swe/main/install.sh | bash
```

Windows PowerShell:

```powershell
irm https://raw.githubusercontent.com/agentic-swe/agentic-swe/main/install.ps1 | iex
```

The script comes from `main`, but it installs the latest published release (the tag in `DEFAULT_REF` at the top of
`install.sh`) and checks the download against the SHA-256 written into the script. On a mismatch it stops before
installing anything.

- To install unreleased code from `main`, set `AGENTIC_SWE_REF=main`. That code has no published checksum, so the
  installer prints a warning that the download is not verified.
- To install a specific release, set `AGENTIC_SWE_REF` to its tag and `AGENTIC_SWE_SHA256` to the SHA-256 of the archive
  the script downloads (`.tar.gz` for `install.sh`, `.zip` for `install.ps1`).
- The pack goes to `~/.local/share/agentic-swe` and the command to `~/.local/bin` (`AGENTIC_SWE_HOME` and
  `AGENTIC_SWE_BIN_DIR` change them). Add `~/.local/bin` to `PATH` if the installer asks you to.

This guide describes `main`, which can be ahead of the latest release; the [Unreleased](../../CHANGELOG.md#unreleased)
section of the changelog lists the difference. If `agentic-swe version` prints an older version and its output differs
from this guide, install `main` as above or wait for the next release.
<!-- host-docs:end -->

## Configure your repository

From the root of the repository:

```bash
agentic-swe setup --host codex --dry-run
agentic-swe setup --host codex
```

<!-- host-docs:start kind=facts host=codex -->
`agentic-swe setup --dry-run --host codex` prints this plan and writes nothing:

```text
- Would merge policy into <repo>/CLAUDE.md
- Would install portable pack: <repo>/.agentic-swe
- Would prepare agent policy: <repo>/AGENTS.md
- Would merge Codex hooks: <repo>/.codex/hooks.json
```

- **Lifecycle hooks:** stable. Trusted Codex plugin or repository hooks run the shared lifecycle at SessionStart and Stop.
- **Policy hook:** yes. Codex plugin (.codex-plugin/hooks/hooks.json) and repository setup (integrations/codex/hooks.json → .codex/hooks.json) register PreToolUse; plugin hooks require trust.
<!-- host-docs:end -->

Setup writes `AGENTS.md` only when the repository has none. When `.codex/hooks.json` already exists, setup adds its
entries and keeps yours. Codex runs repository hooks only after you approve them: approve the hooks when Codex asks,
or neither the lifecycle hooks nor the policy hook run.

## Verify

```bash
agentic-swe doctor
agentic-swe list-installed
```

`doctor` checks Node, the pack, the repository, the project policy, the `.worklogs/` ignore line, and the install
manifest. A failed check prints a `code:` line. `list-installed` shows the files setup owns and any you have changed.
In Codex, the policy in `AGENTS.md` describes the `/work` and `/receipt` commands to the agent.

## Limits

- The policy hook is cooperative: it checks tool calls that Codex routes through `PreToolUse`, and only after you
  approve the hooks. It is not a sandbox.
- Record model cost with `agentic-swe work record-cost`.

## Uninstall

From the root of the repository:

```bash
agentic-swe uninstall --dry-run
agentic-swe uninstall
```

Uninstall reads `.agentic-swe/install-state.json`. It removes the files setup wrote whose content is unchanged and
reverses the edits it recorded: the `CLAUDE.md` policy block, the `.gitignore` line, and the entries merged into a
`.codex/hooks.json` that already existed. Files you changed are listed under `drifted` and left in place. The manifest
stays until nothing has drifted, so you can fix those files and run uninstall again.

The `.agentic-swe/` directory still holds files the manifest does not track: the `skills/` tree (pack and project
skills), runtime state such as `memory.sqlite` and `jev.json`, and every file uninstall lists under `untracked`.
Installs made with release 3.4.0 or earlier did not record `scripts/lib/skills/`, so those files are listed there too.
Delete the directory once uninstall reports nothing under `drifted`.

## Troubleshooting

See [troubleshooting](../troubleshooting.md) for every `setup` and `doctor` code. The ones specific to this host are
[`SETUP_ADAPTER_NOT_JSON`](../troubleshooting.md#setup_adapter_not_json) and
[`SETUP_DEPENDENCY_INSTALL_FAILED`](../troubleshooting.md#setup_dependency_install_failed).
