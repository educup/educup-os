# 0324. Signed updates for standalone runners

Settings › Devices lets the person who paired a computer or a workspace administrator request a single update or enable automatic updates for that computer. Bulk update requests a single update per eligible computer, including offline computers. Automatic updates default to off and pairing resets the preference. A machine token can report only that machine's runtime and read its own pending request. The control API never accepts an executable, command or URL.

Run `agentes-runner update` once on existing standalone user installations and restart a manually started process. The original script remains the service launcher. Desktop, system, root and host installations keep their existing update paths. The launcher checks the Ed25519 signature over the release version, platform and binary digest on every launch. Only JIT can migrate to the same version. A newer script supersedes older binaries.

The runner checks for work before download and again before stopping. An active request, held turn, data stream or background task defers activation. A candidate must receive a WebSocket welcome within 60 seconds. Until then the prior selection stays committed. If startup fails the launcher restarts the prior selection and suppresses that attempt until a new manual request or release. A failed signature never stops the current process.

## Release procedure

1. Bump RUNNER_RELEASE for any change to the distributed binary. Verify all four native jobs of the Fork runner candidates workflow on the intended next commit. Download those artifacts with their original directory names and verify the workflow source and commit before signing.
2. Run `bun scripts/sign-runner.ts <artifacts> <empty-output> <key-file>` on the signing host. Keep the Ed25519 private key outside the checkout and CI. The script checks signatures against the embedded public key.
3. Publish all 17 output files together (four runner binaries, four matching EducUp CLI aliases, eight detached signatures and the signed digest map in `educup-os.json`) on the educup/educup-os prerelease tagged runner-v followed by the version, targeting that same commit. Keep it out of latest. Verify public downloads before deploying the server. Never replace a signed version in place.
4. Exercise the bootstrap, migration and reconnect on an isolated computer. Server rollback alone cannot downgrade a computer. For a regression after activation ship a corrected higher version.
