# Sample: command-line tool (`wordcount`)

A tiny `wc`-style CLI with no dependencies: it counts lines, words, and characters from files or stdin, with a `--json` mode and distinct exit codes (0 ok, 1 missing file, 2 bad option). Use it as a scratch target repository for the [golden path](../../docs/golden-path.md) when you want to try a change to argument parsing, output, or exit codes.

| File | Purpose |
| :--- | :--- |
| `bin/wordcount.js` | CLI entry: reads inputs, prints counts, sets the exit code |
| `src/count.js` | `count(text)` and `parseArgs(argv)` |
| `test/wordcount.test.js` | Unit tests plus CLI tests that spawn `bin/wordcount.js`; `npm test` passes as shipped |

The pack's own test suite runs these tests (`test/example-projects.test.js`), so the sample stays green.

## Try it

```bash
cp -R examples/sample-cli ~/scratch/sample-cli
cd ~/scratch/sample-cli
git init && git add . && git commit -m "chore: sample-cli scaffold"
agentic-swe setup --host <your-host>
agentic-swe doctor
npm test
printf 'a b\nc\n' | node bin/wordcount.js
```

Then give your host a task, for example:

```text
/work Add a --total flag to wordcount that prints a summary row when more than one file is given; add CLI tests and run npm test
```

The agent does the coding inside your host. Agentic SWE records the states, artifacts, and your approval under `.worklogs/` (keep `.worklogs/` out of public commits).
