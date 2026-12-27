// This program sees only a disposable filesystem. Never pass workspace credentials.
import { lstat, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

const root = process.cwd(),
  limit = 8192;
function within(path) {
  const target = resolve(root, path);
  if (!target.startsWith(root + "/")) throw Error("invalid path");
  return target;
}
const log = (text) => {
  process.stdout.write(JSON.stringify(text));
};
let output = "",
  step = "";
async function run(argv, cwd = root) {
  const proc = Bun.spawn(argv, {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    stdin: "ignore",
    env: { ...process.env, CI: "true", GOMAXPROCS: "2" },
  });
  async function read(stream) {
    const decoder = new TextDecoder();
    for await (const chunk of stream) output = (output + decoder.decode(chunk, { stream: true })).slice(-limit);
  }
  const [code] = await Promise.all([proc.exited, read(proc.stdout), read(proc.stderr)]);
  return code;
}
async function materialize(files, removed) {
  for (const path of removed) await rm(within(path), { force: true, recursive: true });
  for (const [path, text] of Object.entries(files)) {
    const target = within(path);
    await mkdir(dirname(target), { recursive: true });
    // The preview may be watching this directory. Leave unchanged files alone.
    if ((await readFile(target, "utf8").catch(() => null)) === text) continue;
    await rm(target, { force: true, recursive: true });
    await writeFile(target, text, { flag: "wx" });
  }
}
async function collect(dir) {
  let bytes = 0,
    count = 0;
  const collected = Object.create(null);
  async function visit(folder, prefix, depth) {
    if (depth > 64) throw Error("nested output");
    for (const record of await readdir(folder, { withFileTypes: true })) {
      const key = prefix + record.name;
      if (key.length > 256 || ++count > 6000) throw Error("output limit");
      const target = folder + "/" + record.name;
      if (record.isDirectory()) {
        await visit(target, key + "/", depth + 1);
        continue;
      }
      if (!record.isFile()) throw Error("not a regular file");
      const info = await lstat(target);
      bytes += info.size;
      if (info.size > 524288 || bytes > 4194304) throw Error("oversized assets");
      collected[key] = new TextDecoder("utf-8", { fatal: true }).decode(await readFile(target));
    }
  }
  const base = within(dir);
  if (!(await lstat(base)).isDirectory()) throw Error("missing assets");
  await visit(base, "", 0);
  return collected;
}
async function main() {
  const { files, removed = [], kind, commands, argv, directory, warm, outputDir } = await Bun.stdin.json();
  step = "restore";
  await materialize(files, removed);
  if (!warm && commands) {
    step = "install";
    const code = await run(commands.install);
    if (code) return log({ code, step, output });
  }
  if (kind === "command") {
    step = "command";
    const code = await run(argv, directory ? within(directory) : root);
    return log({ code, step, output });
  }
  if (kind === "open") return log({ code: 0, output });
  if (kind !== "build") throw Error("unsupported");
  if (commands)
    for (const name of ["typecheck", "lint", "test", "build"]) {
      step = name;
      const code = await run(commands[name]);
      if (code) return log({ code, step, output });
    }
  step = "collect";
  const assets = await collect(outputDir);
  log({ code: 0, files: assets, output });
}
main().catch(() => {
  log({ code: 1, step, output });
});
