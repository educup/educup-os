import { type AgentColorName, bodyTones } from "./agent/engine.js";
import { contrastRatio, mix } from "./sky/math";

/**
 * A chip in a color of its own (a task's stage, priority or label, as GitHub draws them): a soft fill of the color, its
 * edge, and words that always read on it, whatever the color. The web and the phone draw theirs from here.
 */
export interface ChipTones {
  fill: string;
  line: string;
  ink: string;
}

/** The surface a chip stands on, how much of the color its fill and edge take, and where its words go to be read. */
const THEMES = {
  light: { surface: "#ffffff", fill: 0.13, line: 0.42, toward: "#000000" },
  dark: { surface: "#161615", fill: 0.17, line: 0.45, toward: "#ffffff" },
} as const;

/** Over the 4.5 small words need, so a rounded color never falls under it. */
const READS = 4.7;

const kept = new Map<string, ChipTones>();

/** `color`: one of the agents' colors or `#rrggbb`; none is the neutral gray. */
export function chipTones(color: string | null | undefined, scheme: "light" | "dark"): ChipTones {
  const key = `${scheme}:${color ?? ""}`;
  const known = kept.get(key);
  if (known) return known;
  const { surface, fill: soft, line, toward } = THEMES[scheme];
  const tone = bodyTones((color || "graphite") as AgentColorName)[2] ?? "#888888";
  const fill = mix(surface, tone, soft);
  let ink = tone;
  for (let k = 0.05; k <= 1 && contrastRatio(ink, fill) < READS; k += 0.05) ink = mix(tone, toward, k);
  const tones = { fill, line: mix(surface, tone, line), ink };
  // Labels are typed by people: the ones seen never grow past what a workspace has.
  if (kept.size > 500) kept.clear();
  kept.set(key, tones);
  return tones;
}
