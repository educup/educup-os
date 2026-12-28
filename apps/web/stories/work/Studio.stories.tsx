import type { ApiClient } from "@agenteschat/client";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, within } from "storybook/test";
import { draftId, foo, sampleStudio } from "../../test/fakes/studio";
import { ORG_ID, screen } from "../app";

const meta = {
  title: "Web/Work/Studio",
  parameters: { covers: { route: "/org/$orgId/apps", files: ["components/studio/common.tsx"] } },
} satisfies Meta;
export default meta;
const home = "/org/" + ORG_ID + "/apps";
const project = home + "?app=" + foo;
const preview = project + "&view=preview&draft=" + draftId;
const state = { authConfig: { workspaceApps: true } };
function prepare(api: ApiClient) {
  const data = sampleStudio(api);
  data.session.previewHtml = `<!doctype html><html lang="en"><head><style>
    :root{color-scheme:light dark;font:15px/1.5 system-ui}body{margin:0}
    main{max-width:46rem;margin:auto;padding:1.5rem}h1{font-size:1.35rem;margin:0}
    p{margin:.25rem 0 1rem;opacity:.8}table{width:100%;text-align:left;border-collapse:collapse}
    td,th{padding:.7rem .35rem;border-block-end:1px solid color-mix(in srgb,currentColor 16%,transparent)}
    th{font-size:.85rem}td:last-child,th:last-child{text-align:right}
    </style></head><body><main><h1>Weekly hours</h1><p>Two reports are ready. One is missing.</p>
    <table><thead><tr><th>Project</th><th>Hours</th><th>Report</th></tr></thead><tbody>
    <tr><td>Research</td><td>16</td><td>Submitted</td></tr>
    <tr><td>Design</td><td>12</td><td>Submitted</td></tr>
    <tr><td>Review</td><td>—</td><td>Missing</td></tr></tbody></table></main></body></html>`;
  data.app.description = "See hours by project and spot missing weekly reports.";
  data.session.providers.isolatedDevelopment = true;
  data.app.releaseStage = "draft";
  data.draft.title = "Show missing reports";
  return data;
}
export const Catalog: StoryObj = screen(home, { state, prepare });
export const Create: StoryObj = {
  ...Catalog,
  play: async () => {
    const page = within(document.body);
    await userEvent.click(await page.findByRole("button", { name: "New app" }, { timeout: 5000 }));
    await page.findByRole("dialog", {}, { timeout: 5000 });
  },
};
export const WorkspacePolicy: StoryObj = screen(home + "?settings=workspace", { state, prepare });
export const Budget: StoryObj = screen(project + "&view=overview", { state, prepare });
export const Preview: StoryObj = screen(preview, { state, prepare });
export const ReviewPreviewCost: StoryObj = {
  ...screen(preview, {
    state,
    prepare(api) {
      const { session, draft } = prepare(api);
      draft.state = "active";
      session.previewJob.state = "approval";
    },
  }),
  play: async () => {
    const page = within(document.body);
    await userEvent.click(await page.findByRole("button", { name: /Review preview cost/i }, { timeout: 5000 }));
    await page.findByRole("dialog", {}, { timeout: 5000 });
  },
};
export const ReviewRelease: StoryObj = {
  ...screen(project + "&view=versions", {
    state,
    prepare(api) {
      const { app } = prepare(api);
      app.releaseStage = "accepted";
    },
  }),
  play: async () => {
    const page = within(document.body);
    await userEvent.click(await page.findByRole("button", { name: "Review" }, { timeout: 5000 }));
    await page.findByRole("dialog", {}, { timeout: 5000 });
  },
};
