// Local synthetic trial only. Never run imported source on the host.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";

const root = mkdtempSync(join(tmpdir(), "app-trial-"));
const main = join(root, "project");
const a = join(root, "calendar"),
  b = join(root, "reports");
const env = {
  PATH: process.env.PATH,
  HOME: root,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.com",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.com",
};
const git = (cwd, ...args) =>
  execFileSync("git", args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const head = (cwd) => git(cwd, "rev-parse", "HEAD");
function commit(cwd, files) {
  for (const [name, content] of Object.entries(files)) writeFileSync(join(cwd, name), content);
  git(cwd, "add", ".");
  git(cwd, "commit", "-qm", "fixture");
  return head(cwd);
}
function clone(dir, branch) {
  git(root, "clone", "--no-local", main, dir);
  git(dir, "switch", "-c", branch);
}
const hash = (data) => createHash("sha256").update(data).digest("hex");
function prepare() {
  execFileSync(process.execPath, ["build.mjs"], { cwd: main, env });
  const data = readFileSync(join(main, "dist/index.html"));
  const digest = hash(data);
  writeFileSync(join(root, digest), data, { flag: "wx", mode: 0o400 });
  return { revision: head(main), digest };
}
const active = join(root, "active");
const current = () => readFileSync(active, "utf8");
const artifact = (digest) => readFileSync(join(root, digest));
const host = createServer((_, res) => res.end(artifact(current())));
async function exercise() {
  mkdirSync(main);
  git(main, "init", "-b", "main");
  const base = commit(main, {
    "app.yaml": "version: 1\nid: leave\naudience: workspace\nbuild: node build.mjs\noutput: dist\n",
    "AGENTS.md": "Use synthetic data. Run node build.mjs before review.\n",
    "README.md": "Run node build.mjs with Node 26. Serve dist as static files. No package dependencies.\n",
    ".gitignore": "dist/\n",
    "calendar.txt": "January",
    "report.txt": "5 days",
    "build.mjs": `import {mkdirSync,readFileSync,writeFileSync} from "node:fs";
const text=path=>readFileSync(path,"utf8").replaceAll("&","&amp;").replaceAll("<","&lt;");
mkdirSync("dist",{recursive:true});
writeFileSync("dist/index.html","<!doctype html><title>Leave</title><h1>"+text("calendar.txt")+"</h1><p>"+text("report.txt")+"</p>");
`,
  });
  const first = prepare();
  clone(a, "calendar");
  clone(b, "reports");
  assert.equal(head(a), base);
  assert.equal(head(b), base);
  const approved = commit(b, { "report.txt": "6 days" });
  git(b, "push", "origin", "reports");
  rmSync(b, { recursive: true });
  git(root, "clone", "--no-local", "-b", "reports", main, b);
  assert.equal(head(b), approved);
  const calendar = commit(a, { "calendar.txt": "February" });
  git(a, "push", "origin", "calendar");
  git(main, "merge", "--ff-only", calendar);
  git(b, "fetch", "origin");
  git(b, "rebase", "origin/main");
  assert.notEqual(head(b), approved);
  git(b, "push", "origin", "HEAD:integrated");
  git(main, "merge", "--ff-only", "integrated");
  const second = prepare();
  assert.match(artifact(second.digest).toString(), /February.*6 days/);
  git(a, "fetch", "origin");
  git(a, "merge", "--ff-only", "origin/main");
  const left = commit(a, { "report.txt": "7 days" });
  const right = commit(b, { "report.txt": "8 days" });
  git(a, "push", "origin", "HEAD:left");
  git(b, "push", "origin", "HEAD:right");
  let conflict;
  try {
    git(main, "merge-tree", "--write-tree", "--name-only", left, right);
  } catch (error) {
    assert.equal(error.status, 1);
    conflict = {
      base: second.revision,
      head: right,
      currentMain: left,
      paths: error.stdout
        .split("\n")
        .slice(1)
        .filter((line) => line === "report.txt"),
    };
  }
  assert.deepEqual(conflict?.paths, ["report.txt"]);
  console.log("conflict", conflict);
  host.listen(0, "127.0.0.1");
  await once(host, "listening");
  const request = async () =>
    hash(Buffer.from(await (await fetch(`http://127.0.0.1:${host.address().port}`)).arrayBuffer()));
  function activate(version, expected, backend) {
    assert.equal(current(), expected);
    assert.equal(hash(artifact(version.digest)), version.digest);
    backend();
    writeFileSync(join(root, "pending"), version.digest);
    renameSync(join(root, "pending"), active);
  }
  writeFileSync(active, first.digest);
  assert.throws(
    () =>
      activate(second, first.digest, () => {
        throw Error("backend failed");
      }),
    /backend failed/,
  );
  assert.equal(await request(), first.digest);
  const samples = { activate: [], rollback: [], read: [] };
  for (let i = 0; i < 10; i++) {
    for (const [from, to, action] of [
      [first, second, "activate"],
      [second, first, "rollback"],
    ]) {
      const start = performance.now();
      activate(to, from.digest, () => {});
      const ack = performance.now();
      samples[action].push(ack - start);
      assert.equal(await request(), to.digest);
      samples.read.push(performance.now() - ack);
    }
  }
  for (const [key, ms] of Object.entries(samples)) {
    ms.sort((x, y) => x - y);
    console.log(key, ms.length, "p50/p95 ms", ms[Math.ceil(ms.length * 0.5) - 1], ms[Math.ceil(ms.length * 0.95) - 1]);
  }
  console.log("bytes", artifact(first.digest).length, artifact(second.digest).length);
}
try {
  await exercise();
} finally {
  if (host.listening) {
    host.close();
    host.closeAllConnections();
    await once(host, "close");
  }
  rmSync(root, { recursive: true, force: true });
}
