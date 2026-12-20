# 0322. Compile the server and desktop runner independently

The fork builds the Linux x64 server with the `bun compile` command from Bun 1.5.0. The desktop sidecar uses the same compiler release on Linux x64, Windows x64 and macOS arm64 and x64. The workspace, Docker base, setup and standalone runner installers now pin Bun 1.5.0. This keeps the version aligned with the AOT compiler while preserving each build mode. Existing installations keep their current runtime until updated. No schema change is required.

## Build selection

- Set `BUN_SERVER_COMPILER=aot` in the app build arguments of the fork image workflow and the matching fork Compose test. For a local build use `docker build --build-arg BUN_SERVER_COMPILER=aot -t runtime-test .`. The Dockerfile defaults to `jit` for other builds. The entrypoint forwards all arguments and signals to exactly one process. With `jit` it starts Bun on the original TypeScript entrypoint. Rebuild to change modes.
- Set `BUN_RUNNER_COMPILER` in the desktop installer workflow or run `BUN_RUNNER_COMPILER=aot bash apps/desktop/scripts/build-educup.sh linux` on a prepared builder. Use `macos` or `windows` on those platforms. Choose `jit` for the existing `bun build --compile` sidecar. Each architecture produces one runner. macOS joins both slices before signing. A failed compiler download, integrity check or probe stops the build. Never silently change compiler.
- The independent installer and its update command consume JavaScript at `/runner/agentes-runner.mjs` with Node or Bun. Keep that contract and the existing system service, configuration and home. Machines installed this way remain on JIT. A native replacement requires a signed platform-aware updater before automatic rollout. To test a standalone binary in isolation use `bun scripts/compile-aot.ts runner /tmp/runner bun-linux-x64-baseline` and `bun scripts/aot-runner-smoke.ts /tmp/runner --reconnect` on a disposable Linux host. The optional reconnect test starts a daemon with a temporary workspace and loopback server. The daemon can provision its usual CLI dependencies.
- The build helper checks SHA-512 of each pinned npm archive before extraction and SHA-256 of the compiler before execution. Update both pins per platform together after checking native builds. The build does not replace global tools. The server embeds the watchdog as a second entrypoint. Its migration journal, SQL, fonts, SVG WebAssembly and web assets stay at the original paths in the image. Keep the source and dependencies for the ordinary startup path.

## Validation and rollback

Run the compiler tests, the Compose job and the runner tests. The native probe checks process identity, worker search, Windows process timestamps or a Unix pseudo-terminal. The final sidecar exercises policy checks and concurrent task wrappers. Test disconnect and reconnection with synthetic data before release.

On a disposable Linux checkout with Docker and a free port 38477, run `bash scripts/bench-runtime.sh > samples.jsonl` for nine short rounds or `bash scripts/bench-runtime.sh 55 2400 > paced.jsonl` for longer rounds with 2.4 seconds between writes. The harness clones a freshly migrated PostgreSQL template per round. It alternates installed Bun, the pinned compiler running TypeScript and its AOT output. It warms up five rounds, then samples concurrent message writes and reads, notifications, search, agent listing and WebSocket round trips. Three synthetic agents are created concurrently. No model is called. CPU is in Linux clock ticks, RSS in MiB, times in milliseconds. Compare per-operation percentiles, errors and successful posts per elapsed second, including pacing. Keep the host otherwise idle and repeat in reversed order before attributing a tail change to the compiler. Rate limits remain in force.

Use the normal deployment procedure and keep the previous immutable image locally. Check the backup, current database, both health endpoints, web assets, logs and running process. On a runtime regression redeploy the previous schema-compatible image against the current database with the normal deploy command. Never restore an old dump over newer writes for a runtime rollback. For a lasting rollback change the server build argument and matching Compose check to `jit` and publish a fresh image. For desktop, set the runner compiler to `jit`, prepare a higher patch version and use the existing signed updater. Never reuse a published tag or disable signature verification.

## Bun 1.5.0 validation

On Linux x64 with disposable PostgreSQL 18 databases, put Bun 1.4.4 first on PATH and verify it with `bun --version`. Run `bash scripts/bench-runtime.sh 18` and repeat with the nine modes in reverse order. The stable process uses PATH. The other two use the pinned Bun 1.5.0 baseline build. Each mode ran six samples of 18 measured rounds, with five warmups per sample. Throughput is successful posts divided by total measured seconds. Latency uses the nearest-rank 95th percentile across each mode's measured requests.

| Mode | Posts/s | Post p95 (ms) | Read p95 (ms) | Search p95 (ms) | Errors |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1.4.4 JIT | 8.96 | 198.8 | 169.8 | 264.8 | 0 |
| 1.5.0 JIT | 10.02 | 185.6 | 129.9 | 210.1 | 0 |
| 1.5.0 AOT | 10.52 | 165.6 | 83.0 | 152.8 | 0 |

The host also ran other jobs. Treat these samples as a compatibility check. Repeat on an idle machine with sustained traffic before attributing latency differences to the runtime.
