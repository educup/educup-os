import { afterEach, expect, test } from "bun:test";
import { setupDom } from "../testing/dom";

setupDom();

import { cleanup, render } from "@testing-library/react";
import { Avatar } from "../src/components/Avatar";

afterEach(cleanup);

const shown = (src: string, size?: "sm" | "lg", kind: "person" | "agent" = "person") => {
  const face = kind === "agent" ? { appearance: { image: src } } : { imageUrl: src };
  const { container } = render(<Avatar name="Ana" kind={kind} {...face} size={size} />);
  const at = container.querySelector("img")?.getAttribute("src");
  cleanup();
  return at;
};

test("a stored face drawn small is asked for small; a large one, or a picture from elsewhere, whole", () => {
  expect(shown("/api/app/avatars/u1/a.webp")).toBe("/api/app/avatars/u1/a.webp?w=96");
  expect(shown("/api/app/agent-images/o1/a.webp", "sm", "agent")).toBe("/api/app/agent-images/o1/a.webp?w=96");
  expect(shown("/api/app/avatars/u1/a.webp", "lg")).toBe("/api/app/avatars/u1/a.webp");
  expect(shown("data:image/png;base64,AA")).toBe("data:image/png;base64,AA");
});
