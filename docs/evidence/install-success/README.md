# Install-success reports

These reports answer one question: on a clean machine, does the published installer get a user to a working `agentic-swe setup` and `agentic-swe doctor`? [`scripts/install-success-harness.cjs`](../../../scripts/install-success-harness.cjs) (AE-043f) produces them.

## What one attempt does

1. Creates a temporary directory with its own HOME, install directory, bin directory, npm cache, and an empty git repository.
2. Runs this repository's installer: `install.sh`, or `install.ps1` on Windows. The ref and SHA-256 are always set explicitly, so the installer must verify the archive.
3. Runs `agentic-swe setup --host codex --yes` in the git repository. Codex is the default host because its setup only writes files; `--host` picks another.
4. Runs `agentic-swe doctor --json` there.
5. Deletes the temporary directory.

An attempt succeeds when all of these hold:

- the installer exits 0;
- its output has a `Verified SHA-256` line for the expected checksum;
- the CLI and its launcher are in place;
- `setup` exits 0;
- `doctor` exits 0 with `ok: true`, no failed required check, and an install manifest.

A failed attempt stops at its first failing step and gets one class and code:

| Class | Code | Meaning |
|---|---|---|
| download | `INSTALL_DOWNLOAD_FAILED` | The archive download failed (for example a 404 for a ref that does not exist). |
| download | `INSTALL_DEPS_FAILED` | `npm install` of the runtime dependencies failed. |
| download | `INSTALL_TOOLS_MISSING` | `curl` or `tar` is missing (`install.sh`). |
| download | `INSTALL_ARCHIVE_INVALID` | The archive is not an Agentic SWE release. |
| checksum | `INSTALL_CHECKSUM_MISMATCH` | The archive's SHA-256 differs from the pinned one. |
| checksum | `INSTALL_CHECKSUM_TOOL_MISSING` | Neither `sha256sum` nor `shasum` is available (`install.sh`). |
| checksum | `INSTALL_CHECKSUM_NOT_VERIFIED` | The installer succeeded but printed no `Verified SHA-256` line for the expected checksum. |
| node_version | `INSTALL_NODE_TOO_OLD` | Node.js is older than 22.13. |
| node_version | `INSTALL_NODE_MISSING` | Node.js is not on PATH. |
| node_version | `INSTALL_NPM_MISSING` | npm is not on PATH (`install.ps1`). |
| setup | `SETUP_*` | `setup` exited non-zero. The code is the one `setup` printed on its `code:` line ([troubleshooting](../../troubleshooting.md)). |
| setup | `SETUP_FAILED` | `setup` exited non-zero without a `code:` line (releases before the codes, such as v3.4.0). |
| setup | `SETUP_TIMEOUT` | `setup` did not finish in 15 minutes. |
| doctor | `DOCTOR_*` | A required `doctor` check failed. Checks without a code (v3.4.0) get one derived from the check name; `Node.js` becomes `DOCTOR_NODE_VERSION`, as in later releases. |
| doctor | `DOCTOR_INSTALL_MANIFEST` | `doctor` found no install manifest after `setup`. |
| doctor | `DOCTOR_NOT_OK` | `doctor` exited non-zero or reported `ok: false` without a failed required check. |
| doctor | `DOCTOR_OUTPUT_INVALID` | `doctor --json` printed no JSON. |
| doctor | `DOCTOR_TIMEOUT` | `doctor` did not finish in 2 minutes. |
| unknown | `INSTALL_FAILED` | The installer failed with output that matches none of the above. |
| unknown | `INSTALL_SPAWN_FAILED` | `bash` or `powershell` could not be started. |
| unknown | `INSTALL_TIMEOUT` | The installer did not finish in 15 minutes. |
| unknown | `INSTALL_ENTRY_MISSING` | The installer succeeded but `bin/agentic-swe.cjs` is missing. |
| unknown | `INSTALL_LAUNCHER_MISSING` | The installer succeeded but left no `agentic-swe` launcher. |

## Running it

```bash
node scripts/install-success-harness.cjs                                  # default pin from the installer, 3 attempts
node scripts/install-success-harness.cjs --ref v4.0.0-rc.1 --sha256 <hex>  # another release; the checksum is required
node scripts/install-success-harness.cjs --self-test                       # replay the recordings, no network
```

A live run downloads the release archive and its npm dependencies; that is what it measures. It writes `install-success-<date>-<os>-<arch>.json` and `.md` here, or to `--out-dir`. On Windows, `install.ps1` adds its bin directory to the user PATH, so run live mode there only on a throwaway machine such as a CI runner.

[`.github/workflows/install-harness.yml`](../../../.github/workflows/install-harness.yml) runs it every Monday and on demand, on Ubuntu, macOS, and Windows. Each job runs `--self-test` first and uploads its report as an artifact. A run started by hand can set `ref` with `sha256_tar` (Linux and macOS) and `sha256_zip` (Windows). The workflow has `contents: read` permission only and is not a required check.

## Tests

`test/install-success-harness.test.js` makes no network calls. It replays the recordings in `test/fixtures/install-harness/`. Each recording says how it was made: recorded live with `--record`, assembled from captured output, or (the two Windows ones) synthesized from the messages in `install.ps1`, because no Windows machine was available. The test also runs the live code path against a stub installer, and checks that the installers still print every message the classifier looks for.

## What these reports do not show

- Installs by real users. There is no telemetry (PD-70); these are fresh runs on the machine that ran the harness.
- Agent sessions, `/work`, or any host other than the one `setup` configured.
- `curl … | bash` from `main` as typed by users: the harness runs the installer from the checkout it runs in.

## Reports

| Date | Ref | Platform | Result |
|---|---|---|---|
| 2026-12-06 | v3.4.0 | darwin arm64 | [0 of 3](install-success-2026-12-06-darwin-arm64.md): `setup` exits with `portableEntries is not a function` |
