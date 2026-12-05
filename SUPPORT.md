# Support

Agentic SWE is maintained by one person in their own time. Help is best effort: there is no service-level agreement, no guaranteed response time, and no paid support.

## Where to go

| You want to | Use |
|---|---|
| Report a bug | [GitHub Issues](https://github.com/agentic-swe/agentic-swe/issues/new/choose), bug template |
| Request a feature or propose a skill | [GitHub Issues](https://github.com/agentic-swe/agentic-swe/issues/new/choose), feature or skill-submission template |
| Ask a usage question or share an idea | [GitHub Discussions](https://github.com/agentic-swe/agentic-swe/discussions) |
| Report a security vulnerability | Private vulnerability reporting, as described in [`SECURITY.md`](SECURITY.md). Do not open a public issue. |
| Contribute code, docs, or a skill | [`CONTRIBUTING.md`](CONTRIBUTING.md) |

Before opening an issue, please search existing issues and discussions, and read the [README](README.md).

## What to include in a bug report

- the Agentic SWE version (npm package version or git commit);
- your host (Claude Code, Cursor, Codex, OpenCode, or other) and its version;
- your OS and Node.js version (Node 22.13 or newer is required);
- the output of `agentic-swe doctor`, with any secrets or private paths removed;
- the steps to reproduce, what you expected, and what happened.

## What to expect

- The maintainer aims to look at new issues, discussions, and security reports within about a week. This is a goal, not a guarantee.
- Triage follows the process and labels in [`GOVERNANCE.md`](GOVERNANCE.md#issue-triage).
- Fixes land on `main` first and ship in the next release.
- If the maintainer is unavailable, responses stop until they return; there is no backup maintainer (see [`GOVERNANCE.md`](GOVERNANCE.md#bus-factor-risk)).

## Not covered

- Problems in third-party hosts, models, or dependencies that are not specific to how Agentic SWE uses them. Please report those upstream.
- Help with private forks or modified copies, beyond pointing to the docs.
