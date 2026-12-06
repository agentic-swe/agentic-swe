# Roadmap

This page lists what Agentic SWE does today and what is planned next. Every entry has one of two labels:

- **Available** means the capability is on `main` now. Each one links to its evidence: the merged pull request, the tests that exercise it, or the doc that describes it.
- **Planned** means the work is intended but not done. Planned entries carry no dates, no pricing, and no commitments. They can change or be dropped.

Wording on this page follows the project's claims rules ([`claims-register.md`](claims-register.md)). There are no performance numbers here: the project has no agent task-success measurement.

## Stage 1: the Agentic SWE engine

Stage 1 is Agentic SWE, the open-source engine under the MIT license. Everything marked Available below is part of it.

### Work items and the pipeline

| Status | Item | Evidence |
|---|---|---|
| **Available** | Work-item state machine with lean, standard, and rigorous tracks. The engine rejects transitions the active track does not allow and transitions whose required artifacts are missing. | [spec](specs/work-item-engine.md), [tests](../test/work-engine-tracks.test.js), [tests](../test/work-engine-transition-fixtures.test.js) |
| **Available** | Command-line engine (`agentic-swe work`) that drives the same state machine without an editor, so CI and local sessions follow the same rules. | [tests](../test/work-engine-cli.test.js) |
| **Available** | `agentic-swe setup` and `agentic-swe doctor` install and check the pack for a chosen host. Coverage differs by host; the host parity tests record which hooks each host supports. | [tests](../test/setup-cli.test.js), [tests](../test/host-parity.test.js) |
| **Available** | Human approval gate: leaving `approval-wait` needs an approval record written by `agentic-swe work approve`, which refuses agent sessions. | [#77](https://github.com/agentic-swe/agentic-swe/pull/77), [tests](../test/approval-human-gate.test.js) |
| **Available** | Pause and resume for actions the policy marks `require_approval`. | [#212](https://github.com/agentic-swe/agentic-swe/pull/212), [tests](../test/policy-approval-pause.test.js) |

### Runtime, policy, and evidence

| Status | Item | Evidence |
|---|---|---|
| **Available** | Append-only event journal with idempotency keys and expiring lease locks. | [#122](https://github.com/agentic-swe/agentic-swe/pull/122), [tests](../test/journal-events.test.js) |
| **Available** | Policy decision point that returns allow, deny, or `require_approval` for each action and records every decision in the journal. | [#124](https://github.com/agentic-swe/agentic-swe/pull/124), [tests](../test/policy-pdp.test.js) |
| **Available** | Provider-agnostic model gateway with two local adapters (Ollama and llama.cpp). Every call to a non-local provider is checked by the policy decision point before any network I/O. | [#123](https://github.com/agentic-swe/agentic-swe/pull/123), [#126](https://github.com/agentic-swe/agentic-swe/pull/126), [#135](https://github.com/agentic-swe/agentic-swe/pull/135), [tests](../test/model-gateway.test.js), [tests](../test/local-model-adapters.test.js) |
| **Available** | Tool contract and connectors for GitHub, the test runner, local git, allow-listed shell commands, CI, and docs. | [#125](https://github.com/agentic-swe/agentic-swe/pull/125), [#128](https://github.com/agentic-swe/agentic-swe/pull/128), [tests](../test/tools.test.js), [tests](../test/connector-remaining.test.js) |
| **Available** | Durable executor for a bounded-parallel task graph with retry, cancel, and checkpoints. | [#129](https://github.com/agentic-swe/agentic-swe/pull/129), [tests](../test/durable-executor.test.js) |
| **Available** | Receipts derived from the verified journal, with `receipt verify`, redaction, and artifact digests. | [#127](https://github.com/agentic-swe/agentic-swe/pull/127), [tests](../test/receipt-journal.test.js) |
| **Available** | Optional external anchor of the journal head as a GitHub check run. Off by default; it needs a GitHub App that the operator installs. | [#130](https://github.com/agentic-swe/agentic-swe/pull/130), [#146](https://github.com/agentic-swe/agentic-swe/pull/146), [tests](../test/anchor.test.js) |

### Skills

| Status | Item | Evidence |
|---|---|---|
| **Available** | Skill manifest schema and lint, content digests, and a lockfile. | [#149](https://github.com/agentic-swe/agentic-swe/pull/149), [#150](https://github.com/agentic-swe/agentic-swe/pull/150), [tests](../test/skill-manifest.test.js), [tests](../test/skill-integrity.test.js) |
| **Available** | Local skill registry backed by files and git tags: publish, install, resolve, deprecate, and revoke, serialized under a lease. | [#151](https://github.com/agentic-swe/agentic-swe/pull/151), [#153](https://github.com/agentic-swe/agentic-swe/pull/153), [#221](https://github.com/agentic-swe/agentic-swe/pull/221), [tests](../test/skill-registry.test.js), [tests](../test/skill-registry-lease.test.js) |
| **Available** | Explainable skill routing that can reject irrelevant skills, with an offline routing benchmark. | [#152](https://github.com/agentic-swe/agentic-swe/pull/152), [#158](https://github.com/agentic-swe/agentic-swe/pull/158), [tests](../test/skill-route-explain.test.js) |
| **Available** | Process sandbox profiles for skill execution: argv allow-list, minimal child environment, network deny by default. This is process-level only, not OS or container isolation. | [#155](https://github.com/agentic-swe/agentic-swe/pull/155), [#156](https://github.com/agentic-swe/agentic-swe/pull/156), [tests](../test/sandbox-profile.test.js) |
| **Available** | First-party skill library with contracts and tests. | [#154](https://github.com/agentic-swe/agentic-swe/pull/154), [library](../config/first-party-skill-library.json), [tests](../test/skill-library-first-party.test.js) |
| **Available** | Skill contribution workflow: templates, automated validation, and human-gated external publication with a verified approval reference. | [#157](https://github.com/agentic-swe/agentic-swe/pull/157), [#162](https://github.com/agentic-swe/agentic-swe/pull/162), [#222](https://github.com/agentic-swe/agentic-swe/pull/222), [guide](skill-contribution.md) |
| **Available** | Public skill catalog generator. It emits public skills only and checks the output against a schema. | [#228](https://github.com/agentic-swe/agentic-swe/pull/228), [tests](../test/skill-catalog.test.js) |

### Memory and learning

| Status | Item | Evidence |
|---|---|---|
| **Available** | Local engineering memory on `node:sqlite`, with redaction on write, provenance on every write, and retention, tombstones, and delete. | [#167](https://github.com/agentic-swe/agentic-swe/pull/167), [#171](https://github.com/agentic-swe/agentic-swe/pull/171), [#173](https://github.com/agentic-swe/agentic-swe/pull/173), [spec](specs/memory-graph.md), [tests](../test/memory-retention-delete.test.js) |
| **Available** | Engineering that learns from verified executions: learning records come from the verified journal only, and the eval store is kept separate from the learning store. | [#169](https://github.com/agentic-swe/agentic-swe/pull/169), [#172](https://github.com/agentic-swe/agentic-swe/pull/172), [#174](https://github.com/agentic-swe/agentic-swe/pull/174), [tests](../test/learning-verified.test.js) |
| **Available** | Skill candidates from execution history, with comparative evaluation, a permission-diff gate, and promotion only through a draft pull request with independent review. The policy decision point denies self-improvement merge, deploy, and publish without a human authorization on disk. | [#176](https://github.com/agentic-swe/agentic-swe/pull/176), [#184](https://github.com/agentic-swe/agentic-swe/pull/184), [#187](https://github.com/agentic-swe/agentic-swe/pull/187), [#189](https://github.com/agentic-swe/agentic-swe/pull/189), [#193](https://github.com/agentic-swe/agentic-swe/pull/193), [tests](../test/improvement-promotion-gates.test.js) |
| **Available** | Offline evaluation harness: frozen manifests, holdout packaging kept apart from learning data, and a fixture runner that writes an honesty report. It does not measure agent task success. | [#164](https://github.com/agentic-swe/agentic-swe/pull/164), [#178](https://github.com/agentic-swe/agentic-swe/pull/178), [#182](https://github.com/agentic-swe/agentic-swe/pull/182), [tests](../test/holdout-runner.test.js) |

### Self-hosted and single pilot tenant

These are tested for self-hosted installs and private runners, with private skills and memory in one pilot tenant. See [deployment modes](ops/deployment-modes.md) for what each mode covers and its limits.

| Status | Item | Evidence |
|---|---|---|
| **Available** | Organization, team, project, user, and role model with ownership; cross-tenant access is denied. | [#199](https://github.com/agentic-swe/agentic-swe/pull/199), [#203](https://github.com/agentic-swe/agentic-swe/pull/203), [ADR-017](adr/0017-enterprise-tenancy.md), [tests](../test/org-access.test.js) |
| **Available** | Skill visibility (public, org, team, private) with server-side filtering and revocation propagation. | [#201](https://github.com/agentic-swe/agentic-swe/pull/201), [#204](https://github.com/agentic-swe/agentic-swe/pull/204), [#206](https://github.com/agentic-swe/agentic-swe/pull/206) |
| **Available** | Org and team memory sharing inside one pilot tenant, with auditable access and delete. | [#207](https://github.com/agentic-swe/agentic-swe/pull/207), [#210](https://github.com/agentic-swe/agentic-swe/pull/210), [tests](../test/org-share.test.js) |
| **Available** | Org role-based access on the policy decision point, an admin audit trail, and integration permission grants. | [#200](https://github.com/agentic-swe/agentic-swe/pull/200), [#215](https://github.com/agentic-swe/agentic-swe/pull/215), [#216](https://github.com/agentic-swe/agentic-swe/pull/216), [tests](../test/policy-org-rbac.test.js) |
| **Available** | Connector framework (fixture connectors only; no third-party service connector ships). | [#208](https://github.com/agentic-swe/agentic-swe/pull/208) |
| **Available** | Self-hosted and private-runner deployment modes, plus memory backup and restore with tenant isolation. | [#211](https://github.com/agentic-swe/agentic-swe/pull/211), [#213](https://github.com/agentic-swe/agentic-swe/pull/213), [tests](../test/deployment-modes.test.js), [tests](../test/memory-backup-restore.test.js) |
| **Available** | Synthetic pilot test covering isolation and governance together. | [#217](https://github.com/agentic-swe/agentic-swe/pull/217), [tests](../test/m5-synthetic-pilot.test.js) |

### Project operations and community

| Status | Item | Evidence |
|---|---|---|
| **Available** | Developer Certificate of Origin sign-off checked in CI. | [script](../scripts/dco-check.cjs), [tests](../test/dco-check.test.js) |
| **Available** | Release preparation dry run (`npm run release:prepare`) that collects notes, test counts, the verify result, and checksums without tagging or publishing. | [#227](https://github.com/agentic-swe/agentic-swe/pull/227), [checklist](RELEASE-CHECKLIST.md), [tests](../test/release-prepare.test.js) |
| **Available** | Installers default to the latest published release tag and the checksum of the archive they download; installing from `main` needs an explicit `AGENTIC_SWE_REF=main` and prints a warning. | [#238](https://github.com/agentic-swe/agentic-swe/pull/238), [tests](../test/tool-install.test.js), [tests](../test/installer-pin.test.js) |
| **Available** | Claims register and claims lint for public text. | [#233](https://github.com/agentic-swe/agentic-swe/pull/233), [register](claims-register.md), [tests](../test/claims-lint.test.js) |
| **Available** | Governance, support, Code of Conduct, and issue triage labels. | [#229](https://github.com/agentic-swe/agentic-swe/pull/229), [#231](https://github.com/agentic-swe/agentic-swe/pull/231), [governance](../GOVERNANCE.md), [support](../SUPPORT.md) |
| **Available** | Incident response runbook and a tabletop exercise record. | [#232](https://github.com/agentic-swe/agentic-swe/pull/232), [runbook](ops/incident-response.md) |

### Planned for Stage 1

| Status | Item | Evidence |
|---|---|---|
| **Planned** | Release candidate first, then a final release, with a published `SHA256SUMS` file. | — |
| **Planned** | npm publishing only through GitHub Actions trusted publishing with provenance. | — |
| **Planned** | Rollback runbook, rehearsed against a release candidate and the previous release. | — |
| **Planned** | Read-only health checks for the distribution surfaces: installer URLs and checksums, the docs site, and npm dist-tags. | — |
| **Planned** | Per-host install guides and a host compatibility matrix generated from the same metadata the tests read. | — |
| **Planned** | Troubleshooting docs with one entry for each `setup` and `doctor` error code. | — |
| **Planned** | Golden-path walkthrough and more sample projects, with the engine-side steps scripted. | — |
| **Planned** | Skill authoring tutorial whose commands run in CI. | — |
| **Planned** | Installation-success harness across operating systems and hosts. | — |
| **Planned** | Skill catalog page built from the generated catalog, and provenance on published skills and release archives. | — |
| **Planned** | A dated offline scorecard with its method and limits. It will state that there is no agent task-success measurement. | — |
| **Planned** | Website refresh with the same Available and Planned labels as this page. | — |
| **Planned** | Recorded demonstrations reproduced from committed fixtures and scripts. | — |

## Beyond Stage 1 (direction)

| Status | Item | Evidence |
|---|---|---|
| **Planned** | Direction only: AutoEng, built on the open-source Agentic SWE engine. No AutoEng product or brand has launched; this depends on decisions that have not been made. | — |
| **Planned — not implemented** | Managed control plane. There is no managed mode in this repository ([deployment modes](ops/deployment-modes.md)). | — |
| **Planned — not implemented** | Hybrid mode with a real remote service. Today the hybrid path is exercised only against a test stub. | — |

Licensing for any future modules has not been decided.

## Not on this roadmap

- Paid model calls in tests or benchmarks.
- Isolation for skills stronger than the process-level sandbox (for example at the OS or container level).
- Telemetry from the CLI or tracking on the docs site.

To suggest a change to this page, open a [GitHub Discussion](https://github.com/agentic-swe/agentic-swe/discussions) or an issue (see [`SUPPORT.md`](../SUPPORT.md)).
