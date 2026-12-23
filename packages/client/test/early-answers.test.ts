import { expect, test } from "bun:test";
import { ApiError, createRequester, NetworkError } from "../src/api/http";

/** A requester whose `url` has an answer on its way already, and what went out besides. */
function withEarly(answer: () => Promise<Response>, options: { readTimeoutMs?: number } = {}) {
  const sent: string[] = [];
  const request = createRequester({
    ...options,
    early: (url) => (url === "/me" ? answer() : undefined),
    fetch: async (url, init) => {
      sent.push(`${init?.method} ${url}`);
      return Response.json({ from: "fetch" });
    },
  });
  return { request, sent };
}

test("a read takes the answer already on its way; another address and a write go out as ever", async () => {
  const { request, sent } = withEarly(async () => Response.json({ from: "early" }));
  expect(await request<unknown>("/me")).toEqual({ from: "early" });
  expect(sent).toEqual([]);
  expect(await request<unknown>("/me", { method: "PATCH", json: {} })).toEqual({ from: "fetch" });
  expect(await request<unknown>("/other")).toEqual({ from: "fetch" });
  expect(sent).toEqual(["PATCH /me", "GET /other"]);
});

test("one that never reached the server is asked again; a refusal is the answer", async () => {
  const lost = withEarly(() => Promise.reject(new TypeError("Failed to fetch")));
  expect(await lost.request<unknown>("/me")).toEqual({ from: "fetch" });
  const refused = withEarly(async () => Response.json({ error: { code: "unauthorized" } }, { status: 401 }));
  const error = await refused.request("/me").catch((e: unknown) => e);
  expect(error).toBeInstanceOf(ApiError);
  expect((error as ApiError).status).toBe(401);
  expect(refused.sent).toEqual([]);
});

test("one that never answers gives up as any read does", async () => {
  const { request } = withEarly(() => new Promise(() => {}), { readTimeoutMs: 5 });
  expect(await request("/me").catch((e: unknown) => e)).toBeInstanceOf(NetworkError);
});
