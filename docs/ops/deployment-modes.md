# Deployment modes — threat models and ops responsibilities (AE-041a)

**Authority:** ADR-017 A6 / C3 (PD-62), PD-59.  
**Scope:** Four modes — self-hosted, private runners, managed, hybrid.  
**Honesty rule:** Docs state which claims are **tested in this repository** and which remain **documented limits**. Do not invent a managed control plane.

---

## Runtime status (read first)

The mode helpers in `scripts/lib/deployment/modes.cjs` are tested as library behavior in this repo. They are not applied by the CLI or work engine at runtime: no `bin/`, `scripts/`, hook, or engine code path loads them; only `test/deployment-modes.test.js` does. Installing the pack does not filter an agent's environment or network, and it does not contact a remote. Operators must enforce the equivalent at their runner and network. Managed and hybrid planes remain not implemented (Planned — not implemented).

`test/deployment-modes-runtime-status.test.js` fails if any non-test file starts loading `modes.cjs`; if that happens on purpose, update this section and the "Tested vs limit" rows below in the same PR.

---

## Mode summary

| Mode | Ops owner | Tested in-repo (library behavior only; not applied at runtime) | Documented limits (not faked) |
|---|---|---|---|
| **self-hosted** | Install operator | Tenant store path isolation; cross-tenant path non-collision | OS-user/ACL hardening; physical host compromise |
| **private runners** | Runner operator + install operator | Env allow-list filter; network host allow-list (deny-by-default) | Runtime env/egress enforcement (operator's runner and network); CI vendor isolation; ephemeral VM/container boundaries |
| **managed** | Vendor (not available here) | *None* (Planned — not implemented) | Multi-tenant hosted isolation; central credential custody; remote policy push / fleet attestation |
| **hybrid** | Install operator + optional remote operator | Fail closed when remote stub absent / unreachable / denies (stub only) | Planned — not implemented: any real remote, production remote SLOs, mutual auth |

Code catalog: `scripts/lib/deployment/modes.cjs` (`modeCatalog()`).  
Tests: `test/deployment-modes.test.js`, `test/deployment-modes-runtime-status.test.js`.

---

## 1. Self-hosted

### Threat model

| Threat | Mitigation in pack | Residual |
|---|---|---|
| Cross-tenant memory/path read | `org-store` `tenantDir` isolation; deny path traversal in tenant ids | Host operator misconfigures shared disks |
| Agent rewrites local policy/journal | Cooperative in-host (ADR-001); optional separate OS user (`docs/hosted-mode.md`) | Not OS-enforced by default |
| Credential leak via connectors | AE-040a vault seam; no caller-supplied secrets | Operator-placed secrets outside vault |

### Ops responsibilities

- Write `tenant_id` in `.agentic-swe/tenant.json` (human-written; ADR-017 C1).
- Keep store roots on operator-controlled volumes.
- Do not share one store root across distinct pilot tenants without path isolation.

### Tested vs limit

- **Tested:** `AE-041a: self-hosted tenant path isolation`.
- **Runtime:** tested as library behavior in this repo; not applied by the CLI or work engine at runtime. Operators must enforce the equivalent (separate store volumes, OS-user and filesystem ACL boundaries) on their host.
- **Limit:** Full OS sandbox / separate-user journal ownership (see hosted-mode doc).

---

## 2. Private runners

### Threat model

| Threat | Mitigation in pack | Residual |
|---|---|---|
| Exfil via arbitrary env | Private-runner-shaped env allow-list (`PRIVATE_RUNNER_PROFILE`) | Runner image still trusted by operator |
| Exfil via arbitrary network | Network allow-list; deny-by-default | CI vendor side-channels |
| Shell injection | `shell: false` in profile shape | Runner OS compromise |

### Ops responsibilities

- Pin runner images; rotate runner tokens outside the repo.
- Keep allow-listed hosts minimal (`registry.npmjs.org`, `github.com` in the fixture profile).
- Never bake long-lived cloud credentials into the runner env allow-list.

### Tested vs limit

- **Tested:** `AE-041a: private-runner env allow-list`; `AE-041a: private-runner network allow-list`.
- **Runtime:** tested as library behavior in this repo; not applied by the CLI or work engine at runtime. Nothing in the pack passes a running agent's environment or network through `PRIVATE_RUNNER_PROFILE`. Operators must enforce the equivalent env allow-list and egress allow-list at their runner and network.
- **Limit:** GitHub Actions / Buildkite / k8s job isolation itself.

---

## 3. Managed (control plane)

### Threat model (design only)

| Threat | Would require | Status in this repo |
|---|---|---|
| Cross-customer data bleed | Vendor tenancy + attestation | **Not implemented** |
| Central secret custody abuse | HSM/KMS + audited break-glass | **Not implemented** |
| Malicious policy push | Signed remote policy + local pin | **Not implemented** |

### Ops responsibilities

- None inside this pack — there is no managed control plane to operate.
- PD-62 **C3:** threat model + documented limit is enough for the partial M5 exit; do **not** block exit on a real managed plane, and do **not** fake one in tests.

### Tested vs limit

- **Tested:** *nothing that claims managed isolation exists.*
- **Documented limit:** `managedControlPlaneStatus()` returns `MANAGED_PLANE_NOT_IMPLEMENTED`.
- **Test:** `AE-041a: managed mode is documented limit only (no fake plane)`.
- **Runtime:** that status is tested as library behavior in this repo; not applied by the CLI or work engine at runtime. The managed plane remains Planned — not implemented.

---

## 4. Hybrid

### Threat model

| Threat | Mitigation in pack | Residual |
|---|---|---|
| Silent degrade to open remote | Fail closed when remote absent/unreachable/denies | Operator sets `require_remote: false` deliberately |
| Stub remote treated as production | Stub used only in tests; docs forbid inventing a plane | Confusion with future real remotes |

### Ops responsibilities

- Treat hybrid as self-hosted plus an **optional** remote.
- If remote is required for a pilot, fail closed on outage (do not open cross-tenant share).

### Tested vs limit

- **Tested:** `AE-041a: hybrid fail-closed against stub remote`.
- **Runtime:** tested as library behavior in this repo against a stub remote; not applied by the CLI or work engine at runtime (the engine never contacts a remote). Operators must enforce the equivalent fail-closed rule at their network. The hybrid plane remains Planned — not implemented.
- **Limit:** Real managed remote availability, mTLS, and fleet policy sync.

---

## Related

- ADR-017 (enterprise tenancy / deployment modes A6)
- ADR-014 (minimal durable executor; PD-60 — no Temporal/Restate)
- AE-040a connector framework (fixture-only; PD-58)
- `docs/hosted-mode.md` (separate OS user sketch)
