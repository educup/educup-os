import { existsSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ControlStatus } from "@agenteschat/adapters/runner-control";
import { askComputer } from "./computer-control";
import { installComputer, launchComputer, runningAt, stopComputer } from "./computer-service";
import {
  adopt,
  assertPrivate,
  boundConfig,
  type Computer,
  computerRoot,
  computerState,
  computers,
  EDUCUP_ORIGIN,
  entryHome,
  legacyHomes,
  migrationCandidate,
  newComputer,
  privateDirectory,
  rollbackComputer,
  selectComputer,
} from "./computer-state";
import { configPath, normalizeServerUrl, pauseOf, readStoredConfig, writeConfig } from "./config";
import { RUNNER_VERSION } from "./errors";
import { acquireLock } from "./lock";
import { requestUpgrade } from "./managed-update";

const HELP = `EducUp OS • connected computers

  educup-os login [--server https://os.educup.io] [--new] [--name NAME] [--no-exec] [--start]
  educup-os status [--json]
  educup-os doctor [--json]
  educup-os start | stop | restart
  educup-os service install | uninstall
  educup-os update
  educup-os folders list | allow PATH | remove PATH
  educup-os tools list | enable TOOL | disable TOOL
  educup-os logout
  educup-os migrate [--from PATH] [--apply]
  educup-os rollback
  educup-os forget --confirm

Use --workspace ID from status if more than one workspace is paired.
Login pairs via your browser. Start runs until stopped, service install also starts at login.
Stop leaves login enabled. Service uninstall stops and disables it. Logout revokes the pairing.
Forget removes signed-out local state only. Migration previews before --apply and keeps the original path.
Tools and folders keep their existing grants. Desktop automation needs an unlocked graphical session.`;

export interface CliArgs {
  positional: string[];
  flags: Map<string, string | true>;
  lists: Map<string, string[]>;
}
const option = (p: CliArgs, key: string) => {
  const value = p.flags.get(key);
  return typeof value === "string" ? value : undefined;
};

export function loginServer(input: string) {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new Error("Enter the URL of the EducUp OS server.");
  }
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !(
      url.protocol === "https:" ||
      (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
    )
  )
    throw new Error("Use an HTTPS server address without credentials, query or fragment.");
  return normalizeServerUrl(input);
}

export async function computerReport(c: Computer) {
  const cfg = readStoredConfig(c.home);
  const state = computerState(c.home);
  const holder = runningAt(c.home);
  let live: ControlStatus | undefined;
  if (holder)
    try {
      live = await askComputer<ControlStatus>(c.home, { type: "status" });
    } catch {
      /* The owner might need an upgrade. */
    }
  const connection = !cfg?.token ? "signed-out" : !holder ? "stopped" : !live ? "unavailable" : live.connection;
  const paused = live?.paused.paused ?? pauseOf(cfg).paused;
  const permissions = [...new Set(live?.permissions?.map((item) => item.permission) ?? [])];
  const graphical = process.platform === "linux" ? Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY) : null;
  const recovery: string[] = [];
  if (connection === "offline" || connection === "connecting")
    recovery.push("Check the network. Reconnection is automatic.");
  if (connection === "stopped") recovery.push("Run educup-os start.");
  if (connection === "unavailable")
    recovery.push("The owner did not answer. Check that desktop and CLI versions are compatible.");
  if (connection === "signed-out" || connection === "refused")
    recovery.push("Check the pairing in Computers before signing in again.");
  if (connection === "outdated") recovery.push("Run educup-os update.");
  if (paused) recovery.push("Resume this computer in Computers.");
  if (graphical === false)
    recovery.push("Headless commands can run. Screen capture and desktop actions need a graphical login.");
  if (permissions.length) recovery.push("Grant only the required OS permissions to the service executable.");
  // Explicit allowlist: device tokens, grant paths, tenant names, process output and even redacted triggers stay local.
  return {
    workspace: c.id,
    connection,
    paused,
    autostart: state?.installed === true,
    version: live?.version ?? holder?.version ?? RUNNER_VERSION,
    ...(live?.refusedReason ? { reason: live.refusedReason } : {}),
    graphical,
    permissions,
    recovery,
  };
}

async function logout(c: Computer) {
  const cfg = boundConfig(c.home);
  await installComputer(c, false);
  await stopComputer(c);
  const lock = acquireLock(c.home, "logout");
  if (!lock.ok) throw new Error("The pairing is still in use.");
  try {
    const now = boundConfig(c.home);
    if (now.token !== cfg.token || now.machineId !== cfg.machineId)
      throw new Error("The pairing changed. Inspect it before signing out.");
    const result = await fetch(loginServer(cfg.server) + "/api/machines/logout", {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(15000),
      headers: { authorization: "Bearer " + cfg.token },
    });
    if (result.status !== 204 && result.status !== 401)
      throw new Error("Could not revoke the pairing. It was kept locally. Check the server and retry.");
    const state = computerState(c.home);
    writeConfig({ machineId: cfg.machineId, server: cfg.server, workspace: cfg.workspace, exec: false }, c.home);
    if (state?.source) rmSync(path.join(c.home, "educup-before-" + c.id + ".json"), { force: true });
    console.log(
      result.status === 204
        ? "Pairing revoked. Workspace files are unchanged."
        : "The server already rejected this token. Local credentials removed.",
    );
  } finally {
    lock.release();
  }
}

async function upgrade(c: Computer) {
  const cfg = boundConfig(c.home);
  const response = await fetch(loginServer(cfg.server) + "/api/machines/release", {
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error("Could not check the signed release. The current version is unchanged.");
  const { version } = (await response.json()) as { version: string };
  const result = await requestUpgrade(c.home, version);
  if (!result) {
    console.log("Already up to date.");
    return;
  }
  if (!runningAt(c.home)) await launchComputer(c);
  console.log(
    "Verified candidate " +
      version +
      ". Activation waits for idle and a successful connection. Check educup-os status.",
  );
}

function preview(p: CliArgs) {
  const homes = legacyHomes(option(p, "from"));
  const rows = homes.map((home) => {
    try {
      return migrationCandidate(home);
    } catch {
      return { home, skipped: "No verified EducUp user pairing." };
    }
  });
  if (!p.flags.has("apply")) {
    console.log(JSON.stringify(rows, null, 2));
    return;
  }
  const home = homes[0];
  if (!option(p, "from") || !home || homes.length !== 1)
    throw new Error("Choose the listed home with migrate --from PATH --apply.");
  const c = adopt(home);
  console.log(
    "Adopted workspace " +
      c.id +
      ". Use service install to start at login, or rollback to return the previous startup setting.",
  );
}

function forget(c: Computer, p: CliArgs) {
  if (!p.flags.has("confirm"))
    throw new Error("Review the workspace selection. Add --confirm to remove signed-out local state.");
  const state = computerState(c.home);
  if (!state || state.source || state.installed || c.home !== entryHome(c.id))
    throw new Error(
      "Only a standalone home without a login service can be removed. Adopted directories stay in place.",
    );
  assertPrivate(c.home, true);
  const lock = acquireLock(c.home, "forget");
  if (!lock.ok) throw new Error("Stop this computer first.");
  try {
    const config = readStoredConfig(c.home);
    if (config?.token || config?.previousToken) throw new Error("Run educup-os logout first.");
    if (
      config?.workspace &&
      (path.resolve(config.workspace) === c.home || path.resolve(config.workspace).startsWith(c.home + path.sep))
    )
      throw new Error("The workspace contains user files. Leave it in place.");
    rmSync(c.home, { recursive: true });
    console.log("Removed signed-out local computer state.");
  } finally {
    lock.release();
  }
}

async function login(
  p: CliArgs,
  list: Computer[],
  selected: string | undefined,
  pair: (args: CliArgs) => Promise<number>,
) {
  const existing = selected ? selectComputer(list, selected) : undefined;
  const server = loginServer(
    option(p, "server") ?? (existing ? readStoredConfig(existing.home)?.server : undefined) ?? EDUCUP_ORIGIN,
  );
  if (p.flags.has("enroll-file"))
    throw new Error("A personal computer requires browser confirmation. Use educup-os login.");
  if (p.flags.has("new") && selected) throw new Error("Use either --new or --workspace.");
  const eligible = list.filter((c) => readStoredConfig(c.home)?.server === server);
  const chosen = existing ?? (!p.flags.has("new") && eligible.length ? selectComputer(eligible) : undefined);
  if (chosen) {
    const prev = readStoredConfig(chosen.home);
    if (prev?.server !== server) throw new Error("This workspace belongs to another server. Use --new.");
    if (prev?.token) {
      console.log("Already paired as workspace " + chosen.id + ". Use --new for another workspace.");
      return 0;
    }
    if (computerState(chosen.home)?.source) throw new Error("This adopted pairing was signed out. Use --new.");
  }
  const c = chosen ?? newComputer();
  const lock = acquireLock(c.home, "login");
  if (!lock.ok) throw new Error("Stop this computer before pairing.");
  process.env.AGENTES_RUNNER_HOME = c.home;
  p.flags.set("server", server);
  if (!chosen && !option(p, "dir")) p.flags.set("dir", path.join(os.homedir(), "educup-os", c.id));
  // A fresh home already has no previous token. Browser approval decides which workspace is paired.
  try {
    const code = await pair(p);
    if (!code) {
      boundConfig(c.home);
      console.log("Workspace " + c.id + ". To resume at login, run educup-os service install --workspace " + c.id);
    }
    if (code) return code;
  } finally {
    lock.release();
    if (!chosen && !existsSync(configPath(c.home))) rmSync(c.home, { recursive: true, force: true });
  }
  if (p.flags.has("start")) await launchComputer(c);
  else console.log("To run once, use educup-os start --workspace " + c.id);
  return 0;
}

/** Return undefined only for commands that the existing runner handles with the selected home. */
export async function computerCli(p: CliArgs, pair: (args: CliArgs) => Promise<number>): Promise<number | undefined> {
  const [action, sub] = p.positional;
  if (action === "help" || !action || p.flags.has("help")) {
    console.log(HELP);
    return 0;
  }
  if (p.flags.has("home") || p.flags.has("system") || p.flags.has("host"))
    throw new Error("Use --workspace for a personal computer or migrate --from for an existing installation.");
  if (action === "migrate") {
    preview(p);
    return 0;
  }
  const list = computers();
  const selected = option(p, "workspace");
  if (action === "login" || action === "pair") {
    privateDirectory(computerRoot());
    const registration = acquireLock(computerRoot(), "registration");
    if (!registration.ok) throw new Error("Finish the other browser confirmation before starting another.");
    try {
      return await login(p, computers(), selected, pair);
    } finally {
      registration.release();
    }
  }
  if (action === "status" || action === "doctor") {
    const reports = await Promise.all((selected ? [selectComputer(list, selected)] : list).map(computerReport));
    if (p.flags.has("json")) console.log(JSON.stringify(reports));
    else {
      if (!reports.length) console.log("Not signed in. Run educup-os login or educup-os migrate.");
      for (const r of reports) {
        console.log(
          `${r.workspace}  ${r.connection}${r.paused ? " (paused)" : ""}  v${r.version}  login: ${r.autostart ? "on" : "off"}`,
        );
        if (action === "doctor") {
          if (r.permissions.length) console.log("Missing OS permissions: " + r.permissions.join(", "));
          for (const advice of r.recovery) console.log(advice);
        }
      }
    }
    return 0;
  }
  const c = selectComputer(list, selected);
  process.env.AGENTES_RUNNER_HOME = c.home;
  switch (action) {
    case "start":
      await launchComputer(c);
      break;
    case "stop":
      await stopComputer(c);
      break;
    case "restart":
      await stopComputer(c);
      await launchComputer(c);
      break;
    case "service":
      if (sub !== "install" && sub !== "uninstall") throw new Error("Use service install or service uninstall.");
      await installComputer(c, sub === "install");
      break;
    case "logout":
      await logout(c);
      break;
    case "update":
      await upgrade(c);
      break;
    case "rollback":
      rollbackComputer(c);
      break;
    case "forget":
      forget(c, p);
      break;
    default:
      boundConfig(c.home);
      return undefined;
  }
  return 0;
}
