/// <reference types="vite/client" />
import "@tanstack/react-query";

declare module "@tanstack/react-query" {
  interface Register {
    mutationMeta: { silent?: boolean };
    /**
     * `quiet`: refetches (polling, background) don't show the top progress bar. `ahead`: asked before its page opens
     * (`lib/prefetch-pages.ts`), so the end of the session is the page's to find, not this read's.
     */
    queryMeta: { quiet?: boolean; ahead?: boolean };
  }
}

declare global {
  interface Window {
    /** index.html's boot fallback: one reload, then a box over the boot sky. Nothing once React replaced the sky. */
    __agentesBootFailed?: () => void;
    /** Hears which stylesheets each part of the app came with, and says what it still waits for (src/lib/quiet-styles.ts). */
    __agentesStyles?: (hrefs: readonly string[]) => Promise<unknown> | undefined;
    /** index.html asked only for the sign-in's words (src/i18n/door.ts). */
    __agentesDoor?: boolean;
    /** Asks for the files a workspace opens with, from the sign-in. */
    __agentesAhead?: () => void;
  }
}
