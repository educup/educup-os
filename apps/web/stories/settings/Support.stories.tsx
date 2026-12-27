import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, within } from "storybook/test";
import { caseId, inboxId, sampleSupport } from "../../test/fakes/support";
import { ORG_ID, screen } from "../app";

const meta = {
  title: "Web/Support/Inbox",
  parameters: { covers: { route: "/org/$orgId/support", files: ["components/support/common.tsx"] } },
} satisfies Meta;
export default meta;
const desk = "/org/" + ORG_ID + "/support";
export const Inbox: StoryObj = screen(desk, { prepare: sampleSupport });
export const Conversation: StoryObj = screen(desk + "?account=" + inboxId + "&case=" + caseId, {
  prepare: sampleSupport,
});
export const Access: StoryObj = screen(desk + "?settings=1", { prepare: sampleSupport });

export const ReviewAccess: StoryObj = {
  ...Access,
  play: async () => {
    const page = within(document.body);
    const press = async (name: string) => userEvent.click(await page.findByRole("button", { name }, { timeout: 5000 }));
    await press("Access");
    await press("Preview");
    await page.findByRole("dialog", {}, { timeout: 5000 });
  },
};
