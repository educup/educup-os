import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { createTauriHost } from "../src/host/tauri";

type Internals = { __TAURI_INTERNALS__?: unknown };

afterEach(() => {
  delete (window as unknown as Internals).__TAURI_INTERNALS__;
});

test("the popover says it listens only once Rust has every subscription made with it", async () => {
  const calls: string[] = [];
  const answers: (() => void)[] = [];
  (window as unknown as Internals).__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "popover" }, currentWebview: { label: "popover", windowLabel: "popover" } },
    transformCallback: () => 1,
    invoke: (command: string, args?: { event?: string }) => {
      calls.push(args?.event ?? command);
      if (command !== "plugin:event|listen") return Promise.resolve();
      return new Promise((answer) => answers.push(() => answer(1)));
    },
  };
  const host = createTauriHost();
  // As the popover's effects run: one before it says so, one after, all in the same turn.
  host.onBadge(() => {});
  const said = host.subscribed().then(() => host.thisMacListening());
  host.onMenuAction(() => {});
  await Bun.sleep(5);
  expect(calls).toEqual(["badge://counts", "menu://action"]);
  answers[0]?.();
  await Bun.sleep(5);
  expect(calls).not.toContain("this_mac_listening");
  answers[1]?.();
  await said;
  expect(calls.at(-1)).toBe("this_mac_listening");
});
