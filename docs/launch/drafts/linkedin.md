> **DRAFT — not posted.** Agents draft; the founder rewrites in their own voice and posts from their account (PD-71). Replace `[VERSION]`, `[REPO LINK]`, and `[DEMO LINK]` before posting.

# LinkedIn post

**Audience:** engineering leads who review AI-assisted changes.

---

When a coding agent opens a pull request, the reviewer usually gets the diff and a chat log. What they often can't see is which steps ran, what evidence each step left, and whether a person signed off before the work was called done.

Agentic SWE [VERSION] is an open-source (MIT) pipeline that adds that record. Your coding agent works through an explicit state machine. Every transition and its evidence lands in `.worklogs/` in your own repository, and the work stops at an approval step until a person approves it from a terminal.

At the end, `agentic-swe receipt` turns those files into a markdown summary you can paste into the PR. It is computed from the files, not written by a model.

Here is a recorded run, from install to receipt: [DEMO LINK]

What it is not: it doesn't replace your coding agent or your code review, and there is no agent task-success measurement, so I'm making no speed or cost claims.

It runs in the host you already use. Repo: [REPO LINK]
