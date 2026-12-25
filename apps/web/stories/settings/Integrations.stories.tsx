import type { Meta, StoryObj } from "@storybook/react-vite";
import { rememberPublicUrl } from "@/lib/public-origin";
import { fakeIntegrationAppsOf } from "../../test/fake-api";
import { fakeMeters } from "../../test/fakes/integration-apps";
import { ORG_ID } from "../app";
import { dialogOpen, openMenu, press } from "../plays";
import { settingsScreen } from "./page";

const meta = {
  title: "Web/Settings/Integrations",
  parameters: {
    covers: { route: "/org/$orgId/settings/$section", files: ["components/QuotaDialog.tsx"] },
  },
} satisfies Meta;
export default meta;

/**
 * Settings › Integrations, as the workspace's owner sees it. The page learns the server's public address as the app's
 * start does: the catalog is served on a random local port, which the addresses would show otherwise.
 */
export const Integrations: StoryObj = {
  ...settingsScreen(`/org/${ORG_ID}/settings/integrations`, {
    prepare: () => rememberPublicUrl("https://agentes.example.com"),
  }),
  tags: ["long-text"],
};

/** An app's usage limits (ADR 0251 addendum of 2026-12-14): its calls of the day spent, and "Reset quota". */
export const UsageLimits: StoryObj = settingsScreen(`/org/${ORG_ID}/settings/integrations`, {
  prepare: async (api) => {
    rememberPublicUrl("https://agentes.example.com");
    const { app } = await api.integrationApps.create(ORG_ID, { name: "Support bot", channels: [] });
    const resetsAt = new Date(Date.now() + 5 * 3600_000).toISOString();
    fakeIntegrationAppsOf
      .get(api)
      ?.quotas.set(app.id, fakeMeters({ requests: [120, 1_000], posts: [30, 200] }, { resetsAt }));
  },
  play: async () => {
    await openMenu("Actions for Support bot");
    await press("Usage limits", "menuitem");
    await dialogOpen();
  },
});
