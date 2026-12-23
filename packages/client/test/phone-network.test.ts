import { afterEach, expect, test } from "bun:test";
import { MutationObserver, QueryClient } from "@tanstack/react-query";
import { createRequester, NetworkError } from "../src/api/http";
import { createHttpApi, flushOutbox, keys, type Message, outbox, postMessageMutation } from "../src/index";

/** What Expo's `fetch` throws on a phone when nothing answers: a plain `Error`, as `FetchErrors.ts` writes it. */
const noServer = () => new Error("fetch failed: Failed to connect to localhost/127.0.0.1:4443");

afterEach(() => {
  for (const id of ["k1", "k2"]) outbox.remove(id);
});

test("on a phone with no connection, what I write waits and goes out in order once it is back", async () => {
  let down = true;
  const posts: string[] = [];
  const api = createHttpApi({
    baseUrl: "https://os.test",
    fetch: async (_url, init) => {
      if (down) throw noServer();
      const { body, clientId } = JSON.parse(String(init.body));
      posts.push(clientId);
      const createdAt = new Date().toISOString();
      const author = { type: "person", id: "u1" };
      return Response.json({ id: `m-${clientId}`, channelId: "c1", threadId: null, author, body, clientId, createdAt });
    },
  });
  const qc = new QueryClient();
  qc.setQueryData(keys.me, { user: { id: "u1" } });
  qc.setQueryData(keys.messages("o1", "c1"), []);
  for (const clientId of ["k1", "k2"])
    await new MutationObserver(qc, postMessageMutation(api, qc, "o1", "c1", { me: { id: "u1" } }))
      .mutate({ body: clientId, clientId })
      .catch(() => {});
  expect(outbox.of("o1").map((m) => m.clientId)).toEqual(["k1", "k2"]);
  // Waiting, not refused: the row says no reason.
  expect(qc.getQueryData<Message[]>(keys.messages("o1", "c1"))?.map((m) => m.sendFailure)).toEqual([
    undefined,
    undefined,
  ]);
  down = false;
  await flushOutbox(api, qc, "o1");
  expect(posts).toEqual(["k1", "k2"]);
  expect(outbox.of("o1")).toEqual([]);
});

test("a request stopped on purpose is no lost connection, though Expo says it in the same words", async () => {
  const stop = new AbortController();
  const failing = (error: Error) => createRequester({ baseUrl: "https://os.test", fetch: () => Promise.reject(error) });
  await expect(failing(noServer())("/x", { method: "POST", json: {} })).rejects.toBeInstanceOf(NetworkError);
  stop.abort();
  const stopped = failing(new Error("fetch failed: cancelled"))("/x", {
    method: "POST",
    json: {},
    signal: stop.signal,
  });
  await expect(stopped).rejects.not.toBeInstanceOf(NetworkError);
});
