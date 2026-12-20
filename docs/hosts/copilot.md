# GitHub Copilot

Setup installs the portable pack into your repository and adds the Agentic SWE hook file
`.github/hooks/agentic-swe-memory.json` for the Copilot CLI and the Copilot coding agent.

All hosts: [host guides and compatibility matrix](README.md).

## Before you start

- GitHub Copilot: the Copilot CLI or the Copilot coding agent. IDE chat is covered only partly (see Limits).
- Node.js, npm, and git (versions below). Setup runs `npm install` for the pack's runtime dependencies, so npm needs
  access to its registry.
- A git repository to configure.

## Install the CLI

<!-- host-docs:start kind=install host=copilot -->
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
agentic-swe setup --host copilot --dry-run
agentic-swe setup --host copilot
```

<!-- host-docs:start kind=facts host=copilot -->
`agentic-swe setup --dry-run --host copilot` prints this plan and writes nothing:

```text
- Would merge policy into <repo>/CLAUDE.md
- Would install portable pack: <repo>/.agentic-swe
- Would install Copilot hooks: <repo>/.github/hooks/agentic-swe-memory.json
```

- **Lifecycle hooks:** partial. Copilot CLI and coding-agent hooks are covered; IDE chat transcript lifecycle is not exposed consistently.
- **Policy hook:** yes. integrations/copilot/agentic-swe.json registers preToolUse with permissionDecision deny JSON and exit 2.
<!-- host-docs:end -->

When `.github/hooks/agentic-swe-memory.json` already exists, setup adds its entries and keeps yours.

## Verify

```bash
agentic-swe doctor
agentic-swe list-installed
```

`doctor` checks Node, the pack, the repository, the project policy, the `.worklogs/` ignore line, and the install
manifest. A failed check prints a `code:` line. `list-installed` shows the files setup owns and any you have changed.
In Copilot, the policy in `CLAUDE.md` describes the `/work` and `/receipt` commands to the agent.

## Limits

- Lifecycle coverage is partial: the hooks cover the Copilot CLI and the coding agent, but IDE chat does not expose the
  session lifecycle consistently, so transcript capture there is not guaranteed.
- The policy hook is cooperative: it checks tool calls that Copilot routes through `preToolUse`. It is not a sandbox.
- Record model cost with `agentic-swe work record-cost`.

## Uninstall

From the root of the repository:

```bash
agentic-swe uninstall --dry-run
agentic-swe uninstall
```

Uninstall reads `.agentic-swe/install-state.json`. It removes the files setup wrote whose content is unchanged and
reverses the edits it recorded: the `CLAUDE.md` policy block, the `.gitignore` line, and the entries merged into a hook
file that already existed. Files you changed are listed under `drifted` and left in place. The manifest stays until
nothing has drifted, so you can fix those files and run uninstall again.

The `.agentic-swe/` directory still holds files the manifest does not track: the `skills/` tree (pack and project
skills), runtime state such as `memory.sqlite` and `jev.json`, and every file uninstall lists under `untracked`.
Installs made with release 3.4.0 or earlier did not record `scripts/lib/skills/`, so those files are listed there too.
Delete the directory once uninstall reports nothing under `drifted`.

## Troubleshooting

See [troubleshooting](../troubleshooting.md) for every `setup` and `doctor` code. The ones specific to this host are
[`SETUP_ADAPTER_NOT_JSON`](../troubleshooting.md#setup_adapter_not_json) and
[`SETUP_DEPENDENCY_INSTALL_FAILED`](../troubleshooting.md#setup_dependency_install_failed).
