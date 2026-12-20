# VS Code

Setup installs the portable pack into your repository, adds an `AGENTS.md` policy file, and copies a small lifecycle
extension into your VS Code extensions directory. There is no policy hook for this host; for GitHub Copilot inside VS
Code, use the [GitHub Copilot](copilot.md) guide.

All hosts: [host guides and compatibility matrix](README.md).

## Before you start

- VS Code.
- Node.js, npm, and git (versions below). Setup runs `npm install` for the pack's runtime dependencies, so npm needs
  access to its registry.
- A git repository to configure.

## Install the CLI

<!-- host-docs:start kind=install host=vscode -->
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
agentic-swe setup --host vscode --dry-run
agentic-swe setup --host vscode
```

<!-- host-docs:start kind=facts host=vscode -->
`agentic-swe setup --dry-run --host vscode` prints this plan and writes nothing:

```text
- Would merge policy into <repo>/CLAUDE.md
- Would install portable pack: <repo>/.agentic-swe
- Would prepare agent policy: <repo>/AGENTS.md
- Would install the Agentic SWE lifecycle VS Code extension
```

- **Lifecycle hooks:** partial. The extension performs automatic maintenance, but generic VS Code exposes no agent transcript lifecycle.
- **Policy hook:** no. See Limits below.
<!-- host-docs:end -->

Setup writes `AGENTS.md` only when the repository has none. The extension goes to
`~/.vscode/extensions/agentic-swe.agentic-swe-lifecycle-<version>`. Restart VS Code so it loads the extension.

## Verify

```bash
agentic-swe doctor
agentic-swe list-installed
```

`doctor` checks Node, the pack, the repository, the project policy, the `.worklogs/` ignore line, and the install
manifest. A failed check prints a `code:` line. `list-installed` shows the files setup owns and any you have changed.

## Limits

- No policy hook: VS Code agent hooks are documented as Preview only, so the pack does not register one. The agent
  follows the pipeline from the instructions in `CLAUDE.md` and `AGENTS.md`.
- The extension performs automatic memory maintenance, but cannot read another extension's private chat transcript.
- Record model cost with `agentic-swe work record-cost`.

## Uninstall

From the root of the repository:

```bash
agentic-swe uninstall --dry-run
agentic-swe uninstall
```

Uninstall reads `.agentic-swe/install-state.json`. It removes the files setup wrote whose content is unchanged and
reverses the edits it recorded: the `CLAUDE.md` policy block, the `.gitignore` line, and JSON entries merged into files
that already existed. Files you changed are listed under `drifted` and left in place. The manifest stays until nothing
has drifted, so you can fix those files and run uninstall again.

Two things are left for you:

- The extension directory, listed under `manual` in the output. Delete it and restart VS Code.
- The `.agentic-swe/` directory, which still holds files the manifest does not track: the `skills/` tree (pack and
  project skills), runtime state such as `memory.sqlite` and `jev.json`, and every file uninstall lists under
  `untracked`. Installs made with release 3.4.0 or earlier did not record `scripts/lib/skills/`, so those files are
  listed there too. Delete the directory once uninstall reports nothing under `drifted`.

## Troubleshooting

See [troubleshooting](../troubleshooting.md) for every `setup` and `doctor` code. The ones specific to this host are
[`SETUP_DESTINATION_IS_GIT_CHECKOUT`](../troubleshooting.md#setup_destination_is_git_checkout) and
[`SETUP_DEPENDENCY_INSTALL_FAILED`](../troubleshooting.md#setup_dependency_install_failed).
