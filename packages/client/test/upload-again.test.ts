import { expect, test } from "bun:test";
import { ApiError, uploadUntilAnswered } from "../src/index";

const lost = () => new TypeError("Failed to fetch");
const now = async () => {};

test("a connection lost halfway: it waits, says so, and goes again until the server answers", async () => {
  const said: boolean[] = [];
  let tries = 0;
  const saved = await uploadUntilAnswered(
    async ({ onProgress }) => {
      tries++;
      onProgress?.(0.4);
      if (tries < 3) throw tries === 1 ? lost() : new ApiError(502, "http_502", "Bad Gateway");
      return "saved";
    },
    { wait: now, onWaiting: (waiting) => said.push(waiting) },
  );
  expect(saved).toBe("saved");
  expect(tries).toBe(3);
  expect(said).toEqual([true, false, true, false]);
});

test("a refusal ends it, and so does taking the file out while it waits", async () => {
  let tries = 0;
  const refused = uploadUntilAnswered(
    async () => {
      tries++;
      throw new ApiError(413, "file.too_large", "Too large");
    },
    { wait: now },
  );
  expect(refused).rejects.toMatchObject({ code: "file.too_large" });
  await refused.catch(() => {});
  expect(tries).toBe(1);

  const box = new AbortController();
  const removed = uploadUntilAnswered(
    async () => {
      tries++;
      throw lost();
    },
    { signal: box.signal, wait: async () => box.abort() },
  );
  await expect(removed).rejects.toMatchObject({ name: "AbortError" });
  expect(tries).toBe(2);
});

test("an upload a dead connection holds is let go of and sent again; one that moves is left alone", async () => {
  let tries = 0;
  const saved = await uploadUntilAnswered(
    ({ signal, onProgress }) =>
      new Promise<string>((done, fail) => {
        tries++;
        if (tries === 2) {
          // Slow, but never still for long.
          let sent = 0;
          const step = setInterval(() => {
            sent += 0.2;
            onProgress?.(sent);
            if (sent < 1) return;
            clearInterval(step);
            done("saved");
          }, 15);
          return;
        }
        signal?.addEventListener("abort", () => fail(Object.assign(new Error("aborted"), { name: "AbortError" })));
      }),
    { wait: now, stalledMs: 40 },
  );
  expect(saved).toBe("saved");
  expect(tries).toBe(2);
});
