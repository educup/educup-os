import { expect, test } from "bun:test";
import { chipTones } from "../src/chip-tones";
import { contrastRatio } from "../src/sky/math";

const COLORS = [
  ...["sky", "indigo", "violet", "rose", "amber", "green", "teal", "graphite"],
  // GitHub's own labels, and the hardest: near white, near black, pure yellow.
  ...["#d73a4a", "#a2eeef", "#0075ca", "#e4e669", "#ffffff", "#000000", "#ffff00", "#ededed"],
];

test("a chip's words read on its fill in both themes, whatever its color", () => {
  for (const scheme of ["light", "dark"] as const)
    for (const color of COLORS) {
      const { fill, ink } = chipTones(color, scheme);
      expect(contrastRatio(ink, fill)).toBeGreaterThanOrEqual(4.5);
    }
});

test("no color is the neutral gray, and each color keeps a fill of its own", () => {
  expect(chipTones(null, "dark")).toEqual(chipTones("graphite", "dark"));
  expect(new Set(COLORS.slice(0, 8).map((c) => chipTones(c, "light").fill)).size).toBe(8);
});
