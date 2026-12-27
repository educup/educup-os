// Development only. The preview gateway authenticates each request.
import { resolve } from "node:path";

const base = resolve(process.argv[2] ?? "web");
const entry = process.argv[3] ?? "index.html";
Bun.serve({
  port: 5173,
  hostname: "0.0.0.0",
  async fetch(req) {
    const path = new URL(req.url).pathname;
    const target = resolve(base, path === "/" ? entry : "." + decodeURIComponent(path));
    if (!target.startsWith(base + "/")) return new Response(null, { status: 404 });
    const file = Bun.file(target);
    return (await file.exists()) ? new Response(file) : new Response(null, { status: 404 });
  },
});
