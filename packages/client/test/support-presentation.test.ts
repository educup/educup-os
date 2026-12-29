import { expect, test } from "bun:test";
import { messageKind, panelFields, sender, timelineRows } from "../src/lib/support-presentation";
import type { Part } from "../src/lib/support-types";
import { supportText } from "../src/lib/support-words";

const l = supportText("es");
const event: Part = {
  id: "route",
  type: "assignment",
  role: "bot",
  ai: true,
  authorId: "1",
  author: "Nova",
  redacted: false,
  at: null,
  changed: null,
  body: "",
  attachments: [],
  translations: {},
};

test("hiding activity keeps content even when Intercom associates it with a routing event", () => {
  const attachment = { url: "https://example.com/receipt", name: "Receipt", mime: "application/pdf", bytes: 124 };
  const masked = { ...event, id: "masked", redacted: true };
  const rows = timelineRows(
    [
      event,
      { ...event, id: "pdf", attachments: [attachment] },
      { ...event, id: "translated", translations: { es: "Aquí tienes tu recibo" } },
      { ...event, id: "tagged", tags: [{ id: "invoice", name: "Factura" }] },
      masked,
    ],
    false,
  );
  expect(rows.map((row) => row.part?.id)).toEqual(["pdf", "translated", "tagged", "masked"]);
  expect(sender(l, masked)).toBe(l("redacted"));
  expect(messageKind({ ...event, role: "contact", body: "My receipt" })).toBe("customer");
});

test("panel values preserve enrollment identifiers, date-only deadlines, zero progress and false flags", () => {
  const fields = panelFields(
    {
      enrollmentId: "00123",
      expires: "2027-02-03",
      progress: 0,
      access: false,
      privateMetadata: { nested: "Do not expand" },
    },
    l,
    () => {
      throw Error("Only timestamps with a zone may shift to the operator's time zone");
    },
  );
  expect(fields.map(({ label, value }) => [label, value])).toEqual([
    ["Enrollment Id", "00123"],
    ["Expires", "2027-02-03"],
    ["Progreso", "0"],
    ["Acceso", "No"],
  ]);
});
