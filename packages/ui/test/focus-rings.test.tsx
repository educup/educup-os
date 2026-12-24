import { afterEach, describe, expect, test } from "bun:test";
import { applyStyles, kitCss, styleOf } from "../testing";
import { setupDom } from "../testing/dom";

setupDom();

import { cleanup, fireEvent, render } from "@testing-library/react";
import { Button, Checkbox, movesByKeys, Segmented, Select, Switch, trackInput } from "../src";

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
});

describe("focus rings only for the keys", () => {
  test("a key that moves the focus turns them on, one that moves nothing doesn't; a press turns them off", () => {
    trackInput();
    const html = document.documentElement;
    // Other test files in the same process may have pressed keys: start from a press, as a page load with the mouse would.
    fireEvent.pointerDown(document.body, { pointerType: "mouse" });
    document.body.innerHTML =
      '<button type="button">Ver perfil</button><textarea></textarea><input type="radio" name="r"><input type="radio" name="r">';
    const [button, box, radio, radio2] = [...document.querySelectorAll<HTMLElement>("button, textarea, input")];
    if (!button || !box || !radio || !radio2) throw new Error("no controls");
    /** What has the focus carries the mark while the pointer leads, and nothing else ever does. */
    const marks = () => {
      const held = document.activeElement;
      const marked = [...document.querySelectorAll("[data-pointed]")];
      expect(marked).toEqual(html.hasAttribute("data-pointer") && held && held !== document.body ? [held] : []);
    };
    const mode = () => [html.hasAttribute("data-pointer") ? "pointer" : "keys", movesByKeys()];
    /** A key, and where the focus goes while it is down: the browser's move, or a script's a moment later. */
    const press = (
      on: HTMLElement,
      key: string,
      to?: HTMLElement,
      held: { metaKey?: boolean; altKey?: boolean } = {},
    ) => {
      fireEvent.keyDown(on, { key, ...held });
      to?.focus();
      fireEvent.keyUp(on, { key, ...held });
    };
    expect(mode()).toEqual(["pointer", false]);
    marks();
    box.focus();
    // Typing, the caret, sending, closing, Tab that picks a mention, an arrow that scrolls: the focus stays.
    for (const key of ["a", "ArrowDown", "Home", "Enter", "Escape", "Tab", "PageDown"]) press(box, key);
    // Shortcuts, also one that focuses something (⌘K, the palette's field).
    press(box, "k", button, { metaKey: true });
    press(button, "ArrowDown", box, { metaKey: true });
    // What a script focuses once the key is up: a card that opens under the pointer right after that Tab.
    press(box, "Tab");
    button.focus();
    expect(mode()).toEqual(["pointer", false]);
    marks();
    press(button, "Tab", box);
    expect(mode()).toEqual(["keys", true]);
    marks();
    fireEvent.pointerDown(button, { pointerType: "touch" });
    expect(mode()).toEqual(["pointer", false]);
    marks();
    // Arrows between radios move the focus; ⌥Tab is how Safari reaches a button.
    press(radio, "ArrowRight", radio2);
    expect(mode()).toEqual(["keys", true]);
    marks();
    fireEvent.pointerDown(button, { pointerType: "mouse" });
    press(radio2, "Tab", button, { altKey: true });
    expect(mode()).toEqual(["keys", true]);
    marks();
  });

  test("every control the keys reach draws a ring; while the pointer leads, not even the browser's own", async () => {
    const { container } = render(
      <>
        <div style={{ display: "grid", justifyItems: "start", gap: 8 }}>
          {(["default", "primary", "agent", "danger", "ghost", "quiet", "well", "link", "bare"] as const).map(
            (variant) => (
              <Button key={variant} variant={variant}>
                Salvar
              </Button>
            ),
          )}
        </div>
        <Button size="sm" icon="edit" aria-label="Editar" />
        <Select aria-label="Cor" value="a" onValueChange={() => {}} options={[{ value: "a", label: "Azul" }]} />
        <Checkbox aria-label="Avisar" checked={false} />
        <Switch aria-label="Ligar" checked onCheckedChange={() => {}} />
        <Segmented label="Vista" value="a" onValueChange={() => {}} options={[{ value: "a", label: "Lista" }]} />
      </>,
    );
    trackInput();
    const undo = applyStyles(await kitCss());
    /** What the control draws around itself. */
    const drawnRing = (el: HTMLElement) => {
      const [outline, boxShadow] = [styleOf(el, "outline"), styleOf(el, "box-shadow")];
      return { outline: /^(none|$)/.test(outline) ? "" : outline, shadow: boxShadow === "none" ? "" : boxShadow };
    };
    try {
      for (const el of container.querySelectorAll<HTMLElement>("button")) {
        const what = el.className;
        const drawn = (pointer: boolean) => {
          el.blur();
          // What led last says whose focus it is (`trackInput`).
          if (pointer) fireEvent.pointerDown(document.body);
          else fireEvent.keyDown(document.body, { key: "Tab" });
          el.focus();
          return drawnRing(el);
        };
        const keys = drawn(false);
        const pointed = drawn(true);
        const ring = keys.outline !== "" || (keys.shadow !== "" && keys.shadow !== pointed.shadow);
        expect({ what, ring, pointed: pointed.outline }).toEqual({ what, ring: true, pointed: "" });
        // A browser draws its own ring unless a rule says none; happy-dom draws none and leaves this empty.
        expect([what, styleOf(el, "outline-style")]).toEqual([what, "none"]);
      }
    } finally {
      undo();
    }
  });
});
