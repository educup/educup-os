import { expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { cleanup, fireEvent, render } from "@testing-library/react";
import { SupportPanel } from "@/components/SupportPanel";

test("switching cases replaces the opaque frame, errors show text only", () => {
  const proto = Object.getPrototypeOf(document.createElement("iframe"));
  const original = Object.getOwnPropertyDescriptor(proto, "contentWindow");
  const create = URL.createObjectURL;
  const revoke = URL.revokeObjectURL;
  try {
    const revoked: string[] = [];
    URL.createObjectURL = () => "blob:fixture";
    URL.revokeObjectURL = (url) => {
      revoked.push(url);
    };
    Object.defineProperty(proto, "contentWindow", { configurable: true, get: () => window });
    const props = {
      title: "Fixture",
      html: "<main>Fixture</main>",
      display: { theme: "light" as const, locale: "en" },
      initial: { input: {}, text: "<b>Fallback</b>" },
    };
    const screen = render(<SupportPanel {...props} sessionId="a" />);
    const first = screen.getByTitle("Fixture");
    expect(first.getAttribute("sandbox")).toBe("allow-scripts");
    expect(first.getAttribute("referrerpolicy")).toBe("no-referrer");
    screen.rerender(<SupportPanel {...props} sessionId="b" />);
    expect(first.isConnected).toBe(false);
    expect(revoked).toEqual(["blob:fixture"]);
    const next = screen.getByTitle("Fixture");
    expect(next).not.toBe(first);
    fireEvent.load(next);
    fireEvent.load(next);
    expect(screen.getByText("<b>Fallback</b>")).toBeTruthy();
    expect(screen.container.querySelector("b")).toBeNull();
  } finally {
    cleanup();
    if (original) Object.defineProperty(proto, "contentWindow", original);
    else Reflect.deleteProperty(proto, "contentWindow");
    URL.createObjectURL = create;
    URL.revokeObjectURL = revoke;
  }
});
