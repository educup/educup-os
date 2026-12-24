import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { defineMain } from "@storybook/react-vite/node";
import react from "@vitejs/plugin-react";
import { doorWordsPlugin } from "../../../apps/web/vite-door-words.ts";

const repo = resolve(import.meta.dirname, "../../..");
const emails = resolve(repo, "tools/catalog/emails");

// A stories folder that does not exist yet is skipped: Storybook refuses a pattern whose folder is missing.
const stories = ["packages/ui/stories", "apps/web/stories", "apps/desktop/stories"]
  .filter((dir) => existsSync(resolve(repo, dir)))
  .map((dir) => ({ directory: resolve(repo, dir), files: "**/*.stories.tsx" }));

export default defineMain({
  stories,
  framework: { name: "@storybook/react-vite", options: {} },
  core: { disableTelemetry: true },
  // TypeScript 7 has no compiler API for docgen; stories pass every prop explicitly.
  features: { docgenServer: false },
  typescript: { reactDocgen: false },
  // `emails`: what `scripts/catalog/emails.ts` rendered, which the `Email/...` stories load.
  staticDirs: [resolve(repo, "apps/web/public"), ...(existsSync(emails) ? [{ from: emails, to: "/emails" }] : [])],
  async viteFinal(config) {
    const { mergeConfig } = await import("vite");
    return mergeConfig(config, {
      // The web app's own module of the sign-in pages' words, which its code imports by that name.
      plugins: [react(), doorWordsPlugin()],
      resolve: {
        alias: { "@": resolve(repo, "apps/web/src") },
        // Stories live outside this package: these resolve from here, so the bundle holds one copy of each.
        dedupe: ["react", "react-dom", "storybook", "@storybook/react", "@storybook/react-vite"],
      },
      server: { fs: { allow: [repo] } },
    });
  },
});
