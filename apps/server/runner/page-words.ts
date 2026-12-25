import { brand } from "@agenteschat/i18n/brand";
import { type AppLocale, resolveLocale } from "@agenteschat/i18n/locale";

/**
 * The words of the runner's own pages (the agent's start page, a crashed tab's notice, macOS's password window for
 * Xcode). The runner carries them itself rather than the app's catalog, which it doesn't bundle.
 */

/** Any language tag (an app code, a Mac's `de-DE`) → one of the app's languages, using the fork language fallback. */
export const pageLocale = (tag?: string | null): AppLocale => resolveLocale(tag);

export interface StartWords {
  title: string;
  /** What the agent says, in two lines. Only some viewers may take control, so it never offers that. */
  hello: string;
  ask: string;
}

export const START_WORDS: Record<AppLocale, StartWords> = {
  en: {
    title: "New Tab",
    hello: "Hi! This is where I work.",
    ask: "Give me a task in the chat and watch it here.",
  },
  "pt-BR": {
    title: "Nova guia",
    hello: "Oi! É aqui que eu trabalho.",
    ask: "Me peça algo no chat e acompanhe por aqui.",
  },
  es: {
    title: "Nueva pestaña",
    hello: "¡Hola! Aquí es donde trabajo.",
    ask: "Pídeme algo en el chat y síguelo desde aquí.",
  },
  fr: {
    title: "Nouvel onglet",
    hello: "Bonjour\u00a0! C'est ici que je travaille.",
    ask: "Demandez-moi quelque chose dans le chat et suivez-le ici.",
  },
  de: {
    title: "Neuer Tab",
    hello: "Hallo! Hier arbeite ich.",
    ask: "Gib mir im Chat eine Aufgabe und schau hier zu.",
  },
  it: {
    title: "Nuova scheda",
    hello: "Ciao! È qui che lavoro.",
    ask: "Chiedimi qualcosa in chat e segui tutto da qui.",
  },
  nl: {
    title: "Nieuw tabblad",
    hello: "Hoi! Hier werk ik.",
    ask: "Vraag me iets in de chat en kijk hier mee.",
  },
  ja: {
    title: "新しいタブ",
    hello: "こんにちは！ここが仕事場です。",
    ask: "チャットで頼んで、ここで見ていてください。",
  },
  ko: {
    title: "새 탭",
    hello: "안녕하세요! 저는 여기서 일해요.",
    ask: "채팅으로 부탁하고 여기서 지켜보세요.",
  },
  "zh-Hans": {
    title: "新标签页",
    hello: "你好！我就在这里工作。",
    ask: "在聊天中给我派任务，在这里看进展。",
  },
  id: {
    title: "Tab Baru",
    hello: "Hai! Di sinilah saya bekerja.",
    ask: "Minta sesuatu di chat dan pantau di sini.",
  },
  tr: {
    title: "Yeni Sekme",
    hello: "Merhaba! Burada çalışıyorum.",
    ask: "Sohbette benden bir şey isteyin ve buradan izleyin.",
  },
  pl: {
    title: "Nowa karta",
    hello: "Cześć! To tutaj pracuję.",
    ask: "Poproś mnie o coś na czacie i obserwuj to tutaj.",
  },
  ru: {
    title: "Новая вкладка",
    hello: "Привет! Я работаю здесь.",
    ask: "Попросите меня о чём-нибудь в чате и следите за работой.",
  },
};

export interface CrashWords {
  stopped: string;
  memory: string;
  told: string;
}

export const CRASH_WORDS: Record<AppLocale, CrashWords> = {
  en: { stopped: "The page stopped working", memory: "The page ran out of memory", told: "The agent will be told." },
  "pt-BR": {
    stopped: "A página parou de funcionar",
    memory: "A página ficou sem memória",
    told: "O agente será avisado.",
  },
  es: {
    stopped: "La página dejó de funcionar",
    memory: "La página se quedó sin memoria",
    told: "Se avisará al agente.",
  },
  fr: {
    stopped: "La page a cessé de fonctionner",
    memory: "La page a manqué de mémoire",
    told: "L'agent sera prévenu.",
  },
  de: {
    stopped: "Die Seite funktioniert nicht mehr",
    memory: "Der Seite ist der Speicher ausgegangen",
    told: "Der Agent wird benachrichtigt.",
  },
  it: {
    stopped: "La pagina ha smesso di funzionare",
    memory: "La pagina ha esaurito la memoria",
    told: "L'agente verrà avvisato.",
  },
  nl: {
    stopped: "De pagina werkt niet meer",
    memory: "De pagina heeft geen geheugen meer",
    told: "De agent krijgt het te horen.",
  },
  ja: {
    stopped: "ページが動作しなくなりました",
    memory: "ページのメモリが不足しました",
    told: "エージェントに伝えます。",
  },
  ko: {
    stopped: "페이지가 작동을 멈췄어요",
    memory: "페이지의 메모리가 부족해요",
    told: "에이전트에게 알려 줄게요.",
  },
  "zh-Hans": {
    stopped: "页面已停止运行",
    memory: "页面内存不足",
    told: "会告知智能体。",
  },
  id: {
    stopped: "Halaman berhenti berfungsi",
    memory: "Halaman kehabisan memori",
    told: "Agen akan diberi tahu.",
  },
  tr: {
    stopped: "Sayfa çalışmayı durdurdu",
    memory: "Sayfanın belleği tükendi",
    told: "Ajana haber verilecek.",
  },
  pl: {
    stopped: "Strona przestała działać",
    memory: "Stronie zabrakło pamięci",
    told: "Agent zostanie powiadomiony.",
  },
  ru: {
    stopped: "Страница перестала работать",
    memory: "Странице не хватило памяти",
    told: "Агенту сообщат.",
  },
};

/** The line macOS's password window shows when the Mac sets up Xcode for an iPhone. */
export const XCODE_PROMPT: Record<AppLocale, string> = {
  en: `${brand.name} wants to put Xcode in use to connect iPhones.`,
  "pt-BR": `O ${brand.name} quer colocar o Xcode em uso para conectar iPhones.`,
  es: `${brand.name} quiere usar Xcode para conectar iPhones.`,
  fr: `${brand.name} veut utiliser Xcode pour connecter des iPhone.`,
  de: `${brand.name} möchte Xcode verwenden, um iPhones zu verbinden.`,
  it: `${brand.name} vuole usare Xcode per collegare gli iPhone.`,
  nl: `${brand.name} wil Xcode gebruiken om iPhones te verbinden.`,
  ja: `${brand.name} が iPhone を接続するために Xcode を使おうとしています。`,
  ko: `${brand.name}에서 iPhone을 연결하기 위해 Xcode를 사용하려고 해요.`,
  "zh-Hans": `${brand.name} 想要使用 Xcode 来连接 iPhone。`,
  id: `${brand.name} ingin memakai Xcode untuk menghubungkan iPhone.`,
  tr: `${brand.name}, iPhone'ları bağlamak için Xcode'u kullanmak istiyor.`,
  pl: `${brand.name} chce użyć Xcode, aby połączyć iPhone'y.`,
  ru: `${brand.name} хочет использовать Xcode, чтобы подключать iPhone.`,
};
