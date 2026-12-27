import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PassThrough } from "node:stream";
import type { ControlOut, ControlStatus } from "@agenteschat/adapters/runner-control";
import { computerReport, loginServer } from "../../runner/computer-cli";
import { askComputer, attachComputer, ComputerControl } from "../../runner/computer-control";
import {
  computerService,
  retireLoginService,
  serviceAction,
  windowsTask,
  withSupervisor,
} from "../../runner/computer-service";
import {
  adopt,
  atomicPrivate,
  boundConfig,
  clearComputerPairing,
  computerState,
  computers,
  EDUCUP_DESKTOP,
  EDUCUP_ORIGIN,
  entryHome,
  migrationCandidate,
  newComputer,
  pairedWorkspaces,
  rollbackComputer,
  saveState,
  selectComputer,
  statePath,
} from "../../runner/computer-state";
import { configPath, readStoredConfig, type StoredConfig, writeConfig } from "../../runner/config";
import type { RunnerDaemon } from "../../runner/daemon";
import { acquireLock } from "../../runner/lock";
import { requestUpgrade } from "../../runner/managed-update";
import { launchdPlist, launchdPlistPath, systemdUnit, systemdUnitPath } from "../../runner/service";
import { tempDir } from "./helpers";

let root: string;
const saved = process.env.EDUCUP_OS_HOME;
beforeEach(() => {
  root = tempDir("computer-");
  process.env.EDUCUP_OS_HOME = path.join(root, "state");
});
afterEach(() => {
  if (saved === undefined) delete process.env.EDUCUP_OS_HOME;
  else process.env.EDUCUP_OS_HOME = saved;
  rmSync(root, { recursive: true, force: true });
});
const fake = "agm_synthetic_test_connection";
function pair(home: string, over: StoredConfig = {}) {
  writeConfig(
    {
      machineId: "box",
      orgId: "org",
      orgName: "Company",
      exec: false,
      token: fake,
      server: "https://computer.test",
      workspace: path.join(root, "work"),
      access: { folders: [], tools: { commands: false, claude: false, codex: false } },
      ...over,
    },
    home,
  );
}
test("separate homes, explicit choice, no secrets in reports or cross-server workspace hints", async () => {
  const a = newComputer();
  const b = newComputer();
  pair(a.home);
  pair(b.home, { server: "https://elsewhere.test", orgId: "elsewhere" });
  const list = computers();
  expect(list.length).toBe(2);
  expect(() => selectComputer(list)).toThrow("--workspace");
  expect(selectComputer(list, b.id)).toEqual(b);
  expect(() => entryHome("../org")).toThrow();
  expect(pairedWorkspaces("https://computer.test", b.home)).toEqual({ pairedOrgIds: ["org"] });
  expect(pairedWorkspaces("https://computer.test", a.home)).toEqual({});
  const report = await computerReport(a);
  expect(report).toMatchObject({ connection: "stopped", autostart: false, workspace: a.id });
  for (const secret of [fake, "Company", root, "https://computer.test"])
    expect(JSON.stringify(report)).not.toContain(secret);
  expect(boundConfig(a.home).access?.tools.commands).toBe(false);
  expect(await requestUpgrade(a.home, "0.0.1")).toBe(false);
  await expect(requestUpgrade(a.home, "../9")).rejects.toThrow("Invalid");
});
test("login only accepts clean HTTPS origins or HTTP loopback for development", () => {
  expect(loginServer("http://127.0.0.1:3333/")).toBe("http://127.0.0.1:3333");
  for (const bad of [
    "ftp://example.org",
    "http://example.org",
    "https://example.org/?s=test",
    "https://person@example.org",
    "https://example.org/#hash",
  ])
    expect(() => loginServer(bad)).toThrow();
});
test("adoption keeps the physical directory, permissions and new credentials through interruption and rollback", () => {
  const home = path.join(root, "old desktop");
  pair(home, { managedBy: "desktop" });
  atomicPrivate(path.join(home, "made-by"), EDUCUP_DESKTOP);
  const before = readFileSync(configPath(home), "utf8");
  expect(migrationCandidate(home)).toMatchObject({ machineId: "box", running: false, folders: 0 });
  expect(readFileSync(configPath(home), "utf8")).toEqual(before);
  const locked = acquireLock(home, "desktop");
  if (!locked.ok) throw new Error("lock");
  try {
    expect(() => adopt(home)).toThrow("running");
  } finally {
    locked.release();
  }
  const c = adopt(home);
  expect(c.home).toBe(home);
  expect(computers()).toEqual([c]);
  expect(boundConfig(home).managedBy).toBeUndefined();
  expect(boundConfig(home).access?.tools.commands).toBe(false);
  const backup = path.join(home, "educup-before-" + c.id + ".json");
  if (process.platform !== "win32") expect(statSync(backup).mode & 0o077).toBe(0);
  expect(readFileSync(backup, "utf8")).toBe(before);
  rmSync(path.join(entryHome(c.id), "location.json"));
  expect(adopt(home)).toEqual(c);
  expect(adopt(home)).toEqual(c);
  expect(computers()).toEqual([c]);
  pair(home, { token: fake + "-rotated" });
  rollbackComputer(c);
  expect(computers()).toEqual([]);
  expect(readStoredConfig(home)).toMatchObject({
    machineId: "box",
    token: fake + "-rotated",
    managedBy: "desktop",
    access: { tools: { commands: false } },
  });
  expect(existsSync(backup)).toBe(false);
});
test("a generic terminal needs an EducUp server, refuses other owners, system mode and changed identity", () => {
  const home = path.join(root, "legacy");
  pair(home);
  expect(() => adopt(home)).toThrow("verified");
  pair(home, { server: EDUCUP_ORIGIN, mode: "system" });
  expect(() => adopt(home)).toThrow();
  pair(home, { server: EDUCUP_ORIGIN });
  const stamp = path.join(home, "made-by");
  atomicPrivate(stamp, "upstream.example");
  expect(() => adopt(home)).toThrow("verified");
  expect(existsSync(statePath(home))).toBe(false);
  rmSync(stamp);
  const c = adopt(home);
  pair(home, { server: EDUCUP_ORIGIN, machineId: "changed" });
  expect(() => boundConfig(home)).toThrow("changed");
  expect(() => rollbackComputer(c)).toThrow("changed");
});
test.skipIf(process.platform === "win32")("state and login credentials must be private regular files", () => {
  const { home } = newComputer();
  pair(home);
  chmodSync(configPath(home), 0o644);
  expect(() => boundConfig(home)).toThrow("private");
  chmodSync(configPath(home), 0o600);
  rmSync(statePath(home));
  symlinkSync(configPath(home), statePath(home));
  expect(() => computerState(home)).toThrow("link");
  expect(() => newComputer("..")).toThrow();
});
test("a single supervisor, scoped control, desktop disconnects and busy work", async () => {
  const c = newComputer();
  const { home } = c;
  pair(home);
  let ran = 0;
  await withSupervisor(home, async () => {
    ran++;
    return withSupervisor(home, async () => ++ran);
  });
  expect(ran).toBe(1);
  const owner = acquireLock(home, "worker");
  if (!owner.ok) throw new Error("no owner");
  const service = new ComputerControl(home);
  let shutdown = 0;
  let busy = true;
  const daemon = {
    status: () => ({ connection: "online", paired: true, paused: { paused: false }, seq: 1 }),
    canTransfer: () => !busy,
    shutdown: async () => {
      shutdown++;
    },
  } as unknown as RunnerDaemon;
  const input = new PassThrough();
  const sent: ControlOut[] = [];
  const adapter = attachComputer(home, input, { write: (line) => sent.push(JSON.parse(line)) }, 20);
  const waitFor = async (check: () => boolean) => {
    for (let i = 0; i < 100 && !check(); i++) await Bun.sleep(15);
    expect(check()).toBe(true);
  };
  try {
    input.write('{"id":"first","type":"status"}\n');
    await waitFor(() => sent.length >= 2);
    expect(sent[0]?.type).toBe("hello");
    expect(sent[1]).toMatchObject({ ok: true, data: { connection: "offline", paired: true } });
    await service.listen(daemon);
    await waitFor(() =>
      sent.some((m) => m.type === "event" && m.event.kind === "status" && m.event.status.connection === "online"),
    );
    expect((await askComputer<ControlStatus>(home, { type: "status" })).connection).toBe("online");
    expect((await computerReport(c)).connection).toBe("online");
    await expect(askComputer(home, { type: "service.stop" })).rejects.toThrow("busy");
    await expect(askComputer(home, { type: "unpair" })).rejects.toThrow("logout");
    input.write('{"id":"stop","type":"service.stop"}\n{"id":"quit","type":"shutdown"}\n');
    expect(await adapter).toBe(0);
    expect(shutdown).toBe(0);
    expect(JSON.stringify(sent)).not.toContain(fake);
    expect(sent.find((m) => m.type === "reply" && m.id === "stop")).toMatchObject({ ok: false });
    expect((await askComputer<ControlStatus>(home, { type: "status" })).connection).toBe("online");
    const controlFile = path.join(home, "computer-control.json");
    const good = readFileSync(controlFile, "utf8");
    const replace = (patch: Record<string, unknown>) =>
      atomicPrivate(controlFile, JSON.stringify({ ...JSON.parse(good), ...patch }));
    replace({ version: 99 });
    await expect(askComputer(home, { type: "service.stop" })).rejects.toThrow("Incompatible");
    replace({ secret: "0".repeat(64) });
    await expect(askComputer(home, { type: "service.stop" })).rejects.toThrow("offline");
    expect(shutdown).toBe(0);
    atomicPrivate(controlFile, good);
    busy = false;
    await askComputer(home, { type: "service.stop" });
    expect(shutdown).toBe(1);
  } finally {
    input.end();
    service.close();
    owner.release();
    await adapter;
  }
});
test("service definitions are user-only, contain no tokens and uninstall only their own entries", () => {
  const c = newComputer();
  pair(c.home);
  const d = computerService(c, ["/opt/EducUp OS/educup-os"]);
  const calls: string[][] = [];
  const run = (file: string, args: string[]) => {
    calls.push([file, ...args]);
    return { code: file === "launchctl" && args[0] === "print" ? 1 : 0, output: "" };
  };
  const legacy = systemdUnitPath(root, "agentes-runner");
  mkdirSync(path.dirname(legacy), { recursive: true });
  writeFileSync(legacy, "untouched");
  for (const platform of ["linux", "darwin"] as const) {
    serviceAction(d, "install", platform, run, root);
    const file = platform === "linux" ? systemdUnitPath(root, d.unit) : launchdPlistPath(root, d.label);
    const value = readFileSync(file, "utf8");
    expect(value).toContain("computer-daemon");
    expect(value).toContain(c.home);
    expect(value).not.toContain(fake);
    serviceAction(d, "start", platform, run, root);
    serviceAction(d, "uninstall", platform, run, root);
    expect(existsSync(file)).toBe(false);
  }
  expect(readFileSync(legacy, "utf8")).toBe("untouched");
  expect(calls.filter(([f]) => f === "systemctl").every(([, arg]) => arg === "--user")).toBe(true);
  const windows = windowsTask(d, "install");
  expect(windows).toContain("$d.Principal.RunLevel=0");
  expect(windows).toContain("$d.Principal.LogonType=3");
  expect(windows).toContain("$t.UserId=$sid");
  expect(windows).toContain("(A;;FRFXSD;;;'+$sid+')");
  expect(windows).toContain("$root.RegisterTaskDefinition($task,$d,6,$sid,$null,3,$acl)");
  expect(windows).toContain("$s.MultipleInstances=2");
  expect(windows).toContain("ExecutionTimeLimit='PT0S'");
  expect(windows).toContain("$s.Priority=6");
  expect(windows).not.toContain(fake);
  expect(windowsTask(d, "uninstall")).toContain("$root.DeleteTask($task,0)");
  expect(windowsTask(d, "start")).toContain("$job.Run($null)");
  expect(() => computerService({ ...c, id: "../oops" })).toThrow();
});

test("only the original user's matching service is disabled after verification and restored once", () => {
  const dir = path.join(root, "legacy");
  const home = path.join(dir, "home with $ and %");
  pair(home, { server: EDUCUP_ORIGIN });
  const file = systemdUnitPath(root);
  mkdirSync(path.dirname(file), { recursive: true });
  const unit = (home: string) => systemdUnit({ home, runtime: "/bin/bun", script: "/usr/local/runner.mjs" });
  const actions: string[] = [];
  let enabled = true;
  const host = {
    platform: "linux" as const,
    userHome: root,
    run: (cmd: string, args: string[]) => {
      expect(cmd).toBe("systemctl");
      expect(args[0]).toBe("--user");
      if (args[1] === "is-enabled") return { code: enabled ? 0 : 1, output: enabled ? "enabled" : "disabled" };
      actions.push(args[1] ?? "");
      enabled = args[1] === "enable";
      return { code: 0, output: "" };
    },
  };
  writeFileSync(file, unit(home + "2"), { mode: 0o600 });
  expect(migrationCandidate(home, host).legacy).toBeUndefined();
  writeFileSync(file, unit(home));
  expect(migrationCandidate(home, host).legacy).toMatchObject({ manager: "systemd", enabled: true });
  expect(actions).toEqual([]);
  const c = adopt(home, host);
  expect(actions).toEqual(["disable"]);
  adopt(home, host);
  expect(actions).toEqual(["disable"]);
  writeFileSync(file, unit(home) + "\n# replaced");
  expect(() => rollbackComputer(c, host)).toThrow("changed");
  expect(actions).toEqual(["disable"]);
  writeFileSync(file, unit(home));
  rollbackComputer(c, host);
  expect(actions).toEqual(["disable", "enable"]);
  expect(readFileSync(configPath(home), "utf8")).toContain(fake);
});

test("macOS preserves a foreign LaunchAgent and resumes after a failed disable", () => {
  const home = path.join(root, "mine & yours");
  pair(home, { server: EDUCUP_ORIGIN });
  const file = launchdPlistPath(root);
  mkdirSync(path.dirname(file), { recursive: true });
  const plist = (dir: string) => launchdPlist({ home: dir, runtime: "/usr/local/bin/agentes-runner" });
  let allowed = false;
  let disabled = false;
  const host = {
    platform: "darwin" as const,
    userHome: root,
    run: (_file: string, args: string[]) => {
      if (args[0] === "print-disabled") return { code: 0, output: disabled ? '"chat.agentes.runner" => disabled' : "" };
      if (args[0] === "print" || !allowed) return { code: 1, output: "" };
      disabled = args[0] === "disable";
      return { code: 0, output: "" };
    },
  };
  writeFileSync(file, plist(home + "-other"), { mode: 0o600 });
  expect(migrationCandidate(home, host).legacy).toBeUndefined();
  writeFileSync(file, plist(home));
  expect(() => adopt(home, host)).toThrow("disable");
  const [c] = computers();
  if (!c) throw new Error("missing journal");
  allowed = true;
  expect(adopt(home, host)).toEqual(c);
  expect(disabled).toBe(true);
  rollbackComputer(c, host);
  expect(disabled).toBe(false);
});

test("confirmed revocation clears the pairing proof and disables only the revoked service", async () => {
  const c = newComputer();
  pair(c.home);
  const state = computerState(c.home);
  if (!state) throw Error("missing state");
  saveState({ ...state, installed: true });
  const removed: string[] = [];
  const retire = () =>
    retireLoginService(c.home, (d) => {
      removed.push(d.label);
    });
  const cfg = boundConfig(c.home);
  expect(retire()).toBe(false);
  pair(c.home, { token: "another" });
  expect(() => clearComputerPairing(c.home, cfg)).toThrow("changed");
  pair(c.home, { token: undefined, previousToken: fake });
  expect(retire()).toBe(false);
  clearComputerPairing(c.home, cfg);
  expect(readStoredConfig(c.home)?.previousToken).toBeUndefined();
  expect(readStoredConfig(c.home)?.token).toBeUndefined();
  expect(retire()).toBe(true);
  expect(retire()).toBe(true);
  expect(removed).toEqual(["io.educup.os.runner." + c.id]);
  expect(computerState(c.home)?.installed).toBe(false);
  expect(
    await withSupervisor(c.home, async () => {
      throw Error("cannot connect again");
    }),
  ).toBe(0);
});

test("a revoked LaunchAgent drops its supervisor lock after removing the plist and before bootout", () => {
  const c = newComputer();
  const service = computerService(c, ["/Applications/EducUp OS/educup-os"]);
  const file = launchdPlistPath(root, service.label);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, "login");
  const events: string[] = [];
  serviceAction(
    service,
    "uninstall",
    "darwin",
    (_file, args) => {
      events.push(String(args[0]));
      return { code: 0, output: "" };
    },
    root,
    () => {
      expect(existsSync(file)).toBe(false);
      events.push("unlock");
    },
  );
  expect(events).toEqual(["print", "unlock", "bootout"]);
});
