/** The providers the desktop app's first screen starts a sign-in with (`/login?with=`, ADR 0265 §3). */
export type BrowserStartProvider = "google" | "apple";
export const isBrowserStartProvider = (v: unknown): v is BrowserStartProvider => v === "google" || v === "apple";
