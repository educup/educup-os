import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { Activity, useState } from "react";
import { useComposerFiles } from "@/hooks/useComposerFiles";

const { act, cleanup } = await import("@testing-library/react");
const { createFakeApi, seedState } = await import("./fake-api");
const { renderPage } = await import("./render");

afterEach(cleanup);

interface Try {
  id: string;
  stopped: boolean;
  sent: (share: number) => void;
  land: () => Promise<void>;
}

/** A box for files that can go behind another conversation (`show`), and a server that answers when it is told to. */
async function box() {
  const api = createFakeApi(seedState());
  const { upload } = api.artifacts;
  const tries: Try[] = [];
  const deleted: string[] = [];
  api.artifacts.upload = (org, file, place, how) =>
    new Promise((ok, fail) => {
      const mine: Try = {
        id: place?.id ?? "",
        stopped: false,
        sent: (share) => how?.onProgress?.(share),
        land: async () => ok({ ...(await upload(org, file, place)), id: mine.id }),
      };
      tries.push(mine);
      how?.signal?.addEventListener("abort", () => {
        mine.stopped = true;
        fail(new DOMException("aborted", "AbortError"));
      });
    });
  api.artifacts.remove = async (_org, id) => void deleted.push(id);
  let files = {} as ReturnType<typeof useComposerFiles>;
  let show = (_: boolean) => {};
  function Box() {
    files = useComposerFiles(null);
    return null;
  }
  function Kept() {
    const [shown, set] = useState(true);
    show = set;
    return (
      <Activity mode={shown ? "visible" : "hidden"}>
        <Box />
      </Activity>
    );
  }
  await renderPage(<Kept />, { api, org: true });
  const add = (type = "text/plain") => act(async () => files.onFiles([new File(["oi"], "ata", { type })]));
  return {
    tries,
    deleted,
    add,
    show: (on: boolean) => act(async () => show(on)),
    now: () => files.items.map((f) => ({ status: f.status, id: f.ref?.id, preview: f.preview })),
    tell: (run: () => unknown) => act(async () => void (await run())),
    drop: () => act(async () => files.remove(files.items[0]?.key ?? "")),
  };
}

test("a file whose box went behind another conversation goes again as itself when the box is back", async () => {
  const b = await box();
  await b.add("image/png");
  const [{ preview } = { preview: undefined }] = b.now();
  await b.show(false);
  expect(b.tries.map((t) => t.stopped)).toEqual([true]);
  await b.show(true);
  expect(b.tries.map((t) => t.stopped)).toEqual([true, false]);
  expect(b.tries[1]?.id).toBe(b.tries[0]?.id as string);
  // Its thumbnail was freed with the box: another stands there now.
  expect(b.now()[0]?.preview).toBeTruthy();
  expect(b.now()[0]?.preview).not.toBe(preview as string);
  await b.tell(() => b.tries[1]?.land());
  expect(b.now()).toMatchObject([{ status: "done", id: b.tries[0]?.id }]);
  // One already there stays as it is.
  await b.show(false);
  await b.show(true);
  expect(b.tries).toHaveLength(2);
  expect(b.deleted).toEqual([]);
});

test("a file taken out of the box stops going up, and leaves the Drive if it gets there all the same", async () => {
  const b = await box();
  await b.add();
  await b.tell(() => b.tries[0]?.sent(0.5));
  await b.drop();
  expect([b.now(), b.tries[0]?.stopped, b.deleted]).toEqual([[], true, []]);

  // All of it went: the server saves it whatever is said here.
  await b.add();
  await b.tell(() => b.tries[1]?.sent(1));
  await b.drop();
  expect([b.now(), b.tries[1]?.stopped, b.deleted]).toEqual([[], false, []]);
  await b.tell(() => b.tries[1]?.land());
  expect(b.deleted).toEqual([b.tries[1]?.id as string]);

  // It went whole, then again after its box was hidden: the first may be there already.
  await b.add();
  await b.tell(() => b.tries[2]?.sent(1));
  await b.show(false);
  await b.show(true);
  await b.drop();
  expect(b.tries[3]?.stopped).toBe(true);
  expect(b.deleted.at(-1)).toBe(b.tries[2]?.id as string);

  // Taken out once saved (a task that holds it now empties its box so), it stays in the Drive.
  await b.add();
  await b.tell(() => b.tries[4]?.land());
  await b.drop();
  expect(b.now()).toEqual([]);
  expect(b.deleted).toHaveLength(2);
});
