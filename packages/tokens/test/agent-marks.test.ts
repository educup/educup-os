import { expect, test } from "bun:test";
import { agentMark, engineMark, importedMark, integrationMark, normalizeAppearance } from "../src/look";

test("an integration and an engine with the same id use separate marks", () => {
  expect(integrationMark("grok")).toBe("grok-bot");
  expect(integrationMark("chatgpt")).toBe("chatgpt-dots");
  expect(integrationMark("t3")).toBe("t3");
  expect(["claude_code", "codex", "cursor", "opencode", "antigravity", "devin", "grok"].map(engineMark)).toEqual([
    "claude",
    "openai",
    "cursor",
    "opencode",
    "antigravity",
    "devin",
    "grok",
  ]);
  expect(integrationMark("other")).toBeUndefined();
  expect(engineMark("model")).toBeUndefined();
  expect(agentMark("../custom")).toBeUndefined();
});
test("only declared import ids supply avatars", () => {
  for (const app of ["hermes", "openbotrun", "openmausbot", "openclaw", "paperclip"] as const)
    expect(importedMark(app, "custom")).toBe(app);
  expect(importedMark("agenteschat", "chatgpt-dots:legacy")).toBe("chatgpt-dots");
  expect(importedMark("agenteschat", "grok-bot")).toBe("grok-bot");
  expect(importedMark("other", "grok-bot")).toBeUndefined();
  expect(importedMark("agenteschat", "agenteschat:grok")).toBeUndefined();
});
test("a custom photo always wins and clears the fallback from the normalized look", () => {
  const image = "data:image/png;base64,YQ==";
  const look = normalizeAppearance({ image, mark: "cursor" });
  expect(look.image).toBe(image);
  expect(look.mark).toBeUndefined();
  expect(normalizeAppearance({ mark: "cursor" }).mark).toBe("cursor");
});
