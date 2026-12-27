import { bindings, defineConfig, defineContainer, exports } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

const sandbox = defineContainer({
  name: "workspace-preview",
  schedulingPolicy: "durable-object",
  images: { base: { dockerfile: "./image/Dockerfile", buildContext: "./image" } },
});
export default defineConfig({
  worker: {
    name: "workspace-preview",
    compatibilityDate: "2026-12-24",
    entrypoint,
    env: {
      CONTROL_TOKEN: bindings.secret(),
      CONTROL_ORIGIN: bindings.secret(),
      PREVIEW_ORIGIN: bindings.secret(),
      WORKSPACE_ORIGIN: bindings.secret(),
    },
    exports: { Project: exports.durableObject({ storage: "sqlite", container: sandbox }) },
  },
  containers: [sandbox],
});
