# Sample: Node library (`slugify`, `truncate`)

A small CommonJS library with no dependencies. Use it as a scratch target repository for the [golden path](../../docs/golden-path.md) when you want to try a change to a library API.

| File | Purpose |
| :--- | :--- |
| `src/index.js` | `slugify(text, { separator, maxLength })` and `truncate(text, max)` |
| `test/index.test.js` | `node:test` tests; `npm test` passes as shipped |

The pack's own test suite runs these tests (`test/example-projects.test.js`), so the sample stays green.

## Try it

```bash
cp -R examples/sample-node-lib ~/scratch/sample-node-lib
cd ~/scratch/sample-node-lib
git init && git add . && git commit -m "chore: sample-node-lib scaffold"
agentic-swe setup --host <your-host>
agentic-swe doctor
npm test
```

Then give your host a task, for example:

```text
/work Add a `lowercase: false` option to slugify that keeps the original letter case; add tests and run npm test
```

The agent does the coding inside your host. Agentic SWE records the states, artifacts, and your approval under `.worklogs/` (keep `.worklogs/` out of public commits).
