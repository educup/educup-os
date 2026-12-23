import {
  cloneElement,
  forwardRef,
  type HTMLAttributes,
  isValidElement,
  type ReactElement,
  type ReactNode,
  type Ref,
  type SyntheticEvent,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";

/*
 * A trigger at rest. A menu's or a popover's trigger used to mount some fifteen components of Radix's around it, open or
 * not, and a conversation draws hundreds that nobody opens. Here a closed one is only its own element, saying what
 * Radix's trigger says of itself (`aria-haspopup`, `aria-expanded`, `data-state`). The first time it opens, its layer
 * mounts beside it, and stays from then on. The element itself is never replaced: the focus, a press under way and
 * what a screen reader holds stay on it. Radix gets a stand-in for its trigger, which hands it that element (to
 * measure, to give the focus back, to know a press on it) and hands back the attributes Radix has for it.
 */

type Props = Record<string, unknown>;
type Handler = (event: SyntheticEvent) => void;

/** The element at rest, as Radix's anchors take one (`virtualRef`). */
export interface Stand {
  current: HTMLElement | null;
  /** The element's ref: the same function for good. */
  attach: (el: HTMLElement | null) => void;
  /** Takes the attributes Radix gives its trigger (`StandIn`). */
  take: (given: Props) => void;
}

const isHandler = (name: string) => /^on[A-Z]/.test(name);

/** `shown`: its layer is open. `awake`: it has been open, or `wake` was called, so its layer is mounted. */
export function useResting(shown: boolean) {
  const [awake, setAwake] = useState(shown);
  if (shown && !awake) setAwake(true);
  const [given, setGiven] = useState<Props | null>(null);
  const [stand] = useState((): Stand => {
    const self: Stand = {
      current: null,
      attach: (el) => {
        self.current = el;
      },
      take: (props) => {
        const next = Object.fromEntries(Object.entries(props).filter(([name]) => !isHandler(name)));
        const names = Object.keys(next);
        setGiven((now) =>
          now && names.length === Object.keys(now).length && names.every((n) => Object.is(now[n], next[n]))
            ? now
            : next,
        );
      },
    };
    return self;
  });
  return { awake: awake || shown, wake: () => setAwake(true), given, stand, attach: stand.attach };
}

/**
 * What stands inside Radix's `Trigger asChild` in place of the element: draws nothing, and is the one at rest for all
 * Radix does with it.
 */
export const StandIn = forwardRef<HTMLElement, { stand: Stand }>(function StandIn({ stand, ...given }, ref) {
  useImperativeHandle(ref, () => stand.current as HTMLElement);
  useLayoutEffect(() => stand.take(given));
  return null;
});

/** `stand`'s ref and the trigger's own as one. */
function oneRef(stand: Stand, own: Ref<HTMLElement> | undefined) {
  if (!own) return stand.attach;
  return (el: HTMLElement | null) => {
    stand.attach(el);
    if (typeof own !== "function") {
      own.current = el;
      return;
    }
    const undo = own(el);
    // A ref that cleans up after itself is asked to, instead of being called with null.
    if (typeof undo !== "function") return;
    return () => {
      stand.attach(null);
      undo();
    };
  };
}

/**
 * The trigger with `given`'s attributes and handlers under its own, merged as Radix's `Slot` merges them: its own
 * attributes win, its own handler runs first.
 */
export function useDressed(trigger: ReactNode, given: HTMLAttributes<HTMLElement> & Props, stand: Stand): ReactNode {
  const element = isValidElement(trigger) ? (trigger as ReactElement<Props>) : null;
  const own = element?.props.ref as Ref<HTMLElement> | undefined;
  const ref = useMemo(() => oneRef(stand, own), [stand, own]);
  if (!element) return trigger;
  const props: Props = { ...given };
  for (const [name, value] of Object.entries(element.props)) {
    const under = given[name];
    if (isHandler(name))
      props[name] =
        value && under
          ? (event: SyntheticEvent) => {
              (value as Handler)(event);
              (under as Handler)(event);
            }
          : (value ?? under);
    else if (name === "style") props[name] = { ...(under as object), ...(value as object) };
    else if (name === "className") props[name] = [under, value].filter(Boolean).join(" ");
    else props[name] = value;
  }
  return cloneElement(element, { ...props, ref });
}
