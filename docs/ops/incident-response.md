# Incident response (AE-045e)

**Authority:** PD-71 (founder is sole maintainer and incident owner, best effort about a week; bus-factor risk recorded).
**Applies to:** the `agentic-swe/agentic-swe` pack repository, its installers, releases, npm package, and the documentation site.
**Honesty rule:** this runbook describes what one maintainer can do today with the tools that exist. Items marked *Planned* do not exist yet.

---

## 1. Scope

Agentic SWE is a markdown pack, a Node.js CLI, and a static documentation site. There is **no running production service**: no hosted API, no user accounts, no data held by the project. An "incident" here means one of these:

| Type | Examples |
|---|---|
| Compromised or broken release | A release archive or npm tarball that contains code nobody merged; a release that cannot install or run |
| Installer integrity | `install.sh` / `install.ps1` serving unexpected content; a reported SHA-256 mismatch for a pinned release |
| Malicious or vulnerable skill | A first-party library skill or a merged third-party skill that runs harmful commands, exfiltrates data, or carries prompt-injection text |
| Security report | A vulnerability reported through private vulnerability reporting (see [`SECURITY.md`](../../SECURITY.md)) |
| Leaked credential | A GitHub or npm token, or another secret, exposed in the repository, CI logs, or a release |
| CI or supply chain | A compromised dependency or GitHub Action, a Dependabot security alert, a CI change that would let unreviewed code merge |
| Broken docs or site | The site or install instructions point users at wrong or unsafe commands |

Problems in third-party hosts (Claude Code, Cursor, Codex, OpenCode), models, or dependencies that are not specific to how this project uses them are reported upstream, not handled here.

## 2. Owner and escalation

| Role | Who |
|---|---|
| Incident owner and only escalation point | Suraj Gupta ([@surajSFDC](https://github.com/surajSFDC)), sole maintainer ([`GOVERNANCE.md`](../../GOVERNANCE.md)) |
| Backup | None. See the bus-factor risk in [`GOVERNANCE.md`](../../GOVERNANCE.md#bus-factor-risk). |

- There is **no on-call rotation and no paging**. Response is best effort: the maintainer aims to look at a report within about a week, sooner for SEV1 when they see it. Time to notice depends on when the maintainer next reads GitHub notifications.
- AI coding agents working for the maintainer may draft fixes, advisories, and announcements. Only the maintainer publishes an advisory, publishes or edits a release, moves an npm dist-tag, or changes repository settings.
- Every fix still goes through a pull request with the required checks `test (22)` and `main-merge-source`. The `main` ruleset has no bypass actors, so even an emergency fix waits for one CI run.

### How incidents are detected today

- Reports from users: private vulnerability reporting, GitHub Issues, GitHub Discussions.
- GitHub repository alerts that are enabled: secret scanning with push protection, Dependabot security alerts and security updates.
- CI failures on pull requests and on `main`.

*Planned (AE-045d):* a scheduled read-only health check of the install URLs, checksums, site, and npm dist-tags, with a tested failure notification. Until it exists, there is **no automated monitoring or alerting** of the distribution surfaces.

## 3. Severity matrix

| Severity | Definition | Examples | Response goal (best effort) |
|---|---|---|---|
| **SEV1 — critical** | Users who follow the documented install or update path can receive malicious code, or a vulnerability is being actively exploited, or a publishing credential is exposed | Tampered release archive or npm tarball; `install.sh` on `main` altered to fetch something else; malicious skill in the first-party library; leaked npm or GitHub token; actively exploited policy-hook bypass | Start containment as soon as the maintainer sees it; containment before root cause |
| **SEV2 — high** | A real security or integrity problem with no evidence of exploitation, or the documented install path is broken for everyone | Vulnerability reported through private reporting; SHA-256 mismatch on a pinned release with no evidence of tampering yet; vulnerable dependency on a reachable path; compromised GitHub Action pinned in a workflow | Triage within about a week; fix in the next release or a patch release |
| **SEV3 — moderate** | Limited impact, workaround available | Install broken on one host or OS; docs or site give wrong but harmless instructions; non-security CI breakage on `main` | Normal issue triage ([`GOVERNANCE.md`](../../GOVERNANCE.md#issue-triage)) |

When unsure, pick the higher severity and downgrade once facts are in.

## 4. Steps

### All severities

1. **Acknowledge** the reporter (private advisory thread for security reports, the issue otherwise). Do not put exploit details in public.
2. **Classify** the type (section 1) and severity (section 3). Open a draft GitHub Security Advisory for anything security-related; it is the private working space.
3. **Record** a short timeline as you go (what was seen, when, what was decided). It becomes the incident record in step 7.

### SEV1

4. **Contain first.** Use whichever applies:
   - *Release or npm tarball:* the maintainer edits the GitHub release notes to warn users, or deletes the release if its assets are tampered with. For npm, the maintainer deprecates the bad version and moves the dist-tag back to the previous version; agents never run these commands. The trusted-publishing workflow is not in the repo yet ([`docs/PUBLISHING.md`](../PUBLISHING.md#how-npm-releases-are-published)).
   - *Installer on `main`:* revert the offending commit by pull request. Today the installer default is `main` with no fixed checksum, so a bad commit on `main` reaches new installs directly until it is reverted.
   - *Malicious skill:* remove it from the first-party library by pull request. For a local registry, `revokeSkill` in `scripts/lib/skills/skill-registry.cjs` marks the version revoked and propagates to shared installs (library function; there is no CLI command for it yet). There is no central hosted registry, so users who copied the skill must remove it themselves; the advisory says how.
   - *Leaked credential:* revoke and rotate it at the provider (GitHub, npm) first, then remove it from the repository. Rewriting history needs the maintainer and a force-push exception the ruleset does not grant, so treat any pushed secret as exposed.
   - *CI or supply chain:* revert the workflow or dependency change by pull request. Workflow actions are pinned by commit SHA (`test/workflow-pinning.test.js`), so pin back to the last known-good SHA. Disabling a workflow is an Actions setting and only the maintainer can do it.
5. **Tell users how to stay safe** while the fix lands: usually "pin the previous release by ref and checksum" (see [Release rollback](#6-release-rollback)).
6. **Fix and release.** Root-cause fix by pull request with a regression test, then a patch release through [`docs/RELEASE-CHECKLIST.md`](../RELEASE-CHECKLIST.md). Publish the advisory once the fix is available.

### SEV2

4. Reproduce and confirm. Keep the details in the draft advisory.
5. Fix by pull request with a regression test; ship in the next release, or a patch release if users on the latest release are exposed.
6. Publish the advisory with the fix (credit the reporter if they want it).

### SEV3

4. Handle as a normal issue with a fix pull request. No advisory.

### After the incident (SEV1 and SEV2)

7. **Write the record** in `docs/ops/` as `incident-<YYYY-MM-DD>-<short-name>.md`: summary, impact, timeline, root cause, what worked, gaps, follow-up issues. Link it from the advisory or release notes. No blame.

## 5. Communication

| Channel | Used for | Who |
|---|---|---|
| GitHub Security Advisory (from private vulnerability reporting) | Private work with the reporter; public advisory once fixed; optional CVE request through GitHub | Maintainer publishes; agents may draft |
| Release notes and `CHANGELOG.md` | What changed and which versions are affected | Release PR |
| GitHub Discussions (announcement post) | Telling users what to do (pin, upgrade, remove a skill) | Maintainer posts |
| The original issue or advisory thread | Status updates for the reporter | Maintainer |

Public disclosure follows [`SECURITY.md`](../../SECURITY.md#disclosure): coordinated, after a fix is available, or earlier if there is active exploitation.

## 6. Release rollback

*Planned (AE-045c):* a rollback runbook and a rehearsal record against the first release candidate. Until then, use the options in [`docs/RELEASE-CHECKLIST.md`](../RELEASE-CHECKLIST.md#rollback):

- **Install:** pin the previous release by ref and checksum, for example `AGENTIC_SWE_REF=v3.4.0 AGENTIC_SWE_SHA256=<sha256> bash install.sh` ([`docs/PUBLISHING.md`](../PUBLISHING.md#verified-installs)).
- **Claude Code marketplace:** pin `agentic-swe@<previous version>`.
- **GitHub release and npm dist-tags:** maintainer only.

## 7. Exercises

| Date | Scenario | Record |
|---|---|---|
| 2026-12-05 | SHA-256 mismatch reported for a pinned installer download | [`incident-tabletop-2026-12-05.md`](incident-tabletop-2026-12-05.md) |
