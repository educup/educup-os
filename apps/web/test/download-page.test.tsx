import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { cleanup } from "@testing-library/react";
import { distribution } from "@/lib/phone-apps";
import { createFakeApi, fakeMachinesOf, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

/** `/download` signed out, with the newest build on the fake server for every system. */
async function open(path: string) {
  const api = createFakeApi(seedState({ me: null }));
  fakeMachinesOf.get(api)?.setRelease({
    version: "1.8.0",
    url: "/api/desktop/download/1.8.0/agentes_1.8.0_universal.dmg",
    sha256: "0".repeat(64),
    publishedAt: "2026-11-01T12:00:00.000Z",
    size: 98_765_432,
  });
  await renderApp(path, { api });
  await settle(6);
}

test("why the computer asks to confirm is said for the system picked, and not at all for Linux", async () => {
  await open("/download?system=mac");
  expect(screen().getByRole("heading", { name: "Por que o sistema pede uma confirmação?" })).toBeTruthy();
  expect(document.body.textContent).toContain("A versão para Mac ainda não é notarizada pela Apple");
  expect(document.body.textContent).not.toContain("Microsoft");
  cleanup();
  await open("/download?system=windows");
  expect(document.body.textContent).toContain("O instalador do Windows ainda não tem o certificado da Microsoft");
  expect(document.body.textContent).not.toContain("notarizada");
  cleanup();
  await open("/download?system=linux");
  expect(screen().queryByRole("heading", { name: "Por que o sistema pede uma confirmação?" })).toBeNull();
});

test("Android and iOS guides do not offer desktop builds or unrelated store links", async () => {
  for (const system of ["android", "ios"]) {
    await open(`/download?system=${system}`);
    expect(document.querySelector('meta[name="robots"][content="noindex"]')).toBeTruthy();
    expect(document.querySelector("a[download]")).toBeNull();
    expect(document.body.textContent).toContain(system === "android" ? "Android" : "iOS");
    expect(document.body.textContent).toContain("conta convidada");
    if (system === "android" && !distribution.playReady) {
      expect(document.querySelector("ol a")?.getAttribute("href")).toBe("https://groups.google.com/g/educup-os/about");
      expect(document.querySelector('a[href*="play.google.com"]')).toBeNull();
    }
    cleanup();
  }
});

test("configured mobile links use the selected track and prefer the unlisted store", async () => {
  try {
    distribution.playReady = true;
    distribution.testFlight = "https://testflight.apple.com/join/example";
    distribution.unlisted = "https://apps.apple.com/app/id1234";
    await open("/download?system=android");
    expect([...document.querySelectorAll("ol a")].map((a) => a.getAttribute("href"))).toEqual([
      distribution.group,
      "https://play.google.com/apps/testing/io.educup.os",
      "https://play.google.com/store/apps/details?id=io.educup.os",
    ]);
    cleanup();
    await open("/download?system=ios");
    expect(document.querySelector('a[href="https://apps.apple.com/app/id1234"]')).toBeTruthy();
    expect(document.querySelector('a[href*="testflight.apple.com"]')).toBeNull();
  } finally {
    distribution.playReady = false;
    delete distribution.testFlight;
    delete distribution.unlisted;
  }
});
