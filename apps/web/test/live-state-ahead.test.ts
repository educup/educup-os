import { expect, test } from "bun:test";
import type { ApiClient } from "@agenteschat/client";
import { askLiveState, takeLiveState } from "@/components/live/state-ahead";

/* A live file's content asked for ahead of its page (`prefetchFile`). */

const T0 = 1_000_000;
/** A server whose file is at `seq`, or refuses. */
function server() {
  const file = { seq: 1, refuses: false, reads: 0 };
  const api = {
    live: {
      state: async () => {
        file.reads += 1;
        if (file.refuses) throw new Error("403");
        return { state: "", seq: file.seq, mode: "edit", kind: "canvas" };
      },
    },
  } as unknown as ApiClient;
  return { api, file };
}

test("taken once, while it is fresh; then the file is asked for as it stands", async () => {
  const { api, file } = server();
  askLiveState(api, "ana", "o", "a", T0);
  askLiveState(api, "ana", "o", "a", T0 + 100);
  expect(file.reads).toBe(1);
  file.seq = 2;
  expect((await takeLiveState(api, "ana", "o", "a", T0 + 9_000)).seq).toBe(1);
  // The socket keeps failing to open: the content is asked for again, never the old one.
  expect((await takeLiveState(api, "ana", "o", "a", T0 + 9_100)).seq).toBe(2);
  expect(file.reads).toBe(2);
});

test("asked long ago, or for another file, it isn't used", async () => {
  const { api, file } = server();
  askLiveState(api, "ana", "o", "b", T0);
  file.seq = 5;
  expect((await takeLiveState(api, "ana", "o", "b", T0 + 10_000)).seq).toBe(5);
  askLiveState(api, "ana", "o", "b", T0);
  file.seq = 6;
  expect((await takeLiveState(api, "ana", "o", "c", T0)).seq).toBe(6);
  await takeLiveState(api, "ana", "o", "b", T0);
});

test("refused ahead, the page asks for itself and gets the answer", async () => {
  const { api, file } = server();
  file.refuses = true;
  askLiveState(api, "ana", "o", "d", T0);
  file.refuses = false;
  expect((await takeLiveState(api, "ana", "o", "d", T0)).seq).toBe(1);
  file.refuses = true;
  askLiveState(api, "ana", "o", "e", T0);
  expect(takeLiveState(api, "ana", "o", "e", T0)).rejects.toThrow("403");
});

test("what one person asked for never answers whoever signs in next on the page", async () => {
  const { api, file } = server();
  askLiveState(api, "ana", "o", "f", T0);
  file.refuses = true;
  expect(takeLiveState(api, "bruno", "o", "f", T0 + 100)).rejects.toThrow("403");
});
