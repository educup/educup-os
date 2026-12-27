/** A manual choice remains distinct from a description whose text happens to be "remote". */
export type Resolution = "local" | "remote" | { merged: string };
export type MergeEditor = { label: string; value: string; change: (value: string) => void };

export function descriptionOptions(
  versions: { local: string; remote: string },
  selected: Resolution | undefined,
  select: (choice: Resolution) => void,
  text: (key: string) => string,
) {
  const label = text("githubApp.combineText");
  const options = (["local", "remote"] as const).map((side) => ({
    label: text("githubApp." + side) + " · " + (versions[side] || "—"),
    checked: selected === side,
    pick: () => select(side),
  }));
  const change = (merged: string) => select({ merged });
  const combined = [versions.local, versions.remote].filter(Boolean).join("\n\n");
  options.push({
    label,
    checked: typeof selected === "object",
    pick: () => {
      if (typeof selected !== "object") change(combined.length <= 50_000 ? combined : versions.local);
    },
  });
  const editor: MergeEditor | undefined =
    typeof selected === "object" ? { label, value: selected.merged, change } : undefined;
  return { options, editor };
}
