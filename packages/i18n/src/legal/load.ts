import type { AppLocale } from "../locale";
import { privacyEn } from "./privacy.en";
import { termsEn } from "./terms.en";
import type { LegalDocument, LegalKind } from "./types";

export { legalInline } from "./inline";
export type { LegalBlock, LegalKind } from "./types";

type LegalPages = Record<LegalKind, LegalDocument>;

export const legalEn: LegalPages = { terms: termsEn, privacy: privacyEn };

/**
 * The legal pages of the other language this fork ships (`shippedLocales`) as its own download: a reader opens them in
 * English and may pick it. Upstream lists every language it has here; one no reader can pick would only be a file more
 * in the build.
 */
const load: Partial<Record<AppLocale, () => Promise<Partial<LegalPages>>>> = {
  es: () => import("./es").then((m) => m.legalEs),
};

/** Both legal pages in `code`, in English what that language doesn't have. */
export const loadLegal = async (code: AppLocale): Promise<LegalPages> => ({ ...legalEn, ...(await load[code]?.()) });
