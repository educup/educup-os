import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { type LegacyHost, type LegacyStartup, legacyStartup, transferStartup } from "./computer-legacy";
import { configPath, expandHome, type RunnerConfig, readConfig, readStoredConfig, writeConfig } from "./config";
import { acquireLock, readLock, stillHeld } from "./lock";

export const EDUCUP_DESKTOP = "io.educup.os.desktop";
export const EDUCUP_ORIGIN = "https://os.educup.io";
export const STATE_MARKER = "educup-service.json";
export const computerRoot = () => path.resolve(process.env.EDUCUP_OS_HOME || path.join(os.homedir(), ".educup-os"));
export const computerId = () => randomBytes(8).toString("hex");
export const validComputerId = (id: string) => /^[a-z0-9-]{1,64}$/.test(id) && !id.startsWith("-");
export const entryHome = (id: string) => {
  if (!validComputerId(id)) throw new Error("Invalid workspace selection.");
  return path.join(computerRoot(), "orgs", id);
};

export function assertPrivate(file: string, directory = false) {
  const st = lstatSync(file);
  if (directory ? !st.isDirectory() : !st.isFile() || st.nlink !== 1)
    throw new Error("Unexpected link or file type in computer state.");
  if (process.platform !== "win32" && (st.uid !== process.getuid?.() || (st.mode & 0o077) !== 0))
    throw new Error("Computer state must belong to this user and be private (folders 700, files 600).");
}

/** No ACL changes on existing homes, including a legacy installation that may belong to another product. */
export function privateDirectory(dir: string) {
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (process.platform === "win32") {
      const who = execFileSync("whoami.exe", ["/user", "/fo", "csv", "/nh"], { encoding: "utf8", windowsHide: true });
      const sid = who.match(/S-1-(?:\d+-)+\d+/)?.[0];
      if (!sid) throw new Error("Cannot determine this user's Windows account.");
      execFileSync("icacls.exe", [dir, "/inheritance:r", "/grant:r", `*${sid}:(OI)(CI)F`], {
        windowsHide: true,
        stdio: "ignore",
      });
    }
  }
  assertPrivate(dir, true);
}

export function stateText(file: string): string | undefined {
  if (!existsSync(file)) return;
  assertPrivate(file);
  return readFileSync(file, "utf8");
}

export function atomicPrivate(file: string, value: string) {
  const temp = file + "." + randomUUID();
  try {
    writeFileSync(temp, value, { flag: "wx", mode: 0o600 });
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
}

/** One physical home per pairing. Adopting a custom directory keeps account caches and absolute grants in place. */
export interface Computer {
  id: string;
  home: string;
}
export interface ComputerState extends Computer {
  schema: 1;
  installed: boolean;
  source?: "desktop" | "terminal";
  legacy?: LegacyStartup;
  server?: string;
  machineId?: string;
  orgId?: string;
}

export const statePath = (home: string) => path.join(home, STATE_MARKER);
export const pairedAt = (home: string) => {
  assertPrivate(home, true);
  assertPrivate(configPath(home));
  const config = readConfig(home);
  if (!config || config.mode === "system" || config.managedBy === "host")
    throw new Error("Expected a paired, personal computer. Run educup-os login.");
  return config;
};

export function computerState(home: string): ComputerState | undefined {
  const raw = stateText(statePath(home));
  if (!raw) return;
  const state = JSON.parse(raw) as ComputerState;
  if (
    state.schema !== 1 ||
    !validComputerId(state.id) ||
    path.resolve(state.home) !== home ||
    typeof state.installed !== "boolean"
  )
    throw new Error("Incompatible computer state. Update the CLI before continuing.");
  return state;
}
export function saveState(state: ComputerState) {
  assertPrivate(state.home, true);
  atomicPrivate(statePath(state.home), JSON.stringify(state));
}

function children(folder: string) {
  if (!existsSync(folder)) return [];
  assertPrivate(folder, true);
  return readdirSync(folder, { withFileTypes: true })
    .filter((f) => f.isDirectory() && validComputerId(f.name))
    .map((f) => f.name);
}
const aliasPath = (id: string) => path.join(entryHome(id), "location.json");
export function computers(): Computer[] {
  const list: Computer[] = [];
  if (!existsSync(computerRoot())) return list;
  assertPrivate(computerRoot(), true);
  for (const id of children(path.join(computerRoot(), "orgs"))) {
    const dir = entryHome(id);
    assertPrivate(dir, true);
    const alias = stateText(aliasPath(id));
    const home = alias ? JSON.parse(alias).path : dir;
    if (typeof home !== "string" || !path.isAbsolute(home) || !existsSync(home)) continue;
    assertPrivate(home, true);
    const state = computerState(home);
    if (state?.id !== id || !!alias !== Boolean(state.source)) continue;
    list.push({ id, home });
  }
  return list;
}

export function selectComputer(list: Computer[], selected?: string): Computer {
  const matches = selected ? list.filter((c) => c.id === selected) : list;
  const one = matches[0];
  if (!one || matches.length !== 1)
    throw new Error(
      !list.length
        ? "No computer paired. Run educup-os login or educup-os migrate."
        : "Choose --workspace <id> from educup-os status.",
    );
  return one;
}

function reserve(id: string) {
  const root = computerRoot();
  privateDirectory(root);
  privateDirectory(path.join(root, "orgs"));
  const dir = entryHome(id);
  if (existsSync(dir)) throw new Error("Workspace already registered.");
  privateDirectory(dir);
  return dir;
}
export function newComputer(id = computerId()): Computer {
  const home = reserve(id);
  atomicPrivate(path.join(home, "made-by"), EDUCUP_DESKTOP);
  saveState({ schema: 1, id, home, installed: false });
  return { home, id };
}

export function boundConfig(home: string): RunnerConfig {
  const state = computerState(home);
  if (!state) throw new Error("This computer needs an EducUp OS pairing.");
  const config = pairedAt(home);
  if (
    state.source &&
    (state.machineId !== config.machineId || state.server !== config.server || state.orgId !== config.orgId)
  )
    throw new Error("The adopted pairing changed. Check the original installation before continuing.");
  return config;
}

/** Explicit logout and confirmed removal must not leave a pairing proof or an adoption backup
 * that still contains the old token. The caller holds the runner lock for this exact home. */
export function clearComputerPairing(home: string, cfg: RunnerConfig) {
  const state = computerState(home);
  if (!state) throw new Error("Unknown computer.");
  const current = readStoredConfig(home);
  if (
    current?.machineId !== cfg.machineId ||
    current.server !== cfg.server ||
    (current.token && current.token !== cfg.token) ||
    (current.previousToken && !current.token && current.previousToken !== cfg.token)
  )
    throw new Error("The computer identity changed. Check the pairing.");
  writeConfig({ machineId: cfg.machineId, server: cfg.server, workspace: cfg.workspace, exec: false }, home);
  if (state.source) rmSync(path.join(home, "educup-before-" + state.id + ".json"), { force: true });
}

export function legacyHomes(from?: string): string[] {
  if (from) return [path.resolve(expandHome(from))];
  const legacy = path.join(os.homedir(), ".educup-chat-runner", "orgs");
  return [
    ...new Set([
      ...children(legacy).map((id) => path.join(legacy, id)),
      path.join(os.homedir(), ".agentes-runner"),
      ...(process.env.AGENTES_RUNNER_HOME ? [path.resolve(process.env.AGENTES_RUNNER_HOME)] : []),
    ]),
  ].filter((home) => existsSync(configPath(home)));
}

/** Send this server only the workspace ids it already issued to this user. Include legacy EducUp
 * desktop homes. A personal CLI registration must not create a second device in one of them. */
export function pairedWorkspaces(server: string, exceptHome: string) {
  const ids = new Set<string>();
  const homes = computers().map((c) => c.home);
  const legacy = path.join(os.homedir(), ".educup-chat-runner", "orgs");
  if (existsSync(legacy)) {
    for (const name of readdirSync(legacy, { withFileTypes: true })) {
      if (!name.isDirectory() || !validComputerId(name.name)) continue;
      const home = path.join(legacy, name.name);
      const marker = path.join(home, "made-by");
      if (existsSync(marker) && lstatSync(marker).isFile() && readFileSync(marker, "utf8").trim() === EDUCUP_DESKTOP)
        homes.push(home);
    }
  }
  for (const home of new Set(homes)) {
    if (home === exceptHome) continue;
    const peer = readStoredConfig(home);
    if (peer?.token && peer.orgId && peer.server === server) ids.add(peer.orgId);
  }
  return ids.size ? { pairedOrgIds: [...ids] } : {};
}

export function migrationCandidate(home: string, host?: LegacyHost) {
  const config = pairedAt(home);
  const ownerFile = path.join(home, "made-by");
  if (existsSync(ownerFile) && !lstatSync(ownerFile).isFile()) throw new Error("Unexpected ownership link.");
  const owner = existsSync(ownerFile) ? readFileSync(ownerFile, "utf8").trim() : undefined;
  if (
    (owner && owner !== EDUCUP_DESKTOP) ||
    (!owner && config.server !== EDUCUP_ORIGIN) ||
    !config.machineId ||
    !config.orgId
  )
    throw new Error("No verified EducUp pairing here. Leave this installation untouched.");
  const lock = readLock(home);
  return {
    home,
    server: config.server,
    machineId: config.machineId,
    orgId: config.orgId,
    source: config.managedBy === "desktop" ? ("desktop" as const) : ("terminal" as const),
    running: Boolean(lock && stillHeld(lock)),
    folders: config.access?.folders.length ?? 0,
    legacy: legacyStartup(home, host),
  };
}

/** Preview is read-only. Always take the same runner lock before the first change, including on a resumed migration. */
export function adopt(home: string, host?: LegacyHost) {
  const candidate = migrationCandidate(home, host);
  if (candidate.running)
    throw new Error("This pairing is running. Finish jobs and quit the old runner before migration.");
  const owner = acquireLock(home, "migration");
  if (!owner.ok) throw new Error("This pairing is running. Finish jobs and quit the old runner before migration.");
  try {
    const existing = computerState(home);
    if (existing && !existing.source) throw new Error("Already a standalone computer.");
    const { machineId, server, orgId, source } = candidate;
    const config = pairedAt(home);
    if (server !== config.server || machineId !== config.machineId || orgId !== config.orgId)
      throw new Error("Pairing changed during migration.");
    const id = existing?.id ?? computerId();
    if (!existing) {
      if (
        computers().some((c) => {
          const peer = computerState(c.home);
          return peer?.server === server && peer.machineId === machineId;
        })
      )
        throw new Error("This computer is already registered.");
      const backup = path.join(home, "educup-before-" + id + ".json");
      // Only config ownership changes. Back up the exact bytes with restricted permissions.
      atomicPrivate(backup, readFileSync(configPath(home), "utf8"));
      saveState({ schema: 1, id, home, source, server, machineId, orgId, installed: false, legacy: candidate.legacy });
    } else boundConfig(home);
    const raw = JSON.parse(readFileSync(configPath(home), "utf8"));
    if (raw.managedBy === "desktop") {
      delete raw.managedBy;
      atomicPrivate(configPath(home), JSON.stringify(raw, null, 2) + "\n");
    }
    const after = boundConfig(home);
    if (
      after.token !== config.token ||
      after.workspace !== config.workspace ||
      JSON.stringify(after.access) !== JSON.stringify(config.access)
    )
      throw new Error("Migration check failed.");
    if (!existsSync(entryHome(id))) reserve(id);
    else assertPrivate(entryHome(id), true);
    atomicPrivate(aliasPath(id), JSON.stringify({ path: home }));
    // A repeated --apply resumes the recorded transfer, including after writing the alias.
    transferStartup(home, existing ? existing.legacy : candidate.legacy, false, host);
    return { id, home };
  } finally {
    owner.release();
  }
}

export function rollbackComputer({ home, id }: Computer, host?: LegacyHost) {
  const lock = acquireLock(home, "rollback");
  if (!lock.ok) throw new Error("Stop the service before rollback.");
  try {
    const state = computerState(home);
    if (!state?.source || state.installed || state.id !== id)
      throw new Error("Uninstall autostart before rolling back an adopted computer.");
    boundConfig(home);
    const backup = path.join(home, "educup-before-" + id + ".json");
    const original = JSON.parse(stateText(backup) ?? "null");
    if (original?.server !== state.server || original?.machineId !== state.machineId || original?.orgId !== state.orgId)
      throw new Error("The backup does not match this pairing.");
    const current = JSON.parse(readFileSync(configPath(home), "utf8"));
    transferStartup(home, state.legacy, true, host);
    // Never restore an old token, old folder grants or old approvals.
    if (state.source === "desktop") {
      current.managedBy = "desktop";
      atomicPrivate(configPath(home), JSON.stringify(current, null, 2) + "\n");
    }
    rmSync(aliasPath(id), { force: true });
    rmSync(statePath(home), { force: true });
    rmSync(backup, { force: true });
  } finally {
    lock.release();
  }
}
