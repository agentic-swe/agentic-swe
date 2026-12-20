> **DRAFT — not posted.** Agents draft; the founder reviews, edits, and posts (PD-71). Replace `[VERSION]` with the tag of the published GitHub release. Do not hand-type counts or versions.

# Agentic SWE [VERSION]

**Where:** GitHub Discussions → Announcements, linked from the GitHub release. The release notes themselves come from `docs/ops/release-notes-template.md`.

---

Agentic SWE [VERSION] is out. Agentic SWE is an open-source (MIT) pipeline for coding agents: your agent works through an explicit state machine, the work item's state, history, and evidence stay in your repository under `.worklogs/`, and the work stops for a human before it counts as approved.

## What this release changes

- **Installers pin a release.** `install.sh` and `install.ps1` install the latest published release and check its SHA-256. Installing `main` needs `AGENTIC_SWE_REF=main` and prints a warning that the download is not verified.
- **Leaving `approval-wait` needs a human record.** The engine refuses `approval-wait → completed` until `agentic-swe work approve`, run by a person in a terminal, writes an approval record. This is a procedural control, not cryptographic identity.
- **Receipts can be checked.** `agentic-swe receipt` renders the work item as markdown from the files in `.worklogs/<id>/`; `agentic-swe receipt verify` checks the journal behind it.
- **Node.js 22.13 or later is required**, and the local memory store uses the built-in `node:sqlite`.

The full list is in `CHANGELOG.md` under [VERSION].

## See it end to end

`docs/launch/demo/golden-path.transcript.txt` is a recorded run of install → setup → doctor → work init → lean-track transitions → human approval → receipt in a throwaway home directory. It is regenerated from committed fixtures by `node scripts/demo-golden-path.cjs`, and a test fails if the committed copy drifts. The coding step and the human approval are stand-ins in that recording, and the transcript says where.

## What it does not do

- It does not write code by itself: the coding agent in your host does that, inside the phases the engine allows.
- There is no agent task-success measurement, so we make no claims about speed, cost, or accuracy.
- Managed and hybrid deployment are Planned — not implemented.

## Try it

Install and set up from the README Quickstart, then follow `docs/golden-path.md`. Questions go to GitHub Discussions; bugs go to Issues.
