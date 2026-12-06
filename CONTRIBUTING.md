# Contributing to Agentic SWE

Thanks for your interest. This document covers how to propose changes to the **pack repository** (CI, skills, docs, pipeline). Downstream projects that *install* the pack follow their own Git process.

| Topic | Where |
|-------|-------|
| Expected behavior | [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md) (Contributor Covenant 2.1) |
| Who reviews and merges, how issues are triaged | [`GOVERNANCE.md`](GOVERNANCE.md) |
| Where to ask for help | [`SUPPORT.md`](SUPPORT.md) · [GitHub Discussions](https://github.com/agentic-swe/agentic-swe/discussions) |
| Reporting a vulnerability (privately, not in an issue) | [`SECURITY.md`](SECURITY.md) |
| Branch names and maintainer settings | [`docs/branch-workflow.md`](docs/branch-workflow.md) |
| Skill packages | [`docs/skill-contribution.md`](docs/skill-contribution.md) |

Issue templates: [bug](.github/ISSUE_TEMPLATE/bug_report.yml) · [feature](.github/ISSUE_TEMPLATE/feature_request.yml) · [documentation](.github/ISSUE_TEMPLATE/docs_report.yml) · [skill submission](.github/ISSUE_TEMPLATE/skill_submission.md). Questions and ideas go to Discussions; [`SUPPORT.md`](SUPPORT.md) lists every channel.  
PR templates: [default](.github/PULL_REQUEST_TEMPLATE.md) · [skill](.github/PULL_REQUEST_TEMPLATE/skill.md).

## Before you start

1. Use Node.js **22.13 or later** (`engines.node` in `package.json`).
2. For a large change, open an issue or a Discussion first so the approach can be agreed before you write it.
3. Every commit needs a DCO sign-off (`git commit -s`). See [Developer Certificate of Origin](#developer-certificate-of-origin-pd-36) below.

## Branch and pull request workflow

1. **Fork** `agentic-swe/agentic-swe` and clone your fork. Add the upstream remote:

   ```bash
   git remote add upstream https://github.com/agentic-swe/agentic-swe.git
   ```

2. **Set your commit identity in the clone.** The email you commit with is the email your sign-off must carry:

   ```bash
   git config user.name "Your Name"
   git config user.email you@example.com
   ```

3. **Branch from the latest `main`** with one of the prefixes in [`docs/branch-workflow.md`](docs/branch-workflow.md) (`feature/`, `bugfix/`, `chore/`, `hotfix/`):

   ```bash
   git fetch upstream
   git checkout -b feature/my-change upstream/main
   ```

4. **Install and check** before every push:

   ```bash
   npm ci
   npm run verify
   npm test
   ```

   If `~/.npmrc` points at a private mirror, set `npm_config_registry=https://registry.npmjs.org/` (see [`docs/PUBLISHING.md`](docs/PUBLISHING.md#local-install--registry-e7)).

5. **Commit with a sign-off**: `git commit -s -m "feat(scope): summary"`.
6. **Push to your fork** and open a pull request against `agentic-swe/agentic-swe` `main`, using the [PR template](.github/PULL_REQUEST_TEMPLATE.md).
7. **Required checks** are `test (22)` (runs `npm run verify`, `npm test`, and the DCO check on your PR commits) and `main-merge-source`. On a first contribution from a fork, GitHub may hold CI until a maintainer approves the run.
8. **If `main` moves**, bring your branch up to date with `git merge upstream/main` and push again.
9. **Review and merge**: the maintainer reviews and squash-merges ([`GOVERNANCE.md`](GOVERNANCE.md)). Pull requests written by AI agents follow the same rules ([`GOVERNANCE.md`](GOVERNANCE.md#pull-requests-written-by-ai-agents)).

## Developer Certificate of Origin (PD-36)

This project uses **DCO 1.1** (no CLA). By signing off you certify the statements in [`DCO.md`](DCO.md) (also at https://developercertificate.org/).

Sign-off is a **contributor attestation**, not a cryptographic signature. CI checks the trailer and the author email only; it does not verify keys or prove identity beyond that match.

```bash
git commit -s -m "feat(skills): add my-skill"
# -s appends a trailer built from git config user.name / user.email:
# Signed-off-by: Your Name <you@example.com>
```

### What the check enforces

CI runs `node scripts/dco-check.cjs --require-commits <base>..<head>` on the pull request's commit range inside `test (22)`. For each commit in that range:

- A non-merge commit must have at least one `Signed-off-by: Name <email>` trailer.
- **The sign-off email must match the commit author email.** The comparison ignores case. The name is not compared. Extra trailers are fine as long as one email matches.
- A commit with a blank author email fails.
- Merge commits (two or more parents) are skipped, so `git merge upstream/main` does not need a sign-off of its own.
- A pull request range with **zero** non-merge commits fails closed instead of passing.

Commits already on `main` are not re-checked. Merge Queue is not enabled on this repository, so the check does not run on `merge_group` events ([`DCO.md`](DCO.md)).

### Failure codes

| Code | Meaning | Fix |
|------|---------|-----|
| `DCO_MISSING` | The commit has no `Signed-off-by:` trailer | Amend with `-s` (below) |
| `DCO_EMAIL_MISMATCH` | No sign-off email matches the author email | Set `git config user.email` to the author email you want, then amend with `--reset-author -s` |
| `AUTHOR_EMAIL_BLANK` | The commit author email is empty | Set `git config user.email`, then amend with `--reset-author -s` |
| `DCO_EMPTY_RANGE` | The PR range has no non-merge commits to check | Push at least one signed commit |
| `RANGE_BLANK`, `RANGE_INVALID` | The range argument is missing or not `base..head` (local use) | Pass a range such as `upstream/main..HEAD` |
| `GIT_SPAWN_FAILED`, `GIT_LOG_FAILED`, `GIT_LOG_PARSE` | `git log` could not run or its output could not be read | Check that `git` is on `PATH` and both ends of the range exist (`git fetch upstream`) |

### Check and fix locally

```bash
# Check every commit on your branch:
node scripts/dco-check.cjs upstream/main..HEAD

# Fix the latest commit:
git commit --amend --no-edit -s

# Fix the latest commit when the author email was wrong or blank:
git commit --amend --no-edit --reset-author -s

# Fix every commit on the branch (rewrites history on your fork branch only):
git rebase --signoff upstream/main
git push --force-with-lease origin HEAD
```

`git rebase --signoff` signs with your current `user.email`; it does not change the author, so commits authored under another email still need `--reset-author`.

## Skill contributions (AE-028a / AE-028b)

External contributors submit skills through the same fork → PR path. Automated validation and DCO run in CI; a human reviews and merges; a maintainer then publishes through the governed path (human approval record required). There is no silent private→public promote (§16).

The full guide — package layout, manifest fields, digest computation, reviewer tips, and publication gates — is [`docs/skill-contribution.md`](docs/skill-contribution.md). In short:

1. Add a skill package on a topic branch and open a PR with the [skill PR template](.github/PULL_REQUEST_TEMPLATE/skill.md).
2. Validate locally:

   ```bash
   node scripts/skill-contribution-validate.cjs path/to/my-skill
   # Fixture self-check (also part of npm run verify):
   node scripts/skill-contribution-validate.cjs --self-check
   ```

3. `test (22)` runs `npm run verify` (including the skill-contribution self-check), `npm test`, and the DCO check.
4. After human review and squash-merge, a maintainer publishes with an approval reference the CLI verifies (the merged PR URL with a GitHub read token, or `work:<.worklogs/<id>>` for a human-approved, completed work item):

```bash
node scripts/skill-external-publish.cjs \
  --registry /path/to/local-registry \
  --source path/to/my-skill \
  --actor maintainer:<id> \
  --approval-ref https://github.com/agentic-swe/agentic-swe/pull/123 \
  --expected-digest <sha256-from-manifest>
```

Publication refuses blank actor/approval, references it cannot verify (bare `PR#123`, no token, PR not merged into the default branch), digest mismatch, and `provenance.origin` values that mark private/org knowledge. Versions are immutable; the tag convention is `skill/<name>/v<semver>` (PD-30). No signing service.

## Code contributions

- Prefer small, reviewable PRs with tests that fail without the change.
- Respect `config/layers.json` (zero dependency cycles; no `service → runtime`).
- No `shell: true`; child processes use argv + minimal env patterns already in the pack.
- Do not commit `.worklogs/`, `bench/results/*.json`, or `test/_tmp-*`.

## Documentation contributions

- Public text (README, docs index, CHANGELOG, plugin manifests) is checked by `node scripts/claims-lint.cjs` against [`docs/claims-register.md`](docs/claims-register.md). A new capability statement needs a register entry that points at its evidence.
- Keep relative links and `#anchors` valid; tests check the contribution and community docs.

## License

Contributions are under the [MIT](LICENSE) license of this repository. Skill contribution legal terms for external authors are the DCO 1.1 (PD-36); no CLA.
