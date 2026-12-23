import { createContext, type RefObject } from "react";

/** Where a message's words leave their own root (`MessageBody`), for what measures it round them (`ClippedBody`). */
export const WordsRoot = createContext<RefObject<HTMLDivElement | null> | null>(null);
