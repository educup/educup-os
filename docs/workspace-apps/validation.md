# Workspace Apps pilot

Use the [operator guide](operations.md) to decide which providers to enable. The built-in path works with providers unset. Time each provider separately before giving members a service target.

## Reproduce with synthetic data

From a checkout with locked dependencies installed, run the following on an isolated development machine with Bun, Chromium and Docker. The sandbox exercise builds a local image and then runs generated input with networking off, read-only root, two CPUs, 2400 MB and a non-root user. Never pass an unreviewed application or mount a host socket into a preview.

```sh
bun packages/engine/scripts/studio-release-benchmark.ts 20
bun scripts/studio-frame-check.ts
bun packages/engine/scripts/studio-data-check.ts
(
  cd deploy/studio-sandbox
  bun install --frozen-lockfile
  bun run prepareImage
  docker build -t local/workspace-preview:pilot ./image
)
bun deploy/studio-sandbox/benchmark.ts local/workspace-preview:pilot 20
docker image rm local/workspace-preview:pilot
```

The frame check needs a local Chromium executable (`CHROME_BIN`). The database check starts a disposable private network with PostgreSQL 17 and PostgREST v14.14. Preload the images if the host has restricted registry access. The sandbox script checks all seven starters before timing the leave app. A failed assertion stops the run. Preserve the returned JSON including raw samples for comparisons.

## Results on December 27, 2026

Linux x86-64, Bun 1.5.0, local host and loopback, no cloud region. Times are milliseconds. Each percentile uses the nearest rank of the measured samples. The Vite fixture had 39 files and 72,258 bytes of serialized source. The PGlite publication fixture used two accepted revisions of the static leave starter (34 files, 31,712 bytes). Target values are pilot goals.

| Operation | n | p50 | p95 | Target |
| --- | ---: | ---: | ---: | ---: |
| File update through Vite hot update notification | 20 | 88 | 152 | 1,000 |
| Reopen on a running server through the readiness check | 20 | 173 | 240 | 5,000 |
| Recreate a stopped preview from the saved source | 20 | 692 | 1,368 | 10,000 |
| New draft from local image through readiness | 20 | 678 | 1,550 | 15,000 |
| Record publication request | 20 | 4.38 | 4.93 | — |
| Approve and activate prebuilt embedded version | 20 | 9.91 | 11.11 | 5,000 |
| Record rollback request | 20 | 4.31 | 5.04 | 3,000 |
| Approve and activate previous embedded version | 20 | 9.53 | 10.63 | — |
| Launch a member session and verify the current bundle | 40 | 9.88 | 11.19 | — |

A lost preview starts a fresh container, as does the first open. Neither includes pulling an image, reserving capacity or installing arbitrary dependencies. Hot update timing ends when a connected client receives an update event. Browser rendering and network transit to an end user are separate costs. Approval timing excludes human review. The member test redeems a single-use code and checks that the returned release ID, version and entry asset match. Rollback changes the active artifact and preserves application data.

One separate database run applied three migrations in 283 ms. It exercised scoped ES256 assertions, row visibility, private object access, permission changes, approvals and retries. It cannot predict hosted provisioning or a migration against an existing large dataset.

### Public edge pilot

A disposable Cloudflare Worker with two assets alternated two previously uploaded versions. A single client polled a version marker and an asset together after each deployment. The region was Cloudflare's global edge with one observation point, without a fixed data center. The table counts the first matching pair that continued to agree through the end of the observation window. The request clock starts before sending the deployment. Three samples per direction mean p95 is the slowest observed time.

| Direction | n | API acknowledgement p50 / p95 | Request to sustained match p50 / p95 | Last observation p50 / p95 |
| --- | ---: | ---: | ---: | ---: |
| Promote | 3 | 597 / 687 | 1,008 / 1,976 | 1,468 / 2,470 |
| Restore | 3 | 735 / 847 | 1,086 / 1,266 | 1,543 / 1,720 |

One provider acknowledgement can precede actual asset availability. Recheck the expected version and content after switching traffic. The pilot used a disposable address and removed the Worker afterward. It establishes neither global convergence nor reachability from a particular country.

## Client and provider evidence

- A real local server and two synthetic members completed a leave request from a desktop Chromium window and a second from the Android 15 emulator. The other member confirmed each decision in a separate narrow web session. Each request appeared once on the team calendar. Android showed four approved days after refresh. Its draft editor saved a change and restored a previous file as a new checkpoint. A concurrent change prevented an obsolete restore with HTTP 409. The new head survived. The native Support row also reached the connection setup screen.
- A separate Chromium check uses the web host and both mobile message protocols with the same generated form. The initial pilot exposed a sandbox that blocked the browser's built-in form submission before the script ran. The local-event test now checks required fields, exact inputs and a single review without granting network or form navigation permission. The iOS protocol check is browser-based. A native iPhone and a desktop installer remain separate release checks.
- The optional preview gateway DNS module passed Terraform validation and three mocked plans on Terraform 1.17.3 with Cloudflare 5.30.0. The primary account did not allow container provisioning in the pilot. No paid upgrade, managed database, customer domain or alternative hosted sandbox was provisioned. No attributable provider invoice was available. Treat hosted cost and cold startup as unmeasured.
- Keep static embedded use available independently. Require a real GitHub-to-Workers build, a verified custom hostname, provider credentials, capacity and cost evidence before turning on those paths for a workspace. The independent Worker asset trial did not create a GitHub installation or exercise the hosted build trigger.

## Checks for the target installation

1. Run the disabled-installation tests in `apps/server/test/studio.test.ts` and `studio-oauth.test.ts`. Confirm that Apps is absent from navigation and an authenticated deep link cannot reach the catalog. In an enabled test workspace, exercise the OAuth, scoped tool and replay cases in `studio-mcp.test.ts`.
2. Follow [the example](quickstart.md) with two members. Give one member run access only. Verify source, reviewer, publication, spend, records and runtime checks through both a client and the API. Revoke access with a file open, advance the draft during a restore confirmation and switch releases during review. The existing confirmations must not apply to new revisions.
3. Exercise an anonymous public route and a protected route in a disposable domain owned by the installation. Test the actual GitHub installation, Workers Builds connection, lost build callback, bounded retry and rollback. Time DNS validation, certificate issuance and cold allocation separately. Verify cleanup against resource IDs recorded in the project.
4. Before enabling hosted previews or managed data, repeat with the selected sandbox provider and Supabase project. Record region, cold start, migration, storage, authorization refresh, rollback and cost. Verify the provider backup and restore procedure on test data. A local passing run supplies no estimate for these operations.
5. Check from each target network, including restricted networks. Keep provider-dependent creation and spending unavailable where configuration, consent, hosting or access is still pending.
