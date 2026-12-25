import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  agentAt,
  FOUND,
  FOUND_TOTAL,
  glassAt,
  jumpAt,
  LAUNCH,
  NATIVE_IMAGE,
  SHARDS,
  shardAt,
  waitLine,
} from "../../src/features/launch/logic";

const source = (path: string) => readFileSync(join(import.meta.dir, "../..", path), "utf8");

describe("launch splash: hide and seek", () => {
  test("starts with the native Vilin image at its configured size", () => {
    expect(NATIVE_IMAGE).toBe(120);
    const config = source("app.config.ts");
    expect(config).toContain('image: "./assets/images/splash-icon.png",');
    expect(config).toContain('backgroundColor: "#ffffff",');
    expect(config).toContain('dark: { image: "./assets/images/splash-icon.png", backgroundColor: "#0f0f0e" },');
    const splash = source("src/features/launch/LaunchSplash.tsx");
    expect(splash).toContain("assets/images/splash-icon.png");
    expect(splash).toContain(
      "style={[styles.mark, { left: width / 2 - BOX / 2, top: height / 2 - BOX / 2 }, agentStyle]}",
    );
    // The screen's plain color over the glass at first, going as the glass fogs in over the app.
    expect(splash).toContain("const plain = useSharedValue(reduced ? 0 : 1);");
    expect(splash).toContain("plain.set(withTiming(0, { duration: LAUNCH.fogIn * 1000 }));");
  });

  test("the app shows faintly behind a fogged glass: a real blur on iOS, the screen's color alone elsewhere", () => {
    const splash = source("src/features/launch/LaunchSplash.tsx");
    expect(splash).toContain('const blurred = Platform.OS === "ios";');
    expect(splash).toContain("<BlurView");
    expect(splash).toContain("backgroundColor: withAlpha(c.bg, blurred ? FOG_BLURRED : FOG_PLAIN)");
  });

  test("one line only once it's late: why it waits", () => {
    expect(waitLine(false, true)).toBeNull();
    expect(waitLine(true, false)).toBe("slow");
    expect(waitLine(true, true)).toBe("offline");
  });

  test("waits for the app to be ready, then jumps and fades", () => {
    expect(jumpAt(0)).toBe(0);
    expect(jumpAt(FOUND.jump / 2)).toBeCloseTo(FOUND.height, 5);
    expect(jumpAt(FOUND.jump)).toBe(0);
    expect(agentAt(FOUND.fadeAt)).toBe(1);
    expect(agentAt(FOUND_TOTAL)).toBe(0);
    // It may find you only once the app is ready and it has counted a moment.
    expect(LAUNCH.counting).toBeGreaterThanOrEqual(0.8);
    const splash = source("src/features/launch/LaunchSplash.tsx");
    expect(splash).toContain("if (ready && counted && !found) setFound(true);");
    // Counted from the moment it is in view, never under the native image.
    expect(splash).toMatch(
      /onShown\(\);\s*count\.current = setTimeout\(\(\) => setCounted\(true\), LAUNCH\.counting \* 1000\);/,
    );
  });

  test("the glass bursts into pixels that fly off and are gone before the agent is", () => {
    expect(glassAt(0)).toBe(1);
    expect(glassAt(FOUND.glass)).toBe(0);
    expect(SHARDS.length).toBeGreaterThan(40);
    for (const shard of SHARDS) {
      expect(shardAt(shard, 0)).toBeNull();
      expect(shardAt(shard, FOUND.burst)).toBeNull();
      const mid = shardAt(shard, FOUND.burst / 2);
      expect(mid).not.toBeNull();
      expect(Math.hypot(mid?.dx ?? 0, mid?.dy ?? 0)).toBeLessThanOrEqual(shard.reach);
    }
    expect(FOUND.burst).toBeLessThanOrEqual(FOUND_TOTAL);
  });
});
