# Support

Agentic SWE is maintained by one person in their own time. Help is best effort: there is no service-level agreement, no guaranteed response time, and no paid support.

## Where to go

| You want to | Use |
|---|---|
| Report a bug | [Bug report form](https://github.com/agentic-swe/agentic-swe/issues/new?template=bug_report.yml) |
| Report a documentation problem | [Documentation form](https://github.com/agentic-swe/agentic-swe/issues/new?template=docs_report.yml) |
| Request a specific feature | [Feature request form](https://github.com/agentic-swe/agentic-swe/issues/new?template=feature_request.yml) |
| Propose a skill package | [Skill submission template](https://github.com/agentic-swe/agentic-swe/issues/new?template=skill_submission.md) and the [skill contribution guide](docs/skill-contribution.md) |
| Ask a usage question | [GitHub Discussions, Q&A](https://github.com/agentic-swe/agentic-swe/discussions/categories/q-a) |
| Share an idea or an early proposal | [GitHub Discussions, Ideas](https://github.com/agentic-swe/agentic-swe/discussions/categories/ideas) |
| Report a security vulnerability | Private vulnerability reporting, as described in [`SECURITY.md`](SECURITY.md): [open a private security advisory](https://github.com/agentic-swe/agentic-swe/security/advisories/new). Do not open a public issue. |
| Contribute code, docs, or a skill | [`CONTRIBUTING.md`](CONTRIBUTING.md) |

All issue forms are listed on the [new issue page](https://github.com/agentic-swe/agentic-swe/issues/new/choose). Blank issues are turned off so that every report includes the details needed to triage it. Before opening an issue, please search existing issues and [discussions](https://github.com/agentic-swe/agentic-swe/discussions), and read the [README](README.md).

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
