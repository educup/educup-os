import { agentMark } from "@agenteschat/tokens/look";
import {
  createContext,
  type HTMLAttributes,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { Expression } from "../agent/engine.js";
import { addLiveAgent, drawLive, type LiveAgent, wakeLiveAgents } from "../agent/live";
import { cx } from "../cx";
import { useLatest } from "../hooks/useLatest";
import { initialsOf } from "../names";
import { recipeOfUrl } from "../person/engine.js";
import { canDrawPortraits, PersonPortrait } from "../person/PersonPortrait";
import { type AgentAppearance, appearanceStyle } from "./AgentLook";
import { AgentAura } from "./Aura";
import { CountBadge } from "./Chip";
import { type BadgePresence, PresenceBadge } from "./PresenceBadge";

export type AvatarKind = "person" | "agent";

/**
 * The agent symbol's state: `idle` blinks now and then, `thinking` looks around and `writing` has dash eyes, both at
 * work in its aura (`AgentAura`); `waiting` looks up at you (waiting on a person's decision) and `sleeping` has closed
 * eyes and a pixel zz (paused until its plan or budget is back), neither with an aura.
 */
export type AgentState = "idle" | "thinking" | "writing" | "waiting" | "sleeping";

export interface AvatarProps extends HTMLAttributes<HTMLSpanElement> {
  kind?: AvatarKind;
  /** Display name; initials are derived from it unless `initials` is given. */
  name: string;
  initials?: string;
  /** 18 (receipts), 24, 36 (default), 56 or 112px (the customizer preview), or `fill`: the box around it. */
  size?: "xs" | "sm" | "md" | "lg" | "xl" | "fill";
  imageUrl?: string | null;
  /** Agent is executing: its aura (same as `state="thinking"` unless `state` says otherwise). */
  running?: boolean;
  /** The living agent symbol's state (agents only). */
  state?: AgentState;
  /**
   * The agent's look: color, eyes and an accessory (agents only). With its own `image` (ADR 0282) the image shows in
   * the tile instead, in every size; its aura and badge stay.
   */
  appearance?: AgentAppearance;
  /**
   * The presence badge on the corner (ADR 0084): a person's (online, away, busy, hidden to themselves, offline) or
   * an agent's, from its work. Null or left out: none.
   */
  presence?: BadgePresence | null;
  /** The presence in words, on hover over the badge ("Ocupado"). */
  presenceLabel?: string;
  /**
   * A count on the corner in the presence badge's place, which it hides while shown (the sidebar's unread). Words or a
   * number are drawn as a `CountBadge`. Inside the face, which screen readers skip: the words beside the face say it.
   */
  badge?: ReactNode;
  /** Set when no visible name is next to the avatar: exposes `name` to screen readers. */
  labelled?: boolean;
  /** A held expression (agents only), e.g. "happy" for a moment of joy. */
  expression?: Expression;
  /** Agents only: plays the face started by `playAgentReaction(reactionKey, …)` (a message id). */
  reactionKey?: string;
  /**
   * The tile: a rounded square with a hairline, the
   * agent standing in its own pixel sky. On by default; off for the 18px
   * receipts (`xs`) and the 112px hero (`xl`), where the agent stands on the
   * page's own sky. An agent in an `AvatarStack` is never framed, whatever this says, unless the stack is.
   */
  framed?: boolean;
  /**
   * Unframed, what the agent stands on when that is not the page: a ground of its own that stays light in the dark
   * theme (a cover's glow, its own gradient) or dark in the light one (the team's night). The ink drawn beside its body
   * follows it: the headset's band, a sleeping agent's zz. Left out: the page's theme. Framed, its tile's sky is its
   * ground, whatever this says.
   */
  ground?: "light" | "dark";
  /**
   * Agents in a call: its voice's level (0..1) in a ref the audio code writes, read each frame (never a render per
   * frame). The body squashes and the eyes swell with it. While set the agent keeps moving: give it to a call's tiles
   * only.
   */
  level?: { current: number };
  /** Agents in a call: where it looks, [x, y] in -1..1 toward a tile ([0, 0] at the viewer); null looks around. */
  gaze?: readonly [number, number] | null;
  /** In a call, while its voice is heard: a ring in the face's own shape (the call bar, a voice channel's roster). */
  speaking?: boolean;
}

/** Set by `AvatarStack` around its faces: how its agents stand there. */
const InStack = createContext<"body" | "tile" | null>(null);

/** The first letter of initials, a letter with its accents (one code point or more). */
const firstLetter = (initials: string) => initials.match(/^\P{M}\p{M}*/u)?.[0] ?? initials;

/** A steady number per name, so agents next to each other move out of step. */
const seedOf = (name: string) => {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) | 0;
  return (Math.abs(h) % 1000) / 100;
};

/**
 * The agent itself, drawn by the agent engine on a canvas a bit larger than
 * the box (accessories reach past the body), in the shared live loop.
 */
function AgentBody({
  appearance,
  state,
  expression,
  name,
  reactionKey,
  framed,
  ground,
  level,
  gaze,
}: {
  level?: AvatarProps["level"];
  gaze?: AvatarProps["gaze"];
  appearance: AgentAppearance | undefined;
  state: AgentState;
  expression: Expression | undefined;
  name: string;
  reactionKey?: string;
  framed: boolean;
  ground: AvatarProps["ground"];
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const color = appearance?.color;
  const eyes = appearance?.eyes;
  const accessory = appearance?.accessory && appearance.accessory !== "none" ? appearance.accessory : undefined;
  const look = useLatest<ReturnType<LiveAgent["look"]>>({
    color,
    eyes,
    accessory,
    state,
    expression,
    seed: seedOf(name),
    reactionKey,
    framed,
    ground,
    gaze,
    level,
  });
  const live = useRef<LiveAgent | null>(null);
  useLayoutEffect(() => {
    // The box is the canvas's parent: a parent's ref is not attached yet when a child's layout effect runs.
    const el = canvas.current;
    const host = el?.parentElement;
    if (!el || !host) return;
    live.current = { canvas: el, box: host, look: () => look.current };
    const stop = addLiveAgent(live.current);
    return () => {
      live.current = null;
      stop();
    };
  }, [look]);
  // The loop stands still (reduced motion, nothing moving): a new look (or face) is drawn at once, and an agent that
  // starts working starts the loop.
  // biome-ignore lint/correctness/useExhaustiveDependencies: redraw when what is drawn changes
  useLayoutEffect(() => {
    if (!live.current) return;
    drawLive(live.current, typeof performance === "object" ? performance.now() / 1000 : 0);
    wakeLiveAgents();
  }, [color, eyes, accessory, state, expression, framed, ground, gaze?.[0], gaze?.[1], level]);
  return <canvas className="ac-avatar__canvas" ref={canvas} />;
}

/**
 * One tile for everyone: a rounded square (radius 30% of the side) with a
 * hairline and a faint top highlight. People show their photo, their pixel
 * portrait or initials in it, with an optional presence badge on the corner. Agents are the living
 * symbol from the agent engine standing in their own pixel sky: the dithered
 * body with the cut corner, white eyes and a pixel accessory, turning its
 * head, blinking and now and then making a face (see `state` and
 * `expression`). Unframed (`xs`, `xl`), the agent stands on its own. At work (`thinking`, `writing`) it wears its aura
 * behind it, the one sign of an agent at work everywhere.
 */
/** Profile images from a sign-in provider stay off the reader's network. */
function localAvatar(src: string): boolean {
  if (/^(data:image\/|blob:)/i.test(src)) return true;
  try {
    const origin = globalThis.location?.origin ?? "https://app.example";
    return new URL(src, origin).origin === origin;
  } catch {
    return false;
  }
}

/** A stored face's address: a person's photo or an agent's image, as the server serves them. */
const STORED_FACE = /^(?:https?:\/\/[^/]+)?\/api\/app\/(?:avatars|agent-images)\/[^?#]+$/;
const SMALL_SIZES = new Set<AvatarProps["size"]>(["xs", "sm", "md"]);
/** Where a face is drawn at 36 px or less the server's 96 px copy does: the stored one is 512. */
const faceSrc = (src: string, size: AvatarProps["size"]) =>
  SMALL_SIZES.has(size) && STORED_FACE.test(src) ? `${src}?w=96` : src;

export function Avatar({
  kind = "person",
  name,
  initials,
  size = "md",
  imageUrl,
  running,
  state,
  appearance,
  presence,
  presenceLabel,
  badge,
  labelled,
  expression,
  reactionKey,
  framed,
  ground,
  level,
  gaze,
  speaking,
  className,
  style,
  ...rest
}: AvatarProps) {
  // In a stack an agent is its own body, as large as a person's tile and solid: its sky inside a tile drew it smaller
  // than the face beside it, and the sky's dither read as the faces showing through each other.
  const stacked = useContext(InStack);
  // An agent's own image has no shape of its own: always in its tile, like a person's photo. One that can't load
  // (an invitation's page, before its reader is a member) gives way to the drawn look.
  const [failed, setFailed] = useState<string | null>(null);
  const mark = agentMark(appearance?.mark);
  const preset =
    mark &&
    (["grok-bot", "chatgpt-dots", "openclaw", "hermes", "openbotrun", "openmausbot", "paperclip"].includes(mark)
      ? `/brands/${mark}.svg`
      : `/brands/agents/${mark}.png`);
  const src = appearance?.image ?? preset;
  const picture = kind === "agent" && src !== failed ? src : undefined;
  const tile = picture
    ? true
    : kind === "agent" && stacked === "body"
      ? false
      : (framed ?? (size !== "xs" && size !== "xl"));
  const a11y = labelled ? ({ role: "img", "aria-label": name } as const) : ({ "aria-hidden": true } as const);
  const agent = kind === "agent";
  const mood: AgentState = state ?? (running ? "thinking" : "idle");
  const working = agent && (mood === "thinking" || mood === "writing");
  const photo = imageUrl && localAvatar(imageUrl) ? imageUrl : null;
  // A photo that is a drawn portrait (ADR 0166) is drawn here from its recipe, crisp at this size.
  const portrait = !agent && photo && canDrawPortraits() ? recipeOfUrl(photo) : null;
  const letters = initials ?? initialsOf(name);
  // A photo that doesn't load (a picture hosted elsewhere that moved) shows the initials, never a broken image.
  const [broken, setBroken] = useState<string | null>(null);
  return (
    <span
      className={cx(
        "ac-avatar",
        kind === "agent" && "ac-avatar--agent",
        size !== "md" && `ac-avatar--${size}`,
        tile && "ac-avatar--framed",
        picture && "ac-avatar--image",
        working && "ac-avatar--running",
        agent && mood !== "idle" && `ac-avatar--${mood}`,
        className,
      )}
      {...a11y}
      data-kind={kind}
      data-photo={!agent && photo && !portrait ? "" : undefined}
      data-state={agent ? mood : undefined}
      data-speaking={speaking ? "" : undefined}
      data-accessory={
        agent && !picture && appearance?.accessory && appearance.accessory !== "none" ? appearance.accessory : undefined
      }
      data-eyes={agent && !picture && appearance?.eyes && appearance.eyes !== "round" ? appearance.eyes : undefined}
      style={agent ? { ...appearanceStyle(appearance), ...style } : style}
      {...rest}
    >
      {working && <AgentAura color={appearance?.color} />}
      {picture ? (
        <img
          className={picture === preset ? "ac-avatar__preset" : undefined}
          src={faceSrc(picture, size)}
          alt=""
          decoding="async"
          onError={() => setFailed(picture)}
        />
      ) : agent ? (
        <AgentBody
          appearance={appearance}
          state={mood}
          expression={expression}
          name={name}
          reactionKey={reactionKey}
          framed={tile}
          ground={ground}
          level={level}
          gaze={gaze}
        />
      ) : portrait ? (
        <PersonPortrait recipe={portrait} />
      ) : photo && broken !== photo ? (
        <img
          src={faceSrc(photo, size)}
          alt=""
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setBroken(photo)}
        />
      ) : (
        // One letter in a stack: a second one was cut by the face over the tile's end.
        <span className="ac-avatar__initials">{stacked ? firstLetter(letters) : letters}</span>
      )}
      {badge ? (
        <span className="ac-avatar__badge ac-avatar__badge--count">
          {typeof badge === "string" || typeof badge === "number" ? <CountBadge>{badge}</CountBadge> : badge}
        </span>
      ) : (
        presence && (
          // Pixels of 1 px on the small faces, 1.5 px from the profile cards' 56 px up.
          <span className="ac-avatar__badge" title={presenceLabel}>
            <PresenceBadge presence={presence} size={size === "lg" || size === "xl" ? "lg" : "sm"} />
          </span>
        )
      )}
    </span>
  );
}

/**
 * Overlapping avatars (channel header, invitation). A span, so it may sit in a button (a vote's option, a pill). Its
 * agents stand as their own body, the size of a person's tile (see `Avatar`'s `framed`). `framed`: they keep the look
 * each has alone, its tile included, for a group whose first face also stands by itself (the working row) and must not
 * change as another joins it.
 */
export function AvatarStack({
  className,
  framed = false,
  ...rest
}: HTMLAttributes<HTMLSpanElement> & { framed?: boolean }) {
  return (
    <InStack.Provider value={framed ? "tile" : "body"}>
      <span className={cx("ac-avatar-stack", className)} {...rest} />
    </InStack.Provider>
  );
}
