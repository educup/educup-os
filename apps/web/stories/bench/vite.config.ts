import { join } from "node:path";
import { mergeConfig } from "vite";
import web from "../../vite.config";

/** The bench's page built beside the app, so its code and its styles are split as the app's are, by `ui-bench-sheets.ts`. */
export default mergeConfig(web, {
  build: {
    target: "esnext",
    sourcemap: false,
    rollupOptions: { input: { bench: join(import.meta.dirname, "diff.html") } },
  },
});
