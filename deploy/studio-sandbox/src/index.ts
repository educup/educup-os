import { DurableObject } from "cloudflare:workers";
import { gateway, type Operation, reject } from "./gateway";
import { createRelay, deleteRelay, type RelayLease, relayLease } from "./relay";

const idle = 5 * 60000,
  lifetime = 15 * 60000;
type Snapshot = {
  recipe: string;
  generation: string;
  revision: string;
  paths: string[];
  expires: number;
  idleUntil: number;
};
const base = "/opt/studio/";
const ok = (code = 0, output = "") => Response.json({ code, output });
async function capture(proc: ExecProcess, signal: AbortSignal) {
  if (!proc.stdout) throw Error("Missing command output");
  const reader = proc.stdout.getReader();
  let size = 0,
    text = "";
  const decoder = new TextDecoder();
  for (;;) {
    signal.throwIfAborted();
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 26000000) {
      proc.kill(9);
      throw Error("Check output exceeds the artifact limit");
    }
    text += decoder.decode(value, { stream: true });
  }
  if ((await proc.exitCode) !== 0) throw Error("Command interrupted");
  return JSON.parse(text + decoder.decode()) as {
    code: number;
    files?: Record<string, string>;
    step?: string;
    output: string;
  };
}
async function ready(container: Container, signal: AbortSignal) {
  const target = container.getTcpPort(5173);
  while (!signal.aborted) {
    try {
      const r = await target.fetch("http://localhost:5173/", {
        method: "GET",
        redirect: "manual",
        signal: AbortSignal.timeout(1000),
      });
      await r.body?.cancel();
      if (r.ok) return true;
      if (r.status >= 400) return false;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
  return false;
}
export class Project extends DurableObject<Env> {
  private executing = false;
  private async stop() {
    await this.ctx.storage.delete("snapshot");
    const container = this.ctx.container;
    if (container?.running) await container.destroy();
    const lease = await this.ctx.storage.get<RelayLease>("relay");
    if (lease) {
      // Keep the lease across a failed API call. A later alarm can reconcile it
      // even if the initial upload succeeded but its response was lost.
      await this.ctx.storage.setAlarm(Date.now() + 60000);
      await deleteRelay(this.env, lease);
      await this.ctx.storage.delete("relay");
    }
    await this.ctx.storage.deleteAlarm();
  }
  async alarm() {
    if (this.executing) {
      await this.ctx.storage.setAlarm(Date.now() + 15000);
      return;
    }
    this.executing = true;
    try {
      await this.expire();
    } finally {
      this.executing = false;
    }
  }
  private async expire() {
    const snapshot = await this.ctx.storage.get<Snapshot>("snapshot");
    if (snapshot && Date.now() < snapshot.idleUntil) {
      await this.ctx.storage.setAlarm(snapshot.idleUntil);
      return;
    }
    await this.stop();
  }
  async forward(request: Request, generation: string, revision: string) {
    if (this.executing) return reject(409);
    const state = await this.ctx.storage.get<Snapshot>("snapshot");
    const box = this.ctx.container;
    if (
      !state ||
      !box?.running ||
      state.generation !== generation ||
      state.revision !== revision ||
      state.idleUntil <= Date.now()
    )
      return reject(410);
    if (this.executing) return reject(409);
    if (state.idleUntil < Date.now() + idle - 15000 && state.idleUntil < state.expires) {
      state.idleUntil = Math.min(Date.now() + idle, state.expires);
      await this.ctx.storage.put("snapshot", state);
      await this.ctx.storage.setAlarm(state.idleUntil);
    }
    return box.getTcpPort(5173).fetch(request);
  }
  async run(p: Operation, id: string): Promise<Response> {
    if (this.executing) return reject(429);
    this.executing = true;
    let preserve = false;
    try {
      if (p.kind === "suspend") return ok();
      const box = this.ctx.container;
      if (!box || !p.recipe || !p.files || !p.outputDir || !p.entry) return reject(422);
      const old = await this.ctx.storage.get<Snapshot>("snapshot");
      const warm =
        p.kind === "open" && box.running && old && old.recipe === p.recipe && old.idleUntil > Date.now()
          ? old
          : undefined;
      if (p.warmGeneration && warm?.generation !== p.warmGeneration) {
        preserve = true;
        return reject(410);
      }
      if (!warm) await this.stop();
      if (p.kind === "command") {
        if (await this.ctx.storage.get("executed")) return reject(409);
        await this.ctx.storage.put("executed", true);
      }
      const signal = AbortSignal.timeout(p.seconds * 1000);
      await this.ctx.storage.setAlarm(Date.now() + (p.seconds + 10) * 1000);
      if (!box.running)
        box.start({
          image: box.images.base,
          instance: "standard-2",
          entrypoint: ["/bin/sleep", "infinity"],
          enableInternet: false,
        });
      const removed = warm?.paths.filter((path) => !Object.hasOwn(p.files ?? {}, path)) ?? [];
      const stdin = new Response(JSON.stringify({ ...p, warm: !!warm, removed })).body;
      const common = { cwd: "/workspace", user: "bun", stderr: "ignore" as const };
      const result = await capture(
        await box.exec(["/usr/local/bin/bun", base + "run.mjs"], {
          ...common,
          stdin: stdin ?? undefined,
          stdout: "pipe",
          signal,
        }),
        signal,
      );
      if (result.code || p.kind !== "open") return Response.json(result);
      if (!warm) {
        const argv = p.commands?.dev ?? ["/usr/local/bin/bun", base + "serve.mjs", p.outputDir, p.entry];
        await box.exec(argv, { ...common, stdout: "ignore" });
      }
      if (!(await ready(box, signal))) return Response.json({ code: 1, step: "dev", output: "" });
      if (!warm) {
        const lease = relayLease(this.env, id);
        if (lease) {
          await this.ctx.storage.put("relay", lease);
          await createRelay(this.env, lease);
        }
      }
      const expires = warm?.expires ?? Date.now() + lifetime;
      const generation = warm?.generation ?? crypto.randomUUID();
      const next: Snapshot = {
        recipe: p.recipe,
        generation,
        revision: p.revision,
        paths: Object.keys(p.files),
        expires,
        idleUntil: Math.min(expires, Date.now() + idle),
      };
      await this.ctx.storage.put("snapshot", next);
      await this.ctx.storage.setAlarm(next.idleUntil);
      preserve = true;
      return Response.json({ code: 0, output: result.output, generation, expiresAt: new Date(expires).toISOString() });
    } catch {
      return reject(503);
    } finally {
      try {
        if (!preserve) await this.stop();
      } finally {
        this.executing = false;
      }
    }
  }
}
export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext) {
    try {
      return await gateway(request, env, (id) => ctx.exports.Project.getByName(id));
    } catch {
      return reject(502);
    }
  },
};
