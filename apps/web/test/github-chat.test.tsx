import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { applyIssueEvent, keys } from "@agenteschat/client";
import { useGithubDraft } from "@agenteschat/client/lib/github-draft";
import { onlineManager } from "@tanstack/react-query";
import { act, cleanup, fireEvent, renderHook } from "@testing-library/react";
import { LinkPreviews } from "@/chat/LinkPreviews";
import { SavedGithubLinks } from "@/chat/SavedGithubLinks";
import { GithubComments } from "@/pages/GithubComments";
import { createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { onScreen, renderPage, screen, settle } from "./render";

let restore: () => void;
beforeEach(() => {
  restore = onScreen(".link-previews");
});
afterEach(() => {
  restore();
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

test("an external comment cannot carry over to a different GitHub audience", async () => {
  const api = createFakeApi();
  let destination = url;
  api.links = {
    preview: async () => ({ preview: null }),
    githubComments: async () => ({ url: destination, comments: [] }),
    postGithubComment: async () => {
      throw Error("unexpected publish");
    },
  };
  const { services } = await renderPage(<GithubComments id="task" />, { org: true, api });
  const buttons = () => document.querySelectorAll<HTMLButtonElement>(".github-comments button");
  await act(async () => fireEvent.click(buttons().item(0)));
  await settle(2);
  await act(async () =>
    fireEvent.change(screen().getByRole("textbox"), { target: { value: "For original audience" } }),
  );
  await act(async () => fireEvent.click(buttons().item(2)));
  expect(screen().getByText("For original audience")).toBeTruthy();
  destination = url + "1";
  await act(async () => applyIssueEvent(services.queryClient, ORG_ID, { type: "github.access" }));
  await settle(2);
  expect((screen().getByRole("textbox") as HTMLTextAreaElement).value).toBe("");
  expect(buttons().item(2).disabled).toBe(true);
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

test("offscreen GitHub preview groups make no requests until they enter the viewport", async () => {
  let calls = 0;
  const api = createFakeApi();
  api.links = {
    preview: async () => {
      calls++;
      return { preview: null };
    },
  };
  let enter = () => {};
  globalThis.IntersectionObserver = class {
    constructor(private fn: IntersectionObserverCallback) {}
    observe(target: Element) {
      if (target.matches(".link-previews"))
        enter = () => this.fn([{ target, isIntersecting: true } as IntersectionObserverEntry], this as never);
    }
    unobserve() {}
    disconnect() {}
  } as unknown as typeof IntersectionObserver;
  await renderPage(<LinkPreviews message={message} body={url} />, { org: true, api });
  await settle(2);
  expect(calls).toBe(0);
  await act(async () => {
    enter();
  });
  await settle(2);
  expect(calls).toBe(1);
});

test("hiding a GitHub link survives a row remount without hiding another link or the next revision", async () => {
  const api = createFakeApi();
  const source = { ...message, id: "hiding-test" };
  api.links = {
    preview: async (_org, href) => ({
      preview: { url: href, title: href, siteName: "GitHub", description: null, image: null, icon: null },
    }),
  };
  const body = [url, url + "0"].join(" ");
  const mount = async (editedAt?: string) => {
    await renderPage(<LinkPreviews message={{ ...source, editedAt }} body={body} />, { org: true, api });
    await settle(2);
  };
  await mount();
  const actions = document.querySelector(".github-links__actions") as HTMLElement;
  await act(async () => fireEvent.click(actions.querySelector("button") as HTMLButtonElement));
  await act(async () => fireEvent.click(Array.from(actions.querySelectorAll("button")).at(-1) as HTMLButtonElement));
  cleanup();
  await mount();
  expect(screen().queryByText(url)).toBeNull();
  expect(screen().getByText(url + "0")).toBeTruthy();
  cleanup();
  await mount("2026-12-16T00:00:00.000Z");
  expect(screen().getByText(url)).toBeTruthy();
});

test("personal GitHub reads offer neither task publication nor agent handoff and revoked data cannot return", async () => {
  const api = createFakeApi();
  let resolve!: () => void;
  const wait = new Promise<void>((done) => {
    resolve = done;
  });
  let calls = 0;
  const preview = {
    url,
    title: "Restricted preview",
    description: "sensitive",
    siteName: "GitHub",
    icon: null,
    image: null,
    githubTasks: [],
  };
  api.links = {
    preview: async () => ({ preview: null }),
    privateGitHub: async () => {
      const call = ++calls;
      if (call === 2) await wait;
      return { preview: call <= 2 ? preview : null };
    },
  };
  const { services } = await renderPage(<LinkPreviews message={message} body={url} />, { org: true, api });
  await settle(2);
  expect(screen().getByText(preview.title)).toBeTruthy();
  await act(async () => fireEvent.click(document.querySelector(".github-links__actions button") as HTMLButtonElement));
  const actions = document.querySelector(".github-links__actions") as HTMLElement;
  expect(actions.querySelectorAll("button")).toHaveLength(5);
  expect(actions.textContent).not.toMatch(/Criar tarefa|Vincular a uma tarefa|Pedir a um agente/);
  const revoke = async () => {
    await act(async () => {
      applyIssueEvent(services.queryClient, ORG_ID, { type: "github.access" });
    });
    await settle(2);
  };
  await revoke();
  expect(screen().queryByText(preview.title)).toBeNull();
  await revoke();
  resolve();
  await settle(2);
  expect(calls).toBe(3);
  expect(screen().queryByText(preview.title)).toBeNull();
});

test("a stale public lookup never initiates a private lookup after sign-out", async () => {
  const api = createFakeApi();
  let resolve!: () => void;
  const wait = new Promise<void>((done) => {
    resolve = done;
  });
  let privateReads = 0;
  api.links = {
    preview: async () => {
      await wait;
      return { preview: null };
    },
    privateGitHub: async () => {
      privateReads++;
      return { preview: null };
    },
  };
  const { services } = await renderPage(<LinkPreviews message={message} body={url} />, { org: true, api });
  await settle(2);
  await act(async () => {
    services.queryClient.setQueryData(keys.me, null);
  });
  await settle(2);
  resolve();
  await settle(2);
  expect(privateReads).toBe(0);
});

test("an edited bookmark cannot navigate to replacement content", async () => {
  const state = seedState();
  const org = state.me?.organizations[0];
  if (!org) throw Error("missing fixture");
  const saved = { messageId: "saved", channelId: ENG_ID, threadId: null, link: 2, savedAt: "2026-12-01T00:00:00.000Z" };
  org.chatPrefs = { githubBookmarks: [saved] };
  const api = createFakeApi(state);
  const requests: unknown[] = [];
  api.links = {
    preview: async () => ({ preview: null }),
    verifyGithubBookmark: async (_org, input) => {
      requests.push(input);
      return { current: false };
    },
  };
  const { router } = await renderPage(<SavedGithubLinks />, { org: true, api });
  const before = router.state.location.href;
  await act(async () => {
    fireEvent.click(screen().getAllByRole("button")[0] as HTMLElement);
  });
  await settle(2);
  expect(requests).toEqual([{ messageId: "saved", channelId: ENG_ID, threadId: null, revision: undefined }]);
  expect(router.state.location.href).toBe(before);
  expect(screen().getByRole("alert")).toBeTruthy();
});

test("a stalled refresh cannot keep a private preview alive or restore it late", async () => {
  const api = createFakeApi();
  let release!: () => void;
  const held = new Promise<void>((done) => {
    release = done;
  });
  let reads = 0;
  const title = "Temporary access";
  api.links = {
    preview: async () => ({ preview: null }),
    privateGitHub: async () => {
      if (++reads === 2) await held;
      return { preview: { url, title, description: "", siteName: "GitHub", icon: null, image: null } };
    },
  };
  const intervals = spyOn(globalThis, "setInterval");
  const clock = spyOn(Date, "now");
  try {
    await renderPage(<LinkPreviews message={message} body={url} />, { org: true, api });
    await settle(2);
    expect(screen().getByText(title)).toBeTruthy();
    const sweep = intervals.mock.calls.find(([, ms]) => ms === 15000)?.[0];
    if (typeof sweep !== "function") throw Error("missing reader sweep");
    const start = Date.now();
    clock.mockReturnValue(start + 61000);
    await act(async () => {
      sweep();
    });
    expect(reads).toBe(2);
    clock.mockReturnValue(start + 125000);
    await act(async () => {
      sweep();
    });
    expect(screen().queryByText(title)).toBeNull();
    release();
    await settle(2);
    expect(screen().queryByText(title)).toBeNull();
  } finally {
    release();
    intervals.mockRestore();
    clock.mockRestore();
  }
});
