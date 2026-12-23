import { createContext, useContext } from "react";
import { useStorePart, type ValueStore } from "./value-store";

/** How many times the kept conversation around it came on screen (`ConversationPool`): 0 outside one. */
export const VisitContext = createContext(0);

/**
 * A shared store's value for what stands in a conversation that may be kept off screen. There it hears nothing, so what
 * happens elsewhere draws none of it. Coming back, it draws in the very commit that shows it, with the value of now:
 * its effects run again right then, and with the value of its last draw they would undo what was done meanwhile.
 */
export function useWhileShown<T, P>(store: ValueStore<T>, pick: (value: T) => P): P {
  useContext(VisitContext);
  return useStorePart(store, pick);
}
