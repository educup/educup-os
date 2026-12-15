"""Publish a Tauri v2 static manifest from the verified release inventory."""
import base64
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

from verify_educup_release import verify_artifacts


def sign(directory, tag, android, public, private):
    verify_artifacts(directory, android)
    if not re.fullmatch(r"educup-v\d+\.\d+\.\d+(?:-[\w.-]+)?", tag):
        raise ValueError("invalid release tag")
    version = tag.removeprefix("educup-v")
    targets = {
        "windows-x86_64": f"windows-x64-{version}-setup.exe",
        "linux-x86_64-appimage": f"linux-amd64-{version}.AppImage",
        "linux-x86_64-deb": f"linux-amd64-{version}.deb",
        "darwin-aarch64": f"macos-universal-{version}.app.tar.gz",
    }
    platforms = {}
    with tempfile.TemporaryDirectory() as folder:
        key = Path(folder) / "secret"
        pub = Path(folder) / "public"
        key.write_bytes(base64.b64decode(private, validate=True))
        pub.write_bytes(base64.b64decode(public, validate=True))
        signature = Path(folder) / "signature"
        for target, suffix in targets.items():
            asset = directory / f"EducUp-OS-{suffix}"
            if not asset.is_file():
                raise ValueError(f"missing target for {tag}: {target}")
            # The trusted comment binds the artifact to its version even if the feed changes.
            args = ["-m", asset, "-x", signature]
            subprocess.run(["minisign", "-S", "-s", key, "-t", f"version:{version}", *args], check=True)
            subprocess.run(["minisign", "-V", "-q", "-p", pub, *args], check=True)
            encoded = base64.b64encode(signature.read_bytes()).decode("ascii")
            (directory / f"{asset.name}.sig").write_text(encoded)
            platforms[target] = {
                "url": f"https://github.com/educup/educup-os/releases/download/{tag}/{asset.name}",
                "signature": encoded,
            }
    platforms["darwin-x86_64"] = platforms["darwin-aarch64"]
    manifest = {"version": version, "platforms": platforms}
    (directory / "latest.json").write_text(json.dumps(manifest, indent=2) + "\n")


if __name__ == "__main__":
    sign(Path(sys.argv[1]), os.environ["TAG"], os.environ["STORE_SIGNED"] == "true",
         os.environ["EDUCUP_UPDATER_PUBLIC_KEY"], os.environ.pop("EDUCUP_UPDATER_PRIVATE_KEY"))
