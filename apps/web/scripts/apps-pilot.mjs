// Run with Node. Only this fixed synthetic fixture is executed.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { createServer, version } from "vite";

const root = await mkdtemp(join(tmpdir(), "apps-pilot-"));
const file = join(root, "main.js");
const samples = { start: [], edit: [], resume: [] };
const source = (i) => `export default ${i}; if(import.meta.hot) import.meta.hot.accept();`;
async function run(kind, i) {
  const start = performance.now();
  const server = await createServer({
    root,
    configFile: false,
    envFile: false,
    logLevel: "error",
    server: { host: "127.0.0.1", port: 0 },
    optimizeDeps: { noDiscovery: true },
  });
  let ws;
  try {
    await server.listen();
    const base = server.resolvedUrls.local[0];
    const read = async () => {
      const res = await fetch(new URL("main.js", base));
      if (!res.ok || !(await res.text()).includes(`export default ${i};`)) throw Error("unexpected revision");
    };
    await read();
    samples[kind].push(performance.now() - start);
    if (kind === "resume") return;
    const url = new URL(base);
    url.protocol = "ws:";
    url.searchParams.set("token", server.config.webSocketToken);
    ws = new WebSocket(url, "vite-hmr");
    const wait = (type) =>
      new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(Error(type)), 5000);
        ws.addEventListener("message", (event) => {
          if (JSON.parse(event.data).type === type) {
            clearTimeout(timeout);
            resolve();
          }
        });
      });
    await wait("connected");
    const updated = wait("update");
    const before = performance.now();
    await writeFile(file, source(++i));
    await updated;
    await read();
    samples.edit.push(performance.now() - before);
  } finally {
    ws?.close();
    await server.close();
  }
}
try {
  for (let i = 0; i < 10; i++) {
    await writeFile(file, source(i));
    await run("start", i);
    await run("resume", i + 1);
  }
  console.log(process.version, version);
  for (const [key, values] of Object.entries(samples)) {
    values.sort((a, b) => a - b);
    console.log(key, "p50/p95 ms", values[4], values[9]);
  }
} finally {
  await rm(root, { recursive: true, force: true });
}
