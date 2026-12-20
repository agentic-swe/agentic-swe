# Tabletop exercise: installer checksum mismatch (2026-12-05)

**Runbook exercised:** [`incident-response.md`](incident-response.md)
**Format:** written walk-through. An AI agent working for the maintainer (M6 Lane E) prepared the scenario and walked the runbook step by step. The read-only checks marked "run" below were actually executed on 2026-12-05; everything else is simulated. No real incident occurred, nothing was published, and no setting was changed.
**Participants:** M6 Lane E agent (prepared and walked through). Maintainer review of this record: pending.

---

## Scenario

A user opens a public GitHub issue: "Checksum mismatch installing v3.4.0". They ran the pinned install from [`docs/PUBLISHING.md`](../PUBLISHING.md#verified-installs):

```bash
AGENTIC_SWE_REF=v3.4.0 \
AGENTIC_SWE_SHA256=670fe955f33cd25303738cb69a6d2e1f9ac14f09b4577ccda11c795508991bbf \
  bash -c "$(curl -fsSL https://raw.githubusercontent.com/agentic-swe/agentic-swe/main/install.sh)"
```

`install.sh` stopped with a SHA-256 mismatch and did not extract anything. The user asks whether the release was tampered with.

## Timeline

Times are relative to the report (T0). "Simulated" steps are what the maintainer would do; "run" steps were executed for this exercise.

| Time | Step | Notes |
|---|---|---|
| T0 | Issue opened in public | No security template; the reporter used the bug template |
| T0 + up to ~1 week | Maintainer sees the notification (simulated) | No on-call and no automated alert, so time to notice depends on the maintainer's next GitHub check |
| +10 min | Classify (simulated) | Type: installer integrity. Severity: **SEV2** (mismatch, no evidence of tampering yet). Would become **SEV1** if the archive content differs from the tagged commit |
| +10 min | Acknowledge on the issue (simulated) | Ask for the full installer output, OS, and whether a proxy or mirror sits between them and GitHub. No speculation in public |
| +15 min | Recompute the archive checksum (run) | `curl -fsSL https://github.com/agentic-swe/agentic-swe/archive/v3.4.0.tar.gz \| shasum -a 256` → `670fe955…91bbf`, **matches** the documented value. The `.zip` gave `60224da7…7189a` (no documented value to compare) |
| +20 min | Check the tag has not moved (run) | `git ls-remote origin refs/tags/v3.4.0` → tag object `1054b09b…`, commit `4b8a7f0a…`, same as the local tag |
| +25 min | Try to reproduce the checksum locally (run) | `git archive --format=tar.gz --prefix=agentic-swe-3.4.0/ v3.4.0 \| shasum -a 256` → `1315230a…767da`, **different** from GitHub's archive. Extracting both and running `diff -r` showed **identical content**: GitHub compresses differently, so the byte checksum cannot be reproduced from git, only the content |
| +30 min | Decide (simulated) | Archive and tag are intact as seen from here. Likely causes on the reporter's side: an intercepting proxy, a truncated download, or a cached copy. Keep SEV2 open until the reporter confirms a clean retry |
| +1 day (simulated) | Reporter retries without the proxy; checksum matches | Close as "not an incident"; record the outcome on the issue |

### Branch not taken: content differs (SEV1)

If the downloaded archive had extracted to different files than the tagged commit, the runbook's SEV1 path applies: post a warning in the release notes and a Discussions announcement telling users not to install `v3.4.0` from the archive URL, revert anything on `main` that points at it, open a draft security advisory, and investigate whether the tag or GitHub's archive was altered. The maintainer would do the release and announcement steps; an agent could prepare the text.

## Decisions

1. The installer failing closed on a mismatch is the intended behavior. Do not tell users to drop `AGENTIC_SWE_SHA256` to get past it.
2. Compare **content against the tagged commit**, not a locally rebuilt archive checksum. Rebuilding with `git archive` gives different bytes.
3. Start at SEV2 and raise to SEV1 only on evidence (content differs, or the tag moved).

## Gaps found

| # | Gap | Effect in this scenario | Follow-up |
|---|---|---|---|
| 1 | No automated monitoring of install URLs or checksums | The maintainer learns of a mismatch only from a user, possibly days later | *Planned:* AE-045d health check with a tested alert |
| 2 | The default install is `main` with no fixed checksum (`DEFAULT_REF="main"`, `DEFAULT_SHA256=""` in `install.sh`) | A bad commit on `main` would install without tripping any checksum; this scenario only applies to users who pin | *Planned:* AE-045b pins installers to the latest release tag and its checksum |
| 3 | The `v3.4.0` release has no attached assets or `SHA256SUMS`; its checksum lives only in `docs/PUBLISHING.md` | No second, release-attached source to compare against | Future releases attach archives, `SHA256SUMS`, and `release-evidence.json` with the commit SHA ([`RELEASE-CHECKLIST.md`](../RELEASE-CHECKLIST.md#evidence-bundle)). Installers still download GitHub's `/archive/` URLs, which those `SHA256SUMS` do not cover (open question for AE-045b) |
| 4 | Release tags are not protected by a ruleset; the only active ruleset (14700106) targets the `main` branch | A deleted and re-created tag would change what the archive URL serves, and only the `git ls-remote` check above would notice | Maintainer decision: consider a tag ruleset. Agents cannot change rulesets (PD-73) |
| 5 | GitHub archive bytes cannot be reproduced from git | An investigator or user cannot confirm a checksum independently, only content | Documented in this record; AE-045b may prefer release-attached archives whose bytes are reproducible for the same tool versions |
| 6 | One maintainer, no backup | Time to notice and to respond is unbounded if the maintainer is away | Recorded risk ([`GOVERNANCE.md`](../../GOVERNANCE.md#bus-factor-risk)) |
| 7 | No issue guidance for integrity reports | The reporter used the bug template in public | Done in AE-046e: the [bug report form](../../.github/ISSUE_TEMPLATE/bug_report.yml) and the [new-issue page](../../.github/ISSUE_TEMPLATE/config.yml) send vulnerabilities and suspected tampering to private vulnerability reporting |

## Outcome

The runbook's classification, acknowledgement, and SEV2 steps were usable as written. The exercise added one investigation rule (compare content, not a rebuilt checksum) and seven gaps, none of which needed a change to code today; four map to planned items (AE-045b, AE-045d, AE-046e) and one needs a maintainer decision (tag protection).
