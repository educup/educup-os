/** Disposable, offline pilot of the same checkpoint entrypoint the preview Worker calls.
 * Run via the host's build limiter. Provide a locally built image (image/Dockerfile).
 * Only the generated fixture is accepted. Never mount the project or a Docker socket. */
import { randomUUID } from "node:crypto";
import { prepare, readManifest } from "../../packages/engine/src/studio/manifest";
import { starter, templates } from "../../packages/engine/src/studio/starters";

const image = process.argv[2],
  n = Number(process.argv[3] ?? 10);
if (!image || !/^[a-z\d_.:/@-]+$/.test(image) || !Number.isInteger(n) || n < 1 || n > 50)
  throw Error("Pass the local image tag and 1–50 iterations");
const limits = [
  "--network",
  "none",
  "--read-only",
  "--cap-drop",
  "ALL",
  "--security-opt",
  "no-new-privileges",
  "--pids-limit",
  "192",
  "--tmpfs",
  "/workspace:rw,exec,uid=1000,gid=1000,size=560m",
  "--tmpfs",
  "/tmp:rw,exec,uid=1000,gid=1000,size=190m",
  "--user",
  "1000:1000",
  "--memory=2400m",
  "--cpus=2",
  "--pull",
  "never",
];
async function docker(args: string[], input?: unknown) {
  const result = Bun.spawn(["docker", ...args], {
    stdout: "pipe",
    stderr: "pipe",
    stdin: input ? new Blob([JSON.stringify(input)]) : "ignore",
    timeout: 120000,
  });
  const [code, out, err] = await Promise.all([
    result.exited,
    new Response(result.stdout).text(),
    new Response(result.stderr).text(),
  ]);
  if (code) throw Error(args[0] + " failed (" + code + ") " + err.slice(-300));
  return out.trim();
}
const runner = ["/usr/local/bin/bun", "/opt/studio/run.mjs"];
const fixture = (name: (typeof templates)[number]) => {
  const files = starter("Time off", "Acme team", name, "vite");
  const manifest = readManifest(files);
  return { files, commands: manifest.commands, outputDir: manifest.output, entry: manifest.entry };
};
if (!process.argv.includes("--timing-only")) {
  for (const name of templates) {
    const source = fixture(name);
    const r = JSON.parse(
      await docker(["run", "--rm", "-i", ...limits, "--entrypoint", runner[0] as string, image, runner[1] as string], {
        ...source,
        kind: "build",
      }),
    );
    if (r.code !== 0) throw Error(name + " " + r.step + " " + r.output.slice(-1600));
    const built = await prepare(source.files, r.files);
    console.log("Checked", name, Object.keys(r.files).length, built.operations.length);
  }
}
const source = fixture("leave");
const preflight = `
const deadline=Date.now()+12000;
let client;
while(Date.now()<deadline){
 try{const response=await fetch("http://localhost:5173/@vite/client");if(response.ok){client=await response.text();break;}}catch{}
 await Bun.sleep(30);
}
if(!client)throw Error("Vite did not start");
const p=await fetch("http://localhost:5173/src/main.tsx");
if(!p.ok||!(await p.text()).includes("Time off"))throw Error("App failed");
if(process.getuid()===0||Object.keys(process.env).some(k=>k.startsWith("WORKSPACE_")||k.endsWith("_TOKEN")))throw Error("Expected an unprivileged process");
`;
const observe =
  preflight +
  String.raw`
const token=client.match(/(?:const|let) wsToken\s*=\s*["']([^"']+)/)?.[1];
if(!token)throw Error("Vite client did not provide an HMR token");
const socket=new WebSocket("ws://localhost:5173/?token="+encodeURIComponent(token),"vite-hmr");
const timeout=setTimeout(()=>{throw Error("No hot update");},15000);
socket.onmessage=async m=>{
 const data=JSON.parse(m.data);
 if(data.type==="connected")console.log("ready");
 if(data.type==="update"||data.type==="full-reload"){
   const page=await fetch("http://localhost:5173/src/main.tsx");
   if(!(await page.text()).includes("Edited version"))return;
   clearTimeout(timeout);
   console.log(data.type);
   socket.close();process.exit(0);
 }
};
`;
const sample = { newDraft: [] as number[], resume: [] as number[], warm: [] as number[], hot: [] as number[] };
async function timed(mode: "newDraft" | "resume") {
  const id = "workspace-fixture-" + randomUUID(),
    start = performance.now();
  const exec = ["exec", "-i", id];
  const apply = async (warm: boolean, changed = false) => {
    const files = { ...source.files };
    if (changed) files["src/main.tsx"] = String(files["src/main.tsx"]).replace("Time off", "Edited version");
    const resp = JSON.parse(await docker([...exec, ...runner], { ...source, files, kind: "open", warm }));
    if (resp.code) throw Error("Restore failed " + resp.step);
  };
  await docker(["run", "-d", "--rm", "--name", id, ...limits, image]);
  try {
    await apply(false);
    await docker(["exec", "-d", id, ...(source.commands?.dev ?? [])]);
    await docker([...exec, "bun", "-e", preflight]);
    sample[mode].push(performance.now() - start);
    if (mode === "resume") return;
    const t = performance.now();
    await apply(true);
    await docker([...exec, "bun", "-e", preflight]);
    sample.warm.push(performance.now() - t);
    const probe = Bun.spawn(["docker", ...exec, "bun", "-e", observe], {
      stdin: "ignore",
      stderr: "pipe",
      stdout: "pipe",
      timeout: 30000,
    });
    const reader = probe.stdout.getReader();
    try {
      const first = await reader.read();
      if (!new TextDecoder().decode(first.value).includes("ready"))
        throw Error("Client not ready " + (await new Response(probe.stderr).text()));
      const before = performance.now();
      await apply(true, true);
      const done = await reader.read();
      if (!new TextDecoder().decode(done.value).includes("update")) throw Error("Expected an incremental hot update");
      sample.hot.push(performance.now() - before);
      if (await probe.exited) throw Error("Vite observer failed");
    } finally {
      if (probe.exitCode === null) probe.kill();
    }
  } finally {
    await docker(["rm", "-f", id]);
  }
}
for (let i = 0; i < n; i++) {
  await timed("newDraft");
  await timed("resume");
}
console.log(
  JSON.stringify({
    n,
    fileCount: Object.keys(source.files).length,
    bytes: Buffer.byteLength(JSON.stringify(source.files)),
    timings: Object.fromEntries(
      Object.entries(sample).map(([k, v]) => {
        const sorted = v
          .slice()
          .sort((a, b) => a - b)
          .map(Math.round);
        return [k, { p50: sorted[Math.ceil(n * 0.5) - 1], p95: sorted[Math.ceil(n * 0.95) - 1], samples: sorted }];
      }),
    ),
  }),
);
