import { RUNNER_RELEASE, RUNNER_TARGETS } from "@agenteschat/adapters/machine-protocol";
import { verifyReleaseDigest } from "./managed-update";

// The trusted HTTPS endpoint verifies each digest with the same public key as the installed CLI. Only
// signed, pinned hex reaches a shell. Neither installer evaluates a URL, label or path from the manifest.
export const RELEASE_BASE = "https://github.com/educup/educup-os/releases/download/runner-v" + RUNNER_RELEASE;
export type Digests = Record<(typeof RUNNER_TARGETS)[number], string>;
export function verifiedDigests(raw: unknown, key?: string): Digests {
  if (
    !raw ||
    typeof raw !== "object" ||
    !("version" in raw) ||
    raw.version !== RUNNER_RELEASE ||
    !("targets" in raw) ||
    !raw.targets ||
    typeof raw.targets !== "object"
  )
    throw new Error("No signed computer release for this version.");
  const values = raw.targets as Record<string, { sha256?: unknown; signature?: unknown }>;
  const result = {} as Digests;
  for (const platform of RUNNER_TARGETS) {
    const digest = values[platform]?.sha256;
    const signature = values[platform]?.signature;
    if (typeof digest !== "string" || typeof signature !== "string" || signature.length !== 88)
      throw new Error("Incomplete computer release");
    verifyReleaseDigest(RUNNER_RELEASE, platform, digest, Buffer.from(signature, "base64"), key);
    result[platform] = digest;
  }
  return result;
}

let published: Promise<Digests> | undefined;
export async function personalInstaller(windows: boolean) {
  published ??= load().catch((err) => {
    published = undefined;
    throw err;
  });
  return installerScript(await published, windows);
}
async function load() {
  const res = await fetch(RELEASE_BASE + "/educup-os.json", { signal: AbortSignal.timeout(12000) });
  if (!res.ok || !res.body) throw new Error("Release not available");
  const reader = res.body.getReader();
  let bytes = 0;
  const chunks: Uint8Array[] = [];
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    bytes += value.length;
    if (bytes > 8192) {
      await reader.cancel();
      throw new Error("Release descriptor too long");
    }
    chunks.push(value);
  }
  return verifiedDigests(JSON.parse(Buffer.concat(chunks).toString("utf8")));
}

export function installerScript(digests: Digests, windows: boolean) {
  if (windows)
    return `$ErrorActionPreference = 'Stop'
if (-not [Environment]::Is64BitOperatingSystem -or $env:PROCESSOR_ARCHITECTURE -notin @('AMD64','x86')) { throw 'EducUp OS needs 64-bit Windows on x64.' }
$dir = Join-Path $env:LOCALAPPDATA 'EducUpOS\\bin'
$exe = Join-Path $dir 'educup-os.exe'
$mark = Join-Path $dir '.educup-os-installed'
$tmp = Join-Path $dir ([guid]::NewGuid().ToString() + '.exe')
$expected = '${digests["win32-x64"]}'
New-Item -ItemType Directory -Path $dir -Force | Out-Null
if (Test-Path -LiteralPath $exe) {
  if ((Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash -eq $expected) {
    $env:Path = "$dir;$env:Path"
    Write-Output 'EducUp OS is already installed. Run educup-os login.'
    return
  }
  if (!(Test-Path -LiteralPath $mark) -or (Get-Content -LiteralPath $mark -Raw).Trim() -ne (Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash) { throw "A different executable already owns $exe. It was left alone." }
}
try {
  Invoke-WebRequest -UseBasicParsing -Uri '${RELEASE_BASE}/educup-os-win32-x64.exe' -OutFile $tmp
  if ((Get-FileHash -LiteralPath $tmp -Algorithm SHA256).Hash -ne $expected) {throw 'EducUp OS download verification failed.'}
  if (Test-Path -LiteralPath $exe) {[IO.File]::Replace($tmp,$exe,$null)} else {[IO.File]::Move($tmp,$exe)}
  [IO.File]::WriteAllText($mark,$expected)
} finally { if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp } }
$path = [Environment]::GetEnvironmentVariable('Path','User')
if ($dir -notin ($path -split ';')) {[Environment]::SetEnvironmentVariable('Path', ("$dir;$path"), 'User')}
$env:Path = "$dir;$env:Path"
Write-Output 'Installed EducUp OS ${RUNNER_RELEASE}. Run educup-os login.'
`;
  return `#!/bin/sh
# The whole script is parsed before the first operation, including with curl | sh.
set -eu
install_educup_os() (
  umask 077
  case "$(uname -s)-$(uname -m)" in
    Linux-x86_64) platform=linux-x64; expected='${digests["linux-x64"]}' ;;
    Darwin-arm64) platform=darwin-arm64; expected='${digests["darwin-arm64"]}' ;;
    Darwin-x86_64) platform=darwin-x64; expected='${digests["darwin-x64"]}' ;;
    *) echo "Supported systems: x64 Linux, macOS on Intel or Apple silicon." >&2; exit 1 ;;
  esac
  if [ "$(id -u)" = 0 ]; then echo 'Run this installer as your normal user without sudo.' >&2; exit 1; fi
  checksum() {
    if command -v sha256sum >/dev/null 2>&1; then sha256sum < "$1" | awk '{print $1}'
    else shasum -a 256 < "$1" | awk '{print $1}'; fi
  }
  dir="$HOME/.local/bin"
  exe="$dir/educup-os"
  mark="$dir/.educup-os-installed"
  mkdir -p "$dir"
  if [ -L "$exe" ] || [ -L "$mark" ]; then echo 'Unexpected symlink. Leaving this installation alone.' >&2; exit 1; fi
  if [ -e "$exe" ]; then
    if [ ! -f "$exe" ]; then echo 'Expected a regular file.' >&2; exit 1; fi
    old=$(checksum "$exe")
    if [ "$old" = "$expected" ]; then echo 'EducUp OS is already installed.'; exit 0; fi
    if [ ! -f "$mark" ] || [ "$old" != "$(cat "$mark")" ]; then echo "Another program already owns $exe. It was left alone." >&2; exit 1; fi
  fi
  tmp=$(mktemp "$dir/.educup-os.XXXXXXXX")
  trap 'rm -f "$tmp"' EXIT
  trap 'exit 1' INT HUP TERM
  curl --proto '=https' --proto-redir '=https' --max-time 600 -fsSL "${RELEASE_BASE}/educup-os-$platform" -o "$tmp"
  if [ "$(checksum "$tmp")" != "$expected" ]; then echo 'EducUp OS download verification failed.' >&2; exit 1; fi
  chmod 700 "$tmp"
  mv -f "$tmp" "$exe"
  printf '%s\\n' "$expected" > "$mark"
  echo "Installed EducUp OS ${RUNNER_RELEASE}. Run $exe login."
)
install_educup_os
`;
}

/** Keep the ten-minute device link separate from the cacheable signed payload. Start once after the
 * browser approves this request. Per-user login startup is always a separate, explicit command. */
export function personalConnect(publicUrl: string, code: string, windows: boolean) {
  const url = new URL(publicUrl);
  const origin = url.origin;
  if (
    (url.protocol !== "https:" &&
      !(url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))) ||
    !/^https?:\/\/[A-Za-z0-9.\-:[\]]+$/.test(origin) ||
    !/^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code)
  )
    throw new Error("Invalid personal installer.");
  if (windows)
    return `$ErrorActionPreference = 'Stop'
$script = (Invoke-WebRequest -UseBasicParsing -Uri '${origin}/api/machines/educup-os.ps1').Content
& ([scriptblock]::Create($script))
& (Join-Path $env:LOCALAPPDATA 'EducUpOS\\bin\\educup-os.exe') login --new --start --server '${origin}' --link '${code}'
if ($LASTEXITCODE -ne 0) { throw 'Could not connect this computer.' }
`;
  return `#!/bin/sh
set -eu
connect_educup_os() (
  script=$(curl -fsS '${origin}/api/machines/educup-os.sh')
  [ -n "$script" ] || exit 1
  printf '%s\\n' "$script" | sh
  exec "$HOME/.local/bin/educup-os" login --new --start --server '${origin}' --link '${code}'
)
connect_educup_os
`;
}
