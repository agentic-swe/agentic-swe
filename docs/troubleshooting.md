# Troubleshooting `setup` and `doctor`

`agentic-swe setup` and `agentic-swe doctor` print a stable code when something is wrong. `uninstall`, `update`, and `repair` print the same `SETUP_` codes for install-manifest problems:

```text
error: /home/me/app/src is inside /home/me/app, not at its root. Run setup from /home/me/app, or pass --target /home/me/app.
code: SETUP_NOT_REPO_ROOT (see docs/troubleshooting.md#setup_not_repo_root)
```

```text
✗ Node.js: v20.11.0 (requires >=22.13)
  code: DOCTOR_NODE_VERSION (see docs/troubleshooting.md#doctor_node_version)
```

Find the code below. Each entry gives the cause and the resolution. `agentic-swe doctor --json` includes the same `code` on every check.

The `code:` lines were added after release 3.4.0. If `agentic-swe version` prints 3.4.0 or earlier, setup and doctor print the message without a code; find the entry whose cause matches the message. The default installer installs the latest published release, so it can be older than this page ([install the CLI](hosts/README.md#install-the-cli)).

When setup fails after it has started writing, it rolls back the files it created or changed in that run, so you can fix the cause and run it again. Plugin registrations already made through the `claude` CLI are not undone. Run `agentic-swe setup --dry-run` first to see the plan without writing anything.

If your problem is not listed here, ask in [GitHub Discussions](https://github.com/agentic-swe/agentic-swe/discussions) or open an [issue](https://github.com/agentic-swe/agentic-swe/issues) with the full `setup` / `doctor` output ([`SUPPORT.md`](../SUPPORT.md)). Report vulnerabilities privately ([`SECURITY.md`](../SECURITY.md)).

## `setup` errors

### SETUP_UNKNOWN_OPTION

**Cause:** setup received a flag it does not know, or a flag that needs a value (`--host`, `--target`, `--profile`, `--with`) was given without one.

**Resolution:** run `agentic-swe setup --help` and check the spelling. Give each value-taking flag its value, for example `--host cursor`.

### SETUP_ACCEPT_RISK_REASON

**Cause:** `--accept-risk` was passed without a reason, or the next argument starts with `--`.

**Resolution:** pass a non-empty reason in quotes: `--accept-risk "reviewed the finding in AGENTS.md"`. The reason is written to the install receipt. Use it only after you have read the finding (see [SETUP_AGENT_SURFACE_BLOCKED](#setup_agent_surface_blocked)).

### SETUP_UNSUPPORTED_HOST

**Cause:** a `--host` value is not one of the hosts setup supports.

**Resolution:** use one of the host values listed by `agentic-swe setup --help`, or `--host all`. Host names are lowercase and hyphenated (`claude-code`, not `claude`).

### SETUP_TARGET_NOT_DIR

**Cause:** the target path (`--target`, or the current directory) does not exist or is not a directory.

**Resolution:** check the path, or `cd` into the repository and run setup without `--target`.

### SETUP_GIT_MISSING

**Cause:** `git` is not on `PATH`. Setup uses it to confirm the target is the root of one repository.

**Resolution:** install git, open a new shell, and check `git --version`. Then run setup again.

### SETUP_NOT_GIT_REPO

**Cause:** the target is not inside a git repository. Setup configures one repository at a time.

**Resolution:** `cd` into the repository you want to configure. If you really want to configure a plain directory, pass `--allow-non-git`.

### SETUP_NOT_REPO_ROOT

**Cause:** the target is a subdirectory of a git repository, not its root.

**Resolution:** run setup from the repository root that the message names, or pass `--target <root>`.

### SETUP_NO_HOST_DETECTED

**Cause:** setup ran without `--host` and found no supported host on this machine (no host CLI on `PATH` and no host config directory in your home directory).

**Resolution:** pass the host explicitly, for example `agentic-swe setup --host cursor`. If the host is installed in a non-standard location, `--host` still works.

### SETUP_DESTINATION_IS_GIT_CHECKOUT

**Cause:** the place setup would write to is a git checkout: the Cursor plugin directory (`~/.cursor/plugins/local/agentic-swe`) or the VS Code extension directory under `~/.vscode/extensions/`. Setup replaces those directories and refuses to delete a checkout, which may hold your own work.

**Resolution:** move the checkout somewhere else yourself (for example, if you cloned the pack there for development), then run setup again.

### SETUP_AGENT_SURFACE_BLOCKED

**Cause:** the agent-surface scan found a critical finding in the files setup was about to install or in the existing `.agentic-swe/` directory: a hard-coded secret or private key, an unrestricted shell permission (`Bash(*)`), a hook command that interpolates tool input, or a policy that auto-runs unsafe commands. Setup stops before writing.

**Resolution:** inspect the findings with `agentic-swe scan` and fix or remove the flagged content. If you have reviewed it and accept the risk, re-run with `--accept-risk "<reason>"`; setup records the findings and your reason in `.agentic-swe/install-receipts/`.

### SETUP_ADAPTER_NOT_JSON

**Cause:** a host hook file that setup merges into already exists but is not valid JSON (`.codex/hooks.json`, `.agents/hooks.json`, `.windsurf/hooks.json`, `.kiro/hooks/agentic-swe-memory.json`, or `.github/hooks/agentic-swe-memory.json`). Setup will not overwrite a file it cannot parse.

**Resolution:** fix the JSON syntax in the file the message names (or move it aside), then run setup again. Setup merges its entries and keeps yours.

### SETUP_OPENCODE_CONFIG_NOT_JSON

**Cause:** `opencode.json` in the target repository exists but is not valid JSON.

**Resolution:** fix the JSON syntax (or move the file aside) and run setup again. Setup adds or updates only the `agentic-swe` entry in `plugins`.

### SETUP_DEPENDENCY_INSTALL_FAILED

**Cause:** `npm install --omit=dev --ignore-scripts` failed inside the installed pack (`.agentic-swe/` or the Cursor plugin directory). The npm output above the error shows why.

**Resolution:** check network access to the npm registry. If `~/.npmrc` points at a private mirror, set `npm_config_registry=https://registry.npmjs.org/` and retry. Check that `npm` is on `PATH` and that you are on Node.js 22.13 or later.

### SETUP_CLAUDE_CLI_MISSING

**Cause:** `--host claude-code` needs the `claude` CLI to register the plugin, and it is not on `PATH`.

**Resolution:** install Claude Code and open a new shell, or install the plugin from inside Claude Code with `/plugin marketplace add agentic-swe/agentic-swe` and `/plugin install agentic-swe@agentic-swe-catalog`.

### SETUP_CLAUDE_COMMAND_FAILED

**Cause:** `claude plugin marketplace add` or `claude plugin install` exited with an error. Its output is printed above.

**Resolution:** run the failing `claude plugin …` command yourself to see the full error (often network or authentication), fix it, then run setup again.

### SETUP_NO_TTY

**Cause:** setup asks for confirmation before writing, and there is no terminal to ask (CI, a pipe, or an agent shell).

**Resolution:** preview with `--dry-run`, then re-run with `--yes` to write without the question.

### SETUP_CANCELLED

**Cause:** you answered something other than `y` / `yes` at the confirmation prompt. Nothing was written.

**Resolution:** none needed. Run setup again and answer `y` when you want to write the changes.

### SETUP_UNKNOWN_PROFILE

**Cause:** `--profile` is not `core`, `minimal`, or `full`.

**Resolution:** use one of those three values. `core` is the default.

### SETUP_UNKNOWN_CAPABILITY

**Cause:** a `--with` value is not a capability pack defined in `config/capability-profiles.json`.

**Resolution:** use a capability name from that file, or drop `--with`.

### SETUP_CORRUPT_MANIFEST

**Cause:** `.agentic-swe/install-state.json` from an earlier setup exists but cannot be read (invalid JSON, wrong `schema_version`, or no `files` list). `setup`, `uninstall`, `update`, and `repair` all stop on it.

**Resolution:** if you edited the file, restore it from version control. Otherwise move `.agentic-swe/install-state.json` aside and run setup again; setup will write a fresh manifest. `agentic-swe doctor` reports the same problem as [DOCTOR_INSTALL_MANIFEST_CORRUPT](#doctor_install_manifest_corrupt).

### SETUP_MANIFEST_NOT_FOUND

**Cause:** `agentic-swe uninstall` or `agentic-swe update` found no `.agentic-swe/install-state.json` in the target, so it has no record of which files setup owns and changed nothing. Either setup has not installed a portable host in this repository, `--target` points at the wrong directory, or only Claude Code or Cursor was configured (those install outside the repository and write no manifest here). Release 3.4.0 and earlier reported this case as `corrupt manifest`.

**Resolution:** check that `--target` (or the current directory) is the repository root you ran setup in. For a Claude Code or Cursor install, follow the uninstall steps in the [Claude Code](hosts/claude-code.md#uninstall) or [Cursor](hosts/cursor.md#uninstall) guide. To get a manifest for a portable host, run `agentic-swe setup --host <host>` in the repository. `agentic-swe doctor` reports the missing manifest as [DOCTOR_INSTALL_MANIFEST](#doctor_install_manifest).

### SETUP_PACK_INCOMPLETE

**Cause:** the installed pack is missing its `CLAUDE.md`, so there is no policy to merge into your repository. The pack installation is damaged or incomplete.

**Resolution:** reinstall the CLI with the installer from the [README Quickstart](../README.md#quickstart), then run `agentic-swe doctor --verify-pack`.

### SETUP_FAILED

**Cause:** an error without a more specific code, usually from the operating system (for example `EACCES` permission denied or `ENOSPC` disk full). The `error:` line shows the original message.

**Resolution:** fix the condition the message names (permissions, disk space, a file locked by another program) and run setup again. If the message does not make the cause clear, open an issue with the full output.

## `doctor` checks

Doctor prints `✓` for a passing check, `✗` for a failed **required** check (doctor exits with status 1), and `!` for a failed **advisory** check (doctor still exits 0). Only failed checks print a code.

### DOCTOR_USAGE

**Cause:** `--target` was given without a path.

**Resolution:** pass the repository path: `agentic-swe doctor --target /path/to/repo`, or run doctor from inside the repository without `--target`.

### DOCTOR_NODE_VERSION

**Cause:** the Node.js running the CLI is older than the minimum in `engines.node` (22.13). Versions 22.0–22.12 are also refused.

**Resolution:** install Node.js 22.13 or later, make sure `node --version` shows it in the same shell, then reinstall the CLI if it was installed under the old Node.

### DOCTOR_PACK_ROOT

**Cause:** the pack directory the CLI runs from has no `CLAUDE.md`. The installation is damaged or incomplete.

**Resolution:** reinstall the CLI with the installer from the [README Quickstart](../README.md#quickstart), then run `agentic-swe doctor --verify-pack`.

### DOCTOR_STATE_MACHINE

**Cause:** the pack has no `state-machine.json`, so the work engine cannot check transitions. The installation is damaged or incomplete.

**Resolution:** reinstall the CLI as for [DOCTOR_PACK_ROOT](#doctor_pack_root).

### DOCTOR_TARGET_REPOSITORY

**Cause:** the target (`--target`, or the current directory) does not exist or is not a directory.

**Resolution:** check the path, or `cd` into the repository and run doctor without `--target`.

### DOCTOR_SUPPORTED_HOST

**Cause (advisory):** no supported host was detected on this machine (no host CLI on `PATH` and no host config directory in your home directory).

**Resolution:** install a supported host, or ignore this if your host lives in a non-standard location. `agentic-swe setup --host <host>` works without detection.

### DOCTOR_PROJECT_POLICY

**Cause (advisory):** the target repository has no `CLAUDE.md`, so the agent has no pipeline policy to follow there.

**Resolution:** run `agentic-swe setup --host <host>` in the repository; it merges the policy into `CLAUDE.md`.

### DOCTOR_WORKLOG_IGNORE

**Cause (advisory):** the target repository's `.gitignore` does not list `.worklogs/`, so work-item state could be committed by accident.

**Resolution:** add a `.worklogs/` line to `.gitignore`. Setup adds it unless you passed `--no-gitignore`.

### DOCTOR_INSTALL_MANIFEST

**Cause (advisory):** there is no `.agentic-swe/install-state.json` in the target. Either setup has not run there, or only the Claude Code or Cursor host was configured (those install outside the repository and do not write this file).

**Resolution:** if you expected a portable install (Codex, OpenCode, VS Code, and the other non-plugin hosts), run `agentic-swe setup --host <host>` in the repository. Otherwise no action is needed.

### DOCTOR_INSTALL_MANIFEST_CORRUPT

**Cause:** `.agentic-swe/install-state.json` exists but cannot be read (invalid JSON, wrong `schema_version`, or no `files` list). Doctor cannot tell which files setup owns.

**Resolution:** same as [SETUP_CORRUPT_MANIFEST](#setup_corrupt_manifest): restore the file from version control, or move it aside and run setup again.

### DOCTOR_OWNED_FILE_DRIFT

**Cause (advisory):** one or more files that setup installed under `.agentic-swe/` no longer match the current pack (edited locally, or left from an older pack version).

**Resolution:** see which files with `agentic-swe list-installed`. Run `agentic-swe repair` to restore drifted files, or `agentic-swe update` to replace owned files from the current pack. Keep a copy first if you changed them on purpose.

### DOCTOR_MUSCLE_MEMORY

**Cause (advisory):** the memory checks did not all pass. Doctor requires that `.agentic-swe/` in the target is writable and that the pack's session-stop hooks include the cost-sync step (`hook-record-cost.cjs`). `agentic-swe doctor --json` lists each sub-check under `muscle_memory.checks`.

**Resolution:** fix write permission on `.agentic-swe/` if `memory_store_writable` is false. If a `*_stop_cost_sync` sub-check is false, the pack hooks are incomplete: reinstall the CLI or run `agentic-swe update`.

### DOCTOR_REDACTION_HITS

**Cause (informational):** this check always passes. It adds up the `redaction_hits` recorded on the most recent hook receipts (up to 50), so you can see whether secret-like values are reaching the agent's tool calls.

**Resolution:** none required. A rising count means secrets are appearing in tool input or output; find where they come from (environment, files the agent reads) and remove them.

### DOCTOR_PACK_VERIFY

**Cause:** with `--verify-pack`, one or more critical pack files (`state-machine.json`, `CLAUDE.md`, `schemas/`, the work-engine artifact and transition modules) are missing or unreadable.

**Resolution:** reinstall the CLI with the installer from the [README Quickstart](../README.md#quickstart) and run `agentic-swe doctor --verify-pack` again.
