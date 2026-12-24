import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor } from "storybook/test";
import { ORG_ID } from "../app";
import { settingsScreen } from "./page";

const meta = {
  title: "Web/Settings/Notifications",
  parameters: { covers: { route: "/org/$orgId/settings/$section", files: ["components/NoticePrefs.tsx"] } },
} satisfies Meta;
export default meta;

/** Settings › Notifications, as the workspace's owner sees it. */
export const Notifications: StoryObj = {
  ...settingsScreen(`/org/${ORG_ID}/settings/notifications`),
  tags: ["long-text"],
};

/** What the section shows while only mentions and requests can alert this workspace member. */
export const MentionsAndRequests: StoryObj = settingsScreen(`/org/${ORG_ID}/settings/notifications`, {
  play: async ({ canvasElement }) => {
    const only = await waitFor(() => {
      const toggle = canvasElement.querySelector("#notice-focus-switch");
      if (!toggle) throw new Error("Notification preference is missing");
      return toggle;
    });
    await userEvent.click(only);
    await expect(only).toBeChecked();
  },
});
