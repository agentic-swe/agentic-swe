# Golden path demo (scratch target repo)

Minimal project for trying the **[golden path](../../docs/golden-path.md)** in Claude Code (or any supported host). Copy this folder into a new git repository or merge **`src/counter.js`** into your existing app and point **`/work`** at it.

## What is here

| File | Purpose |
| :--- | :--- |
| **`src/counter.js`** | Intentional **off-by-one** — `countItems` returns `arr.length - 1`. Lean-track demo fixes it to `arr.length`. |
| **`DEMO_SCRIPT.md`** | Bullet outline for a **2–3 minute** screen share or social clip. |
| **`package.json`** | Tiny `npm test` that fails until the bug is fixed (optional signal for validation phases). |

## Quick use

```bash
git init
git add .
git commit -m "chore: golden-path-demo scaffold"
```

**Note:** `npm test` is intentionally **red** until `countItems` returns `arr.length` (that is the lean-track fix the agent should make).

Open the folder in **Claude Code** with **agentic-swe** installed, then:

```text
/work Fix countItems in src/counter.js so it returns the correct number of elements; run npm test and keep evidence in .worklogs
```

The agent stops at `approval-wait`; approve in your own terminal with `agentic-swe work approve --work-dir .worklogs/<id> --decision approved`, then run `/receipt`.

Do **not** commit **`.worklogs/`** to public forks if your policy forbids it — use a private scratch repo or add **`.worklogs/`** to **`.gitignore`** (`agentic-swe setup` adds it).

The pack's CI runs the engine side of this flow on a copy of this folder (`test/golden-path.test.js`), with recorded artifacts in place of the agent's work. Three more sample projects (a library, a CLI, and an HTTP API) are listed in the [golden path](../../docs/golden-path.md#sample-projects).

## Public link

This demo ships inside **[agentic-swe](https://github.com/agentic-swe/agentic-swe)** at **`examples/golden-path-demo/`**. Link that path when you post install instructions.
