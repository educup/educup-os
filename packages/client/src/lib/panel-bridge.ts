export { PostMessageTransport } from "@modelcontextprotocol/ext-apps/app-bridge";

import type { Transport } from "@modelcontextprotocol/client";
import { AppBridge } from "@modelcontextprotocol/ext-apps/app-bridge";

type Display = { theme: "light" | "dark"; locale: string };
export async function attachReadPanel(
  transport: Transport,
  display: Display,
  initial: { input: Record<string, unknown>; text: string; data?: Record<string, unknown> },
  resize: (height: number) => void,
  fallback: (text: string) => void,
  signal: AbortSignal,
  ready?: () => void,
) {
  signal.throwIfAborted();
  const bridge = new AppBridge(null, { name: "agentes.chat", version: "1" }, {}, { hostContext: display });
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    signal.removeEventListener("abort", close);
    void bridge.close().catch(() => {});
  };
  const fail = () => {
    if (closed) return;
    close();
    fallback(initial.text);
  };
  signal.addEventListener("abort", close, { once: true });
  bridge.onsizechange = ({ height }) => {
    if (!closed && height !== undefined && Number.isFinite(height))
      resize(Math.min(1024, Math.max(64, Math.ceil(height))));
  };
  bridge.oninitialized = () => {
    if (closed) return;
    void bridge
      .sendToolInput({ arguments: initial.input })
      .then(() => {
        if (!closed)
          return bridge.sendToolResult({
            content: [{ type: "text", text: initial.text }],
            structuredContent: initial.data,
          });
      })
      .then(() => {
        if (!closed) ready?.();
      })
      .catch(fail);
  };
  try {
    await bridge.connect(transport);
  } catch {
    fail();
  }
  return {
    update: (context: Display) => {
      if (!closed) bridge.setHostContext(context);
    },
    close,
  };
}
