# Claude Code

Setup registers the Agentic SWE plugin with Claude Code and merges the project policy into your repository. The plugin
provides the `/work`, `/receipt`, and other pipeline commands, plus the hooks listed below.

All hosts: [host guides and compatibility matrix](README.md).

## Before you start

- Claude Code, with the `claude` command on your `PATH`. Setup runs it to register the plugin.
- Node.js, npm, and git (versions below).
- A git repository to configure.

## Install the CLI

<!-- host-docs:start kind=install host=claude-code -->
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
agentic-swe setup --host claude-code --dry-run
agentic-swe setup --host claude-code
```

<!-- host-docs:start kind=facts host=claude-code -->
`agentic-swe setup --dry-run --host claude-code` prints this plan and writes nothing:

```text
- Would merge policy into <repo>/CLAUDE.md
- Would install Claude Code plugin
```

- **Lifecycle hooks:** stable. Plugin hooks run automatic maintenance and transcript capture at session boundaries.
- **Policy hook:** yes. hooks/hooks.json registers a blocking PreToolUse policy hook for every tool.
<!-- host-docs:end -->

To register the plugin, setup runs `claude plugin marketplace add agentic-swe/agentic-swe` and then
`claude plugin install agentic-swe@agentic-swe-catalog`. Inside Claude Code, the same two steps are:

```text
/plugin marketplace add agentic-swe/agentic-swe
/plugin install agentic-swe@agentic-swe-catalog
```

Running only the plugin commands skips the policy merge and the `.gitignore` line that setup adds.

## Verify

```bash
agentic-swe doctor
agentic-swe host-parity
```

`doctor` checks Node, the pack, the repository, the project policy, and the `.worklogs/` ignore line. A failed check
prints a `code:` line. Then open the repository in Claude Code and run `/work <task>` to start a work item.

## Limits

- The policy hook is cooperative: it checks tool calls that Claude Code routes through `PreToolUse`. It is not a
  sandbox.
- On Claude Code, a Stop hook adds model cost from the session transcript to `budget.cost_used`.

## Uninstall

A Claude Code-only setup writes no install manifest in the repository, so `agentic-swe uninstall` does not apply. It
fails with [`SETUP_MANIFEST_NOT_FOUND`](../troubleshooting.md#setup_manifest_not_found) and changes nothing when
`.agentic-swe/install-state.json` is absent. Remove the pieces yourself:

1. Remove the `agentic-swe` plugin with Claude Code's plugin manager (`/plugin`).
2. If setup printed `created: <repo>/CLAUDE.md`, delete `CLAUDE.md`. If it printed `appended:`, delete the policy block
   from the `<!-- BEGIN ... policy -- do not edit above this line -->` line to the end of the file.
3. Remove the `.worklogs/` line from `.gitignore` if you no longer want it.

If you also configured a portable host (any host except Claude Code and Cursor) in the same repository, run
`agentic-swe uninstall` for that host instead. It reverses the recorded `CLAUDE.md` and `.gitignore` edits.

## Troubleshooting

See [troubleshooting](../troubleshooting.md) for every `setup` and `doctor` code. The ones specific to this host are
[`SETUP_CLAUDE_CLI_MISSING`](../troubleshooting.md#setup_claude_cli_missing) and
[`SETUP_CLAUDE_COMMAND_FAILED`](../troubleshooting.md#setup_claude_command_failed).
