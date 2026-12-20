> **DRAFT — not posted.** Agents draft; the founder reviews and Lane C applies it on the site. Stage 1 brand: Agentic SWE.

# Site blurb: home page "How it works" + demo

**Where:** site home page, under the hero; links to the in-repo demo files by tag.

---

## How it works

1. **Install and set up.** One installer, checked against a published SHA-256, then `agentic-swe setup` for the host you already use.
2. **Start a work item.** The engine records it in `.worklogs/<id>/` in your repository and picks a track: lean, standard, or rigorous.
3. **Move through phases with evidence.** Each transition needs the artifacts that phase requires; the engine refuses the ones that are missing.
4. **A person approves.** Work stops at `approval-wait` until someone runs `agentic-swe work approve` in a terminal.
5. **Share the receipt.** `agentic-swe receipt` renders the record as markdown, computed from the files, not written by a model.

## Watch a recorded run

A terminal recording of those five steps, regenerated from committed fixtures on every test run: `docs/launch/demo/golden-path.cast` (asciinema) and the plain-text transcript beside it. The coding step and the approval are stand-ins, and the recording says so.
