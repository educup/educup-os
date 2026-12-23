import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { setupDom } from "../testing/dom";

setupDom();

import { act, cleanup, render } from "@testing-library/react";
import { Activity, type ReactNode, useRef } from "react";
import { focusAtEnd, ScrollArea, useMorph, useScrollSides } from "../src";
import { Composer } from "../src/components/Composer";
import { Textarea } from "../src/components/Field";
import { watchSize } from "../src/hooks/sizeWatch";
import { wordsWidth } from "../src/words-width";

/**
 * A conversation kept behind another (`<Activity>`) runs every layout effect again when it shows. happy-dom lays
 * nothing out: here the page's sizes are these, every read of one is kept, and `frame` is the browser's own layout,
 * which tells the observers the size of what shows.
 */
const size = { width: 600, char: 8, line: 20, scrollWidth: 900, scrollHeight: 900, height: 300 };
const START = { ...size };
let reads: string[] = [];
let watching = new Map<Element, () => void>();
let undo: (() => void)[] = [];

function replace(proto: object, key: string, descriptor: PropertyDescriptor) {
  const was = Object.getOwnPropertyDescriptor(proto, key);
  Object.defineProperty(proto, key, { configurable: true, ...descriptor });
  undo.push(() => (was ? Object.defineProperty(proto, key, was) : Reflect.deleteProperty(proto, key)));
}

const isBox = (el: HTMLElement): el is HTMLTextAreaElement => el.tagName === "TEXTAREA";
/** A text box's height: the one set on it, or one line. */
const boxHeight = (el: HTMLElement) => Number.parseFloat(el.style.height) || size.line;
const textHeight = (el: HTMLTextAreaElement) =>
  size.line * Math.max(1, Math.ceil((el.value.length * size.char) / size.width));

beforeEach(() => {
  Object.assign(size, START);
  reads = [];
  watching = new Map();
  const proto = HTMLElement.prototype;
  const answers: Record<string, (el: HTMLElement) => number> = {
    clientWidth: () => size.width,
    offsetWidth: () => size.width,
    scrollWidth: () => size.scrollWidth,
    clientHeight: (el) => (isBox(el) ? boxHeight(el) : size.height),
    offsetHeight: (el) => (isBox(el) ? boxHeight(el) : size.height),
    scrollHeight: (el) => (isBox(el) ? Math.max(textHeight(el), boxHeight(el)) : size.scrollHeight),
  };
  for (const [key, answer] of Object.entries(answers))
    replace(proto, key, {
      get(this: HTMLElement) {
        reads.push(key);
        return answer(this);
      },
    });
  replace(proto, "getBoundingClientRect", {
    writable: true,
    value(this: HTMLElement) {
      const probe = this.tagName === "SPAN";
      reads.push(probe ? "words" : "rect");
      return {
        width: probe ? (this.textContent ?? "").length * size.char : size.width,
        height: size.height,
      } as DOMRect;
    },
  });
  replace(globalThis, "ResizeObserver", {
    writable: true,
    value: class {
      constructor(private readonly told: ResizeObserverCallback) {}
      observe(el: Element) {
        watching.set(el, () => this.told([{ target: el } as ResizeObserverEntry], this as never));
      }
      unobserve(el: Element) {
        watching.delete(el);
      }
      disconnect() {}
    },
  });
  const fonts = Object.assign(new EventTarget(), { status: "loaded", ready: Promise.resolve() });
  replace(document, "fonts", { value: fonts });
});

afterEach(() => {
  cleanup();
  for (const back of undo.reverse()) back();
  undo = [];
});

const frame = () =>
  act(async () => {
    for (const tell of [...watching.values()]) tell();
  });

/** `children` drawn, then hidden behind another conversation; `show` brings them back, and answers what that read. */
async function kept(children: ReactNode) {
  const pane = (mode: "visible" | "hidden") => <Activity mode={mode}>{children}</Activity>;
  const view = render(pane("visible"));
  await frame();
  await act(async () => view.rerender(pane("hidden")));
  return {
    ...view,
    show: async () => {
      reads = [];
      await act(async () => view.rerender(pane("visible")));
      return reads;
    },
  };
}

const TIP = "Mensagem para #geral · use @ para chamar um agente";
const composer = (value = "") => (
  <Composer value={value} onChange={() => {}} onSend={() => {}} label="Mensagem" placeholder={TIP} sendLabel="Enviar" />
);

describe("a conversation shown again asks for no layout of its own", () => {
  test("the composer keeps its height and placeholder, with text or without", async () => {
    for (const value of ["", "bom dia", "x".repeat(200)]) {
      const view = await kept(composer(value));
      const box = view.container.querySelector("textarea") as HTMLTextAreaElement;
      const { height } = box.style;
      expect(await view.show()).toEqual([]);
      expect(box.style.height).toBe(height);
      expect(box.placeholder).toBe(TIP);
      await frame();
      expect(box.style.height).toBe(height);
      expect(box.placeholder).toBe(TIP);
      cleanup();
    }
  });

  test("narrower than when it was hidden, both are right before the frame is drawn", async () => {
    const view = await kept(composer("x".repeat(200)));
    const box = view.container.querySelector("textarea") as HTMLTextAreaElement;
    expect(box.style.height).toBe("60px");
    size.width = 300;
    expect(await view.show()).toEqual([]);
    await frame();
    expect(box.style.height).toBe("120px");
    expect(box.placeholder).toBe("Mensagem para #geral");
    // And wide again, on screen.
    size.width = 600;
    await frame();
    expect(box.style.height).toBe("60px");
    expect(box.placeholder).toBe(TIP);
  });

  test("other letters picked meanwhile (Tamanho do texto) make the box taller or shorter at the same width", async () => {
    const letters = (px: number) => {
      size.line = px;
      document.documentElement.style.fontSize = `${px}px`;
    };
    letters(20);
    const note = (mode: "visible" | "hidden") => (
      <Activity mode={mode}>
        <Textarea autoGrow style={{ fontSize: "1rem" }} aria-label="Nota" value="linha" onChange={() => {}} />
      </Activity>
    );
    const view = render(note("visible"));
    await frame();
    const box = view.container.querySelector("textarea") as HTMLTextAreaElement;
    expect(box.style.height).toBe("20px");
    for (const px of [28, 14, 20]) {
      await act(async () => view.rerender(note("hidden")));
      letters(px);
      reads = [];
      await act(async () => view.rerender(note("visible")));
      expect(reads).toEqual([]);
      await frame();
      expect(box.style.height).toBe(`${px}px`);
    }
    // Bigger letters at another width, then the first ones at that width: both were measured the first time.
    for (const [px, width] of [
      [28, 500],
      [20, 500],
    ] as const) {
      await act(async () => view.rerender(note("hidden")));
      letters(px);
      size.width = width;
      await act(async () => view.rerender(note("visible")));
      await frame();
      expect(box.style.height).toBe(`${px}px`);
    }
    document.documentElement.style.fontSize = "";
  });

  test("the fades of a column and the sides of a table stay, then follow what changed", async () => {
    function Table() {
      const box = useRef<HTMLDivElement>(null);
      const more = useScrollSides(box);
      return <div ref={box} data-testid="table" data-more={more} />;
    }
    const view = await kept(
      <>
        <ScrollArea data-testid="area">
          <p>Linha</p>
        </ScrollArea>
        <Table />
      </>,
    );
    const area = view.getByTestId("area");
    const table = view.getByTestId("table");
    expect([area.dataset.fadeBottom, table.dataset.more]).toEqual(["true", "end"]);
    expect(await view.show()).toEqual([]);
    expect([area.dataset.fadeBottom, table.dataset.more]).toEqual(["true", "end"]);
    size.scrollHeight = size.height;
    size.scrollWidth = size.width;
    await frame();
    expect([area.dataset.fadeBottom, table.dataset.more]).toEqual(["false", undefined]);
  });

  test("a card that glides between its states takes its height from the frame", async () => {
    function Card({ n }: { n: number }) {
      const box = useRef<HTMLDivElement>(null);
      useMorph(box);
      return <div ref={box}>{n}</div>;
    }
    const view = await kept(<Card n={1} />);
    expect(await view.show()).toEqual([]);
    size.height = 180;
    await frame();
    const glides: unknown[] = [];
    replace(HTMLElement.prototype, "animate", {
      writable: true,
      value: (frames: Keyframe[]) => {
        glides.push(frames.map((f) => f.height));
        return Object.assign(new EventTarget(), { cancel() {}, currentTime: 0 });
      },
    });
    size.height = 90;
    await act(async () =>
      view.rerender(
        <Activity mode="visible">
          <Card n={2} />
        </Activity>,
      ),
    );
    expect(glides).toEqual([["180px", "90px"]]);
  });
});

test("the same words in the same type are laid out once, and again once a late font lands", () => {
  const style = { fontFamily: "Geral", fontSize: "15px" } as CSSStyleDeclaration;
  const words = () => reads.filter((r) => r === "words").length;
  const body = document.body.innerHTML;
  expect(wordsWidth("bom dia", style)).toBe(56);
  expect(wordsWidth("bom dia", style)).toBe(56);
  expect(words()).toBe(1);
  expect(wordsWidth("bom dia", { ...style, fontSize: "18px" })).toBe(56);
  expect(words()).toBe(2);
  size.char = 9;
  document.fonts.dispatchEvent(new Event("loadingdone"));
  expect(wordsWidth("bom dia", style)).toBe(63);
  // With a font still on its way, the answer isn't kept.
  Object.assign(document.fonts, { status: "loading" });
  size.char = 10;
  expect(wordsWidth("boa noite", style)).toBe(90);
  size.char = 11;
  expect(wordsWidth("boa noite", style)).toBe(99);
  expect(document.body.innerHTML).toBe(body);
});

test("everything watched reads before anything changes, and one that stops is told no more", async () => {
  const log: string[] = [];
  const [a, b] = [document.createElement("i"), document.createElement("i")];
  const look = (name: string) => () => {
    log.push(`read ${name}`);
    return () => void log.push(`write ${name}`);
  };
  const stops = [watchSize(a, look("a")), watchSize(a, look("a2")), watchSize(b, look("b"))];
  const all = watching.get(a);
  await act(async () => all?.());
  expect(log).toEqual(["read a", "read a2", "write a", "write a2"]);
  log.length = 0;
  stops[0]?.();
  await act(async () => watching.get(a)?.());
  expect(log).toEqual(["read a2", "write a2"]);
  stops[1]?.();
  stops[2]?.();
  expect(watching.size).toBe(0);
});

test("focus put in an empty box asks for no layout; a draft still shows its end", () => {
  const box = document.createElement("textarea");
  document.body.append(box);
  focusAtEnd(box);
  expect(document.activeElement).toBe(box);
  expect(reads).toEqual([]);
  box.value = "x".repeat(400);
  focusAtEnd(box);
  expect(box.selectionStart).toBe(400);
  expect(box.scrollTop).toBe(120);
  box.remove();
});

test("a board's columns, drawn for the first time, are all looked at in one go before any gets its fade", async () => {
  render(
    ["a", "b", "c"].map((id) => (
      <ScrollArea key={id} data-testid={id}>
        <p>Linha</p>
      </ScrollArea>
    )),
  );
  expect(reads).toEqual([]);
  await frame();
  const columns = [...document.querySelectorAll<HTMLElement>("[data-scrollfade]")];
  expect(columns.map((el) => el.dataset.fadeBottom)).toEqual(["true", "true", "true"]);
});
