# Feasibility — golden-path-demo

Recorded fixture for `test/golden-path.test.js`. In a real run the host agent writes this file.

- Task: fix `countItems` in `src/counter.js` so `npm test` passes.
- Scope: one function, one file; no new dependencies, no API change.
- Risk: low. `test/counter.test.js` already asserts the expected length.
- Ambiguity: none.

Verdict: feasible → `lean-track-check`.
