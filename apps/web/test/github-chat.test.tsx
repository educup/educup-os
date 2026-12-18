import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { useGithubDraft } from "@agenteschat/client/lib/github-draft";
import { onlineManager } from "@tanstack/react-query";
import { act, cleanup, fireEvent, renderHook } from "@testing-library/react";
import { LinkPreviews } from "@/chat/LinkPreviews";
import { GithubComments } from "@/pages/GithubComments";
import { createFakeApi, ENG_ID } from "./fake-api";
import { renderPage, screen, settle } from "./render";

afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
});
const url = "https://github.com/example/demo/issues/19";
const message = { id: "msg", channelId: ENG_ID, threadId: null };

test("suppression applies to an exact draft link in its own conversation only", () => {
  const { result, rerender } = renderHook((key: string) => useGithubDraft(key), { initialProps: "one" });
  act(() => result.current.update(url));
  act(() => result.current.remove(url));
  expect(result.current.visible).toHaveLength(0);
  act(() => {
    expect(result.current.take(url + "0")).toEqual({});
  });
  act(() => result.current.update(url));
  act(() => result.current.remove(url));
  rerender("two");
  act(() => {
    expect(result.current.take(url)).toEqual({});
  });
});

test("private task matches never enter the query cache and disappear on disconnect", async () => {
  const api = createFakeApi();
  let allowed = true;
  const href = url + "#issuecomment-5";
  api.links = {
    preview: async () => ({ preview: null }),
    privateGitHub: async () => ({
      preview: allowed
        ? {
            url: href,
            title: "Personal title",
            description: "open · alice",
            icon: null,
            image: null,
            siteName: "GitHub",
            githubTasks: [{ title: "Reader task", number: 6, project: "Reader project", status: "todo" }],
          }
        : null,
    }),
  };
  const { services } = await renderPage(<LinkPreviews message={message} body={href} />, { org: true, api });
  await settle(3);
  expect(screen().getByText("Personal title").closest("a")?.getAttribute("href")).toBe(href);
  await act(async () => fireEvent.click(document.querySelector(".github-links__actions button") as HTMLButtonElement));
  expect(screen().getByText(/Reader task/)).toBeTruthy();
  expect(
    JSON.stringify(
      services.queryClient
        .getQueryCache()
        .getAll()
        .map((q) => q.state.data),
    ),
  ).not.toContain("Reader task");
  await act(async () => onlineManager.setOnline(false));
  expect(screen().queryByText("Personal title")).toBeNull();
  allowed = false;
  await act(async () => onlineManager.setOnline(true));
  await settle(2);
  expect(screen().queryByText(/Reader task/)).toBeNull();
});

test("external comments require review and explicit public submission, and never retry an ambiguous write", async () => {
  const api = createFakeApi();
  const posted: unknown[] = [];
  let requests = 0;
  api.links = {
    preview: async () => ({ preview: null }),
    githubComments: async () => {
      requests++;
      return { url, comments: [] };
    },
    postGithubComment: async (_org, _id, input) => {
      posted.push(input);
      throw new Error("unconfirmed");
    },
  };
  await renderPage(<GithubComments id="task" />, { org: true, api });
  expect(requests).toBe(0);
  const buttons = () => document.querySelectorAll<HTMLButtonElement>(".github-comments button");
  const click = async (i: number) =>
    act(async () => {
      fireEvent.click(buttons().item(i));
    });
  await click(0);
  await settle(2);
  const field = screen().getByRole("textbox") as HTMLTextAreaElement;
  expect(field.value).toBe("");
  await act(async () => {
    fireEvent.change(field, { target: { value: "Public words" } });
  });
  await click(2);
  expect(posted).toHaveLength(0);
  expect(screen().getByText("Public words")).toBeTruthy();
  expect(screen().getByText(/https:\/\/github.com\/example\/demo\/issues\/19/)).toBeTruthy();
  await click(3);
  await settle(2);
  expect(posted).toEqual([{ url, body: "Public words", requestId: expect.any(String) }]);
  expect(screen().getByRole("alert")).toBeTruthy();
  expect(buttons()[2]?.disabled).toBe(true);
});

test("a grouped message defers expanded cards, skips suppressed ones and cancels queued work on unmount", async () => {
  const api = createFakeApi();
  const started: string[] = [];
  let release!: () => void;
  const hold = new Promise<void>((r) => {
    release = r;
  });
  api.links = {
    preview: async (_org, href) => {
      started.push(href);
      await hold;
      return { preview: null };
    },
  };
  const links = Array.from({ length: 24 }, (_, k) => url + k);
  try {
    await renderPage(
      <LinkPreviews message={{ ...message, meta: { suppressedPreviews: [links[0]] } }} body={links.join(" ")} />,
      { api, org: true },
    );
    await settle(2);
    expect(started).toEqual(links.slice(1, 4));
    await act(async () => {
      fireEvent.click(document.querySelector(".link-previews button") as HTMLButtonElement);
    });
    await settle(2);
    expect(started).toHaveLength(6);
    cleanup();
    release();
    await settle(2);
    expect(started).toHaveLength(6);
  } finally {
    release();
  }
});
