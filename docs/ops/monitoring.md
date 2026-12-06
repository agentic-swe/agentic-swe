# Monitoring the distribution surfaces

Agentic SWE is a pack, a CLI, and a static site. There is **no running service**, so there is nothing to watch at runtime. Monitoring here means checking, once a day, that the things users download and read still work. Authority: AE-045d; the founder is the incident owner (PD-71).

## What is checked

[`.github/workflows/distribution-health.yml`](../../.github/workflows/distribution-health.yml) runs [`scripts/distribution-health.cjs`](../../scripts/distribution-health.cjs) every day at 06:23 UTC and on demand (**Run workflow** in the Actions tab). The workflow has `contents: read` permission only, uses SHA-pinned `actions/*` steps, and is not a required check.

| Surface | Check | Fails with |
|---|---|---|
| Installer archives | Downloads the archive each installer fetches by default (`.tar.gz` for `install.sh`, `.zip` for `install.ps1`) and compares its SHA-256 with the pin in that installer (`DEFAULT_SHA256` / `$DefaultSha256`). The URL follows the installers' rule: release asset from `v4.0.0` on, GitHub source archive before | `CHECKSUM_MISMATCH`, `HTTP_STATUS` |
| Installer pins | Both installers name the same default tag | `PIN_REF_MISMATCH` |
| Installers served from `main` | `install.sh` and `install.ps1` at `raw.githubusercontent.com/.../main/` carry the same tag and checksum as the checked-out repository | `SERVED_PIN_DRIFT`, `SERVED_PIN_UNREADABLE`, `HTTP_STATUS` |
| Pages site | `https://agentic-swe.github.io/agentic-swe/` returns 200 and contains "Agentic SWE" | `PAGES_CONTENT`, `HTTP_STATUS` |
| README links | Every link in `README.md` to the Pages site, `raw.githubusercontent.com/agentic-swe/agentic-swe/`, or `github.com/agentic-swe/agentic-swe/` returns 200 | `HTTP_STATUS` |
| npm dist-tags | `npm view @agentic-swe/agentic-swe dist-tags --json` (read-only): `latest` is a final version not newer than `package.json`; `next`, when set, is an `-rc.N` version not newer than `package.json` | `NPM_VIEW_FAILED`, `NPM_LATEST_INVALID`, `NPM_LATEST_PRERELEASE`, `NPM_LATEST_AHEAD`, `NPM_NEXT_NOT_RC`, `NPM_NEXT_AHEAD` |

The checksums come from the installers themselves, so the check follows `npm run installer:pin` without an edit here. Each URL is retried once after a network error or a 5xx response.

## What is not checked

- No server, user machine, or CLI run is observed. There is no telemetry and no error reporting from installs (PD-70).
- Whether an install then works (`setup`, `doctor`) is not checked here; that is the install harness (AE-043f).
- GitHub release assets other than the default archives, `SHA256SUMS` contents, and npm package contents or provenance are not checked.
- Links in `docs/` other than those in `README.md`, and pages of the site other than its home page and the README targets, are not checked.
- A check runs once a day, so a problem can go unnoticed for up to a day. GitHub can delay scheduled runs, and it disables scheduled workflows in a public repository after 60 days without repository activity.

## The alert

A failed check makes the run fail. That failed run is the alert: GitHub sends its normal failed-workflow notification (email or web, depending on the recipient's notification settings) to the user who added or last changed the workflow's schedule, which is the founder for this repository. The job log lists each failed check with its code, and failures also appear as annotations on the run. Nothing opens an issue or writes anywhere; the workflow has no write permission.

Response follows [`incident-response.md`](incident-response.md). Best effort, **no SLA** (PD-71).

## Testing the alert

The check has an offline mode backed by responses recorded from a live run (`test/fixtures/distribution-health/`). An injected bad checksum or URL must make it fail:

```bash
node scripts/distribution-health.cjs --dry-run --fixture test/fixtures/distribution-health                     # exit 0
node scripts/distribution-health.cjs --dry-run --fixture test/fixtures/distribution-health --inject checksum   # exit 1, CHECKSUM_MISMATCH
node scripts/distribution-health.cjs --dry-run --fixture test/fixtures/distribution-health --inject url        # exit 1, HTTP_STATUS
node scripts/distribution-health.cjs --self-test                                                               # all three, exit 0 if they behave
```

`test/distribution-health.test.js` runs these with no network (recorded responses and a loopback server only). Every workflow run starts with `--self-test`, so a check that no longer detects a bad checksum or URL fails the run.

To see the notification arrive, run the workflow by hand with the `inject` input set to `checksum` or `url`: the run checks the live surfaces with the bad value and fails. GitHub sends a manually started run's notification to the user who started it.

Live check from a checkout (network, read-only): `node scripts/distribution-health.cjs`. To refresh the recorded responses after the fixture inputs change: `node scripts/distribution-health.cjs --record test/fixtures/distribution-health/responses.json --repo test/fixtures/distribution-health/repo`.
