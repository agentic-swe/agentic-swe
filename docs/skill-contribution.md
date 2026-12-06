# Skill contribution workflow (AE-028a / AE-028b / AE-044d)

External fork-PR submission, DCO 1.1 sign-off, automated validation, human-gated merge, and governed publication (PD-36). AI-assisted review stays optional and off by default (PD-9: no paid LLM).

New to writing skills? The [skill authoring tutorial](skill-authoring-tutorial.md) builds one from scratch: scaffold, lint, contribution check, and a publish into a local registry.

## Status (PD-36)

| Capability | Status |
|---|---|
| Issue / PR templates for skill submission | Available |
| Local + CI validation (manifest, digest, contract tests) | Available (`npm run verify` / `npm test`) |
| DCO 1.1 (`Signed-off-by` on each commit) | Required — attestation (not crypto); [`DCO.md`](../DCO.md); CI `dco-check --require-commits` on PR ranges; merge queue N/A |
| External contributor → governed skill publish | Available — human approval record required; no silent private→public (§16) |
| Private reports of malicious or vulnerable skills | Available — GitHub private vulnerability reporting ([below](#reporting-a-malicious-or-vulnerable-skill)) |
| Skill revocation | Available as a library function (`revokeSkill`); no CLI command yet ([below](#revoking-a-skill)) |

## Rules for contributing a skill

These rules apply to anyone who sends a skill to this repository.

- **Who reviews.** The project has one maintainer, Suraj Gupta ([@surajSFDC](https://github.com/surajSFDC)). He reviews every skill pull request and is the only person who can merge or publish one ([`GOVERNANCE.md`](../GOVERNANCE.md#maintainer)). Triage is best effort, usually within about a week. There is no service-level agreement.
- **Required checks.** A pull request can merge only when the required checks `test (22)` and `main-merge-source` pass on a branch that is up to date with `main`. `test (22)` runs `npm run verify` (which includes the contribution validator), `npm test`, and the DCO check.
- **DCO sign-off.** Every commit needs a `Signed-off-by:` line whose email matches the commit author (`git commit -s`). This is the [Developer Certificate of Origin 1.1](../DCO.md). There is no CLA.
- **Package rules.** A skill is a `SKILL.md` plus a `manifest.json` whose content digest matches the `SKILL.md` body. Install scripts are not allowed. See [Package requirements](#package-requirements).
- **Only `third-party` skills go through external publication.** The external publish path accepts `provenance.origin` set to `third-party` and nothing else. Any other origin is refused with `ORIGIN_NOT_ALLOWED`. Do not submit skills built from private or organizational knowledge.
- **Publishing needs a verified approval.** Merging a pull request does not publish a skill. The maintainer publishes it as a separate step, with an `approval_ref` (the merged pull request, or a human-approved work item) that is checked before anything is written. See [Governed publication](#governed-publication-maintainer). The public catalog shows that reference only if it is verified again when the catalog is generated ([catalog provenance](catalog/skills.md#provenance)).
- **Conduct.** The [Code of Conduct](../CODE_OF_CONDUCT.md) applies to skill pull requests and reviews.

## Reporting a malicious or vulnerable skill

A skill is code and instructions that agents run. If you think a skill in this repository (a first-party library skill or a merged third-party skill) runs harmful commands, sends data where it should not, carries prompt-injection text, or has a vulnerability, report it privately:

1. Use GitHub private vulnerability reporting, which is enabled for this repository. Open the repository's **Security** tab and choose **Report a vulnerability**. This opens a private security advisory that only you and the maintainer can see.
2. Do not put the details in a public issue, pull request, or discussion. If the **Report a vulnerability** button is not available, use the fallback in [`SECURITY.md`](../SECURITY.md#reporting-a-vulnerability).

The project has no security email address. Use the private advisory.

Please include:

- the skill name and version, and its content digest from the catalog ([`catalog/skills.json`](catalog/skills.json));
- what the skill does that it should not, and how to reproduce it;
- whether you have shared the report anywhere else.

The maintainer handles the report under the [incident response runbook](ops/incident-response.md): he sets a severity, contains the problem (usually by revoking the skill, below), and publishes a GitHub security advisory. The goal is to acknowledge a report within about a week. This is best effort, not a guarantee.

## Revoking a skill

When a skill version is found to be malicious or vulnerable, the maintainer revokes it:

- **Registry skill.** `revokeSkill` in `scripts/lib/skills/skill-registry.cjs` does the work. It is a library function; there is no CLI command for it yet. It marks the version `revoked` in the registry index, adds it to the revocation list (`skills-revocation.json`), marks shared installs of that version as revoked, and records the revoke in the registry audit log. A revoked version cannot be installed again.
- **Catalog.** The next catalog build (`node scripts/skill-catalog.cjs --registry <dir>`) lists that version as `revoked`. If every version of a skill is revoked, the skill's state is `revoked` and it has no current version. Revoked versions stay listed so people can see what to remove, and their content digest is still checked.
- **First-party library skill.** The maintainer removes it from the library by pull request, so it drops out of the committed catalog in [`docs/catalog/`](catalog/skills.md). A registry revocation of a first-party version also shows it as `revoked` in a catalog built with `--registry`.
- **Copies elsewhere.** There is no central hosted registry, and the pack cannot reach skills already copied to other machines. Anyone who copied a skill has to remove it. The security advisory lists the affected versions and digests and says what to do.

## End-to-end path

1. Fork → clone → branch.
2. Add skill package (`SKILL.md` + `manifest.json` + optional `contract.test.js`).
3. Commit with `git commit -s` (DCO trailer must match author email — attestation, not a cryptographic signature).
4. Open PR with [`.github/PULL_REQUEST_TEMPLATE/skill.md`](../.github/PULL_REQUEST_TEMPLATE/skill.md).
5. CI (`test (22)`): verify (contribution self-check) + tests + **DCO check** (`--require-commits`) on `base_sha..head_sha` (commits already on `main` are not re-checked; empty ranges fail closed). Merge Queue is not enabled, so there is no `merge_group` DCO pass.
6. Human review on GitHub; optional worklog receipt.
7. Maintainer squash-merge under FD-B.
8. Maintainer runs governed publish with `--actor` + `--approval-ref` (verified: merged PR URL or `work:` approval record) and matching digest.

## Templates (linked)

| Template | Path |
|---|---|
| Contributing (skills + DCO) | [`CONTRIBUTING.md`](../CONTRIBUTING.md) |
| DCO 1.1 text | [`DCO.md`](../DCO.md) |
| Skill submission issue | [`.github/ISSUE_TEMPLATE/skill_submission.md`](../.github/ISSUE_TEMPLATE/skill_submission.md) |
| Skill pull request | [`.github/PULL_REQUEST_TEMPLATE/skill.md`](../.github/PULL_REQUEST_TEMPLATE/skill.md) |
| Default PR template | [`.github/PULL_REQUEST_TEMPLATE.md`](../.github/PULL_REQUEST_TEMPLATE.md) |

When opening a skill PR on GitHub, choose the **skill** PR template (or append `?template=skill.md` to the compare URL).

## Package requirements

A contribution directory must contain:

1. **`SKILL.md`** — YAML frontmatter with `name` matching the directory name (`^[a-z0-9-]{1,64}$`).
2. **`manifest.json`** — ADR-010 [`schemas/skill-manifest.schema.json`](../schemas/skill-manifest.schema.json). Required fields include name, version, description, inputs, outputs, dependencies, permissions, runtime, compatibility, validation, provenance, maintainer.
3. **`manifest.digest`** — sha256 hex of the SKILL.md **body** (after frontmatter). Blank or missing digests fail closed. Body changes without updating the digest fail `DIGEST_MISMATCH`.
4. **`contract.test.js`** (optional) — when present, must pass under `node --test`.

Banned: `postinstall.js` / `install.js` / `preinstall.js`, and `package.json` with `scripts` (same supply-chain rule as registry install).

For external publication, set `provenance.origin` to a public-safe value such as `third-party`. Origins that mark private/org knowledge (`private`, `org`, `org-private`, `internal`, `confidential`) are **refused** at publish time (§16).

### Compute a digest

```bash
node -e "
const fs = require('fs');
const { digestSkillBody } = require('./scripts/lib/skills/skill-integrity.cjs');
console.log(digestSkillBody(fs.readFileSync('path/to/SKILL.md', 'utf8')));
"
```

Put the hex string in `manifest.json` as `"digest"`.

## Validation CLI

```bash
# One or more contribution directories
node scripts/skill-contribution-validate.cjs path/to/my-skill

# Machine-readable
node scripts/skill-contribution-validate.cjs --json path/to/my-skill

# CI self-check: good fixture passes; deliberately broken fixtures fail
node scripts/skill-contribution-validate.cjs --self-check
```

`npm run verify` runs `--self-check` so the required GitHub check **`test (22)`** shows pass/fail lines for each fixture (`skill-contribution-validate: PASS|FAIL …` plus per-check rows). Unit coverage lives in `test/skill-contribution-validate.test.js` (also under `npm test`).

## DCO CLI

```bash
# Against the PR base (CI uses pull_request.base.sha..head.sha)
node scripts/dco-check.cjs <base>..<head>

# Machine-readable
node scripts/dco-check.cjs --json <base>..<head>
```

Fails if any non-merge commit lacks a `Signed-off-by:` trailer whose email matches that commit's author email (case-insensitive). Output lines start with `dco-check: PASS|FAIL`.

## Governed publication (maintainer)

```bash
node scripts/skill-external-publish.cjs \
  --registry /path/to/local-registry \
  --source path/to/my-skill \
  --actor maintainer:<id> \
  --approval-ref https://github.com/<owner>/<repo>/pull/123 \
  --expected-digest <sha256>
```

`--approval-ref` is verified before anything is written (M3-F5):

| Form | Verified as |
|---|---|
| `https://github.com/<owner>/<repo>/pull/<n>` or `<owner>/<repo>#<n>` | PR is merged into the repository's default branch (`merged: true`, `merged_at`, `merged_by`, `base.ref` = default branch), read with a token from `AGENTIC_SWE_GITHUB_TOKEN` / `GITHUB_TOKEN` / `GH_TOKEN` |
| `work:<path to .worklogs/<id>>` | `approval-record.json` written by `work approve` with decision `approved` and a `user:` actor; work item `completed` with `approvals.pr_approved`; record matches `approvals.last_decision`; journal integrity `verified` |

Bare `PR#123` or numbers name no repository and are refused. There is no unauthenticated fallback: without a token a GitHub reference is refused, not assumed approved. A local `work:` record is as trustworthy as the local journal — the hash chain is tamper-evident, not signed.

| Gate | Code when refused |
|---|---|
| Blank / missing actor | `ACTOR_REQUIRED` |
| Blank / missing approval reference | `APPROVAL_REQUIRED` |
| Reference not in a verifiable form | `APPROVAL_REF_UNRECOGNIZED` |
| PR not merged / not found; record not approved, not completed, or journal not verified | `APPROVAL_REF_INVALID` |
| GitHub reference without a read token, or GitHub unreachable | `APPROVAL_REF_UNVERIFIABLE` |
| Blank package digest | `DIGEST_MISSING` |
| `--expected-digest` blank | `DIGEST_EXPECTED_BLANK` |
| Digest mismatch | `DIGEST_MISMATCH` |
| Origin not on external allowlist (`third-party` only) | `ORIGIN_NOT_ALLOWED` |

Success records the publish in the local registry audit log with `approval_ref`, immutable version + digest, and tag ref `skill/<name>/v<semver>` (PD-30). This CLI does **not** push remotes or create GitHub Releases.

## Fixtures

Under `test/fixtures/skill-contribution/`:

- `good/contrib-good-example` — must pass validation
- `broken-digest`, `broken-manifest`, `blank-digest`, `corrupt-manifest`, `missing-skill-md`, `broken-contract` — must fail

Under `test/fixtures/skill-external-contribution/`:

- `good/contrib-external-example` — third-party origin; used by the offline dry-run path
- Commit-message fixtures for DCO unit tests (signed / unsigned / email mismatch)

## Reviewer notes — reading CI

1. Open the PR check **`test (22)`** → job log.
2. **Contribution validator:** search for `skill-contribution-validate:` (`PASS`/`FAIL` + per-check rows). Also emitted during `npm run verify`.
3. **DCO:** search for `dco-check:` (`PASS`/`FAIL`, checked/skipped counts, failing SHAs, including `DCO_EMPTY_RANGE`). Only runs on `pull_request` events (`--require-commits`); merge queue is not enabled.
4. Record the decision with a **GitHub review** (Approve / Request changes). An optional worklog receipt may link the PR; it does not replace the review.
5. Merge still follows FD-B / CODEOWNERS on `main`. Publication after merge is a separate maintainer step with `--approval-ref`.
