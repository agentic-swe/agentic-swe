# Sample: JSON HTTP API (`notes`)

A small in-memory notes service built on `node:http` with no dependencies. Use it as a scratch target repository for the [golden path](../../docs/golden-path.md) when you want to try a change to a route, validation rule, or error response.

| File | Purpose |
| :--- | :--- |
| `src/server.js` | `createServer()` with `GET /health`, `GET/POST /notes`, `GET/DELETE /notes/:id`; 400 for bad input, 413 for bodies over 16 KiB |
| `test/server.test.js` | Starts the server on `127.0.0.1` with an ephemeral port and calls it with `fetch`; `npm test` passes as shipped |

The tests use the loopback interface only. The pack's own test suite runs them (`test/example-projects.test.js`), so the sample stays green.

## Try it

```bash
cp -R examples/sample-http-api ~/scratch/sample-http-api
cd ~/scratch/sample-http-api
git init && git add . && git commit -m "chore: sample-http-api scaffold"
agentic-swe setup --host <your-host>
agentic-swe doctor
npm test
npm start   # http://127.0.0.1:3000/health
```

Then give your host a task, for example:

```text
/work Add PATCH /notes/:id that updates the text with the same validation as POST; add tests and run npm test
```

The agent does the coding inside your host. Agentic SWE records the states, artifacts, and your approval under `.worklogs/` (keep `.worklogs/` out of public commits).
