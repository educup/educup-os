import { DESKTOP_STRINGS } from "../src/i18n";
import { desktopPtBR } from "../src/i18n/keys.pt-BR";
import de from "../src/i18n/locales/de.json";
import fr from "../src/i18n/locales/fr.json";
import id from "../src/i18n/locales/id.json";
import it from "../src/i18n/locales/it.json";
import ja from "../src/i18n/locales/ja.json";
import ko from "../src/i18n/locales/ko.json";
import nl from "../src/i18n/locales/nl.json";
import pl from "../src/i18n/locales/pl.json";
import ru from "../src/i18n/locales/ru.json";
import tr from "../src/i18n/locales/tr.json";
import zhHans from "../src/i18n/locales/zh-Hans.json";
import { desktopLoaders } from "../src/i18n/strings";

const upstream = {
  "pt-BR": desktopPtBR,
  fr,
  de,
  it,
  nl,
  ja,
  ko,
  "zh-Hans": zhHans,
  id,
  tr,
  pl,
  ru,
};

Object.assign(DESKTOP_STRINGS, upstream);
for (const [code, strings] of Object.entries(upstream)) Object.assign(desktopLoaders, { [code]: async () => strings });
