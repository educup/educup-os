import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, renameSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  LAUNCHD_LABEL,
  launchdPlistPath,
  type RunCommand,
  runSync,
  SERVICE_NAME,
  systemdEnv,
  systemdUnitPath,
  WINDOWS_TASK,
} from "./service";
import { xmlEscape } from "./xml";

export interface LegacyStartup {
  manager: "systemd" | "launchd" | "scheduler" | "startup";
  digest: string;
  enabled: boolean;
}
export type LegacyHost = { platform: NodeJS.Platform; userHome: string; run: RunCommand };
const here = () => ({ platform: process.platform, userHome: os.homedir(), run: runSync });
const digest = (text: string) => createHash("sha256").update(text).digest("hex");
const unit = SERVICE_NAME + ".service";
const domain = () => "gui/" + process.getuid?.();
const label = () => domain() + "/" + LAUNCHD_LABEL;
const filename = (home: string, platform: NodeJS.Platform, userHome: string) =>
  platform === "linux"
    ? systemdUnitPath(userHome)
    : platform === "darwin"
      ? launchdPlistPath(userHome)
      : path.join(home, "bin", "agentes-runner-start.ps1");
const regular = (file: string) => {
  if (!existsSync(file)) return;
  const meta = lstatSync(file);
  if (!meta.isFile() || meta.size > 262144) return;
  if (process.platform !== "win32" && (meta.uid !== process.getuid?.() || (meta.mode & 0o022) !== 0)) return;
  return readFileSync(file, "utf8");
};
const quote = (value: string) => "'" + value.replaceAll("'", "''") + "'";
function windowsEntry(home: string, userHome: string) {
  const folder = process.env.APPDATA || path.join(userHome, "AppData", "Roaming");
  const startup = path.join(folder, "Microsoft", "Windows", "Start Menu", "Programs", "Startup", "agentes-runner.cmd");
  return { startup, saved: path.join(home, "bin", "educup-startup.disabled") };
}
function task(file: string, run: RunCommand, enable?: boolean) {
  const script = [
    "$ErrorActionPreference='Stop'",
    "$t=Get-ScheduledTask -TaskPath '\\' -TaskName " + quote(WINDOWS_TASK) + " -ErrorAction SilentlyContinue",
    "if(!$t){exit 0}",
    "$u=[Security.Principal.WindowsIdentity]::GetCurrent()",
    "$a=$t.Actions[0]",
    "if($t.Actions.Count -ne 1 -or $t.Principal.UserId -notin @($u.Name,$u.User.Value) -or $a.Execute -ne 'powershell.exe' -or !$a.Arguments.EndsWith(" +
      quote('-File "' + file + '"') +
      ")){exit 0}",
    ...(enable === undefined
      ? ["if($t.State -eq 'Disabled'){'disabled'}else{'enabled'}"]
      : [(enable ? "Enable" : "Disable") + "-ScheduledTask -InputObject $t | Out-Null", "'done'"]),
  ].join("\n");
  const result = run("powershell.exe", [
    "-NoProfile",
    "-NonInteractive",
    "-EncodedCommand",
    Buffer.from(script, "utf16le").toString("base64"),
  ]);
  if (result.code) throw new Error("Could not check the old per-user task.");
  return result.output.trim();
}

/** A generic service name is not ownership. Touch only the named user's original entry, bound to the
 * exact verified home, and keep its bytes in place. Never inspect, stop or remove a system service. */
export function legacyStartup(home: string, host: LegacyHost = here()): LegacyStartup | undefined {
  const { platform, userHome, run } = host;
  const file = filename(home, platform, userHome);
  const bytes = regular(file);
  if (!bytes) return;
  if (platform === "linux") {
    if (
      !bytes.split(/\r?\n/).includes("Environment=" + systemdEnv("AGENTES_RUNNER_HOME", home)) ||
      !bytes.includes('Environment="AGENTES_RUNNER_SERVICE=systemd"') ||
      !/^ExecStart=.+ start$/m.test(bytes)
    )
      return;
    const result = run("systemctl", ["--user", "is-enabled", unit]);
    if (!["enabled", "disabled"].includes(result.output))
      throw new Error("Verify the previous systemd user service before migrating.");
    return { manager: "systemd", digest: digest(bytes), enabled: result.output === "enabled" };
  }
  if (platform === "darwin") {
    const flat = bytes.replace(/>\s+</g, "><");
    if (
      !flat.includes("<key>AGENTES_RUNNER_HOME</key><string>" + xmlEscape(home) + "</string>") ||
      !flat.includes("<key>Label</key><string>" + LAUNCHD_LABEL + "</string>") ||
      !flat.includes("<string>start</string></array>")
    )
      return;
    const result = run("launchctl", ["print-disabled", domain()]);
    if (result.code) throw new Error("Cannot inspect the previous login service.");
    return {
      manager: "launchd",
      digest: digest(bytes),
      enabled: !result.output
        .split("\n")
        .some((line) => line.includes('"' + LAUNCHD_LABEL + '"') && /=>\s*(true|disabled)/.test(line)),
    };
  }
  if (platform === "win32") {
    if (!bytes.split(/\r?\n/).includes("$env:AGENTES_RUNNER_HOME = " + quote(home))) return;
    const status = task(file, run);
    if (status) return { manager: "scheduler", digest: digest(bytes), enabled: status === "enabled" };
    const { startup, saved } = windowsEntry(home, userHome);
    const shortcut = regular(startup) ?? regular(saved);
    if (shortcut?.trim().endsWith('-File "' + file + '"') && shortcut.includes("powershell.exe"))
      return { manager: "startup", digest: digest(bytes + shortcut), enabled: existsSync(startup) };
  }
  return;
}

export function transferStartup(
  home: string,
  before: LegacyStartup | undefined,
  restore: boolean,
  host: LegacyHost = here(),
) {
  if (!before?.enabled) return;
  const now = legacyStartup(home, host);
  if (!now || now.manager !== before.manager || now.digest !== before.digest)
    throw new Error("The old service changed. It was left alone.");
  if (now.enabled === restore) return;
  const { run, userHome, platform } = host;
  const change = restore ? "enable" : "disable";
  const act = (cmd: string, args: string[]) => {
    if (run(cmd, args).code)
      throw new Error("Could not " + change + " the original user service. Retry the migration or rollback.");
  };
  switch (before.manager) {
    case "systemd":
      act("systemctl", ["--user", change, unit]);
      break;
    case "launchd":
      if (!restore && run("launchctl", ["print", label()]).code === 0) act("launchctl", ["bootout", label()]);
      act("launchctl", [change, label()]);
      break;
    case "scheduler":
      if (task(filename(home, platform, userHome), run, restore) !== "done")
        throw new Error("The old login task changed.");
      break;
    case "startup": {
      const { startup, saved } = windowsEntry(home, userHome);
      const dest = restore ? startup : saved;
      if (existsSync(dest)) throw new Error("An unrelated Windows startup entry is already there.");
      renameSync(restore ? saved : startup, dest);
      break;
    }
  }
}
