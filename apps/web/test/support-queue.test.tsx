import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { ApiProvider } from "@agenteschat/client";
import { Dialog, DialogBody } from "@agenteschat/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { SupportQueue } from "@/components/SupportQueue";
import { loadI18n } from "@/i18n";
import { createFakeApi, ORG_ID, seedState } from "./fake-api";

afterEach(() => cleanup());
test("the queue loads on demand, receipts preserve state and changing accounts drops old rows", async () => {
  const i18n = await loadI18n("es");
  const api = createFakeApi(seedState());
  const client = new QueryClient();
  let reads = 0;
  let requests = 0;
  api.supportInbox = (_org, id) => ({
    list: async () => {
      requests++;
      return {
        conversations: [
          {
            canReadDetail: true,
            externalId: "1",
            title: id,
            state: "closed",
            updatedAt: new Date().toISOString(),
            version: 1,
            unread: !reads,
          },
        ],
      };
    },
    detail: async () => ({
      parts: [{ id: "1", type: "note", body: "Synthetic note", createdAt: new Date(1000).toISOString() }],
      next: null,
    }),
    read: async (row) => {
      expect(row.state).toBe("closed");
      reads++;
      return { read: true };
    },
  });
  const screen = (id: string) => (
    <QueryClientProvider client={client}>
      <ApiProvider client={api}>
        <I18nextProvider i18n={i18n}>
          <Dialog open title="Intercom" closeLabel={i18n.t("common.close")} onOpenChange={() => {}}>
            <DialogBody className="store-dialog__body conn-dialog__body">
              <SupportQueue orgId={ORG_ID} userId="operator" connectionId={id} />
            </DialogBody>
          </Dialog>
        </I18nextProvider>
      </ApiProvider>
    </QueryClientProvider>
  );
  const view = render(screen("Example A"));
  expect(requests).toBe(0);
  fireEvent.click(view.getByRole("button", { name: i18n.t("unreads.conversations") }));
  fireEvent.click(await view.findByText("Example A"));
  await waitFor(() => expect(requests).toBe(2));
  expect(reads).toBe(1);
  expect(await view.findByText(i18n.t("messageHistory.read"))).toBeTruthy();
  fireEvent.click(view.getByText(i18n.t("common.details")));
  expect(await view.findByText("Synthetic note")).toBeTruthy();
  expect(view.getByText(i18n.t("supportInbox.note"))).toBeTruthy();
  view.rerender(screen("Example B"));
  expect(view.queryByText("Synthetic note")).toBeNull();
  expect(view.queryByText("Example A")).toBeNull();
  expect(await view.findByText("Example B")).toBeTruthy();
});
