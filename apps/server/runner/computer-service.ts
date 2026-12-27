import { spawn } from "node:child_process";
import type { EventEmitter } from "node:events";
import { closeSync, existsSync, mkdirSync, openSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { ControlStatus } from "@agenteschat/adapters/runner-control";
import { askComputer } from "./computer-control";
import { atomicPrivate, boundConfig, type Computer, computerState, saveState, validComputerId } from "./computer-state";
import { readStoredConfig } from "./config";
import { thisRunner } from "./launch";
import { acquireLock, readLock, stillHeld } from "./lock";
import {
  launchdPlistPath,
  launchdPlistText,
  type RunCommand,
  runSync,
  type ServiceDefinition,
  systemdUnitPath,
  systemdUnitText,
} from "./service";

export function computerService(c: Computer, program = thisRunner()): ServiceDefinition {
  if (!validComputerId(c.id) || [...program, c.home].some((value) => /[\r\n\0]/.test(value)))
    throw new Error("Invalid service arguments.");
  return {
    unit: "educup-os-" + c.id,
    label: "io.educup.os.runner." + c.id,
    description: "EducUp OS computer " + c.id,
    program,
    args: [
      "computer-daemon",
      "--home",
      c.home,
      ...(process.env.EDUCUP_OS_CLI_UPDATES === "off" ? ["--no-cli-updates"] : []),
    ],
    env: [
      ["NODE_USE_SYSTEM_CA", "1"],
      [
        "AGENTES_RUNNER_SERVICE",
        process.platform === "darwin" ? "launchd" : process.platform === "linux" ? "systemd" : "scheduler",
      ],
      ...(process.env.EDUCUP_OS_CLI_UPDATES === "off" ? [["EDUCUP_OS_CLI_UPDATES", "off"] as [string, string]] : []),
      ["DO_NOT_TRACK", "1"],
      ["BUN_ENABLE_CRASH_REPORTING", "0"],
      ["BUN_CRASH_REPORT_URL", ""],
      ["PATH", process.env.PATH?.replace(/[\r\n]/g, "") ?? "/usr/local/bin:/usr/bin:/bin"],
    ],
    finalExits: [0, 2, 3, 4],
    keepChildren: true,
    log: path.join(c.home, "service.log"),
  };
}

type Action = "install" | "start" | "uninstall";
const psQuote = (s: string) => "'" + s.replaceAll("'", "''") + "'";

/** A per-user interactive logon, including when there is no password to save. Never run elevated. */
export function windowsTask(d: ServiceDefinition, action: Action) {
  const [exe, ...rest] = d.program;
  if (!exe || [...rest, ...d.args].some((v) => v.includes('"') || v.endsWith("\\")))
    throw new Error("Invalid Windows service path.");
  const args = [...rest, ...d.args].map((v) => '"' + v + '"').join(" ");
  return [
    "$ErrorActionPreference='Stop'",
    "$identity=[System.Security.Principal.WindowsIdentity]::GetCurrent()",
    "$sid=$identity.User.Value",
    "$task=" + psQuote(d.label),
    // Use the native scheduler on every edition of Windows. Loading the ScheduledTasks CIM
    // module on each invocation can take longer than the worker's entire restart timeout.
    "$scheduler=New-Object -ComObject Schedule.Service",
    "$scheduler.Connect()",
    "$root=$scheduler.GetFolder('\\')",
    ...(action === "install"
      ? [
          "$d=$scheduler.NewTask(0)",
          "$d.Principal.UserId=$sid",
          "$d.Principal.LogonType=3", // TASK_LOGON_INTERACTIVE_TOKEN
          "$d.Principal.RunLevel=0", // TASK_RUNLEVEL_LUA, even if the installing terminal was elevated
          "$a=$d.Actions.Create(0)",
          "$a.Path=" + psQuote(exe),
          "$a.Arguments=" + psQuote(args),
          "$t=$d.Triggers.Create(9)", // TASK_TRIGGER_LOGON
          "$t.UserId=$sid",
          "$s=$d.Settings",
          "$s.Hidden=$true",
          "$s.DisallowStartIfOnBatteries=$false",
          "$s.StopIfGoingOnBatteries=$false",
          "$s.StartWhenAvailable=$true",
          "$s.ExecutionTimeLimit='PT0S'",
          "$s.RestartInterval='PT1M'",
          "$s.RestartCount=30",
          "$s.MultipleInstances=2", // TASK_INSTANCES_IGNORE_NEW
          // Give the worker and its approved commands the same normal priority as a terminal.
          "$s.Priority=6",
          // A terminal can have an elevated token while the interactive task always runs limited.
          // The same user must still be able to run and retire this task after a server revocation.
          "$acl='D:(A;;FA;;;SY)(A;;FA;;;BA)(A;;FRFXSD;;;'+$sid+')'",
          "$null=$root.RegisterTaskDefinition($task,$d,6,$sid,$null,3,$acl)",
        ]
      : action === "start"
        ? ["$job=$root.GetTask($task)", "$null=$job.Run($null)"]
        : [
            // Missing is idempotent. Access denied must remain visible to doctor and uninstall.
            "try { $root.DeleteTask($task,0) } catch { if ($_.Exception.GetBaseException().HResult -ne -2147024894) { throw } }",
          ]),
  ].join("\n");
}

export function serviceAction(
  d: ServiceDefinition,
  action: Action,
  platform: NodeJS.Platform = process.platform,
  run: RunCommand = runSync,
  userHome = os.homedir(),
  beforeUnload?: () => void,
) {
  const exec = (file: string, args: string[]) => {
    const result = run(file, args);
    if (result.code !== 0)
      throw new Error(
        `Could not ${action} the EducUp OS login service with ${file}. Check your signed-in user's service manager.`,
      );
  };
  if (platform === "linux") {
    const file = systemdUnitPath(userHome, d.unit);
    if (action === "start") {
      exec("systemctl", ["--user", "start", d.unit]);
      return;
    }
    if (action === "install") {
      mkdirSync(path.dirname(file), { recursive: true });
      atomicPrivate(file, systemdUnitText(d, "default.target"));
      exec("systemctl", ["--user", "daemon-reload"]);
      exec("systemctl", ["--user", "enable", d.unit]);
    } else if (existsSync(file)) {
      exec("systemctl", ["--user", "disable", d.unit]);
      rmSync(file, { force: true });
      exec("systemctl", ["--user", "daemon-reload"]);
    }
    return;
  }
  if (platform === "darwin") {
    const file = launchdPlistPath(userHome, d.label);
    const user = "gui/" + process.getuid?.();
    const loaded = run("launchctl", ["print", user + "/" + d.label]).code === 0;
    if (action === "start") {
      if (!loaded) exec("launchctl", ["bootstrap", user, file]);
      else exec("launchctl", ["kickstart", user + "/" + d.label]);
    } else {
      // A revoked LaunchAgent may be removing itself. Do not leave a file that starts it on the next login.
      if (action === "uninstall") rmSync(file, { force: true });
      if (loaded) {
        // bootout can terminate the very supervisor removing this job, even before finally runs.
        // The marker is signed out and the plist is gone, so release only its own lock now.
        if (action === "uninstall") beforeUnload?.();
        exec("launchctl", ["bootout", user + "/" + d.label]);
      }
      if (action === "install") {
        mkdirSync(path.dirname(file), { recursive: true });
        atomicPrivate(file, launchdPlistText(d));
        exec("launchctl", ["enable", user + "/" + d.label]);
      }
    }
    return;
  }
  if (platform === "win32") {
    exec("powershell.exe", [
      "-NoProfile",
      "-NonInteractive",
      "-WindowStyle",
      "Hidden",
      "-EncodedCommand",
      Buffer.from(windowsTask(d, action), "utf16le").toString("base64"),
    ]);
    return;
  }
  throw new Error("Supported login services are systemd, launchd and Windows Task Scheduler.");
}

export const runningAt = (home: string) => {
  const holder = readLock(home);
  return holder && stillHeld(holder) ? holder : null;
};

async function awaitState(home: string, started: boolean) {
  for (let i = 0; i < 120; i++) {
    if (started && runningAt(home)) {
      try {
        return await askComputer<ControlStatus>(home, { type: "status" });
      } catch {
        /* The worker may still be binding. */
      }
    } else if (!started && !runningAt(home) && !liveSupervisor(home)) return;
    await delay(100);
  }
  throw new Error("The computer did not change state in time. Check educup-os doctor before retrying.");
}
const SUPERVISOR_LOCK = "computer-supervisor.lock";
function liveSupervisor(home: string) {
  const owner = readLock(home, SUPERVISOR_LOCK);
  return owner && stillHeld(owner);
}

export async function launchComputer(c: Computer) {
  const state = computerState(c.home);
  if (!state || state.id !== c.id) throw new Error("Unknown computer.");
  boundConfig(c.home);
  if (!runningAt(c.home) && !liveSupervisor(c.home)) {
    if (state.installed) serviceAction(computerService(c), "start");
    else {
      const def = computerService(c);
      const fd = openSync(path.join(c.home, "service.log"), "a", 0o600);
      try {
        const child = spawn(def.program[0] as string, [...def.program.slice(1), ...def.args], {
          env: { ...process.env, ...Object.fromEntries(def.env) },
          stdio: ["ignore", fd, fd],
          detached: true,
          windowsHide: true,
        });
        await new Promise<void>((resolve, reject) => {
          const events = child as unknown as EventEmitter;
          events.once("spawn", resolve);
          events.once("error", reject);
        });
        child.unref();
      } finally {
        closeSync(fd);
      }
    }
  }
  return await awaitState(c.home, true);
}

export async function stopComputer(c: Computer) {
  if (!runningAt(c.home) && !liveSupervisor(c.home)) return;
  // Refuse if the owner is an older runner. Never signal a PID read from a file.
  await askComputer(c.home, { type: "service.stop" });
  await awaitState(c.home, false);
}

export async function installComputer(c: Computer, install: boolean) {
  const state = computerState(c.home);
  if (!state || state.id !== c.id) throw new Error("No such computer.");
  if (install) boundConfig(c.home);
  if (state.installed === install) {
    if (install) await launchComputer(c);
    return;
  }
  const wasRunning = Boolean(runningAt(c.home));
  await stopComputer(c);
  try {
    serviceAction(computerService(c), install ? "install" : "uninstall");
    saveState({ ...state, installed: install });
    if (install) await launchComputer(c);
  } catch (err) {
    if (install) {
      try {
        serviceAction(computerService(c), "uninstall");
      } catch {
        /* Keep state unchanged if the manager cannot be reached. */
      }
      saveState(state);
    }
    if (wasRunning) await launchComputer(c).catch(() => undefined);
    throw err;
  }
}

/** The worker clears its credentials on confirmed revocation. Remove only this user's matching
 * login entry after it has exited. A failed removal stays visible so service uninstall can retry. */
export function retireLoginService(
  home: string,
  remove: (d: ServiceDefinition) => void = (d) => serviceAction(d, "uninstall"),
) {
  const state = computerState(home);
  const config = readStoredConfig(home);
  if (!state || !config || config.token || config.previousToken) return false;
  if (state.installed) {
    saveState({ ...state, installed: false });
    try {
      remove(computerService(state));
    } catch {
      saveState(state);
      console.error("Could not disable startup. Run educup-os service uninstall --workspace " + state.id);
    }
  }
  return true;
}

export async function withSupervisor(home: string, run: () => Promise<number>) {
  if (liveSupervisor(home)) return 0;
  const lock = acquireLock(home, "supervisor", { file: SUPERVISOR_LOCK });
  if (!lock.ok) return 0;
  const retire = () =>
    retireLoginService(home, (d) =>
      serviceAction(d, "uninstall", process.platform, runSync, os.homedir(), lock.release),
    );
  try {
    if (retire()) return 0;
    boundConfig(home);
    const code = await run();
    if (retire()) return 0;
    return code;
  } finally {
    lock.release();
  }
}
