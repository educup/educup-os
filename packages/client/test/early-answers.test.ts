import { expect, test } from "bun:test";
import { ApiError, createRequester, NetworkError, type ReadAnswer } from "../src/api/http";

/** A requester whose `/me` has an answer on its way already, and what went out besides. */
function withEarly(answer: () => Promise<Response | ReadAnswer | undefined>, options: { readTimeoutMs?: number } = {}) {
  const sent: string[] = [];
  let drops = 0;
  const request = createRequester({
    ...options,
    early: {
      take: (url) => (url === "/me" ? answer() : undefined),
      drop: () => {
        drops++;
      },
    },
    fetch: async (url, init) => {
      sent.push(`${init?.method} ${url}`);
      return Response.json({ from: "fetch" });
    },
  });
  return { request, sent, drops: () => drops };
}

test("a read takes the answer already on its way; another address and a write go out as ever", async () => {
  const { request, sent, drops } = withEarly(async () => Response.json({ from: "early" }));
  expect(await request<unknown>("/me")).toEqual({ from: "early" });
  expect(sent).toEqual([]);
  expect(await request<unknown>("/other")).toEqual({ from: "fetch" });
  expect(drops()).toBe(0);
  expect(await request<unknown>("/me", { method: "PATCH", json: {} })).toEqual({ from: "fetch" });
  expect(sent).toEqual(["GET /other", "PATCH /me"]);
  // What was asked before a write can't answer a read after it.
  expect(drops()).toBe(1);
});

test("an answer already read is the route's own: its body, or the error its status and body say", async () => {
  expect(await withEarly(async () => ({ status: 200, body: { from: "part" } })).request<unknown>("/me")).toEqual({
    from: "part",
  });
  const body = { error: { code: "forbidden", message: "Not yours", params: { by: "Ana" } } };
  const error = await withEarly(async () => ({ status: 403, body }))
    .request("/me")
    .catch((e: unknown) => e);
  expect(error).toBeInstanceOf(ApiError);
  expect(error).toMatchObject({ status: 403, code: "forbidden", message: "Not yours", params: { by: "Ana" } });
});

test("one that never reached the server, or came to nothing, is asked again; a refusal is the answer", async () => {
  for (const none of [() => Promise.reject(new TypeError("Failed to fetch")), async () => undefined])
    expect(await withEarly(none).request<unknown>("/me")).toEqual({ from: "fetch" });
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
