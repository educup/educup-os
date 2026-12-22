import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { cleanup, render, screen } from "@testing-library/react";
import { Markdown } from "@/lib/markdown";

const shell = () => window as { __agentesDesktop?: unknown };
afterEach(() => {
  cleanup();
  delete shell().__agentesDesktop;
});

const drawn = (source: string) => {
  render(<Markdown source={source} variant="message" />);
  return screen.queryByRole("link");
};
const THREAD = "Delegado al hilo [Exam limits](t3-thread://v2/env-1/thread-1).";

test("a T3 Code thread in a message opens in its app, by its name", () => {
  const link = drawn(THREAD);
  expect(link?.textContent).toBe("Exam limits");
  expect(link?.getAttribute("href")).toBe("t3code://threads/env-1/thread-1");
  expect(link?.getAttribute("target")).toBeNull();
});

test("a desktop app that can't open it yet goes to its page, a newer one to the app", () => {
  shell().__agentesDesktop = { version: "0.9.46" };
  const page = drawn(THREAD);
  expect(page?.getAttribute("href")).toBe("https://app.t3.codes/threads/env-1/thread-1");
  expect(page?.getAttribute("target")).toBe("_blank");
  cleanup();
  shell().__agentesDesktop = { version: "0.9.47", t3Threads: true };
  expect(drawn(THREAD)?.getAttribute("href")).toBe("t3code://threads/env-1/thread-1");
});

test("no other address of that app is a link", () => {
  expect(drawn("[Pair](t3code://pair?pairingUrl=x) [New](t3-thread://v2/a/b?prompt=x)")).toBeNull();
});
