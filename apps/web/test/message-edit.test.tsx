import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { ApiError, type Message } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, ENG_ID, GENERAL_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

type Edit = { body: string; version: string; answer: (m: Partial<Message>) => void; refuse: (e: unknown) => void };

/** #eng with a message of mine just sent, and a server that answers each edit when told to. */
async function open({ sent = true } = {}) {
  const api = createFakeApi(seedState());
  const edits: Edit[] = [];
  let mine: Message | undefined;
  const { post } = api.chat;
  let go = () => {};
  const held = new Promise<void>((done) => {
    go = done;
  });
  api.chat.post = async (...args) => {
    if (!sent) await held;
    mine = await post(...args);
    return mine;
  };
  api.messageHistory.edit = (_org, _id, { body, version }) =>
    new Promise((ok, refuse) => {
      edits.push({ body, version, refuse, answer: (m) => ok({ ...(mine as Message), body, ...m }) });
    });
  const { router } = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
  await settle(6);
  const box = () => screen().getByRole("combobox", { name: "Mensagem para #eng" }) as HTMLTextAreaElement;
  await act(async () => fireEvent.change(box(), { target: { value: "subo as dez" } }));
  await act(async () => fireEvent.keyDown(box(), { key: "Enter" }));
  await settle(4);
  const up = async () => {
    await act(async () => fireEvent.keyDown(box(), { key: "ArrowUp" }));
    await settle(2);
  };
  const editor = () => screen().queryByRole("dialog", { name: "Editar mensagem" });
  const field = () => within(editor() as HTMLElement).getByRole("textbox") as HTMLTextAreaElement;
  const press = async (name: string) => {
    await act(async () => fireEvent.click(within(editor() as HTMLElement).getByRole("button", { name })));
    await settle(2);
  };
  const type = (value: string) => act(async () => fireEvent.change(field(), { target: { value } }));
  const says = (text: string) => screen().queryByText(text) !== null;
  const visit = async (channelId: string) => {
    await act(async () => router.navigate({ to: "/org/$orgId/c/$channelId", params: { orgId: ORG_ID, channelId } }));
    await settle(6);
  };
  return { edits, up, editor, field, press, type, says, go, visit };
}

test("an edit closes its editor and shows at once; the server's answer changes nothing on screen", async () => {
  const s = await open();
  await s.up();
  expect(s.field().value).toBe("subo as dez");
  await s.type("subo às dez");
  await s.press("Salvar");
  expect(s.editor()).toBeNull();
  expect([s.says("subo às dez"), s.says("subo as dez")]).toEqual([true, false]);
  expect(s.edits.map((e) => e.body)).toEqual(["subo às dez"]);
  await act(async () => s.edits[0]?.answer({ editedAt: new Date().toISOString() }));
  await settle(2);
  expect(s.says("subo às dez")).toBe(true);
  expect(s.editor()).toBeNull();
});

test("refused, the old words come back and the editor opens again on what was written, with why", async () => {
  const s = await open();
  await s.up();
  await s.type("subo às dez");
  await s.press("Salvar");
  await act(async () => s.edits[0]?.refuse(new ApiError(500, "internal", "No")));
  await settle(3);
  expect([s.says("subo as dez"), s.field().value]).toEqual([true, "subo às dez"]);
  expect(s.editor()?.querySelector(".ac-dialog__foot-note")?.textContent).not.toBe("");
  // Saved again from there.
  await s.press("Salvar");
  expect(s.edits).toHaveLength(2);
  await act(async () => s.edits[1]?.answer({ editedAt: new Date().toISOString() }));
  await settle(2);
  expect([s.editor(), s.says("subo às dez")]).toEqual([null, true]);
  // Nothing kept of the refusal: the next editor starts from the message.
  await s.up();
  expect(s.field().value).toBe("subo às dez");
});

test("refused once its writer is in another conversation, it is said there and what was written waits", async () => {
  const s = await open();
  await s.up();
  await s.type("subo às dez");
  await s.press("Salvar");
  await s.visit(GENERAL_ID);
  await act(async () => s.edits[0]?.refuse(new ApiError(500, "internal", "No")));
  await settle(3);
  expect(s.editor()).toBeNull();
  expect(screen().getByText(/^Não foi possível salvar/)).toBeTruthy();
  await s.visit(ENG_ID);
  expect(s.editor()).toBeNull();
  await s.up();
  expect(s.field().value).toBe("subo às dez");
});

test("nothing changed, nothing sent", async () => {
  const s = await open();
  await s.up();
  await s.press("Salvar");
  expect([s.editor(), s.edits.length]).toEqual([null, 0]);
});

test("a message still being sent has no edit yet; once sent it has", async () => {
  const s = await open({ sent: false });
  expect(s.says("subo as dez")).toBe(true);
  await s.up();
  expect(s.editor()).toBeNull();
  await act(async () => s.go());
  await settle(4);
  await s.up();
  expect(s.field().value).toBe("subo as dez");
});
