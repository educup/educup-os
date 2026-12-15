<!-- install -->
## Installing EducUp OS

**Windows.** The installer is unsigned. If SmartScreen shows **Windows protected your PC**, select **More info**, then **Run anyway**. The installer downloads Microsoft Edge WebView2 if the runtime is missing, so keep an internet connection available during installation.

**macOS.** The app is ad-hoc signed and ships without Apple notarization. Move EducUp OS to Applications, right-click it, then choose **Open**. If macOS blocks the launch, open **System Settings → Privacy & Security → Open Anyway**. After verifying the package's SHA-256, you can also remove its quarantine flag with `xattr -d com.apple.quarantine "/Applications/EducUp OS.app"`.

**Linux.** Install the `.deb` with `sudo apt install ./<filename>.deb` or make the AppImage executable and run it.

**Moving from 0.9.13 or another manual build.** Wait for agents to finish, quit the app and install this release over the existing app using the same package format. Keep your workspace data. Replace an AppImage at its existing path and keep it executable. Open Settings > Updates and choose Check now. Signed builds check at startup and hourly. The tray shows newer versions. Nightly installation runs between 03:00 and 05:00 local time when runners are idle. Debian packages require an interactive update.
