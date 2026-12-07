> **DRAFT — not posted.** Agents draft; the founder reviews and Lane B (README owner) applies it. Proposed text only; README is not edited by this PR.

# README blurb: "See a recorded run"

**Where:** README, after the Quickstart section.

---

## See a recorded run

[`docs/launch/demo/golden-path.transcript.txt`](docs/launch/demo/golden-path.transcript.txt) shows one Agentic SWE work item from install to receipt in a throwaway home directory: install with a verified checksum, `setup`, `doctor`, `work init`, the lean-track transitions with their evidence files, the engine refusing to close the item until a person approves it, and the rendered receipt. The coding step and the approval are stand-ins, marked in the transcript. To play it as a terminal recording, open [`golden-path.cast`](docs/launch/demo/golden-path.cast) with asciinema. To regenerate both files, run `node scripts/demo-golden-path.cjs --write`.
