# OpenCode

Setup installs the portable pack into your repository and adds the Agentic SWE plugin entry to `opencode.json`.

All hosts: [host guides and compatibility matrix](README.md).

## Before you start

- OpenCode with plugin support.
- Node.js, npm, and git (versions below). Setup runs `npm install` for the pack's runtime dependencies, so npm needs
  access to its registry.
- A git repository to configure.

## Install the CLI

<!-- host-docs:start kind=install host=opencode -->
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
agentic-swe setup --host opencode --dry-run
agentic-swe setup --host opencode
```

<!-- host-docs:start kind=facts host=opencode -->
`agentic-swe setup --dry-run --host opencode` prints this plan and writes nothing:

```text
- Would merge policy into <repo>/CLAUDE.md
- Would install portable pack: <repo>/.agentic-swe
- Would update OpenCode config: <repo>/opencode.json
```

- **Lifecycle hooks:** stable. The OpenCode plugin runs shared lifecycle maintenance on normal chat turns.
- **Policy hook:** yes. .opencode/plugins/agentic-swe.js registers tool.execute.before and throws when the policy hook exits non-zero.
<!-- host-docs:end -->

The plugin entry points at `.agentic-swe/.opencode/plugins/agentic-swe.js`. When `opencode.json` already exists, setup
replaces any earlier `agentic-swe` entry and keeps your other settings. It refuses to edit an `opencode.json` that is not
valid JSON. For a custom layout without setup, follow [`.opencode/INSTALL.md`](../../.opencode/INSTALL.md).

## Verify

```bash
agentic-swe doctor
agentic-swe list-installed
```

`doctor` checks Node, the pack, the repository, the project policy, the `.worklogs/` ignore line, and the install
manifest. A failed check prints a `code:` line. `list-installed` shows the files setup owns and any you have changed.
In OpenCode, the policy in `CLAUDE.md` describes the `/work` and `/receipt` commands to the agent.

## Limits

- The policy hook is cooperative: it checks tool calls that OpenCode routes through `tool.execute.before`. It is not a
  sandbox.
- Lifecycle maintenance runs on normal chat turns.
- Record model cost with `agentic-swe work record-cost`.

## Uninstall

From the root of the repository:

```bash
agentic-swe uninstall --dry-run
agentic-swe uninstall
```

Uninstall reads `.agentic-swe/install-state.json`. It removes the files setup wrote whose content is unchanged and
reverses the edits it recorded: the `CLAUDE.md` policy block, the `.gitignore` line, and the plugin entry in an
`opencode.json` that already existed. Files you changed are listed under `drifted` and left in place. The manifest stays
until nothing has drifted, so you can fix those files and run uninstall again.

The `.agentic-swe/` directory still holds files the manifest does not track: the `skills/` tree (pack and project
skills), runtime state such as `memory.sqlite` and `jev.json`, and every file uninstall lists under `untracked`.
Installs made with release 3.4.0 or earlier did not record `scripts/lib/skills/`, so those files are listed there too.
Delete the directory once uninstall reports nothing under `drifted`.

## Troubleshooting

See [troubleshooting](../troubleshooting.md) for every `setup` and `doctor` code. The ones specific to this host are
[`SETUP_OPENCODE_CONFIG_NOT_JSON`](../troubleshooting.md#setup_opencode_config_not_json) and
[`SETUP_DEPENDENCY_INSTALL_FAILED`](../troubleshooting.md#setup_dependency_install_failed).
