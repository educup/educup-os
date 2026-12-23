import { describe, expect, test } from "bun:test";
import { byMoment, nameOrder } from "../src/lib/order";

const sign = (n: number) => Math.sign(n);

describe("the order of lists is the one localeCompare gave", () => {
  test("moments: with and without milliseconds, a day alone, none, and the far end lists put things without one at", () => {
    const moments = [
      "",
      "2026-01-02",
      "2026-01-02T03:04:05Z",
      "2026-01-02T03:04:05.000Z",
      "2026-01-02T03:04:05.123Z",
      "2026-01-02T03:04:05.123456Z",
      "2026-01-02T13:04:05.000Z",
      "2026-12-23T05:00:00.000Z",
      "2027-01-01",
      "9999",
      "9999-12-31",
    ];
    for (const a of moments)
      for (const b of moments) expect([a, b, sign(byMoment(a, b))]).toEqual([a, b, sign(a.localeCompare(b))]);
  });

  test("names: accents, case, digits, emoji and other scripts, in each language", () => {
    const names = [
      "Ana",
      "ana",
      "Ána",
      "Zé",
      "zebra",
      "Ärger",
      "Azul",
      "ñandú",
      "nube",
      "Øyvind",
      "Oscar",
      "10",
      "9",
      "#eng",
      "日本",
      "東京",
      "Ада",
      "🙂",
      "",
      "a b",
      "ab",
      "a-b",
    ];
    for (const locale of [undefined, "pt-BR", "en", "de", "sv", "es", "ja"])
      for (const options of [undefined, { sensitivity: "base" } as const, { numeric: true } as const])
        expect([...names].sort(nameOrder(locale, options))).toEqual(
          [...names].sort((a, b) => a.localeCompare(b, locale, options)),
        );
    expect(nameOrder("pt-BR")).toBe(nameOrder("pt-BR"));
  });
});
