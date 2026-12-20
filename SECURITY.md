# Security Policy

Agentic SWE is a small, maintainer-run open-source project. This policy says what we support, how to report a problem privately, and what the project does and does not protect against. It makes no service-level promises.

## Supported versions

| Version | Supported |
|---|---|
| `main` | Yes. Fixes land here first. |
| Latest release tag (currently `v3.4.x`) | Yes, best effort. Fixes are released from `main`. |
| Older tags (`v3.3.x` and earlier) | No. Upgrade to the latest tag. |

## Reporting a vulnerability

Please do not open a public issue or pull request for a suspected vulnerability.

1. Preferred: use GitHub private vulnerability reporting. Open the repository's **Security** tab, choose **Report a vulnerability**, and describe the issue there. Only the maintainer and you can see the report.
2. If the **Report a vulnerability** button is not available, open a public issue titled `Security contact request`. Put no technical details, exploit steps, or secrets in it. The maintainer will arrange a private channel on that issue.

Useful details to include: the affected version or commit, the component (for example the policy hook, a connector, the registry, or memory), steps to reproduce, the impact you expect, and whether you have shared the issue elsewhere.

## What to expect

- We will try to acknowledge a report within about a week. This is a goal, not a guarantee.
- We will tell you whether we consider it in scope and keep you informed as we work on it.
- Fixes ship on `main` and in the next release tag. We will credit you in the advisory or release notes if you want that.
- This is a volunteer-run project, so fix timelines depend on severity and maintainer availability.
- Severity levels and the steps the maintainer follows are in [`docs/ops/incident-response.md`](docs/ops/incident-response.md).

## Disclosure

Please give us a reasonable chance to fix an issue before you disclose it publicly, and do not access data that is not yours while testing. We will not take action against good-faith research that follows this policy. We prefer coordinated disclosure: we publish a GitHub security advisory once a fix is available, or earlier if there is active exploitation.

## Skills

Skills are code and instructions that agents run, so a malicious or vulnerable skill is a security issue. Report it privately, the same way as any other vulnerability (see above). [`docs/skill-contribution.md`](docs/skill-contribution.md#reporting-a-malicious-or-vulnerable-skill) explains what to include in the report, who reviews skill contributions, and how a skill version is revoked. A revoked version is shown as `revoked` in the next build of the [public skill catalog](docs/catalog/skills.md).

## Scope and known limits

These are design limits we document rather than vulnerabilities. Reports that only restate them will be closed with a pointer here, but we welcome reports of ways to get around the protections that do exist.

- **The policy hook is cooperative in in-host mode.** In hosts such as Claude Code, Cursor, and Codex, the pre-tool policy hook and the local journal run in the same trust domain as the agent. An agent or user with write access to those files can change them. Hosted mode with a separate OS user narrows this (see [`docs/hosted-mode.md`](docs/hosted-mode.md) and [ADR-001/ADR-011](docs/adr/README.md)). Receipts label their trust level accordingly. Not every host exposes a pre-tool hook; `agentic-swe host-parity --json` reports coverage per host.
- **The plugin and skill sandbox is process-level.** Pack-run tools use argv-only execution, a minimal child environment, a policy check on each run, and no network by default. This is not container, VM, or OS-user isolation, and it does not stop a process from using resources the host user can already reach. See [ADR-009](docs/adr/0009-tool-contract.md) and [ADR-010](docs/adr/0010-skill-manifest.md).
- **Human-gated merges depend on repository settings.** The pack records and checks approvals, but protected merges are enforced by GitHub branch protection or rulesets that you configure.
- **Memory and skills are untrusted input.** Content from memory, imported transcripts, and third-party skills can carry prompt-injection text. Redaction on write is pattern-based and can miss secrets.
- **Local model adapters are loopback-only.** Paid or remote providers are denied by default policy.

In scope: vulnerabilities in the code and configuration shipped in this repository, such as a way to bypass the policy hook or approval gates where they are meant to apply, escape the tool runner's process envelope, tamper with a receipt or journal without detection where integrity checks are claimed, leak secrets through memory or logs, or compromise the install and CI path. Out of scope: vulnerabilities in third-party hosts, models, or dependencies that are not specific to how this project uses them (report those upstream), and social engineering of maintainers.
