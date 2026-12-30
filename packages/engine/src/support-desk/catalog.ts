import { ValidationError } from "../errors";
import type { Action } from "./actions";
import type { Attributes, Subject } from "./normalize";
import { type intercom, keyOf, list, object, word } from "./provider";

type Api = ReturnType<typeof intercom>;
const unsupported = () => new ValidationError("Review the current field type, available options and required values.");
function choices(input: unknown) {
  if (!Array.isArray(input)) return [];
  return input.slice(0, 500).flatMap((x) => {
    const v = object(x);
    if (v.archived === true) return [];
    const name = word(x) || word(v.label) || word(v.name) || word(v.value);
    return name ? [name] : [];
  });
}
function fields(raw: unknown, teams?: string[]) {
  return list(raw).flatMap((v) => {
    const name = word(v.name, 150);
    const type = word(v.data_type);
    if (!name || v.archived === true || ["__proto__", "constructor", "prototype"].includes(name)) return [];
    const restricted = v.visible_to_team_ids;
    if (teams && Array.isArray(restricted) && restricted.length && !restricted.some((id) => teams.includes(String(id))))
      return [];
    const options = object(v.input_options);
    const values = choices(
      v.options ??
        options.list_options ??
        options.list_items ??
        options.options ??
        options.items ??
        v.list_items ??
        v.input_options,
    );
    const supported =
      ["string", "boolean", "integer", "decimal", "number", "datetime"].includes(type) ||
      (type === "list" && values.length > 0);
    return [
      {
        id: keyOf(v.id) ?? undefined,
        name,
        type,
        description: word(v.description, 1000),
        system: v.default === true || name.startsWith("_default_"),
        requiredByCustomer: v.required_to_create_for_contacts === true,
        required: v.required_to_create === true || v.required === true,
        visible: v.visible_to_contacts === true,
        values,
        supported,
      },
    ];
  });
}
export function ticketType(v: Record<string, unknown>) {
  const id = keyOf(v.id);
  if (!id || v.archived === true) return null;
  const definitions = object(v.ticket_type_attributes);
  const statuses = object(v.ticket_states);
  return {
    id,
    name: word(v.name),
    description: word(v.description, 1000),
    category: word(v.category),
    fields: fields(definitions.data ?? definitions.ticket_type_attributes ?? v.ticket_type_attributes),
    states: list(statuses.data ?? statuses.ticket_states ?? v.ticket_states).flatMap((t) => {
      const id = keyOf(t.id);
      return id && t.archived !== true
        ? [{ id, name: word(t.internal_label) || word(t.category), external: word(t.external_label) }]
        : [];
    }),
  };
}
export async function conversationFields(api: Api, teams: string[], signal?: AbortSignal) {
  const data = object(await api("/conversations/attributes", { signal }));
  return fields(data.data, teams);
}
function check(definitions: ReturnType<typeof fields>, values: Attributes, required: boolean) {
  if (
    required &&
    definitions.some(
      (v) => v.required && !v.name.startsWith("_default_") && (!Object.hasOwn(values, v.name) || values[v.name] === ""),
    )
  )
    throw unsupported();
  for (const [name, value] of Object.entries(values)) {
    const def = definitions.find((x) => x.name === name);
    if (!def?.supported || name.startsWith("_default_")) throw unsupported();
    const valid =
      def.type === "boolean"
        ? typeof value === "boolean"
        : def.type === "integer" || def.type === "datetime"
          ? Number.isSafeInteger(value)
          : def.type === "decimal" || def.type === "number"
            ? typeof value === "number"
            : def.type === "list"
              ? typeof value === "string" && def.values.includes(value)
              : typeof value === "string";
    if (!valid) throw unsupported();
  }
}
// Bind the reviewed schema, including the customer-facing state and field visibility,
// to the confirmation. An archived state or a changed audience invalidates the preview.
export async function validateCatalog(api: Api, teams: string[], a: Action, item: Subject) {
  if (a.kind === "attributes" && Object.keys(a.fields).length) {
    const defs = await conversationFields(api, teams);
    check(defs, a.fields, false);
    return { fields: defs.filter((v) => Object.hasOwn(a.fields, v.name)) };
  }
  if (a.kind !== "ticket" && a.kind !== "changeType" && a.kind !== "create" && a.kind !== "convert") return null;
  const type = a.kind === "ticket" ? item.ticket?.typeId : a.typeId;
  if (!type) throw unsupported();
  const schema = ticketType(object(await api("/ticket_types/" + type)));
  if (!schema || schema.id !== type || (item.ticket && schema.category !== item.ticket.category)) throw unsupported();
  if (a.kind === "changeType" && (!item.ticket || item.ticket.typeId === type)) throw unsupported();
  if ((a.kind === "ticket" || a.kind === "changeType") && a.stateId && !schema.states.some((x) => x.id === a.stateId))
    throw unsupported();
  check(schema.fields, a.fields ?? {}, a.kind !== "ticket");
  return schema;
}
