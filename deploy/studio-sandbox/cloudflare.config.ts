import { bindings, defineConfig, defineContainer, exports } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

declare const process: { env: Record<string, string | undefined> };
const control = process.env.PREVIEW_CONTROL_HOSTNAME;
const account = process.env.PREVIEW_WORKERS_ACCOUNT;
if (
  (control || account) &&
  (!control ||
    !account ||
    !/^[a-f0-9]{32}$/.test(account) ||
    !/^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$/.test(control) ||
    control.endsWith(".workers.dev"))
) {
  throw new Error("Set the dedicated control hostname and Cloudflare account together");
}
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
    workersDev: false,
    previewUrls: false,
    ...(control ? { domains: [control] } : {}),
    env: {
      ...(account ? { RELAY_ACCOUNT: bindings.text(account), RELAY_TOKEN: bindings.secret() } : {}),
      CONTROL_TOKEN: bindings.secret(),
      CONTROL_ORIGIN: bindings.secret(),
      PREVIEW_ORIGIN: bindings.secret(),
      WORKSPACE_ORIGIN: bindings.secret(),
    },
    exports: { Project: exports.durableObject({ storage: "sqlite", container: sandbox }) },
  },
  containers: [sandbox],
});
