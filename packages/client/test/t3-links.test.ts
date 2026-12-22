import { expect, test } from "bun:test";
import { t3Thread } from "../src/lib/t3-links";

test("a T3 Code thread is the address its app opens; anything else there isn't", () => {
  expect(t3Thread("t3-thread://v2/env-1/515f0120-f7d2")).toEqual({
    app: "t3code://threads/env-1/515f0120-f7d2",
    web: "https://app.t3.codes/threads/env-1/515f0120-f7d2",
  });
  expect(t3Thread("t3-thread://v2/env-1/mcp:launch:2")?.app).toBe("t3code://threads/env-1/mcp%3Alaunch%3A2");
  for (const other of [
    "t3-thread://v1/only-a-thread",
    "t3-thread://v2/env-1/t?prompt=x",
    "t3-thread://v2/env-1/t#x",
    "t3-thread://v2/env-1/t/x",
    "t3-thread://v2/env-1/",
    "t3code://new?prompt=x",
    "javascript:alert(1)",
  ])
    expect(t3Thread(other)).toBeNull();
});
