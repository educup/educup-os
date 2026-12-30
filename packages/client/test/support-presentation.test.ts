import { expect, test } from "bun:test";
import { describeActivity } from "../src/lib/support-activity";
import { messageKind, nextDeadline, panelFields, sender, timelineRows } from "../src/lib/support-presentation";
import type { Part } from "../src/lib/support-types";
import { supportText } from "../src/lib/support-words";

const l = supportText("es");

test("the first live deadline matches the queue, including a resolution without a pending reply", () => {
  const row = { state: "open", slaDueAt: "2026-06-05T14:00:00Z", resolutionDueAt: "2026-06-05T09:00:00-04:00" };
  expect(nextDeadline(row)?.label).toBe("resolutionDue");
  expect(nextDeadline({ ...row, slaDueAt: null })?.at).toBe(Date.parse(row.resolutionDueAt));
  expect(nextDeadline({ ...row, resolutionDueAt: null })?.label).toBe("sla");
  expect(nextDeadline({ ...row, resolutionDueAt: row.slaDueAt })?.label).toBe("sla");
  expect(nextDeadline({ ...row, state: "closed" })).toBeUndefined();
  expect(nextDeadline({ state: "open", slaDueAt: null })).toBeUndefined();
});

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

test("a field change distinguishes empty, unreported, zero and false values without conflating them", () => {
  const p = { ...event, type: "conversation_attribute_updated_by_admin" };
  const change = { kind: "field", field: "Horas", before: 0, after: false } as const;
  expect(describeActivity(l, String, p, { change }).summary).toBe("0 → No");
  const cleared = describeActivity(l, String, p, { change: { ...change, before: undefined, after: null } });
  expect(cleared.label).toBe("Horas");
  expect(cleared.summary).toBe("Sin valor");
  expect(cleared.facts).toContainEqual({ label: "Antes", value: "Sin registrar" });
  expect(cleared.facts).toContainEqual({ label: "Después", value: "Sin valor" });
  expect(
    describeActivity(l, String, {
      ...event,
      type: "priority_changed",
      change: { kind: "priority", before: "not_priority", after: "priority" },
    }).summary,
  ).toBe("Normal → " + l("high"));
});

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

test("only standard empty profile fields use localized copy, never a name or course title", () => {
  const values = panelFields(
    {
      student: "Sin registros",
      subscriptions: "Sin registros",
      requests: "Sin solicitudes registradas",
      custom: "Sin registros",
    },
    supportText("en"),
    String,
  );
  expect(values.map((v) => v.value)).toEqual(["Sin registros", "No records", "No requests yet", "Sin registros"]);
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
