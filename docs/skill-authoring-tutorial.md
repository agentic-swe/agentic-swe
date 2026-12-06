# Skill authoring tutorial

This tutorial walks you through building a small skill and checking it the same way CI and the maintainer do. You will:

1. Scaffold a skill package.
2. Compute its digest.
3. Lint it.
4. Run the contribution check.
5. Publish it into a local registry on your machine.

Nothing leaves your machine, and nothing is published anywhere public. When you are ready to send a real skill, [`skill-contribution.md`](skill-contribution.md) covers the pull request, DCO sign-off, and the maintainer's publication step.

CI runs every `bash` block below, in order, and compares the output with the `text` blocks (`test/skill-authoring-tutorial.test.js`). If a command here stops working, that test fails.

## Before you start

You need:

- A clone of this repository with dependencies installed (`npm ci`).
- Node.js 22.13 or later.
- bash.

Run every block in the same terminal, in order, starting from the root of your clone. Later blocks use variables and the working directory set by earlier ones.

## 0. Set up a scratch area

```bash
export PACK="$PWD"
export WORK="$(mktemp -d "${TMPDIR:-/tmp}/skill-tutorial.XXXXXX")"
swe() { node "$PACK/bin/agentic-swe.cjs" "$@"; }
SKILL="$WORK/my-skills/skills/release-notes-check"
```

`PACK` is your clone. `WORK` is a throwaway directory for this tutorial. `swe` runs the CLI from your clone; if you installed the CLI, `agentic-swe` works the same way.

## 1. Scaffold the skill

A skill is a directory named after the skill. The lint tool looks for skills under `<root>/skills/<name>/`, so this tutorial uses `my-skills/skills/release-notes-check/`.

The package has three files:

| File | Purpose |
|---|---|
| `SKILL.md` | What the agent reads: frontmatter plus the instructions. |
| `manifest.json` | Name, version, kind, inputs and outputs, permissions, provenance, and the digest of `SKILL.md`. |
| `contract.test.js` | Optional. A `node --test` file the validator runs. |

Start with `SKILL.md`. The frontmatter `name` must match the directory name, and `metadata.version` must match the manifest version.

```bash
mkdir -p "$SKILL"
cd "$SKILL"
cat > SKILL.md <<'EOF'
---
name: release-notes-check
description: "Check that a pull request updates the release notes when it changes user-facing behavior."
metadata:
  version: "1.0.0"
  eval_status: "unevaluated"
  eval_ref: ""
---
# Release notes check

## When to use

Before opening a pull request that changes user-facing behavior.

## Steps

1. List the user-facing changes in the diff.
2. Check that each one has a line in the release notes.
3. Report any change without a line, with a suggested entry.
EOF
```

Next, write the manifest. A few fields matter for this tutorial:

- `kind: "prompt"` with `permissions: []`. Prompt, phase, and docs skills may have no permissions. Kinds that execute anything must list them.
- `provenance.origin: "third-party"`. The external publish command accepts only this origin.
- `digest` starts empty. You fill it in the next step.

The full field list is in [`schemas/skill-manifest.schema.json`](../schemas/skill-manifest.schema.json).

```bash
cat > manifest.json <<'EOF'
{
  "name": "release-notes-check",
  "version": "1.0.0",
  "description": "Check that a pull request updates the release notes when it changes user-facing behavior.",
  "kind": "prompt",
  "inputs": [{ "name": "diff", "type": "string", "required": true }],
  "outputs": [{ "name": "missing_entries", "type": "string" }],
  "dependencies": [],
  "permissions": [],
  "runtime": { "node": ">=22.0.0" },
  "compatibility": { "pack": "^3.0.0" },
  "validation": { "rules": ["schema", "digest"] },
  "provenance": { "origin": "third-party", "license": "MIT", "authors": ["your-github-handle"] },
  "maintainer": "your-github-handle",
  "digest": ""
}
EOF
```

Finally, add a contract test. The validator runs it with `node --test`, so keep it fast and offline. This one checks that the sections the skill relies on are still there.

```bash
cat > contract.test.js <<'EOF'
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('SKILL.md has the sections the skill relies on', () => {
  const body = fs.readFileSync(path.join(__dirname, 'SKILL.md'), 'utf8');
  assert.match(body, /^## When to use$/m);
  assert.match(body, /^## Steps$/m);
});
EOF
```

## 2. Compute the digest

The digest is the SHA-256 of the `SKILL.md` body, computed by the same function the validator and the registry use. Re-run this block every time you edit `SKILL.md`.

```bash
node -e '
const fs = require("node:fs");
const { digestSkillBody } = require(process.env.PACK + "/scripts/lib/skills/skill-integrity.cjs");
const manifest = JSON.parse(fs.readFileSync("manifest.json", "utf8"));
manifest.digest = digestSkillBody(fs.readFileSync("SKILL.md", "utf8"));
fs.writeFileSync("manifest.json", JSON.stringify(manifest, null, 2) + "\n");
console.log("digest " + manifest.digest);
'
```

```text
digest 243f78c2598a02fa9db051c761fcd1fb32de005aba952cdb7d5a43988e4d8af8
```

If you typed the files exactly as shown, you get the same digest.

## 3. Lint

The lint checks the frontmatter and validates `manifest.json` against the schema.

```bash
node "$PACK/scripts/skill-lint.cjs" --plugin-root "$WORK/my-skills"
```

```text
skill-lint: OK (1 skills, 1 structured manifests)
```

## 4. Run the contribution check

This is the check CI runs on every skill pull request. It covers the directory name, `SKILL.md`, the manifest schema, the digest, install scripts (none allowed), and the contract test.

```bash
node "$PACK/scripts/skill-contribution-validate.cjs" "$SKILL"
```

```text
skill-contribution-validate: PASS $WORK/my-skills/skills/release-notes-check
  check digest: ok (243f78c2598a02fa9db051c761fcd1fb32de005aba952cdb7d5a43988e4d8af8)
  check install_scripts: ok
  check contract_test: ok
```

To see a failure, change the body of a copy without updating its digest:

```bash
mkdir -p "$WORK/broken"
cp -R "$SKILL" "$WORK/broken/"
echo "4. Also check the docs." >> "$WORK/broken/release-notes-check/SKILL.md"
node "$PACK/scripts/skill-contribution-validate.cjs" "$WORK/broken/release-notes-check" || echo "refused, as expected"
```

```text
skill-contribution-validate: FAIL $WORK/broken/release-notes-check
  code: DIGEST_MISMATCH
refused, as expected
```

`npm run verify` also runs the validator's self-check, which proves it still accepts the good fixture and refuses each broken one. You can run it from your clone:

```bash
node "$PACK/scripts/skill-contribution-validate.cjs" --self-check | tail -n 1
```

```text
skill-contribution-validate: self-check OK
```

## 5. Publish into a local registry

Publication refuses a package unless all of these hold:

- An independent reviewer has approved this exact version and digest, recorded in `publish-review.json`.
- A human approval reference can be verified.
- The digest you expect matches the package.
- `provenance.origin` is `third-party`.

In the real flow, a maintainer publishes after your pull request is merged, and the approval reference is the merged pull request. That needs GitHub. Here you play the reviewer and the maintainer yourself, and a work item that you approve stands in for the pull request.

### 5a. Record the review

The reviewer writes `publish-review.json` next to the package. It names the version and digest they approved, so any later edit to `SKILL.md` invalidates it.

```bash
node -e '
const fs = require("node:fs");
const { buildApprovedPublishReview } = require(process.env.PACK + "/scripts/lib/skills/skill-publish-review.cjs");
const m = JSON.parse(fs.readFileSync("manifest.json", "utf8"));
const review = buildApprovedPublishReview({
  skill: m.name, version: m.version, digest: m.digest,
  reviewer: "your-reviewer", notes: "Read the body and the contract test; approved for 1.0.0.",
});
fs.writeFileSync("publish-review.json", JSON.stringify(review, null, 2) + "\n");
'
```

### 5b. Open a work item for the publication

The work item walks the lean track and stops at `approval-wait`. Each state needs its evidence file before you can leave it. Here the evidence is short notes, plus the validator's output as the validation result.

```bash
cd "$WORK/my-skills"
swe work init --id publish-release-notes-check --task "Publish release-notes-check 1.0.0 to the local registry" --budget-profile lean
REVIEW="$WORK/my-skills/.worklogs/publish-release-notes-check"
note() { printf '# %s\n\n%s\n' "$1" "$2" > "$REVIEW/$1"; }
go() { swe work transition --work-dir "$REVIEW" --to "$1" --actor maintainer --reason "$2"; }

go feasibility "Review release-notes-check for publication"
note feasibility.md "One prompt skill, no permissions, third-party origin."
go lean-track-check "Small, self-contained package"
note lean-track-check.md "Lean track: one skill package and nothing outside it."
go lean-track-implementation "Package is ready for review"
note implementation.md "skills/release-notes-check: SKILL.md, manifest.json, contract.test.js."
note review-pass.md "publish-review.json approves the manifest digest."
go validation "Run the contribution validator"
node "$PACK/scripts/skill-contribution-validate.cjs" skills/release-notes-check > "$REVIEW/validation-results.md"
go pr-creation "Validator passed"
note cicd.md "Local rehearsal. In the real flow this is the merged pull request's CI."
echo "local rehearsal (no pull request)" > "$REVIEW/pr-link.txt"
go approval-wait "Ready for a human"
```

```text
OK feasibility
OK approval-wait
```

You may also see a `WARN tier_totals missing` line. It is about fleet cost reporting and does not affect this tutorial.

### 5c. Approve it yourself

Only a human can move a work item out of `approval-wait`. `work approve` refuses to run from an agent session or a script. It shows the risk flags and asks you to type the work id. Run it in your own terminal:

```bash human
swe work approve --work-dir "$REVIEW" --decision approved
```

CI cannot type at a prompt, so the test replaces this one block with the library call that `work approve` makes after you confirm.

### 5d. Publish

```bash
cd "$SKILL"
node "$PACK/scripts/skill-external-publish.cjs" \
  --registry "$WORK/registry" \
  --source "$SKILL" \
  --actor maintainer:your-github-handle \
  --approval-ref "work:$REVIEW" \
  --expected-digest "$(node -p 'require("./manifest.json").digest')"
```

```text
skill-external-publish: PASS tag=skill/release-notes-check/v1.0.0 digest=243f78c2598a02fa9db051c761fcd1fb32de005aba952cdb7d5a43988e4d8af8 actor=maintainer:your-github-handle approval_ref=work:$WORK/my-skills/.worklogs/publish-release-notes-check
```

The registry now holds an immutable copy of version 1.0.0 and an audit line with your approval reference. Publishing different content under the same version is refused with `VERSION_IMMUTABLE`. To change the skill, bump the version. `skill/release-notes-check/v1.0.0` is the tag name the maintainer would create. This command does not create tags or push anything.

### 5e. See it in the catalog

The catalog generator reads the bundled skills plus any local registry you point it at:

```bash
node "$PACK/scripts/skill-catalog.cjs" --registry "$WORK/registry" --out-dir "$WORK/catalog" > /dev/null
grep '^| \[release-notes-check\]' "$WORK/catalog/skills.md"
```

```text
| [release-notes-check](#release-notes-check) | 1.0.0 | active | reviewed | your-github-handle | third-party | `243f78c2598a` |
```

## 6. Clean up

```bash
cd "$PACK"
rm -rf "$WORK"
```

## Send a real skill

When you have a skill worth sharing:

1. Put the package directory on a topic branch in your fork.
2. Commit with `git commit -s` (DCO 1.1).
3. Open a pull request with the [skill pull request template](../.github/PULL_REQUEST_TEMPLATE/skill.md).

The reviewer and publication rules are in [`skill-contribution.md`](skill-contribution.md).

## Related

- [`skill-contribution.md`](skill-contribution.md): package requirements, DCO, review, and publication gates
- [`CONTRIBUTING.md`](../CONTRIBUTING.md#skill-contributions-ae-028a--ae-028b): the short version
- [`golden-path.md`](golden-path.md): the first `/work` run on a sample project
