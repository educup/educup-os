import type { Meta, StoryObj } from "@storybook/react-vite";
import type { ReactNode } from "react";
import { I18nextProvider } from "react-i18next";
import { loadI18n } from "@/i18n";
import { PublicDriveListing } from "@/public-drive/PublicDrive";
import { PublicHome, ReportForm, ReportSent } from "@/public-drive/PublicPages";

const file = { key: "example", size: 1200, path: [], name: "Schedule.txt", preview: false, media: null };
const meta = {
  title: "Web/Files/Public Drive",
  parameters: {
    layout: "fullscreen",
    covers: { files: ["public-drive/PublicDrive.tsx", "public-drive/PublicPages.tsx"] },
  },
  loaders: [async () => ({ i18n: await loadI18n("en") })],
} satisfies Meta;
export default meta;

const server = { product: "agentes.chat", report: true };
const page = (content: ReactNode): StoryObj => ({
  render: (_args, { loaded }) => <I18nextProvider i18n={loaded.i18n}>{content}</I18nextProvider>,
});
const files = ["Summer reel.mp4", "Production calendar.xlsx", "Color palette.png", "Schedule.txt"].map((name, i) => ({
  key: String(i),
  name,
  title: name,
  path: i === 3 ? ["Scripts"] : [],
  size: [67_556_173, 35_000, 264_000, 1_200][i] ?? 100,
  preview: false,
  media: null,
}));
const story = (available: boolean, expiresAt: string | null = "2030-04-05T15:00:00.000Z") =>
  page(
    <PublicDriveListing
      api="/api/public-drive/example"
      code="example"
      data={available ? { single: false, files, expiresAt } : null}
      server={server}
    />,
  );

export const SharedFiles = story(true);
export const UntilRevoked = story(true, null);
export const Loading = page(
  <PublicDriveListing api="/api/public-drive/example" code="example" data={undefined} server={server} />,
);
export const Unavailable = story(false);
/** On a server where nobody reads reports, under a registered host's own long name. */
export const WithoutReport = {
  ...page(
    <PublicDriveListing
      api="/api/public-drive/example"
      code="example"
      data={{ single: true, files: [{ ...file, title: "Production schedule" }], expiresAt: null }}
      server={{ product: "Northwind International Logistics Workspace", report: false }}
    />,
  ),
  tags: ["narrow"],
};
export const FirstPage = { ...page(<PublicHome server={server} />), tags: ["narrow"] };
export const Report = {
  ...page(<ReportForm link="https://files.example.com/s/Zx3kQ9vT1mLw8RbN5cYdEa" />),
  tags: ["narrow"],
};
export const ReportThanks = { ...page(<ReportSent />), tags: ["narrow"] };
