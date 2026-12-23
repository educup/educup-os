import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { leaves } from "@agenteschat/i18n/tree";
import { act, cleanup, render } from "@testing-library/react";
import type { i18n as I18n } from "i18next";
import { Activity, memo } from "react";
import { I18nextProvider, useTranslation } from "react-i18next";
import { createI18n } from "@/i18n";

// `patches/react-i18next@17.0.16.patch`: the provider makes one answer of `useTranslation()` for every component.
afterEach(cleanup);

type Answer = ReturnType<typeof useTranslation>;
const listeners = (i18n: I18n) =>
  (i18n as unknown as { observers: Record<string, Map<unknown, unknown>> }).observers.languageChanged?.size ?? 0;

/** Draws a component per name in `i18n`, and answers what each one's `useTranslation()` said last. */
function drawn(i18n: I18n, names: string[] = ["a", "b", "c"]) {
  const said = new Map<string, Answer>();
  const Words = memo(function Words({ name }: { name: string }) {
    const answer = useTranslation();
    said.set(name, answer);
    return <p data-testid={name}>{answer.t("common.cancel")}</p>;
  });
  const view = render(
    <I18nextProvider i18n={i18n}>
      {names.map((name) => (
        <Words key={name} name={name} />
      ))}
    </I18nextProvider>,
  );
  return { said, view, text: (name: string) => view.getByTestId(name).textContent };
}

describe("one answer of useTranslation() for the whole app", () => {
  test("every component gets the same t and instance, and the app listens to the language once", () => {
    const i18n = createI18n("en");
    const before = listeners(i18n);
    const { said } = drawn(
      i18n,
      Array.from({ length: 50 }, (_, n) => `c${n}`),
    );
    expect(new Set(said.values()).size).toBe(1);
    expect(new Set([...said.values()].map((a) => a.t)).size).toBe(1);
    expect(listeners(i18n) - before).toBe(1);
  });

  test("another language draws everything again, whatever is memoized, and reads as that language", async () => {
    const i18n = createI18n("en");
    const { said, text } = drawn(i18n);
    const first = said.get("a") as Answer;
    expect([text("a"), first.i18n.language]).toEqual(["Cancel", "en"]);
    await act(async () => void i18n.changeLanguage("es"));
    expect(["a", "b", "c"].map(text)).toEqual(["Cancelar", "Cancelar", "Cancelar"]);
    const now = said.get("a") as Answer;
    // New objects: what was kept for the last language (React Compiler's memory) is worked out again.
    expect(now.t).not.toBe(first.t);
    expect(now.i18n).not.toBe(first.i18n);
    expect(now.i18n.language).toBe("es");
  });

  test("a conversation kept hidden while the language changed shows in the new one", async () => {
    const i18n = createI18n("en");
    function Words() {
      return <p data-testid="kept">{useTranslation().t("common.cancel")}</p>;
    }
    const pane = (mode: "visible" | "hidden") => (
      <I18nextProvider i18n={i18n}>
        <Activity mode={mode}>
          <Words />
        </Activity>
      </I18nextProvider>
    );
    const view = render(pane("visible"));
    await act(async () => view.rerender(pane("hidden")));
    await act(async () => void i18n.changeLanguage("es"));
    await act(async () => view.rerender(pane("visible")));
    expect(view.getByTestId("kept").textContent).toBe("Cancelar");
  });

  test("words that come later (a connector tool's) are drawn, and a key looked up before them isn't remembered", async () => {
    const i18n = createI18n("en");
    const late = "lateTools.one" as never;
    function Late() {
      return <p data-testid="late">{String(useTranslation().t(late))}</p>;
    }
    const view = render(
      <I18nextProvider i18n={i18n}>
        <Late />
      </I18nextProvider>,
    );
    expect(view.getByTestId("late").textContent).toBe(late);
    await act(async () => void i18n.addResourceBundle("en", "translation", { lateTools: { one: "Late" } }, true));
    expect(view.getByTestId("late").textContent).toBe("Late");
  });

  test("this computer's name, set once the app knows it, is in words already said", () => {
    const i18n = createI18n("en");
    i18n.addResourceBundle("en", "translation", { onThis: "On this {{device}}" }, true);
    const { said } = drawn(i18n);
    const t = (said.get("a") as Answer).t as unknown as (key: string) => string;
    expect(t("onThis")).toBe("On this Mac");
    const { interpolation = {} } = i18n.options;
    interpolation.defaultVariables = { ...interpolation.defaultVariables, device: "PC" };
    expect(t("onThis")).toBe("On this PC");
  });

  test("a part asking in its own way (a namespace, a prefix) still gets its own answer", () => {
    const i18n = createI18n("en");
    function Own() {
      const { t } = useTranslation("translation", { keyPrefix: "common" });
      return <p data-testid="own">{t("cancel")}</p>;
    }
    const view = render(
      <I18nextProvider i18n={i18n}>
        <Own />
      </I18nextProvider>,
    );
    expect(view.getByTestId("own").textContent).toBe("Cancel");
  });
});

test("every word of every language reads as i18next says it, asked once or again: brand, fallback and plurals too", () => {
  for (const lng of ["en", "es", "pt-BR"] as const) {
    const i18n = createI18n(lng);
    const { t } = drawn(i18n).said.get("a") as Answer;
    const say = t as unknown as (key: string, values?: object) => string;
    const plain = i18n.getFixedT(lng) as unknown as typeof say;
    const keys = leaves(i18n.getResourceBundle("en", "translation")).map(([key]) => key);
    expect(keys.length).toBeGreaterThan(10_000);
    const wrong = keys.filter((key) => say(key) !== plain(key) || say(key) !== plain(key));
    expect(wrong).toEqual([]);
    const plurals = [...new Set(keys.flatMap((key) => (key.endsWith("_other") ? [key.slice(0, -6)] : [])))];
    const counted = plurals.filter((key) =>
      [0, 1, 2, 5, 1_000_000].some((count) => say(key, { count }) !== plain(key, { count })),
    );
    expect(counted).toEqual([]);
    cleanup();
  }
});
