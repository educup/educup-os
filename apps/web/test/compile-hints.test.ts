import { describe, expect, test } from "bun:test";
import { HINT, HINTED, hintFiles } from "../vite-compile-hints";

describe("files Chrome keeps compiled whole (vite-compile-hints.ts)", () => {
  test("those an opening runs a good part of, never a page's, a language's or a part drawn now and then", () => {
    for (const name of [
      "main",
      "start",
      "start-libs",
      "common-public-drive-libs",
      "common-screen-terminal",
      "shell",
      "chat",
    ])
      expect({ name, hinted: HINTED.test(name) }).toEqual({ name, hinted: true });
    for (const name of [
      "en",
      "RoutinesPage",
      "shell-kit",
      "shell-setup",
      "chat-cards",
      "chat-live",
      "chatter",
      "restart",
    ])
      expect({ name, hinted: HINTED.test(name) }).toEqual({ name, hinted: false });
  });

  test("the line comes before any code, and the source map moves down with it", () => {
    const chunk = (name: string) => ({
      type: "chunk",
      fileName: `assets/${name}.js`,
      name,
      code: "f();",
      map: { mappings: "AAAA" },
    });
    const mapOf = (name: string) => ({
      type: "asset",
      fileName: `assets/${name}.js.map`,
      source: '{"version":3,"mappings":"AAAA"}',
    });
    const chat = chunk("chat");
    const page = chunk("RoutinesPage");
    const chatMap = mapOf("chat");
    const pageMap = mapOf("RoutinesPage");
    hintFiles(Object.fromEntries([chat, page, chatMap, pageMap].map((file) => [file.fileName, file])));
    expect(chat.code).toBe(`${HINT}f();`);
    expect(HINT.endsWith("\n")).toBe(true);
    expect(chat.map.mappings).toBe(";AAAA");
    expect(JSON.parse(chatMap.source)).toEqual({ version: 3, mappings: ";AAAA" });
    expect(page.code).toBe("f();");
    expect(pageMap.source).toBe('{"version":3,"mappings":"AAAA"}');
  });
});
