import { expect, test } from "bun:test";
import { appleUpdate, HOUR, shouldOffer, startStoreUpdate } from "../src/lib/store-update";

const bundle = "io.educup.os";
const entry = { bundleId: bundle, trackId: 12345, wrapperType: "software", version: "1.10.0" };
const lookup = (fields = {}, installed = "1.9") =>
  appleUpdate({ results: [{ ...entry, ...fields }] }, bundle, installed);

test("uses the matching public listing and compares numeric version components", () => {
  expect(lookup()).toEqual({ version: "1.10.0", url: "https://apps.apple.com/app/id12345" });
  for (const installed of ["1.10", "1.10.0", "1.10.1", "2.0", "1.8-beta", ""])
    expect(lookup({}, installed)).toBeUndefined();
});

test("private builds, incomplete results and unrelated apps give no prompt", () => {
  for (const data of [null, {}, { results: [] }, { results: [null] }])
    expect(appleUpdate(data, bundle, "1.0")).toBeUndefined();
  for (const fields of [{ bundleId: "other" }, { trackId: "bad" }, { version: "1.10-beta" }, { wrapperType: "track" }])
    expect(lookup(fields)).toBeUndefined();
});

test("later suppresses only the same release for a day, even across restarts", () => {
  expect(shouldOffer("11", null, HOUR)).toBe(true);
  expect(shouldOffer("11", "11:0", 24 * HOUR - 1)).toBe(false);
  expect(shouldOffer("11", "11:0", 24 * HOUR)).toBe(true);
  expect(shouldOffer("12", "11:0", HOUR)).toBe(true);
  expect(shouldOffer("11", "11:unknown", HOUR)).toBe(true);
  expect(shouldOffer("11", "11:100", 1)).toBe(true);
});

test("Play handles consent or cancellation without a second redirect", async () => {
  const update = { version: "123", url: "https://play.google.com/store/apps/details?id=io.educup.os" };
  const opened: string[] = [];
  const open = async (url: string) => opened.push(url);
  await startStoreUpdate(
    update,
    {
      check: async (version) => {
        expect(version).toBe(123);
        return "handled";
      },
    },
    open,
  );
  expect(opened).toEqual([]);
  await startStoreUpdate(update, { check: async () => "unavailable" }, open);
  await startStoreUpdate(
    update,
    {
      check: async () => {
        throw new Error("offline");
      },
    },
    open,
  );
  expect(opened).toEqual([update.url, update.url]);
});

test("Apple opens the matched listing directly", async () => {
  const opened: string[] = [];
  const update = lookup();
  if (!update) throw new Error("expected a newer app");
  await startStoreUpdate(update, null, async (url) => opened.push(url));
  expect(opened).toEqual(["https://apps.apple.com/app/id12345"]);
});
