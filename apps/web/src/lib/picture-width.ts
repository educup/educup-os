/**
 * Which of the server's small copies of a picture suits a box `shown` px wide on this screen: the one a browser would
 * take from a `srcset` of them (the nearer in density, by the geometric mean of two neighbours).
 *
 * Never a `srcset` with widths instead: Chrome keeps every such `<img>` in the list of what it looks at again when the
 * window's size changes, from the moment it is made, and takes it out only as it leaves the page. One React made for a
 * screen it then dropped before showing never leaves, and holds the whole conversation it was made in.
 */
export function pictureWidth<W extends number>(widths: readonly [W, ...W[]], shown: number): W {
  const density = window.devicePixelRatio || 1;
  let pick: W = widths[0];
  for (const next of widths.slice(1)) if (density > Math.sqrt(pick * next) / shown) pick = next;
  return pick;
}
