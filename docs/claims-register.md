# Claims register (AE-046f)

Every public capability claim on the scanned surfaces maps to evidence: an S-id from the M0.6 marketing and product audit, a test file (and test name), or a source file. A lint rejects banned phrasing on the same surfaces.

- **Source of truth:** [`claims-register.json`](claims-register.json) holds surfaces, rules, exemptions, S-ids, and claims. This page explains it and does not repeat the claim list.
- **Lint:** `npm run claims:lint` or `node scripts/claims-lint.cjs` (add `--json` for a machine-readable report). `test/claims-lint.test.js` runs it in `npm test`.
- **Authority:** PD-70 claims rules, PD-64 / PD-3 approved positioning, PD-31 process-level sandbox, PD-62 C3 managed plane not implemented.

## Scanned surfaces

`README.md`; the docs index (`docs/README.md` or `docs/index.md`, scanned once one exists; none exists yet); `CHANGELOG.md` `[Unreleased]` and every release section after 3.4.0; the `description` fields of `package.json`, `.claude-plugin/marketplace.json`, `.claude-plugin/plugin.json`, `.cursor-plugin/plugin.json`, `.codex-plugin/plugin.json`, `gemini-extension.json`, and `integrations/antigravity/plugin.json`. The site repo is not scanned yet.

Launch copy is found on disk rather than listed in the register: every `*.md` directly under `docs/launch/` and `docs/launch/drafts/` is checked for banned phrasing (rule 1 only; drafts carry no register claims). Each file in `docs/launch/drafts/` must also open with a `> **DRAFT` banner, because agents draft and the founder posts (PD-71).

## What the lint checks

1. **Banned phrasing.** Each rule below.
2. **Every claim candidate is mapped.** Candidates are README list items with a bold lead, every top-level CHANGELOG entry in a scanned section, and every scanned manifest description. Each must contain the `quote` of a register claim for that surface.
3. **Claims are current.** Each claim's `quote` must still appear in its surface, and each evidence path, test name, and S-id must resolve. `partial` claims must state their `gap`.
4. **Exemptions stay narrow.** Each names one file, one rule, a specific `contains` substring (at least 12 characters), and a reason. An exemption that no longer matches anything fails the lint.

## Rules

| Rule | Rejects | Authority |
|---|---|---|
| `unlimited` | "unlimited" / "limitless", except inside the vision line when labelled as direction | PD-64 §6.2, PD-70 |
| `autonomous-capability` | "autonomous" as a capability; allowed in the labelled vision line or when limited ("blocks autonomous use") | PD-64 §6.2, PD-70 |
| `absolute-guarantee` | Outcome guarantees ("nothing ships without", zero-risk, "never fails", un-negated "guaranteed") | PD-64 §6.4, PD-70 |
| `performance-number` | Token figures; percentages, multipliers, or savings amounts next to performance words | PD-70 (Q15) |
| `sandbox-overclaim` | Wording implying OS, VM, or container isolation unless negated or labelled Planned | PD-31 |
| `managed-plane` | Wording implying a managed or hybrid control plane exists unless labelled Planned / not implemented | PD-62 C3, PD-70 (Q16) |
| `autoeng-unlabelled` | "AutoEng" without a direction / Planned label on the line or its section heading | PD-70 (Q10), PD-11 |
| `stale-catalog-count` | Hand-typed subagent counts that differ from the generated total | PD-70, PD-64 |

Full rationale, matching details, and pass/fail examples for each rule are in the JSON `rules` array.

## Exemptions

Structural (in code, listed in the JSON):

- `changelog-historical`: CHANGELOG sections for 3.4.0 and earlier record what shipped at the time; they are not current copy.
- `register-not-a-surface`: the register files quote banned phrases to document the rules.

Line-level exemptions: none.

## Adding or changing a claim

Edit the surface, then add or update the matching entry in `claims` with the exact `quote`, its `evidence`, and `status`. Run `node scripts/claims-lint.cjs`. Do not add an exemption for text that makes a claim; reword the text instead.
