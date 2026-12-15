# 0312. Signed EducUp OS desktop updates

- Status: Proposed
- Builds on [ADR 0036](0036-desktop-app.md)

## Decision

Only builds with identifier `io.educup.os.desktop` and the EducUp verification key enable Tauri updates. The app checks [the stable manifest](https://github.com/educup/educup-os/releases/latest/download/latest.json) on startup, hourly while running and from Settings > Updates. This contacts GitHub independently of the selected workspace. Telemetry, crash reporting and upstream update requests stay off. The tray banner links to Settings for download progress, cancellation and restart. On failure, use [EducUp Releases](https://github.com/educup/educup-os/releases).

The existing nightly preference defaults to on. From 03:00 to 05:00 local time, the tray checks live jobs before downloading and again before replacing the app. Missing responses, a disabled preference, active work or an expired window defer installation. The Debian package can require administrator interaction and only installs on request. Manual installations can interrupt work, so let jobs finish first.

## Provision once

Use a private directory on encrypted storage outside any checkout. Install Minisign and authenticate GitHub CLI as a release administrator. Check the repository variables and the protected `release` environment first. Keep the original key for all subsequent releases. Replacing it strands installed clients unless you first ship a transition build signed by the old key.

```sh
umask 077
minisign -G -W -p educup.pub -s educup.key
base64 < educup.pub | tr -d '\n' | gh variable set EDUCUP_UPDATER_PUBLIC_KEY -R educup/educup-os
base64 < educup.key | tr -d '\n' | gh secret set EDUCUP_UPDATER_PRIVATE_KEY --env release -R educup/educup-os
```

The private file is unencrypted. Back up the pair in the release vault, verify the backup and remove the temporary files. Never put the private key in a build job or repository variable. Manual workflow builds omit the public key and remain manual. The update signature is independent of Windows Authenticode and Apple notarization.

## Release and verification

1. Bump the desktop version in Tauri configuration, Cargo.toml and the desktop package together. Follow [release protections](../../FORK.md#release-protections) and tag the reviewed commit with the matching `educup-vX.Y.Z`. A prerelease does not advance the stable feed.
2. The protected job validates the inventory and SHA-256 files, signs each update with a trusted version comment, checks the signatures against the build key and uploads the signatures and static manifest with the installers. Tauri verifies the package and version before installation. A missing key or mismatched version stops publication.
3. Versions through 0.9.13 have no automatic bootstrap. Quit after work finishes and manually replace the application with the first updater-enabled release of the same format. Leave workspace and runner data intact. Verify that Check now stays inside Settings.
4. Test from that release to the next stable version on each target below. Check the tray banner, cancel a download, retry and confirm the reopened version and workspace. Start a runner job during a nightly download and verify the app stays open. Test a modified artifact only in an isolated fixture. Run `python3 -B .github/scripts/test_educup_updates.py` with Minisign for the local signing checks.

| Platform | Verification |
| --- | --- |
| Windows x64 | Install the per-user NSIS executable. Confirm the installer closes the old process and reopens the new version. |
| macOS Intel and Apple silicon | Move the app to Applications. Both targets use the same universal .app.tar.gz. Verify both architectures and the bundle signature after restart. |
| Linux x64 AppImage | Use a writable path. Confirm executable permissions and the original path survive replacement. |
| Linux x64 Debian | Check the .deb target, administrator prompt and package version after a manual update. |

For rollback, publish a corrected higher version with the same key. Immutable release assets cannot be overwritten. If the key is lost, distribute a new trusted installer manually.
