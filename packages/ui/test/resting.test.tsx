import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "../testing/dom";

setupDom();

import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { createRef, type ReactNode, useState } from "react";
import { Button, type EmojiPickerLabels, EmojiPickerPopover, InfoHint, Menu, MenuItem, Popover } from "../src";
import { mounted } from "../testing/mounted";

afterEach(cleanup);

const labels = {
  dialog: "Emojis",
  search: "Buscar",
  noResults: "Nada",
  recent: "Recentes",
  results: "Resultados",
  categories: {},
} as unknown as EmojiPickerLabels;
const trigger = <button type="button">Abrir</button>;
const button = () => body().getByRole("button", { name: "Abrir" });
const settle = () => act(async () => await new Promise((r) => setTimeout(r, 0)));
const press = async (el: Element, init: object = { button: 0 }) => {
  await act(async () => {
    fireEvent.pointerDown(el, init);
    fireEvent.pointerUp(el, init);
    fireEvent.click(el, init);
  });
  await settle();
};
const key = async (el: Element, name: string) => {
  await act(async () => void fireEvent.keyDown(el, { key: name }));
  await settle();
};

const parts: [string, ReactNode, string[]][] = [
  [
    "a popover",
    <Popover key="p" label="Cartão" trigger={trigger}>
      Oi
    </Popover>,
    ["Popover"],
  ],
  [
    "a menu",
    <Menu key="m" trigger={trigger}>
      <MenuItem>Um</MenuItem>
    </Menu>,
    ["Menu"],
  ],
  [
    "an emoji picker",
    <EmojiPickerPopover key="e" labels={labels} onPick={() => {}} trigger={trigger} />,
    ["EmojiPickerPopover"],
  ],
  [
    "a hint",
    <InfoHint key="i" name="Abrir">
      Explica
    </InfoHint>,
    ["InfoHint"],
  ],
];

describe("closed, it is its trigger alone", () => {
  test.each(parts)("%s mounts one component", (_name, part, names) => {
    const { container } = render(part);
    expect(mounted(container)).toEqual(names);
    expect(button().isConnected).toBe(true);
  });

  test("it says what Radix's own triggers say of themselves", () => {
    render(
      <>
        <Popover label="Cartão" trigger={<button type="button">Um</button>}>
          Oi
        </Popover>
        <Menu trigger={<button type="button">Dois</button>}>
          <MenuItem>Item</MenuItem>
        </Menu>
      </>,
    );
    const says = (name: string) => {
      const el = body().getByRole("button", { name });
      return ["type", "aria-haspopup", "aria-expanded", "data-state"].map((a) => el.getAttribute(a));
    };
    expect(says("Um")).toEqual(["button", "dialog", "false", "closed"]);
    expect(says("Dois")).toEqual(["button", "menu", "false", "closed"]);
  });
});

describe("opening it", () => {
  test("a popover's trigger is the same element all along, named and focused as Radix has it", async () => {
    render(
      <Popover label="Cartão" trigger={trigger}>
        <button type="button">Dentro</button>
      </Popover>,
    );
    const el = button();
    await act(async () => el.focus());
    await press(el);
    const card = body().getByRole("dialog", { name: "Cartão" });
    expect(button()).toBe(el);
    expect(el.getAttribute("aria-expanded")).toBe("true");
    expect(el.getAttribute("data-state")).toBe("open");
    expect(el.getAttribute("aria-controls")).toBe(card.id);
    expect(document.activeElement?.textContent).toBe("Dentro");
    await key(document.activeElement as Element, "Escape");
    expect(body().queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(el);
    expect(el.getAttribute("aria-expanded")).toBe("false");
    expect(el.hasAttribute("aria-controls")).toBe(false);
    // Again, now that its layer is there; and a press on the trigger closes it, never opening it at once again.
    await press(el);
    expect(body().getByRole("dialog")).toBeTruthy();
    await press(el);
    expect(body().queryByRole("dialog")).toBeNull();
  });

  test("a menu opens at the press and with the keys, which start on its first item", async () => {
    render(
      <Menu trigger={trigger} label="Ações">
        <MenuItem>Um</MenuItem>
        <MenuItem>Dois</MenuItem>
      </Menu>,
    );
    const el = button();
    for (const [name, first] of [
      ["Enter", "Um"],
      ["ArrowDown", "Um"],
      [" ", "Um"],
    ] as const) {
      await act(async () => el.focus());
      await key(el, name);
      expect(document.activeElement?.textContent).toBe(first);
      await key(document.activeElement as Element, "Escape");
      expect(document.activeElement).toBe(el);
    }
    cleanup();
    render(
      <Menu trigger={trigger} label="Ações">
        <MenuItem>Um</MenuItem>
      </Menu>,
    );
    // The right button is the page's own menu's.
    await press(button(), { button: 2 });
    expect(body().queryByRole("menu")).toBeNull();
    await act(async () => void fireEvent.pointerDown(button(), { button: 0 }));
    await settle();
    expect(within(body().getByRole("menu")).getAllByRole("menuitem")).toHaveLength(1);
    // Opened by a press, no item is taken for chosen.
    expect(document.activeElement?.getAttribute("role")).toBe("menu");
  });

  test("the trigger's own ref, handlers, class and names are kept, its handler first and able to say no", async () => {
    const ref = createRef<HTMLButtonElement>();
    const log: string[] = [];
    function Card() {
      const [open, setOpen] = useState(false);
      return (
        <Popover
          label="Cartão"
          open={open}
          onOpenChange={(o) => {
            log.push(`open ${o}`);
            setOpen(o);
          }}
          trigger={
            <Button
              ref={ref}
              className="mine"
              aria-haspopup="true"
              onClick={(e) => {
                log.push("click");
                if (e.shiftKey) e.preventDefault();
              }}
            >
              Abrir
            </Button>
          }
        >
          Oi
        </Popover>
      );
    }
    render(<Card />);
    expect(ref.current).toBe(button() as HTMLButtonElement);
    expect(ref.current?.classList.contains("mine")).toBe(true);
    expect(ref.current?.getAttribute("aria-haspopup")).toBe("true");
    await press(button(), { button: 0, shiftKey: true });
    expect(log).toEqual(["click"]);
    await press(button());
    expect(log).toEqual(["click", "click", "open true"]);
    expect(body().getByRole("dialog")).toBeTruthy();
    expect(ref.current).toBe(button() as HTMLButtonElement);
  });

  test("one its owner opens shows with no press at all, and gives the focus back to its trigger", async () => {
    const view = (open: boolean) => (
      <Popover label="Cartão" open={open} onOpenChange={() => {}} trigger={trigger}>
        <input />
      </Popover>
    );
    const { rerender } = render(view(false));
    const el = button();
    rerender(view(true));
    await settle();
    expect(body().getByRole("dialog")).toBeTruthy();
    expect(button()).toBe(el);
    rerender(view(false));
    await settle();
    expect(document.activeElement).toBe(el);
  });
});

function body() {
  return within(document.body);
}
