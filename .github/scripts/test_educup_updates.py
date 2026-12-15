import base64
import hashlib
import json
from pathlib import Path
import subprocess
import tempfile
import unittest

from sign_educup_updates import sign
from test_verify_educup_release import DESKTOP


class UpdateTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.out = self.root / "out"
        self.out.mkdir()
        for filename in DESKTOP:
            data = filename.encode()
            (self.out / filename).write_bytes(data)
            (self.out / f"{filename}.sha256").write_text(f"{hashlib.sha256(data).hexdigest()}  {filename}\n")
        self.public, self.secret = self.keys("one")

    def keys(self, name):
        pub, key = self.root / f"{name}.pub", self.root / name
        subprocess.run(["minisign", "-G", "-W", "-p", pub, "-s", key], check=True, stdout=subprocess.DEVNULL)
        return base64.b64encode(pub.read_bytes()), base64.b64encode(key.read_bytes())

    def test_platforms_and_signatures(self):
        sign(self.out, "educup-v0.9.10", False, self.public, self.secret)
        manifest = json.loads((self.out / "latest.json").read_text())
        self.assertEqual(manifest["version"], "0.9.10")
        targets = manifest["platforms"]
        self.assertEqual(set(targets), {"linux-x86_64-appimage", "linux-x86_64-deb", "darwin-aarch64",
                                        "darwin-x86_64", "windows-x86_64"})
        self.assertEqual(targets["darwin-aarch64"], targets["darwin-x86_64"])
        for target, item in targets.items():
            url = item["url"]
            self.assertTrue(url.startswith("https://github.com/educup/educup-os/releases/download/educup-v0.9.10/"))
            asset = self.out / url.split("/")[-1]
            ext = {"linux-x86_64-deb": ".deb", "linux-x86_64-appimage": ".AppImage", "windows-x86_64": "-setup.exe"}
            self.assertTrue(asset.name.endswith(ext.get(target, ".app.tar.gz")))
            self.assertEqual(item["signature"], (self.out / f"{asset.name}.sig").read_text())
            sig = self.root / "sig"
            sig.write_bytes(base64.b64decode(item["signature"]))
            self.assertIn(b"trusted comment: version:0.9.10\n", sig.read_bytes())
            args = ["minisign", "-V", "-q", "-p", self.root / "one.pub", "-x", sig, "-m", asset]
            subprocess.run(args, check=True)
            original = asset.read_bytes()
            asset.write_bytes(b"modified")
            self.assertNotEqual(subprocess.run(args, stderr=subprocess.DEVNULL).returncode, 0)
            asset.write_bytes(original)

    def test_wrong_key_or_version_cannot_publish(self):
        other, _ = self.keys("two")
        with self.assertRaises(subprocess.CalledProcessError):
            sign(self.out, "educup-v0.9.10", False, other, self.secret)
        with self.assertRaises(ValueError):
            sign(self.out, "educup-v0.9.11", False, self.public, self.secret)
        self.assertFalse((self.out / "latest.json").exists())


if __name__ == "__main__":
    unittest.main()
