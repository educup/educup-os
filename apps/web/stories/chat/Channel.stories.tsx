import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { ENG_ID, ORG_ID, screen } from "../app";
import { said } from "./said";

const meta = {
  title: "Web/Chat/Channel",
  parameters: { covers: { route: "/org/$orgId/c/$channelId", files: ["pages/ChannelPage.tsx"] } },
} satisfies Meta;
export default meta;

/** #eng as Walter sees it: João asks Ada, Ada answers and asks to merge the fix. Also at the tablet widths. */
export const Messages: StoryObj = {
  ...screen(`/org/${ORG_ID}/c/${ENG_ID}`, {
    play: async () => {
      const [answer] = await within(document.body).findAllByText(/^Found it:/);
      await expect(answer).toBeVisible();
    },
  }),
  tags: ["mid-width"],
};

/** Emojis a step over the words; large in a message of one to three of them and nothing else, a fourth is as usual. */
export const Emojis: StoryObj = screen(`/org/${ORG_ID}/c/${ENG_ID}`, {
  state: (state) => {
    const joao = { type: "person", id: "u-joao" } as const;
    const walter = { type: "person", id: "u-walter" } as const;
    state.messages.push(
      said("m-emoji-1", joao, "The fix is live 🎉 and the **tests pass ✅** too 👏🏽", 9),
      said("m-emoji-2", walter, "Great work 🙌 thanks!", 8),
      said("m-emoji-3", joao, "❤️", 7),
      said("m-emoji-4", walter, "🚀🚀", 6),
      said("m-emoji-5", joao, "🇨🇺 👨‍👩‍👧 1️⃣", 5),
      said("m-emoji-6", walter, "👍🏽", 4),
      said("m-emoji-7", joao, "🎉🎉🎉🎉", 3),
    );
    return undefined;
  },
  play: async () => {
    await expect(await within(document.body).findByText("❤️")).toBeVisible();
  },
});
