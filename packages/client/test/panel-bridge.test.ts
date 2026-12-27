import { expect, test } from "bun:test";
import type { Transport } from "@modelcontextprotocol/client";
import { App } from "@modelcontextprotocol/ext-apps";
import { attachReadPanel } from "../src/lib/panel-bridge";

test("standard App receives locale, theme and structured result over a dedicated transport", async () => {
  const host: Transport = {
    start: async () => {},
    close: async () => {},
    send: async (message) => view.onmessage?.(message),
  };
  const view: Transport = {
    start: async () => {},
    close: async () => {},
    send: async (message) => host.onmessage?.(message),
  };
  const app = new App({ name: "fixture", version: "1" }, {}, { autoResize: false });
  const controller = new AbortController();
  const result = Promise.withResolvers<unknown>();
  app.ontoolresult = (value) => result.resolve(value.structuredContent);
  let height = 0;
  const panel = await attachReadPanel(
    host,
    { theme: "light", locale: "es" },
    { input: {}, text: "Example", data: { name: "Example" } },
    (value) => {
      height = value;
    },
    () => {
      throw Error("Unexpected fallback");
    },
    controller.signal,
    undefined,
    async (name) => ({ content: "", data: { name } }),
  );
  try {
    await app.connect(view);
    expect(await result.promise).toEqual({ name: "Example" });
    expect(app.getHostContext()?.locale).toBe("es");
    await app.sendSizeChanged({ height: 4000 });
    expect(height).toBe(1024);
    expect((await app.callServerTool({ name: "detail", arguments: {} })).structuredContent).toEqual({ name: "detail" });
    expect((await app.callServerTool({ name: "detail", arguments: { id: "different" } })).isError).toBe(true);
    panel.update({ theme: "dark", locale: "es" });
    await Bun.sleep(0);
    expect(app.getHostContext()?.theme).toBe("dark");
  } finally {
    controller.abort();
    await app.close();
  }
});
