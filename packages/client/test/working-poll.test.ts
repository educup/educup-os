import { expect, test } from "bun:test";
import { workingPollMs } from "../src/lib/working";

test("working runs keep a slow repair while connected and resume fast polling after disconnect", () => {
  expect([false, true, false].map(workingPollMs)).toEqual([20_000, 120_000, 20_000]);
});
