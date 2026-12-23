import { expect, test } from "bun:test";
import { pickedFrom } from "../src/lib/picked-from";

type Row = { id: string; name: string; unread: number };
const rows = (...names: string[]): Row[] => names.map((name) => ({ id: name.toLowerCase(), name, unread: 0 }));

function names() {
  const worked: string[] = [];
  let made = 0;
  const pick = pickedFrom(
    (r: Row) => {
      worked.push(r.id);
      return { id: r.id, name: r.name };
    },
    (parts) => {
      made++;
      return [...parts].sort((a, b) => (a.name < b.name ? -1 : 1));
    },
  );
  return { pick, worked, made: () => made };
}

test("what moves in an item and isn't read gives the very answer of before, and works out that item alone", () => {
  const { pick, worked, made } = names();
  const list = rows("Vendas", "Geral", "Loja");
  const first = pick(list);
  expect(first.map((r) => r.name)).toEqual(["Geral", "Loja", "Vendas"]);
  worked.length = 0;
  expect(pick(list.map((r) => (r.id === "geral" ? { ...r, unread: 3 } : r)))).toBe(first);
  expect(worked).toEqual(["geral"]);
  expect(made()).toBe(1);
});

test("a name changed, an item that came, one that went and an order of its own each give a new answer", () => {
  const { pick } = names();
  const list = rows("Vendas", "Geral", "Loja");
  const first = pick(list);
  const renamed = list.map((r) => (r.id === "loja" ? { ...r, name: "Atelier" } : r));
  const second = pick(renamed);
  expect(second.map((r) => r.name)).toEqual(["Atelier", "Geral", "Vendas"]);
  // What didn't change keeps its identity.
  expect(second[1]).toBe(first[0] as (typeof first)[number]);
  expect(pick([...renamed, ...rows("Bazar")]).map((r) => r.name)).toEqual(["Atelier", "Bazar", "Geral", "Vendas"]);
  expect(pick(renamed.slice(1)).map((r) => r.name)).toEqual(["Atelier", "Geral"]);
  const asListed = pickedFrom(
    (r: Row) => r.id,
    (ids) => ids,
  );
  expect(asListed(list)).toEqual(["vendas", "geral", "loja"]);
  expect(asListed([...list].reverse())).toEqual(["loja", "geral", "vendas"]);
  expect(asListed([])).toEqual([]);
});
