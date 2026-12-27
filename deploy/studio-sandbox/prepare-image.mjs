import { copyFile } from "node:fs/promises";

for (const file of ["package.json", "bun.lock"]) {
  const source = new URL("../../packages/engine/src/studio/template/vite-" + file, import.meta.url);
  await copyFile(source, new URL("./image/" + file, import.meta.url));
}
