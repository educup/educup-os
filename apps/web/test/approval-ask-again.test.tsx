import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent } from "@testing-library/react";
import { ApprovalDetailsDialog } from "@/pages/ApprovalsPage";
import { createFakeApi, seedState } from "./fake-api";
import { renderPage, screen, settle } from "./render";

afterEach(() => cleanup());

test("an expired request asked for again: one message however often it is pressed, and pressed again after a refusal", async () => {
  const state = seedState();
  const [seeded] = state.approvals;
  if (!seeded) throw new Error("no seeded approval");
  Object.assign(seeded, { status: "expired", expiresAt: new Date(Date.now() - 60_000).toISOString() });
  const api = createFakeApi(state);
  const real = api.chat.post;
  let refuse = true;
  let sent = 0;
  let answer = () => {};
  api.chat.post = async (...args) => {
    sent++;
    await new Promise<void>((go) => {
      answer = go;
    });
    if (refuse) throw Object.assign(new Error("no"), { status: 403 });
    return real(...args);
  };
  await renderPage(<ApprovalDetailsDialog approvalId={seeded.id} onClose={() => {}} />, { api, org: true });
  await settle(8);
  const again = () => screen().getByRole("button", { name: "Pedir de novo" }) as HTMLButtonElement;
  const press = () => act(async () => void fireEvent.click(again()));
  await press();
  await settle(2);
  expect(again().disabled || again().getAttribute("aria-busy") === "true").toBe(true);
  await press();
  expect(sent).toBe(1);
  await act(async () => answer());
  await settle(4);
  expect(again().disabled).toBe(false);
  refuse = false;
  await press();
  await settle(2);
  await act(async () => answer());
  await settle(4);
  expect(sent).toBe(2);
  expect(again().disabled).toBe(true);
});
