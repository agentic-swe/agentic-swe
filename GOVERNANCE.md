# Governance

Agentic SWE is a small open-source project (MIT) run by one human maintainer. This page says who decides, how changes get merged, and how issues are triaged. It describes the project as it is today, not as it might grow.

## Maintainer

| Role | Who |
|---|---|
| Sole maintainer and final decision-maker | Suraj Gupta ([@surajSFDC](https://github.com/surajSFDC)) |
| Code owner for every path | `@surajSFDC` ([`.github/CODEOWNERS`](.github/CODEOWNERS)) |
| Security and incident owner | Same person. See [`SECURITY.md`](SECURITY.md). |

There is no steering committee, no other maintainer with merge rights, and no backup maintainer.

### Bus-factor risk

The project has a bus factor of one. If the maintainer is unavailable, nobody else can merge pull requests, cut releases, answer security reports, or change repository settings. Work stops until the maintainer returns. Anyone who depends on Agentic SWE should plan for that: pin a release tag, and keep a fork if you need to patch it yourself (the MIT license allows that). Adding a second maintainer would be a governance change recorded on this page.

## How decisions are made

- **Day-to-day changes** (bug fixes, docs, skills, tests) are decided in the pull request. The maintainer approves, asks for changes, or closes it with a reason.
- **Larger changes** (new pipeline states, policy or sandbox behavior, public interfaces, release process) start as an issue or a GitHub Discussion so the approach can be agreed before code is written. Architecture decisions that are accepted are written up as ADRs in [`docs/adr/`](docs/adr/README.md).
- **Security-sensitive changes** (the policy hook, default policy, roles, sandbox, install and CI path) get extra review and may stay as draft pull requests until the maintainer has checked the exact diff.
- **Disagreements:** anyone can comment and argue for a different approach. The maintainer makes the final call and gives a short reason when declining.

## How changes are merged

All changes to `main` go through a pull request. The repository ruleset on `main` enforces this; it has no bypass actors:

- a pull request is required (no direct pushes, no force pushes, no branch deletion);
- code-owner review is required, and review threads must be resolved;
- the required status checks `test (22)` and `main-merge-source` must pass on an up-to-date branch.

Only the maintainer's account can merge. Pull requests are usually squash-merged.

### DCO sign-off

Every commit must carry a `Signed-off-by:` trailer whose email matches the commit author (`git commit -s`). This is the [Developer Certificate of Origin 1.1](DCO.md); there is no CLA. CI checks the sign-off inside `test (22)`, so a pull request with an unsigned commit cannot merge. Dependency-bot commits do not pass this check, so the maintainer redoes those updates as signed commits and closes the bot pull request with a link to the replacement. Details: [`CONTRIBUTING.md`](CONTRIBUTING.md#developer-certificate-of-origin-pd-36).

### Pull requests written by AI agents

Some pull requests in this repository are written by AI coding agents working for the maintainer. They follow the same rules as everyone else: fork branch, signed commits, the same ruleset and required checks. Agents have no account or merge rights of their own. They work under the maintainer's account, only on work the maintainer has authorized, and the commit author, sign-off, and merge record are the maintainer's identity. The maintainer is responsible for everything merged that way.

Some changes are never merged by an agent: changes to the default policy, roles, sandbox, or policy code, workflows that publish or change permissions, and documents that need a maintainer decision (such as the Code of Conduct enforcement contact). Those stay as draft pull requests until the human maintainer has reviewed the exact diff and merges it. Agents never publish releases or npm packages.

## Issue triage

Issues and pull requests are triaged by the maintainer on a best-effort basis, usually within about a week. There is no service-level agreement.

### Process

1. **Read and classify.** Apply one type label (`bug`, `enhancement`, `documentation`, `question`, or `dependencies`).
2. **Check it is actionable.** If information is missing (version, host, steps to reproduce, `agentic-swe doctor` output), ask for it in a comment. Issues with no reply after about 30 days may be closed; they can be reopened.
3. **Close what does not belong.** Use `duplicate` (with a link to the original), `invalid` (not a problem with this project), or `wontfix` (out of scope, with a reason). Usage questions are better asked in GitHub Discussions; the maintainer may convert a question issue to a discussion.
4. **Mark contribution-friendly work** with `good first issue` or `help wanted`.
5. **Security reports filed in public:** do not discuss details in the issue. The maintainer asks the reporter to use private vulnerability reporting (see [`SECURITY.md`](SECURITY.md)), and may hide or lock the public issue.

### Label set

These labels exist in the repository today:

| Label | Meaning |
|---|---|
| `bug` | Something does not work as documented. Applied by the bug report form. |
| `enhancement` | New capability or improvement. Applied by the feature request form and the skill-submission template. |
| `documentation` | Docs are wrong, missing, or unclear. Applied by the documentation form. |
| `question` | A usage question. Prefer GitHub Discussions. |
| `dependencies` | Dependency update. |
| `javascript` | Change to JavaScript dependencies or code (applied with `dependencies` by Dependabot). |
| `good first issue` | Small, well-scoped, suitable for a new contributor. |
| `help wanted` | The maintainer would welcome a contribution. |
| `duplicate` | Already tracked elsewhere; closed with a link. |
| `invalid` | Not a problem with this project. |
| `wontfix` | Out of scope or declined; closed with a reason. |

Proposed additions (not created yet; the maintainer adds them if triage volume needs them): `needs-info` (waiting on the reporter), `skill` (skill packages and the skill catalog), `security-hardening` (non-sensitive hardening work; real vulnerabilities go through private reporting, never a public label).

## Related documents

- [`CONTRIBUTING.md`](CONTRIBUTING.md): how to propose changes
- [`SUPPORT.md`](SUPPORT.md): where to ask for help and what response to expect
- [`SECURITY.md`](SECURITY.md): how to report a vulnerability privately
- [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md): expected behavior in project spaces (Contributor Covenant 2.1)
- [`DCO.md`](DCO.md): the sign-off text
- [`docs/ops/release-notes-template.md`](docs/ops/release-notes-template.md): how release notes are written from the release evidence bundle
