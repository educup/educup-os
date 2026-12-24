import { afterEach, describe, expect, mock, test } from "bun:test";
import { setupDom } from "../testing/dom";

setupDom();

import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { Composer, type ComposerProps, ComposerStart } from "../src";

afterEach(() => {
  cleanup();
  // The emoji picked last lead the picker: each test starts with none.
  localStorage.clear();
});

const body = () => within(document.body);
const tick = () => act(() => new Promise((r) => setTimeout(r, 0)));

const EMOJI = {
  button: "Emoji",
  dialog: "Emojis",
  search: "Buscar emoji",
  noResults: "Nenhum emoji encontrado.",
  recent: "Usados recentemente",
  results: "Resultados",
  categories: {
    smileys: "Carinhas",
    people: "Pessoas e gestos",
    nature: "Natureza",
    food: "Comida e bebida",
    activities: "Atividades",
    travel: "Viagens e lugares",
    objects: "Objetos",
    symbols: "Símbolos",
  },
};
const ADD = {
  button: "Adicionar",
  tip: "Anexar, agente ou comando",
  mention: "Chamar um agente",
};

function Box({ start = "", ...rest }: { start?: string } & Partial<ComposerProps>) {
  const [v, setV] = useState(start);
  return (
    <Composer
      value={v}
      onChange={setV}
      onSend={() => {}}
      label="Mensagem para #eng"
      sendLabel="Enviar"
      attachLabel="Anexar arquivo"
      onFiles={() => {}}
      emoji={EMOJI}
      mentions={{
        listLabel: "Pessoas e agentes",
        search: (q) =>
          [
            { key: "agent:a1", insert: "ada", label: "Ada" },
            { key: "agent:a2", insert: "atlas", label: "Atlas" },
          ].filter((s) => s.insert.startsWith(q)),
      }}
      commands={{ listLabel: "Comandos", list: [{ key: "report", label: "/relatório", insert: "/relatório " }] }}
      add={ADD}
      {...rest}
    />
  );
}
const field = () => body().getByRole("combobox", { name: "Mensagem para #eng" }) as HTMLTextAreaElement;
const plus = () => body().getByRole("button", { name: "Adicionar" });
const openAdd = async () => {
  plus().focus();
  await act(async () => {
    fireEvent.keyDown(plus(), { key: "Enter" });
    fireEvent.keyUp(plus(), { key: "Enter" });
  });
  await tick();
  return body().getByRole("menu", { name: "Adicionar" });
};
const items = (menu: HTMLElement) =>
  within(menu)
    .getAllByRole("menuitem")
    .map((i) => i.textContent);
const pick = async (menu: HTMLElement, name: RegExp) => {
  await act(async () => fireEvent.click(within(menu).getByRole("menuitem", { name })));
  await tick();
};

describe("the composer's +", () => {
  test("a round button first in the row, its tip naming what it holds", () => {
    render(<Box />);
    const row = document.querySelector(".ac-composer__row") as HTMLElement;
    const names = Array.from(row.querySelectorAll("button, textarea")).map((el) => el.getAttribute("aria-label"));
    expect(names).toEqual(["Adicionar", "Mensagem para #eng", "Emoji", "Enviar"]);
    expect(plus().getAttribute("title")).toBe("Anexar, agente ou comando");
    // No attach button of its own: it lives in the menu.
    expect(body().queryByRole("button", { name: "Anexar arquivo" })).toBeNull();
  });

  test("each item one line, the key that does the same in the text after it; commands only while the box is empty", async () => {
    render(<Box />);
    const menu = await openAdd();
    expect(items(menu)).toEqual(["Anexar arquivo", "Chamar um agente@", "Comandos/"]);
    expect(menu.querySelector(".ac-menu__desc")).toBeNull();
    expect([...menu.querySelectorAll(".ac-menu__hint > kbd")].map((k) => k.textContent)).toEqual(["@", "/"]);
    cleanup();
    render(<Box start="oi" />);
    expect(items(await openAdd())).toEqual(["Anexar arquivo", "Chamar um agente@"]);
  });

  test("an item shows only where the box does it; with none, no +", async () => {
    render(<Box mentions={undefined} commands={undefined} />);
    expect(items(await openAdd())).toEqual(["Anexar arquivo"]);
    cleanup();
    // Emojis have a button of their own: they alone don't bring the "+".
    render(<Box onFiles={undefined} mentions={undefined} commands={undefined} />);
    expect(body().queryByRole("button", { name: "Adicionar" })).toBeNull();
    cleanup();
    render(<Box add={undefined} />);
    expect(body().queryByRole("button", { name: "Adicionar" })).toBeNull();
  });

  test("Anexar arquivo opens the file picker", async () => {
    render(<Box />);
    const input = document.querySelector(".ac-composer input[type=file]") as HTMLInputElement;
    let opened = 0;
    input.click = () => {
      opened++;
    };
    await pick(await openAdd(), /Anexar arquivo/);
    expect(opened).toBe(1);
  });

  test("Chamar um agente puts an @ at the caret, after a space, and opens the list", async () => {
    render(<Box start="olha isso" />);
    field().focus();
    field().setSelectionRange(9, 9);
    await pick(await openAdd(), /Chamar um agente/);
    expect(field().value).toBe("olha isso @");
    const list = body().getByRole("listbox", { name: "Pessoas e agentes" });
    expect(
      within(list)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["Ada", "Atlas"]);
    expect(document.activeElement === field()).toBe(true);
  });

  test("Comandos puts the / and opens the commands' list", async () => {
    render(<Box />);
    await pick(await openAdd(), /Comandos/);
    expect(field().value).toBe("/");
    expect(within(body().getByRole("listbox", { name: "Comandos" })).getAllByRole("option")).toHaveLength(1);
  });

  test("off, the + stays in place, disabled", () => {
    render(<Box disabled />);
    expect(plus().hasAttribute("disabled")).toBe(true);
  });
});

describe("the composer's emoji button", () => {
  const smile = () => body().getByRole("button", { name: "Emoji" });
  const picker = () => body().queryByRole("dialog", { name: "Emojis" });
  const open = async () => {
    await act(async () => fireEvent.click(smile()));
    await tick();
    return picker() as HTMLElement;
  };
  // Drawn a category a frame, the first ones at once.
  const cell = (name: string) => within(picker() as HTMLElement).findByRole("button", { name });
  /** A press of the mouse or a finger (`detail` 1), or the keys' click (0). */
  const press = async (name: string, detail = 1) => {
    const emoji = await cell(name);
    await act(async () => fireEvent.click(emoji, { detail }));
    await tick();
  };
  const caretAt = (at: number) => {
    field().focus();
    field().setSelectionRange(at, at);
  };

  test("one press opens the picker, searching; the keys' pick goes in at the caret and closes it", async () => {
    render(<Box start="deploy hoje" />);
    caretAt(6);
    const dialog = await open();
    expect(document.activeElement).toBe(within(dialog).getByRole("searchbox", { name: "Buscar emoji" }));
    expect(smile().getAttribute("aria-expanded")).toBe("true");
    await press("rocket", 0);
    expect(field().value).toBe("deploy🚀 hoje");
    expect(picker()).toBeNull();
    expect(document.activeElement).toBe(field());
    expect(field().selectionStart).toBe("deploy🚀".length);
  });

  test("the mouse picks several in a row, each after the last, with the focus back in the text", async () => {
    render(<Box start="deploy hoje" />);
    caretAt(6);
    await open();
    await press("rocket");
    await press("fire");
    expect(field().value).toBe("deploy🚀🔥 hoje");
    expect(picker()).not.toBeNull();
    expect(document.activeElement).toBe(field());
    expect(field().selectionStart).toBe("deploy🚀🔥".length);
    // Backspace takes one back and leaves the picker for another; words close it.
    await act(async () =>
      fireEvent.input(field(), { target: { value: "deploy🚀 hoje" }, inputType: "deleteContentBackward" }),
    );
    expect(field().value).toBe("deploy🚀 hoje");
    expect(picker()).not.toBeNull();
    await act(async () => fireEvent.input(field(), { target: { value: "deploy🚀 hoje!" }, inputType: "insertText" }));
    await tick();
    expect(picker()).toBeNull();
    expect(document.activeElement).toBe(field());
  });

  test("Esc closes only the picker, and the button closes what it opened: the focus goes back to the text", async () => {
    let stopped = 0;
    render(<Box working={{ stopLabel: "Parar a Ada", onStop: () => stopped++ }} />);
    await open();
    await act(async () => fireEvent.keyDown(document.activeElement as Element, { key: "Escape" }));
    await tick();
    expect(picker()).toBeNull();
    expect(stopped).toBe(0);
    expect(document.activeElement).toBe(field());
    await open();
    await act(async () => fireEvent.click(smile()));
    await tick();
    expect(picker()).toBeNull();
    expect(document.activeElement).toBe(field());
  });

  test("sending closes it", async () => {
    const sent: string[] = [];
    render(<Box onSend={(text) => sent.push(text)} />);
    await open();
    await press("rocket");
    await act(async () => fireEvent.keyDown(field(), { key: "Enter" }));
    await tick();
    expect(sent).toEqual(["🚀"]);
    expect(picker()).toBeNull();
  });

  test("on a phone's browser neither the search nor the text takes the focus while a finger picks", async () => {
    const touch = Object.getOwnPropertyDescriptor(navigator, "maxTouchPoints");
    const media = window.matchMedia;
    Object.defineProperty(navigator, "maxTouchPoints", { configurable: true, value: 5 });
    window.matchMedia = ((query: string) => ({
      matches: query.includes("coarse"),
      media: query,
      addEventListener() {},
      removeEventListener() {},
    })) as unknown as typeof window.matchMedia;
    try {
      render(<Box start="deploy hoje" />);
      caretAt(6);
      const dialog = await open();
      expect(document.activeElement).toBe(dialog);
      await press("rocket");
      await press("fire");
      expect(field().value).toBe("deploy🚀🔥 hoje");
      expect(document.activeElement).toBe(dialog);
      await act(async () => fireEvent.keyDown(dialog, { key: "Escape" }));
      await tick();
      expect(document.activeElement).toBe(field());
      expect(field().selectionStart).toBe("deploy🚀🔥".length);
    } finally {
      window.matchMedia = media;
      if (touch) Object.defineProperty(navigator, "maxTouchPoints", touch);
      else Reflect.deleteProperty(navigator, "maxTouchPoints");
    }
  });

  test("off with the box, and none where the box has no emoji", () => {
    render(<Box disabled />);
    expect(smile().hasAttribute("disabled")).toBe(true);
    cleanup();
    render(<Box emoji={undefined} />);
    expect(body().queryByRole("button", { name: "Emoji" })).toBeNull();
  });

  test("the resting copy has the same circles in the same order", () => {
    const icons = (root: Element) => [...root.querySelectorAll(".ac-composer__tools svg")].map((svg) => svg.innerHTML);
    render(<Box />);
    const real = icons(document.querySelector(".ac-composer") as Element);
    cleanup();
    render(<ComposerStart placeholder="Escrever" onStart={() => {}} />);
    expect(icons(document.querySelector(".ac-composer") as Element)).toEqual(real);
  });
});

describe("the composer's shape", () => {
  const css = () => Bun.file(new URL("../src/styles/components.css", import.meta.url).pathname).text();
  /** The body of the last rule whose selector is exactly `selector` (the kit's own, after the bundle's base). */
  const rule = (sheet: string, selector: string) => {
    const at = sheet.lastIndexOf(`\n${selector} {`);
    return at < 0 ? "" : sheet.slice(at, sheet.indexOf("}", at));
  };

  test("round buttons of 36, a capsule whose corner is a button's half plus the room around it", async () => {
    const sheet = await css();
    const card = rule(sheet, ".ac-composer");
    expect(card).toContain("--composer-btn: 36px");
    expect(card).toContain("--composer-icon: 18px");
    expect(card).toContain("--composer-r: calc(var(--composer-btn) / 2 + var(--space-2))");
    expect(card).toContain("border-radius: var(--composer-r)");
    expect(rule(sheet, ".ac-composer__tools .ac-btn--icon:not(.ac-composer__send)")).toContain("border-radius: 50%");
    expect(rule(sheet, ".ac-composer__send")).toContain("border-radius: 50%");
    // Nothing to send: the quiet circle, never the old see-through square.
    expect(rule(sheet, ".ac-composer__send")).not.toContain("opacity");
    expect(rule(sheet, ".ac-composer__send.ac-btn:disabled")).toContain("background: var(--composer-rest)");
    // Two bands: the text's edge on the "+"'s glyph.
    expect(rule(sheet, ".ac-composer[data-wide] textarea")).toContain(
      "padding-inline: calc((var(--composer-btn) - var(--composer-icon)) / 2)",
    );
  });
});
