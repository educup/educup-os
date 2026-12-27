import type { Meta, StoryObj } from "@storybook/react-vite";
import { ORG_ID } from "../app";
import { settingsScreen } from "./page";

const meta = {
  title: "Web/Settings/Apps",
  parameters: { covers: { route: "/org/$orgId/settings/$section" } },
} satisfies Meta;
export default meta;

/** Settings › Apps, as the workspace's owner sees it. */
export const Apps: StoryObj = { ...settingsScreen(`/org/${ORG_ID}/settings/apps`), tags: ["long-text"] };

export const StaticProjects: StoryObj = settingsScreen(`/org/${ORG_ID}/settings/apps`, {
  prepare(api) {
    const list = api.apps.list;
    api.apps.list = async (orgId, all) => ({
      ...(await list(orgId, all)),
      catalog: {
        orgId,
        manage: true,
        projects: [{ id: "leave", name: "Team calendar", template: "website" }],
        items: [
          {
            ownerId: "owner",
            id: "hours",
            audience: "workspace",
            name: "Hours",
            category: "Time",
            url: "https://example.com/hours",
          },
        ],
      },
    });
  },
});
