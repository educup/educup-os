import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { cleanup } from "@testing-library/react";
import { createFakeApi, meWithRole, ORG_ID, seedState } from "./fake-api";
import { renderApp, settle } from "./render";

afterEach(() => cleanup());

for (const status of ["pending", "error"] as const) {
  test(`the task page shows the actual GitHub outcome to a member without settings access: ${status}`, async () => {
    const state = seedState();
    meWithRole(state, ["post"]);
    const api = createFakeApi(state);
    const get = api.issues.get;
    api.issues.get = async (...args) => ({
      ...(await get(...args)),
      project: { id: "shared", name: "Product", color: "blue", archived: false },
      githubSync: { draft: false, state: status, lastSuccess: null },
    });
    await renderApp(`/org/${ORG_ID}/issues/128`, { api });
    await settle(8);
    const text = document.body.textContent ?? "";
    // The task can arrive before its project appears in the list of choices.
    expect(document.querySelector(".issue-prop .ac-select__trigger")?.textContent).toContain("Product");
    expect(text).toContain(status === "pending" ? "Sincronização pendente" : "Falha na sincronização");
    expect(text.includes("Os responsáveis pela integração podem")).toBe(status === "error");
    expect(text).not.toContain("Gerenciar sincronização do GitHub");
  });
}
