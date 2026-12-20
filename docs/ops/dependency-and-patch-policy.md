# Dependency and security-patch policy

How dependency updates and security patches reach `main` in `agentic-swe/agentic-swe`. Authority: PD-72 (DCO strict; Dependabot bumps are redone as signed human commits), PD-71 (founder is the sole maintainer, best effort), PD-8b (Dependabot alerts and security updates on). Incidents caused by a vulnerable dependency also follow [`incident-response.md`](incident-response.md); vulnerabilities in this project's own code are reported as described in [`SECURITY.md`](../../SECURITY.md).

## Who decides

The founder is the only maintainer and decides anything that changes what the pack depends on or how dependency automation works:

- adding or removing a dependency, a major-version bump, or a new or changed `overrides` entry in `package.json`;
- dismissing a Dependabot alert, or changing Dependabot repository settings or [`.github/dependabot.yml`](../../.github/dependabot.yml) (the founder approved the current file in PD-75);
- what to do when an advisory has no fixed version (see [No fixed version](#no-fixed-version)).

A maintainer or an agent working under the normal PR loop (fork → PR → required checks → squash merge) may prepare and merge a patch or minor bump of an existing dependency by following [Redoing a Dependabot pull request](#redoing-a-dependabot-pull-request). Everything else goes to the founder as a question or a draft PR.

## What is in scope

| Manifest | Lockfile | What it is | Updated? |
|---|---|---|---|
| `package.json` `dependencies` (`ajv`, `minimatch`) and `overrides` | `package-lock.json` | Runtime dependencies installed by `install.sh`, `install.ps1`, and npm | Yes; checked by the CI audit gate |
| `package.json` `devDependencies` (`ws`) | `package-lock.json` | Used by tests only | Yes |
| `agents/plugin-runtime/brainstorm-server/package.json` (`chokidar`, `ws`) | its own `package-lock.json` | Optional local brainstorm server; not part of the root install | Yes; tested separately (below) |
| `bench/corpus/*/repo/package.json`, `bench/tasks/*/repo/package.json`, `test/fixtures/**/package.json` | none | Frozen benchmark and test fixtures; never installed | **No.** A change would alter recorded fixtures. `.github/dependabot.yml` ignores every dependency in these directories. Alerts for these paths go to the founder to dismiss |

`examples/golden-path-demo/package.json` and `integrations/vscode/package.json` declare no dependencies, so there is nothing to update; they are not listed in `.github/dependabot.yml`. `test/dependabot-config.test.js` fails if either gains a dependency or a new manifest appears outside the table above.

## What runs automatically

- **Dependabot alerts and Dependabot security updates** are enabled in the repository settings.
- **[`.github/dependabot.yml`](../../.github/dependabot.yml)** (approved in PD-75) turns routine version updates off: the npm entries for `/` and `/agents/plugin-runtime/brainstorm-server` set `open-pull-requests-limit: 0`, so Dependabot opens pull requests only for security updates. That limit does not apply to security updates, which have their own fixed limit. A third npm entry covers the fixture directories (`/bench/corpus/*/repo`, `/bench/tasks/*/repo`, `/test/fixtures/**`) and ignores every dependency there, so Dependabot opens no pull requests for them, security updates included. No other ecosystem is configured. `test/dependabot-config.test.js` fails if a limit is not 0, another ecosystem appears, or the fixture ignore is removed.
- **CI audit gate:** the required `test (22)` job runs `npm audit --omit=dev --audit-level=high` on the root package ([`.github/workflows/ci.yml`](../../.github/workflows/ci.yml)). A high or critical advisory in a runtime dependency fails every PR until it is fixed. The gate has no allowlist and does not cover `devDependencies` or the brainstorm server, so those are checked by hand when you update them (below).

## DCO stays strict

Every commit in a pull request must carry a `Signed-off-by:` trailer that matches the commit author ([`CONTRIBUTING.md`](../../CONTRIBUTING.md#developer-certificate-of-origin-pd-36), [`DCO.md`](../../DCO.md)). `scripts/dco-check.cjs` treats Dependabot's commits like everyone else's: they fail with `DCO_MISSING` or `DCO_EMAIL_MISMATCH`, so a Dependabot pull request is never merged as is. There is no bot exemption and none is planned (PD-72). Instead, a human redoes the change as their own signed commit.

## Redoing a Dependabot pull request

Precedents: [#118](https://github.com/agentic-swe/agentic-swe/pull/118) was replaced by [#225](https://github.com/agentic-swe/agentic-swe/pull/225), and [#226](https://github.com/agentic-swe/agentic-swe/pull/226) by [#235](https://github.com/agentic-swe/agentic-swe/pull/235).

1. **Read the bot PR.** Note the package, the old and new versions, the directory, the head branch name, and whether the release notes mention breaking changes. A major bump or a new dependency stops here and goes to the founder.

   ```bash
   N=<bot PR number>
   gh pr view "$N" --repo agentic-swe/agentic-swe --json title,headRefName,files,body
   gh pr diff "$N" --repo agentic-swe/agentic-swe > "/tmp/dependabot-$N.diff"
   ```

2. **Make the same change on a fresh branch from `origin/main`**, then check that the staged diff matches the bot's diff:

   ```bash
   git apply --index "/tmp/dependabot-$N.diff"
   diff <(gh pr diff "$N" --repo agentic-swe/agentic-swe) <(git diff --cached) && echo identical
   ```

   If `main` has changed the same files since the bot opened its PR, the patch will not apply. Make the change with npm instead (`npm install <pkg>@<version> --registry=https://registry.npmjs.org/`, adding `--prefix <directory>` for a sub-package), and explain in the PR body how the result differs from the bot's diff.

3. **Check the lockfile against the registry.**
   - Only the bumped package (and any dependencies the bot also changed) differ in `package-lock.json`.
   - Every `resolved` URL in the changed lockfile starts with `https://registry.npmjs.org/`.
   - For each changed package, `npm view <pkg>@<version> dist.integrity --registry=https://registry.npmjs.org/` equals the lockfile's `integrity` value.
   - `npm ci --registry=https://registry.npmjs.org/` (with `--prefix <directory>` for a sub-package) succeeds. npm checks each downloaded tarball against the lockfile `integrity` and stops on a mismatch.
   - `npm audit signatures` in the same directory reports no invalid signatures.

4. **Run the tests.** Run the full `npm test` and `npm run verify` from the repository root, plus `npm audit --omit=dev --audit-level=high` in every directory you changed. For `agents/plugin-runtime/brainstorm-server`, install its dependencies first (`npm ci --prefix agents/plugin-runtime/brainstorm-server`), so the root `test/brainstorm-server.test.js` runs instead of skipping, then run `npm test --prefix agents/plugin-runtime/brainstorm-server`.

5. **Commit as yourself:** `git commit -s -m "build(deps): bump <pkg> from <old> to <new> in <directory> (replaces #$N)"`. Open the PR through the normal loop. In the body, link the bot PR, say whether the diff is identical, and list the lockfile checks and test counts.

6. **After the replacement merges, close the bot PR** with a link, unless Dependabot has already closed it because `main` now has the version:

   ```bash
   gh pr close "$N" --repo agentic-swe/agentic-swe --comment "Replaced by #<new PR> (signed human commit, PD-72)."
   ```

7. **Delete the Dependabot branch if it is still there.** It was not deleted automatically after #118 or #226 were closed (checked about 2–3 minutes later). Wait about 3 minutes, then:

   ```bash
   B=<headRefName from step 1>
   gh api "repos/agentic-swe/agentic-swe/git/ref/heads/$B" --silent && echo EXISTS || echo 404
   gh api -X DELETE "repos/agentic-swe/agentic-swe/git/refs/heads/$B"    # only if EXISTS
   gh api "repos/agentic-swe/agentic-swe/git/ref/heads/$B" --silent && echo EXISTS || echo 404
   ```

   The branch counts as deleted only when the last command prints `404`.

## Security updates

When a Dependabot alert or security PR appears:

1. **Locate it.** Find which manifest and dependency type it is in, using the table in [What is in scope](#what-is-in-scope). Runtime dependencies and `overrides` come first. A high or critical advisory there also turns the CI audit gate red for everyone.
2. **Fixed version available:** redo the bot PR as above. If there is no bot PR (for example, the advisory is in a transitive dependency), make the smallest change that reaches a fixed version: a patch or minor bump of the direct dependency, or, with founder approval, an `overrides` entry. Then follow steps 2–7.
3. **Fixture paths:** do not edit the frozen manifests. `.github/dependabot.yml` keeps Dependabot from opening pull requests for them, but alerts can still appear. Tell the founder, who dismisses the alert as not used. A failed Dependabot update job for one of these paths (for example `bench/corpus/ritual-version-sync-c/repo` on 2026-12-05, `minimatch`) needs no code change.
4. **Exploited, or affects users:** treat it as an incident ([`incident-response.md`](incident-response.md)). The release and rollback steps are in [`RELEASE-CHECKLIST.md`](../RELEASE-CHECKLIST.md).

### No fixed version

If a high or critical advisory has no fixed version, the founder decides what to do: pin or override to an unaffected version, replace or remove the dependency, or wait and say so in the advisory or the release notes. Agents do not add an audit allowlist, lower `--audit-level`, or remove the audit step to get CI green.

## Timing

Best effort, with **no SLA**. The founder is the only maintainer and handles security work as time allows, aiming for about a week (PD-71). Nothing here promises a fix within a set time. Order of work: high or critical advisories in runtime dependencies, then other runtime advisories, then `devDependencies` and the brainstorm server. Fixture manifests are not updated.

## Records

Each replacement PR links the bot PR it replaces, and the bot PR links back in its closing comment. When an agent does the work, it also records the replacement PR, its merge commit, the test counts, and the branch-deletion result in its worklog.
