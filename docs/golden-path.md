# Golden path

The golden path is a first run from start to finish on a scratch repository: install the CLI, configure a host, check the setup, run one `/work` task, approve it, and read the receipt. It takes about ten minutes with [`examples/golden-path-demo`](../examples/golden-path-demo/), a two-file project with one deliberate bug.

Every step has an owner. You run the install, setup, doctor, and approval. The host agent (Claude Code, Cursor, Codex, and so on) does the coding and drives the state machine. The engine checks each transition and records it. The test [`test/golden-path.test.js`](../test/golden-path.test.js) runs the engine side of these steps on every CI build, as described in [What CI checks](#what-ci-checks).

> **Version note.** This page follows the current `main` branch. The installer's default is the latest published release (v3.4.0 at the time of writing). That release does not have `agentic-swe work approve`, `agentic-swe receipt verify`, or the `code:` lines from setup and doctor. Run `agentic-swe help` to see what your copy supports. To follow this page exactly before the next release, install from `main` with `AGENTIC_SWE_REF=main`. That download has no published checksum, and the installer warns about it.

## Steps

| # | Step | Who | Command |
| :-- | :--- | :--- | :--- |
| 1 | [Install the CLI](#1-install-the-cli) | you | `curl -fsSL https://raw.githubusercontent.com/agentic-swe/agentic-swe/main/install.sh \| bash` |
| 2 | [Make a scratch repository](#2-make-a-scratch-repository) | you | `cp -R examples/golden-path-demo …` and `git init` |
| 3 | [Configure a host](#3-configure-a-host) | you | `agentic-swe setup --host <host>` |
| 4 | [Check the setup](#4-check-the-setup) | you | `agentic-swe doctor` |
| 5 | [Run one task](#5-run-one-task) | host agent | `/work Fix countItems …` |
| 6 | [Approve at `approval-wait`](#6-approve-at-approval-wait) | you | `agentic-swe work approve --work-dir … --decision approved` |
| 7 | [Read and verify the receipt](#7-read-and-verify-the-receipt) | you or the agent | `/receipt`, `agentic-swe receipt verify` |

### 1. Install the CLI

```bash
curl -fsSL https://raw.githubusercontent.com/agentic-swe/agentic-swe/main/install.sh | bash
```

The script installs the latest published release and checks the download against the SHA-256 written into the script. Windows (PowerShell), pinning a release, and changing the install location are in the [host install guides](hosts/README.md#install-the-cli).

### 2. Make a scratch repository

Use a throwaway repository, not a real project:

```bash
cp -R examples/golden-path-demo ~/scratch/golden-path-demo
cd ~/scratch/golden-path-demo
git init && git add . && git commit -m "chore: golden-path-demo scaffold"
node test/counter.test.js   # fails: countItems returns arr.length - 1
```

If you installed with the script and have no clone of this repository, download the folder from [`examples/golden-path-demo`](https://github.com/agentic-swe/agentic-swe/tree/main/examples/golden-path-demo). Other sample projects are listed under [Sample projects](#sample-projects).

### 3. Configure a host

Run setup from the root of the scratch repository:

```bash
agentic-swe setup --host claude-code   # or cursor, codex, opencode, …
```

Setup shows the planned changes and waits for confirmation (`--yes` skips the question, `--dry-run` only prints the plan). It adds `.worklogs/` to `.gitignore`. Each host's steps and limits are in [`docs/hosts/`](hosts/README.md).

### 4. Check the setup

```bash
agentic-swe doctor
```

Every required check should show `✓`. When a line prints a `code:` value, look the code up in [`docs/troubleshooting.md`](troubleshooting.md).

### 5. Run one task

This step happens inside your host. The agent does it; it is not scripted here or in CI.

```text
/work Fix countItems in src/counter.js so it returns the correct number of elements; run npm test and keep evidence in .worklogs
```

The agent creates `.worklogs/<id>/`, then moves through the lean track: `feasibility` → `lean-track-check` → `lean-track-implementation` → `validation` → `pr-creation` → `approval-wait`. It writes the artifact each state requires (for example `feasibility.md`, `implementation.md`, `review-pass.md`, `validation-results.md`). The engine refuses a transition when a required artifact is missing or the edge is not allowed on the current track. Follow along in `.worklogs/<id>/progress.md` and `state.json`.

The engine commands the agent calls are ordinary CLI commands, so you can run the same steps by hand (see [Run the engine steps by hand](#run-the-engine-steps-by-hand)).

### 6. Approve at `approval-wait`

The agent stops at `approval-wait`. It cannot move the item to `completed` itself: that transition fails with `HUMAN_APPROVAL_REQUIRED`. Review the change, then in your own terminal (not inside the agent session) run:

```bash
agentic-swe work approve --work-dir .worklogs/<id> --decision approved
```

The command refuses when stdin is not a terminal or when it detects an agent session, and asks you to type the work id to confirm. Use `--decision changes_requested --note "…"` to send the item back to implementation. When `pr-link.txt` names a GitHub pull request, `approved` first checks the review state on GitHub.

### 7. Read and verify the receipt

```bash
agentic-swe receipt              # newest work item under .worklogs/
agentic-swe receipt verify --work-dir .worklogs/<id>
```

Inside the host, `/receipt` renders the same thing. The receipt lists each transition, the human gate you resolved, artifact digests, and cost per transition. It is computed from `.worklogs/`, not written by the model. `receipt verify` re-checks the hash chain of the work item's journal. The receipt calls this "cooperative" evidence: an agent with write access to `.worklogs/` could rewrite the log, so the receipt records what happened but cannot prove it on its own.

## Run the engine steps by hand

These are the commands behind step 5. They are useful for learning the state machine without a host, or for debugging a work item. Run them from the scratch repository after step 4:

```bash
agentic-swe work init --id demo --task "Fix countItems" --work-root . --budget-profile lean
agentic-swe work transition --work-dir .worklogs/demo --to feasibility --actor hypervisor --reason start
# write .worklogs/demo/feasibility.md, then:
agentic-swe work transition --work-dir .worklogs/demo --to lean-track-check --actor hypervisor --reason feasible
agentic-swe work plan-transition --work-dir .worklogs/demo --to lean-track-implementation
```

`plan-transition` reports whether a transition would succeed and why, without changing anything. `agentic-swe work help` lists every subcommand.

## What CI checks

[`test/golden-path.test.js`](../test/golden-path.test.js) runs the engine side of this page in a temporary `HOME`, with no network:

1. Archives this checkout and runs the real `install.sh` against it over `file://`, with the archive's SHA-256, and asserts the installer printed `Verified SHA-256`. A stand-in `npm` copies the checkout's `node_modules` instead of downloading.
2. Runs `agentic-swe setup --host codex --yes` from the installed copy. Codex is used because its setup only writes files; the Claude Code path calls the `claude` CLI, which contacts GitHub.
3. Runs `agentic-swe doctor --json` and asserts every check passes, including the install manifest and Codex detection.
4. Runs `work init` and walks the lean track to `approval-wait`, writing the fixture artifacts in [`test/fixtures/golden-path/artifacts/`](../test/fixtures/golden-path/artifacts/). It checks that `validation` → `pr-creation` is refused before `validation-results.md` exists.
5. Replaces the agent's edit with a recorded fix ([`counter.fixed.js`](../test/fixtures/golden-path/counter.fixed.js)) and checks that the demo's test goes from failing to passing.
6. Asserts that `work transition --to completed` fails with `HUMAN_APPROVAL_REQUIRED` and that `work approve` refuses without a terminal (`AGENT_CONTEXT`). It then calls the function `work approve` uses after its prompt, standing in for the human.
7. Renders the receipt and asserts every lean-track transition and the human gate appear, then runs `receipt verify`.

The agent's coding (step 5) and a person's approval (step 6) are deliberately not automated. The test proves the engine, installer, setup, doctor, and receipt work together. It does not measure whether an agent completes the task.

[`test/example-projects.test.js`](../test/example-projects.test.js) runs the tests of every sample project below, except `golden-path-demo`, which stays red until the fix.

## Sample projects

Each sample has no dependencies and a `README.md` with a suggested `/work` task. Copy one into a scratch repository the same way as in step 2.

| Sample | Shape | `npm test` as shipped |
| :--- | :--- | :--- |
| [`golden-path-demo`](../examples/golden-path-demo/) | One ES module with an off-by-one bug | fails until the fix (by design) |
| [`sample-node-lib`](../examples/sample-node-lib/) | CommonJS library: `slugify`, `truncate` | passes |
| [`sample-cli`](../examples/sample-cli/) | Command-line tool: `wordcount` with `--json` and exit codes | passes |
| [`sample-http-api`](../examples/sample-http-api/) | JSON HTTP API on `node:http`; tests use `127.0.0.1` only | passes |

## Related

- [Host install guides and compatibility matrix](hosts/README.md)
- [Troubleshooting by error code](troubleshooting.md)
- [`examples/golden-path-demo/DEMO_SCRIPT.md`](../examples/golden-path-demo/DEMO_SCRIPT.md): a 2–3 minute walkthrough script built on this page
