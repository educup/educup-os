import { shareEqual } from "./share-equal";

/**
 * What a screen reads of a list (a query's `select`), for a list that moves at every message while what is read of it
 * hardly ever does: `part` is worked out once for each item, and while every part says the same, the answer is the
 * very one given before. Worked out whole, each message in any conversation copied, sorted and compared every channel
 * of the workspace. `part` reads its item alone, and `make` the parts alone: whatever else they depend on goes in a
 * new `pickedFrom`.
 */
export function pickedFrom<T extends object, P, R>(part: (item: T) => P, make: (parts: P[]) => R) {
  const known = new WeakMap<T, { part: P }>();
  let last: { parts: P[]; made: R } | undefined;
  return (list: readonly T[]): R => {
    const was = last?.parts;
    const parts = list.map((item, i) => {
      let mine = known.get(item);
      if (!mine) {
        // The item itself changed: its part is the one that was there while it says the same.
        mine = { part: shareEqual(was?.[i], part(item)) as P };
        known.set(item, mine);
      }
      return mine.part;
    });
    if (last && was?.length === parts.length && parts.every((p, i) => p === was[i])) return last.made;
    last = { parts, made: make(parts) };
    return last.made;
  };
}
