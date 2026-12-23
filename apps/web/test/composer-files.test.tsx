import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { Activity, useState } from "react";
import { useComposerFiles } from "@/hooks/useComposerFiles";

const { act, cleanup } = await import("@testing-library/react");
const { createFakeApi, seedState } = await import("./fake-api");
const { renderPage, settle } = await import("./render");

afterEach(cleanup);

test("a file whose box went behind another conversation says it didn't go, never that it is still on its way", async () => {
  const api = createFakeApi(seedState());
  let stopped = false;
  api.artifacts.upload = (_org, _file, _place, how) =>
    new Promise((_, fail) =>
      how?.signal?.addEventListener("abort", () => {
        stopped = true;
        fail(new DOMException("aborted", "AbortError"));
      }),
    );
  let add = (_: File[]) => {};
  let show = (_: boolean) => {};
  let box = { status: "", uploading: false };
  function Box() {
    const files = useComposerFiles(null);
    add = files.onFiles;
    box = { status: files.items[0]?.status ?? "", uploading: files.uploading };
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
  await act(async () => add([new File(["oi"], "ata.txt", { type: "text/plain" })]));
  expect(box).toEqual({ status: "uploading", uploading: true });
  await act(async () => show(false));
  expect(stopped).toBe(true);
  await act(async () => show(true));
  await settle();
  expect(box).toEqual({ status: "failed", uploading: false });
});
