import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { schema } from "@agenteschat/db";
import { computerService, runningAt, serviceAction } from "../runner/computer-service";
import { computerState, saveState } from "../runner/computer-state";
import { readStoredConfig } from "../runner/config";
import { browser, createTestServer, listen, seedOrg, signUp } from "./harness";
import { tempDir } from "./runner/helpers";

async function until<T>(read: () => T | Promise<T>, label: string) {
  const deadline = Date.now() + 16000;
  do {
    const value = await read();
    if (value) return value;
    await Bun.sleep(125);
  } while (Date.now() < deadline);
  throw new Error("Timed out waiting for " + label);
}

// Run the shipped entry point in a separate process with a disposable account. No desktop, cloud,
// model or external login. An explicit local option also exercises the signed-in user's systemd.
test.skipIf(process.platform === "win32")(
  "personal CLI pairs through browser confirmation and executes with every UI closed",
  async () => {
    const t = await createTestServer({ env: { ALLOW_SIGNUP: "true" }, reply: () => ({ chunks: ["ok"] }) });
    const server = listen(t);
    const root = tempDir("educup-test-");
    const state = path.join(root, ".educup-os");
    const env = {
      EDUCUP_OS_CLI_UPDATES: "off",
      HOME: root,
      EDUCUP_OS_HOME: state,
      PATH: process.env.PATH,
      LANG: "C.UTF-8",
      USER: "computer-test",
      TMPDIR: root,
    };
    const main = path.resolve(import.meta.dir, "../runner/main.ts");
    const native = process.env.EDUCUP_TEST_BINARY;
    const cli = async (...args: string[]) => {
      const child = Bun.spawn([...(native ? [native] : [process.execPath, main, "cli"]), ...args], {
        env,
        cwd: root,
        stdout: "pipe",
        stderr: "pipe",
        stdin: "ignore",
      });
      const [code, out, err] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ]);
      if (code) throw new Error("Failed " + args[0] + ": " + err.slice(-240));
      return out;
    };
    let cleanup: (() => void) | undefined;
    let home: string | undefined;
    try {
      const user = browser(t);
      await signUp(user, "owner@example.com");
      const { orgId, agentId } = await seedOrg(user);
      const base = "/api/app/organizations/" + orgId;
      const login = cli("login", "--server", "http://127.0.0.1:" + server.port, "--name", "Service test");
      const pending = await until(
        async () =>
          (await t.db.select({ code: schema.machineDeviceCodes.userCode }).from(schema.machineDeviceCodes))[0],
        "browser login",
      );
      const result = await user(base + "/machines/device/" + pending.code + "/confirm", { json: {} });
      expect(result.status).toBe(201);
      expect(await login).toContain("service install");
      const [report] = JSON.parse(await cli("status", "--json"));
      expect(report.connection).toBe("stopped");
      home = path.join(state, "orgs", report.workspace);
      const config = readStoredConfig(home);
      if (!config?.machineId || !config.token) throw new Error("No pairing");
      const machine = config.machineId;
      const list = async () =>
        ((await (await user(base + "/machines")).json()) as { machines: { id: string; online: boolean }[] }).machines;
      if (process.platform === "linux" && process.env.EDUCUP_TEST_SYSTEMD === "1") {
        const wrapper = path.join(root, "test-launcher");
        const quote = (x: string) => "'" + x.replaceAll("'", "'\\''") + "'";
        const program = native ? [native] : [process.execPath, main];
        mkdirSync(path.join(root, "tmp"), { recursive: true });
        writeFileSync(
          wrapper,
          "#!/bin/sh\nexec env -i HOME=" +
            quote(root) +
            " TMPDIR=" +
            quote(path.join(root, "tmp")) +
            " EDUCUP_OS_CLI_UPDATES=off LANG=C.UTF-8 PATH=" +
            quote(process.env.PATH ?? "") +
            " " +
            program.map(quote).join(" ") +
            ' "$@"\n',
          { mode: 0o700 },
        );
        const def = computerService({ id: report.workspace, home }, [wrapper]);
        const marker = computerState(home);
        if (!marker) throw new Error("No service marker");
        cleanup = () => serviceAction(def, "uninstall");
        serviceAction(def, "install");
        saveState({ ...marker, installed: true });
        serviceAction(def, "start");
      } else await cli("start");
      await until(async () => (await list()).find((m) => m.id === machine && m.online), "online via server");
      const owner = runningAt(home);
      expect(owner).toBeTruthy();
      await cli("start");
      expect(runningAt(home)?.pid).toBe(owner?.pid);
      expect(await list()).toMatchObject([{ id: machine, cliWorkspace: report.workspace }]);
      // No browser activity between dispatch and the result. A real command, scoped to the synthetic agent.
      const reply = await t.engine.machineHub.call<"exec">(machine, {
        op: "exec",
        agent: { id: agentId, handle: "dev" },
        command: "printf educup-cli-ok",
        stream: false,
        timeoutSeconds: 10,
      });
      expect(reply.stdout).toContain("educup-cli-ok");
      expect(await cli("doctor", "--json")).not.toContain(config.token);
      if (cleanup) {
        const marker = computerState(home);
        if (!marker) throw new Error("No installed service");
        await until(async () => {
          try {
            await cli("stop");
            return true;
          } catch {
            return false;
          }
        }, "idle");
        cleanup();
        cleanup = undefined;
        saveState({ ...marker, installed: false });
      } else
        await until(async () => {
          try {
            await cli("stop");
            return true;
          } catch {
            return false;
          }
        }, "idle");
      expect(runningAt(home)).toBeNull();
      await cli("logout");
      expect(await list()).toHaveLength(0);
      expect(readFileSync(path.join(home, "config.json"), "utf8")).not.toContain(config.token);
      await cli("forget", "--confirm");
      expect(existsSync(home)).toBe(false);
    } finally {
      if (home && runningAt(home)) await cli("stop").catch(() => {});
      cleanup?.();
      await server.stop(true);
      await t.close();
      if (!home || !runningAt(home)) rmSync(root, { recursive: true, force: true });
    }
  },
  85000,
);
