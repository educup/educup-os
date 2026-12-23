import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, screen } from "@testing-library/react";
import { createI18n } from "../src/i18n";
import { heldAtTheDoor, restOfWords } from "../src/i18n/door";
import { WholeWords } from "../src/i18n/WholeWords";

afterEach(() => cleanup());

test("past the sign-in nothing is drawn before all the words are here, and the sign-in stays meanwhile", async () => {
  const i18n = createI18n("en");
  let come = () => {};
  heldAtTheDoor(
    i18n,
    ["en"],
    () => new Promise((resolve) => (come = () => resolve({ routines: { neverRan: "Never" } }))),
  );
  const root = createRootRoute({
    component: () => (
      <WholeWords>
        <Outlet />
      </WholeWords>
    ),
  });
  const page = (path: string, says: () => string) =>
    createRoute({ getParentRoute: () => root, path, component: () => <p>{says()}</p> });
  const router = createRouter({
    routeTree: root.addChildren([page("/login", () => "sign in"), page("/org", () => i18n.t("routines.neverRan"))]),
    history: createMemoryHistory({ initialEntries: ["/login"] }),
  });
  render(<RouterProvider router={router as never} />);
  await screen.findByText("sign in");
  await act(async () => {
    void router.navigate({ to: "/org" as never });
    await Bun.sleep(30);
  });
  expect(document.body.textContent).not.toContain("routines.neverRan");
  await act(async () => {
    come();
    await restOfWords();
    await Bun.sleep(30);
  });
  expect(await screen.findByText("Never")).toBeTruthy();
});
