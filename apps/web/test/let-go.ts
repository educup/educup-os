/**
 * How many of `n` things are still in memory once `use` is done with each: made, used and dropped, then a collection.
 * A collector may keep a few it still sees on the stack; what something holds, it keeps all of.
 */
export async function stillHeld(n: number, use: (i: number) => object): Promise<number> {
  const made: WeakRef<object>[] = [];
  for (let i = 0; i < n; i++) made.push(new WeakRef(use(i)));
  for (let i = 0; i < 4; i++) {
    await Bun.sleep(5);
    Bun.gc(true);
  }
  return made.filter((ref) => ref.deref()).length;
}
