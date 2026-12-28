# 0361. Deliver reviewed internal apps independently of public hosting

Status: accepted for opt-in workspaces. Extends [ADR 0359](0359-workspace-app-runtime.md).

## Context

A workspace may need private source control and isolated previews before it has a public app domain or managed data provider. Each external operation has a separate cost and may need a different credential. A paid preview should be able to refresh within its approved lifetime.

## Decision

An operator can set `internalOnly` per workspace. With this profile, a private GitHub merge remains part of review. The release pointer selects the checked local artifact associated with that commit. Public and hybrid publication, managed hosting and database changes are unavailable. Include the delivery mode in the reviewed release inputs and revalidate it at activation. Existing hosted profiles keep the external verification path.

A workspace owner chooses the installation and budget. A configured server ceiling bounds that budget, outstanding reservations and execution. A budget of zero permits only free operations. Automated edits can refresh a running preview when its provider enforces the same generation, origin and expiration. A price or dependency change requiring a fresh session must go through the opening flow.

Where a wildcard zone is unavailable, a durable project can provision a single-purpose relay on a dedicated provider subdomain. The controller owns a persistent per-lease marker and compares it before enabling or retiring a relay. The controller stores the provider credential and the source tree runs without it in an isolated container. The gateway validates the exact origin, exchanges the launch code and consults the workspace on every request.

## Consequences

Provider limits, propagation delay and token scope apply to each relay. Account-level script editing is a significant permission. Keep the controller private to the operators and monitor cleanup. A failed cleanup leaves a durable lease for the next alarm. Internal-only installations retain an independent path for static apps when preview infrastructure is unavailable. See the [operations guide](../workspace-apps/operations.md).
