> **DRAFT — talking points only, not a post.** Hacker News asks for no generated text and no automated posting ([guidelines](https://news.ycombinator.com/newsguidelines.html)). The founder writes the post in their own words and submits it by hand, if at all (optional per PD-71).

# Show HN talking points (optional)

**Title idea:** "Show HN: Agentic SWE – a state machine and receipts for coding-agent work"

---

- Who you are and why you built it: one or two sentences, in your words.
- What it does: wraps the coding agent you already use in an explicit state machine; state, history, and evidence live in `.worklogs/` in your repo.
- The human step: `approval-wait` can't be left until a person runs `agentic-swe work approve` in a terminal (procedural, not cryptographic identity).
- The receipt: markdown computed from `state.json`, the journal, and phase artifacts; `receipt verify` checks the journal.
- The demo: `docs/launch/demo/golden-path.transcript.txt`, regenerated from fixtures by `node scripts/demo-golden-path.cjs`; the coding step and approval are marked stand-ins.
- Honest limits: no agent task-success measurement, so no speed, cost, or accuracy numbers; the sandbox is process-level; managed and hybrid deployment are Planned — not implemented.
- Links: repo, `docs/golden-path.md`, the demo transcript.
