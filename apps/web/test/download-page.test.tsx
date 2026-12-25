import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { cleanup } from "@testing-library/react";
import { distribution } from "@/lib/phone-apps";
import { createFakeApi, fakeMachinesOf, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

/** `/download` signed out, with the newest build on the fake server for every system. */
async function open(path: string, notes?: string) {
  const api = createFakeApi(seedState({ me: null }));
  fakeMachinesOf.get(api)?.setRelease({
    version: "1.8.0",
    url: "/api/desktop/download/1.8.0/agentes_1.8.0_universal.dmg",
    sha256: "0".repeat(64),
    publishedAt: "2026-11-01T12:00:00.000Z",
    size: 98_765_432,
    notes,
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
    await open(`/download?system=${system}`, "Desktop only");
    expect(document.body.textContent).not.toContain("Desktop only");
    expect(document.querySelector('meta[name="robots"][content="noindex"]')).toBeTruthy();
    expect(document.querySelector("a[download]")).toBeNull();
    expect(document.body.textContent).toContain(system === "android" ? "Android" : "iOS");
    expect(document.body.textContent).toContain("conta convidada");
    if (system === "ios") {
      expect(document.querySelector('a[href*="groups.google.com"]')).toBeNull();
      expect(document.querySelector('a[href*="play.google.com"]')).toBeNull();
    }
    cleanup();
  }
});

test("Android offers group membership, closed testing and installation in order by default", async () => {
  await open("/download?system=android");
  expect([...document.querySelectorAll("ol a")].map((a) => a.getAttribute("href"))).toEqual([
    "https://groups.google.com/g/educup-os/about",
    "https://play.google.com/apps/testing/io.educup.os",
    "https://play.google.com/store/apps/details?id=io.educup.os",
  ]);
});

test("paused Android enrollment still offers the group and iOS prefers the unlisted store", async () => {
  const wasReady = distribution.playReady;
  try {
    distribution.playReady = false;
    distribution.testFlight = "https://testflight.apple.com/join/example";
    distribution.unlisted = "https://apps.apple.com/app/id1234";
    await open("/download?system=android");
    expect(document.querySelector("ol a")?.getAttribute("href")).toBe(distribution.group);
    expect(document.querySelector('a[href*="play.google.com"]')).toBeNull();
    cleanup();
    await open("/download?system=ios");
    expect(document.querySelector('a[href="https://apps.apple.com/app/id1234"]')).toBeTruthy();
    expect(document.querySelector('a[href*="testflight.apple.com"]')).toBeNull();
  } finally {
    distribution.playReady = wasReady;
    delete distribution.testFlight;
    delete distribution.unlisted;
  }
});

test("GitHub notes retain structure with compact links and inert untrusted content", async () => {
  await open(
    "/download?system=mac",
    [
      "## What's Changed",
      "* fix(mobile): render alert timestamps on hermes by @sam in https://github.com/example/app/pull/113",
      "* fix(agents): clarify desktop links by @sam in https://github.com/example/app/pull/109",
      "",
      "**Full Changelog**: https://github.com/example/app/compare/v1.7.0...v1.8.0",
      "",
      "[Details](https://example.com/news) [bad](javascript:alert) <img src=x> `code`",
    ].join("\r\n"),
  );
  const notes = document.querySelector(".ac-release");
  expect(notes?.querySelector("h3")?.textContent).toBe("What's Changed");
  expect(notes?.querySelectorAll("li")).toHaveLength(2);
  expect(notes?.querySelector("code")?.textContent).toBe("code");
  expect(notes?.querySelector("img")).toBeNull();
  expect(
    [...document.querySelectorAll<HTMLAnchorElement>(".ac-release a")].map((a) => [a.textContent, a.href]),
  ).toEqual([
    ["#113", "https://github.com/example/app/pull/113"],
    ["#109", "https://github.com/example/app/pull/109"],
    ["Full Changelog", "https://github.com/example/app/compare/v1.7.0...v1.8.0"],
    ["Details", "https://example.com/news"],
  ]);
});

test("a direct download link asks for the selected system and architecture on the first request", async () => {
  const state = seedState({ me: null });
  await renderApp("/download?system=linux&arch=arm64", { api: createFakeApi(state) });
  await settle(6);
  expect(state.calls.find((call) => call.method === "machines.desktopLatest")?.args).toEqual(["linux", "aarch64"]);
});

test("no build for the system picked: the hero says so, and no install steps for a file that isn't there", async () => {
  const api = createFakeApi(seedState({ me: null }));
  fakeMachinesOf.get(api)?.setRelease(null);
  await renderApp("/download?system=linux", { api });
  await settle(6);
  expect(document.querySelector(".dlp__get-note")?.textContent).toContain("Ainda não há versão para Linux");
  expect(screen().queryByRole("heading", { name: /^Instalar no Linux/ })).toBeNull();
  expect(screen().getByRole("radiogroup", { name: "Sistema" })).toBeTruthy();
  expect(document.querySelector(".ist")).toBeNull();
});
