> **DRAFT — not posted.** Agents draft; the founder edits and posts from their account (PD-71). Replace `[VERSION]`, `[REPO LINK]`, and `[DEMO LINK]`. Attach the cast or a screen recording of it to post 3.

# X thread

---

1. Agentic SWE [VERSION] is out: an open-source pipeline that gives every coding-agent work item a record in your repo and a human approval step before it counts as done.

2. The agent works through a state machine (lean, standard, or rigorous). Each transition needs that phase's evidence files, and the engine refuses the ones that are missing. Everything lives in `.worklogs/<id>/`.

3. A recorded run from install to receipt, regenerated from fixtures on every test run: [DEMO LINK]

4. At `approval-wait` the engine refuses to close the item until a person runs `agentic-swe work approve` in a terminal. That's a procedural control, not cryptographic identity.

5. `agentic-swe receipt` renders the record as markdown for the PR description, computed from the files rather than written by a model. `receipt verify` checks the journal behind it.

6. MIT, runs in the host you already use. No speed or cost claims: there is no agent task-success measurement yet. [REPO LINK]
