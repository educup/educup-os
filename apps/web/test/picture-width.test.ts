import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { pictureWidth } from "../src/lib/picture-width";

const density = (value: number) =>
  Object.defineProperty(window, "devicePixelRatio", { configurable: true, writable: true, value });
afterEach(() => void density(1));

test("the small copy a browser would take from a srcset, by the screen's density", () => {
  const picks = (shown: number, widths: readonly [number, ...number[]]) =>
    [1, 1.5, 2, 3].map((d) => {
      density(d);
      return pictureWidth(widths, shown);
    });
  expect(picks(400, [480, 960])).toEqual([480, 480, 960, 960]);
  expect(picks(206, [480, 960])).toEqual([480, 480, 480, 480]);
  expect(picks(32, [96, 480])).toEqual([96, 96, 96, 96]);
  expect(picks(480, [480, 960])).toEqual([480, 960, 960, 960]);
});

// Chrome holds an image with a `srcset` of widths from the moment it is made until it leaves the page: one React made
// and never showed stays for good, with the whole screen around it.
test("no image of ours has a srcset", () => {
  const src = (folder: string) => join(import.meta.dir, "../../..", folder);
  for (const folder of ["apps/web/src", "packages/ui/src"])
    for (const file of new Bun.Glob("**/*.tsx").scanSync(src(folder)))
      expect({ file, srcSet: /\bsrcSet=/.test(readFileSync(join(src(folder), file), "utf8")) }).toEqual({
        file,
        srcSet: false,
      });
});
