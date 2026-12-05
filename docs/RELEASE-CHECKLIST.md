# Release policy and checklist (maintainers)

This is the release policy for the `agentic-swe/agentic-swe` pack: how versions are chosen, the order of a release, who does each step, and the evidence each release carries. [`PUBLISHING.md`](PUBLISHING.md) describes the install channels; where the two differ, this file wins.

## Who does what

| Step | Agent or maintainer tooling | Founder |
|---|---|---|
| Version bump, CHANGELOG section, release PR | Prepares, opens the PR, merges it through the normal PR loop | Reviews when asked |
| Evidence bundle (`npm run release:prepare`) | Runs it on the merged release commit | — |
| GitHub release | Creates an **unpublished draft** only: `gh release create <tag> --draft --target <sha>` | Reviews the draft and clicks **Publish**, which creates the tag |
| npm | Never runs `npm publish`, `npm dist-tag`, `npm deprecate`, or `npm unpublish` | Approves the trusted-publishing workflow run in the protected environment |
| Rollback | Prepares the steps | Runs anything that changes a published release or an npm dist-tag |

Agents and scripts never create or push a git tag (`git tag`, `git push --tags`, API ref create) and never publish a release (`--draft=false`, UI, or API). The tag exists only after the founder clicks Publish.

## Versioning

The pack follows [Semantic Versioning 2.0.0](https://semver.org/spec/v2.0.0.html). Tags are `vMAJOR.MINOR.PATCH`, and release candidates are `vMAJOR.MINOR.PATCH-rc.N` (N starts at 1). No other pre-release labels are used.

- **MAJOR:** something that worked with the previous release can stop working without a code change on the user's side. Examples: raising the Node.js floor, removing or renaming a CLI command, flag, or file the CLI reads, a gate that now refuses a transition it used to allow, a storage format change that needs a migration, removing a dependency that users loaded.
- **MINOR:** new commands, flags, skills, subagents, or hooks that leave existing behavior alone.
- **PATCH:** fixes and docs that keep the interface unchanged.

`package.json`, `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`, `.cursor-plugin/plugin.json`, and `gemini-extension.json` always carry the same version (`npm run version:check`). The version bump belongs to the release PR, not to feature PRs.

### Why the next release is 4.0.0

Three changes in CHANGELOG `[Unreleased]` since `v3.4.0` are breaking for consumers:

| Change | What breaks | CHANGELOG entry | Source |
|---|---|---|---|
| Node.js floor `>=22.13` (3.4.0 declared `>=18`) | Installs and runs on Node 18, 20, and 22.0–22.12 are refused by `install.sh`, `install.ps1`, and `agentic-swe doctor` | Changed: "Node.js 22.13 is the minimum supported version" | ADR-002, ADR-004b; #117, #167, #175 |
| `approval-wait` needs a human approval record | `work transition` out of `approval-wait` fails with `HUMAN_APPROVAL_REQUIRED` unless `agentic-swe work approve` wrote `approval-record.json`; scripts that auto-completed work items stop working | Changed: "`approval-wait` exits need a human record" | `scripts/lib/approval/human-approval.cjs` |
| Memory store moves from `sql.js` to `node:sqlite` | The `sql.js` dependency is gone; an existing `.agentic-swe/memory.sqlite` is backed up and migrated on first open, and an unknown store engine is refused | Changed: "Memory store uses the built-in `node:sqlite`" | ADR-004b; #167, #195 |

## Release sequence

The 4.0.0 release goes out in this order. Later releases use the same order; a patch release may skip the release candidate when the founder says so.

1. **Release PR for `4.0.0-rc.1`.** `npm run version:bump -- 4.0.0-rc.1` (or `bash scripts/bump-version.sh bump 4.0.0-rc.1`), move the `[Unreleased]` entries into a `## [4.0.0-rc.1] - <date>` section, and merge through the normal PR loop.
2. **Evidence bundle.** On a clean checkout of the merged commit, run `npm run release:prepare -- --tag v4.0.0-rc.1`. It must print `READY` and exit 0. See [Evidence bundle](#evidence-bundle).
3. **Draft pre-release.** The agent creates the draft from the bundle directory:

   ```bash
   gh release create v4.0.0-rc.1 --draft --prerelease --target <commit sha from release-evidence.json> \
     --title "Agentic SWE v4.0.0-rc.1" --notes-file RELEASE-NOTES.md \
     agentic-swe-v4.0.0-rc.1.tar.gz agentic-swe-v4.0.0-rc.1.zip SHA256SUMS release-evidence.json
   ```

4. **Founder publishes rc.1.** The founder checks the draft (target commit, notes, assets, checksums) and clicks Publish. GitHub creates the `v4.0.0-rc.1` tag at the target commit.
5. **npm `next`.** The trusted-publishing workflow publishes `4.0.0-rc.1` with provenance under the npm dist-tag `next`. The founder approves the run. *Planned — the workflow is not in the repo yet; until it lands, nothing is published to npm.*
6. **Rehearsal against rc.1.** Rollback rehearsal (install rc.1, install the previous tag by ref and checksum, `doctor` green both ways) and the install harness run against the published rc.1. Fixes go into `rc.2` and repeat steps 1–6.
7. **Final `4.0.0`.** Repeat steps 1–4 with `4.0.0` (no `--prerelease`); the npm workflow publishes under `latest`.

## Evidence bundle

`npm run release:prepare` runs [`scripts/release-prepare.cjs`](../scripts/release-prepare.cjs) in dry-run mode. It only reads the repository and writes files; it never creates tags or releases and never publishes to npm.

```bash
npm run release:prepare -- --tag v4.0.0-rc.1            # output in a fresh temp dir
npm run release:prepare -- --tag v4.0.0-rc.1 --out DIR  # DIR empty, outside the repo or git-ignored
npm run release:prepare -- --json                        # evidence JSON on stdout
```

Without `--tag` it uses `v<package.json version>`.

**It refuses to start** (exit 1, nothing written) when the working tree has modified, staged, or untracked files, when `CHANGELOG.md`, its `[Unreleased]` entries, or the `package.json` version are missing, when the tag is not `vX.Y.Z` or `vX.Y.Z-rc.N`, or when `--out` is not empty or is an unignored path inside the repo.

**It runs the checks itself.** `npm test` and `npm run verify` run at the commit being archived, with a minimal child environment and no shell, so the counts belong to that commit rather than to an earlier run. A failure is not hidden: the bundle is still written with `status: "NOT_READY"`, the blocker codes appear at the top of the notes, and the command exits 1. Other blockers: the tag already exists locally, the tag does not match the `package.json` version, the checks changed the working tree or `HEAD`, or `refs/tags` changed during the run.

| File | Contents |
|---|---|
| `RELEASE-NOTES.md` | Draft notes: the `[Unreleased]` entries, commit SHA, test counts, verify result, tool versions, checksums |
| `release-evidence.json` | Status, blockers, tag, version, npm dist-tag (`next` for rc, `latest` otherwise), commit and tree SHA, `npm test` exit code and counts (tests/pass/fail/skipped/cancelled/todo), `npm run verify` exit code, archive names, sizes and SHA-256, `tags_unchanged`, node/git/zlib versions |
| `agentic-swe-<tag>.tar.gz`, `agentic-swe-<tag>.zip` | `git archive` of the commit, prefix `agentic-swe-<version>/` |
| `SHA256SUMS` | SHA-256 of both archives, in `shasum -a 256 -c` format |
| `npm-test.log`, `npm-verify.log` | Full output of the two checks, with secrets redacted |

Run on the release commit of `main`. Before the release PR bumps the version, a run on `main` reports `TAG_EXISTS` (the default tag is the last release) or `TAG_VERSION_MISMATCH` (with `--tag` for the next version); both are expected there.

## SHA256SUMS and checksums

The archives are built locally from the commit and attached to the draft release together with `SHA256SUMS`. For the same commit, git version, and Node.js zlib version, the archive bytes and checksums are identical; the tool versions are recorded in the evidence. Check a download with:

```bash
shasum -a 256 -c SHA256SUMS    # macOS
sha256sum -c SHA256SUMS        # Linux
```

GitHub's automatic "Source code" archives are separate files and are not covered by `SHA256SUMS`. *Planned:* installers default to the latest release tag with a per-release `DEFAULT_SHA256`, and installing `main` needs an explicit `AGENTIC_SWE_REF=main` and keeps the unverified-download warning. Until that change lands, the installer default is still `main` (see [PUBLISHING.md](PUBLISHING.md#verified-installs)).

## Rollback

*Planned:* a rollback runbook and a rehearsal record against rc.1 (step 6 above). Until then, the options are:

- **Install:** users pin the previous release by ref and checksum, for example `AGENTIC_SWE_REF=v3.4.0 AGENTIC_SWE_SHA256=<sha256> bash install.sh` (see [PUBLISHING.md](PUBLISHING.md#verified-installs)).
- **Claude Code marketplace:** users pin `agentic-swe@<previous version>`.
- **GitHub release and npm dist-tags:** founder only. The founder edits or deletes a published release and moves an npm dist-tag back to the previous version. Agents prepare the exact commands and do not run them.

## Checklist

Release PR:

- [ ] Version chosen by the rules above; CHANGELOG `[Unreleased]` entries moved into the new version section
- [ ] README version badge matches the new version (`test/readme-version-badge.test.js`)
- [ ] `npm run version:check`, `npm run verify`, and `npm test` green
- [ ] Release PR merged with required checks `test (22)` and `main-merge-source` green

Evidence and draft:

- [ ] `npm run release:prepare -- --tag <tag>` on a clean checkout of the merged commit prints `READY`
- [ ] Test counts and verify result in `release-evidence.json` match the CI run for that commit
- [ ] `shasum -a 256 -c SHA256SUMS` passes in the bundle directory
- [ ] Draft release created with `--draft` (and `--prerelease` for an rc), `--target` = commit SHA from the evidence, notes from `RELEASE-NOTES.md`, both archives + `SHA256SUMS` + `release-evidence.json` attached

Founder:

- [ ] Draft reviewed; **Publish** clicked (this creates the tag)
- [ ] npm trusted-publishing run approved (`next` for rc, `latest` for final) — once the workflow exists
- [ ] For an rc: rollback rehearsal and install harness run against it before the final tag
