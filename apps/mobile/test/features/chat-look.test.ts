import { describe, expect, test } from "bun:test";
import {
  CHAT_TEXT_SIZES,
  chatLookOf,
  facesShown,
  mineOnRight,
  openAtOf,
  phoneLookOf,
  textSizeOf,
} from "@agenteschat/client/lib/chat-look";
import { AGENT_GRADIENTS, type AgentColorName, contrastOf, gradientOf, mixHex } from "@agenteschat/ui/agent/engine";
import {
  BUBBLE_LEAD,
  BUBBLES_EDGE,
  bubbleFill,
  bubbleInk,
  CHAT_TEXT,
  CHAT_TEXT_MAX_SCALE,
  chatCellOf,
  chatCodeOf,
  chatHeadingOf,
  chatNameOf,
  chatTimeOf,
  isPage,
  MSG_INSET,
  nameInk,
  PAGE_FACE,
  PAGE_TEXT,
  PAGE_X,
  pageHeadOf,
  pageNameOf,
  pageTimeOf,
  quietInset,
  ROW_BODY_INSET,
  rowBodyInset,
  rowClock,
  showBubbleAuthor,
  textOf,
} from "../../src/features/chat/logic";
import { voiceTones } from "../../src/features/voice/logic";
import { appColors } from "../../src/ui/palette";
import { typeScale } from "../../src/ui/type-scale";

const read = (rel: string) => Bun.file(new URL(`../../src/features/${rel}`, import.meta.url).pathname).text();

describe("the bubbles' colors", () => {
  test("light is a tint of the agent's deep color on the page, stronger on a dark page; strong is the color darkened", () => {
    const deep = gradientOf("green")[1];
    expect(bubbleFill("green", "light", appColors("light"), false)).toBe(mixHex("#ffffff", deep, 0.2));
    expect(bubbleFill("green", "light", appColors("dark"), true)).toBe(mixHex(appColors("dark").bg, deep, 0.3));
    expect(bubbleFill("green", "strong", appColors("light"), false)).toBe(mixHex(deep, "#000000", 0.18));
  });

  const colors = [...Object.keys(AGENT_GRADIENTS), "#ffff00", "#00ffff", "#ffffff"] as AgentColorName[];

  test("every color: white on the strong bubble is AA", () => {
    for (const color of colors) {
      expect(contrastOf("#ffffff", bubbleFill(color, "strong", appColors("light"), false))).toBeGreaterThanOrEqual(4.5);
    }
  });

  test("every color: my words on the light bubble, the default, are AA in both themes", () => {
    for (const theme of ["light", "dark"] as const) {
      const palette = appColors(theme);
      expect(bubbleInk("light", palette)).toBeUndefined();
      for (const color of colors) {
        const fill = bubbleFill(color, "light", palette, theme === "dark");
        expect(contrastOf(palette.ink, fill)).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  test("every color: a name is AA on the bubble of both themes", () => {
    for (const color of colors) {
      expect(contrastOf(nameInk(color, false), appColors("light").bubble)).toBeGreaterThanOrEqual(4.5);
      expect(contrastOf(nameInk(color, true), appColors("dark").bubble)).toBeGreaterThanOrEqual(4.5);
    }
  });

  test("my recording keeps a visible wave and a readable clock on both solid bubble tones", () => {
    for (const theme of ["light", "dark"] as const) {
      const palette = appColors(theme);
      for (const tone of ["ink", "strong"] as const) {
        const ink = bubbleInk(tone, palette);
        if (!ink) throw new Error("A solid bubble needs ink");
        for (const color of colors) {
          const fill = bubbleFill(color, tone, palette, theme === "dark");
          const { wave, clock } = voiceTones(fill, ink);
          expect(contrastOf(wave, fill)).toBeGreaterThanOrEqual(3);
          expect(contrastOf(clock, fill)).toBeGreaterThanOrEqual(4.5);
          expect(wave).not.toBe(ink);
        }
      }
    }
  });
});

describe("the rows follow the same choice as the web", () => {
  test("the same bubbles in a DM and a group, with the name and face only in the group", () => {
    for (const dm of [true, false]) {
      const { style, tone } = chatLookOf(undefined, dm, false, "phone");
      expect(style).toBe("bubbles");
      // Ours: the light tint until the person picks the ink (DIVERGENCE.md).
      expect(tone).toBe("light");
      expect(mineOnRight(style)).toBe(true);
      expect(facesShown(style, dm)).toBe(!dm);
    }
    expect(chatLookOf({ channelStyle: "compact" }, false, false, "phone").style).toBe("compact");
    expect(mineOnRight("left")).toBe(false);
  });

  test("defaults: on the web channels on the left, on the phone and in a personal workspace in bubbles", async () => {
    expect(chatLookOf(undefined, false).style).toBe("left");
    expect(chatLookOf(undefined, false, true).style).toBe("bubbles");
    expect(chatLookOf({ channelStyle: "compact" }, false, true).style).toBe("compact");
    // Every conversation and the preview read the workspace's mode and the phone's own default.
    expect(await read("chat/look.ts")).toContain('chatLookOf(org?.chatPrefs, dm, isPersonal(org), "phone")');
    expect(await read("me/ChatLookPage.tsx")).toContain('chatLookOf(prefs, dm, isPersonal(org), "phone")');
  });

  test("a pull reveals the time once, including compact rows and cards without an inline stamp", () => {
    expect(rowClock(false, false, false)).toBe("slide");
    expect(rowClock(true, true, false)).toBe("giveWay");
    expect(rowClock(true, true, true)).toBeNull();
    expect(rowClock(true, false, false)).toBeNull();
  });

  test("a personal workspace calls its channels group conversations", async () => {
    const page = await read("me/ChatLookPage.tsx");
    // Its channels are its group conversations: the tab and the tone's header say so.
    expect(page).toContain('label: t(modeKey(org, "settings.account.chat.channels"))');
    expect(page).toContain('modeKey(org, "settings.account.chat.toneChannels")');
  });

  test("my row reads the conversation's look", async () => {
    const row = await read("chat/MessageRow.tsx");
    expect(row).toContain("const onRight = mine && mineOnRight(look.style);");
    expect(row).toContain("if (onRight) {");
  });

  test("in a DM only a second agent helping needs a name, a group identifies each new speaker", () => {
    expect(showBubbleAuthor(false, false)).toBe(false);
    expect(showBubbleAuthor(false, true)).toBe(true);
    expect(showBubbleAuthor(true, false)).toBe(true);
  });

  test("with nothing chosen a phone's conversation is a page, mine on the right, the face only in a group", () => {
    for (const dm of [true, false]) {
      const { style, tone } = phoneLookOf(undefined, dm);
      expect(isPage(style)).toBe(true);
      expect(tone).toBe("light");
      expect(mineOnRight(style)).toBe(true);
      expect(facesShown(style, dm)).toBe(!dm);
    }
    expect(mineOnRight("left")).toBe(false);
  });

  test("a look the person chose, on any device, is the phone's too", () => {
    for (const style of ["comfortable", "left", "bubbles", "compact"] as const) {
      expect(phoneLookOf({ channelStyle: style }, false)).toEqual(chatLookOf({ channelStyle: style }, false));
      expect(phoneLookOf({ dmStyle: style }, true)).toEqual(chatLookOf({ dmStyle: style }, true));
      // The one for channels says nothing of DMs.
      expect(phoneLookOf({ channelStyle: style }, true)).toEqual(phoneLookOf(undefined, true));
    }
  });

  test("a DM whose sides say who spoke has no face: its bodies and quiet rows start at the rows' own padding", () => {
    const dm = { style: "bubbles", faces: facesShown("bubbles", true) } as const;
    expect(rowBodyInset(dm)).toEqual({ left: BUBBLES_EDGE, right: ROW_BODY_INSET.bubbles.right });
    expect(quietInset(dm)).toBe(BUBBLES_EDGE);
    expect(rowBodyInset({ style: "bubbles", faces: true }).left).toBe(BUBBLES_EDGE + BUBBLE_LEAD);
    expect(rowBodyInset({ style: "compact", faces: false }).left).toBe(MSG_INSET);
    // A channel, and a DM in a look with everyone on the left, keep the face and the words' column.
    for (const style of ["comfortable", "bubbles", "left", "compact"] as const) {
      expect(rowBodyInset({ style, faces: facesShown(style, false) })).toEqual(ROW_BODY_INSET[style]);
      expect(quietInset({ style, faces: facesShown(style, false) })).toBe(ROW_BODY_INSET[style].left);
    }
  });

  test("a page's words have one edge on each side, in a channel and in a DM: no column is kept for a face", () => {
    for (const style of ["comfortable", "left"] as const)
      for (const faces of [true, false]) {
        expect(rowBodyInset({ style, faces })).toEqual({ left: PAGE_X, right: PAGE_X });
        expect(quietInset({ style, faces })).toBe(PAGE_X);
      }
  });

  test("Conversa's preview draws it as the conversation does", async () => {
    const page = await read("me/ChatLookPage.tsx");
    // One preview, in the look the conversation hands its rows, with the conversation's own words and frames.
    expect(page).toContain("const faced = !right && facesShown(style, dm);");
    expect(page).toContain("<RowLookContext.Provider value={look}>");
    expect(page).toMatch(/<MessageText\s+body={line.text}/);
    expect(page).toContain("lookRows.bubblesRow");
  });

  test("Você opens Conversa, which saves on the server", async () => {
    // From Você's Aparência.
    expect(await read("me/AppearanceScreen.tsx")).toContain('onPress={push("/me/chat-look")}');
    const page = await read("me/ChatLookPage.tsx");
    expect(page).toContain("useSetChatPrefs(orgId)");
    expect(page).toContain("save(dm ? { dmStyle: s } : { channelStyle: s })");
  });

  test("a conversation opens at the last read message until the person picks the newest, as on the web", async () => {
    expect(openAtOf(undefined)).toBe("read");
    expect(openAtOf({ openAt: "latest" })).toBe("latest");
    expect(await read("me/ChatLookPage.tsx")).toContain("const openAt = openAtOf(prefs);");
  });
});

describe("Tamanho do texto on the phone", () => {
  /** Points, before the system's own text size: the words and their line. */
  const STEPS = { xs: [12, 17], sm: [14, 20], md: [16, 23], lg: [18, 25], xl: [20, 28] } as const;

  for (const step of CHAT_TEXT_SIZES)
    test(`${step}: the words and their line follow the step, the name two points under them`, () => {
      const [fontSize, lineHeight] = STEPS[step];
      expect(CHAT_TEXT[step]).toEqual({ fontSize, lineHeight });
      expect(chatNameOf(CHAT_TEXT[step])).toEqual({ fontSize: Math.max(12, fontSize - 2), lineHeight: lineHeight - 3 });
      const byline = chatNameOf(CHAT_TEXT[step], true);
      expect(byline.fontSize).toBe(Math.max(12, fontSize - 3));
      expect(byline.lineHeight).toBeGreaterThanOrEqual(byline.fontSize + 3);
      expect(byline.lineHeight).toBeLessThan(lineHeight);
      expect(lineHeight / fontSize).toBeGreaterThanOrEqual(1.35);
      expect(lineHeight / fontSize).toBeLessThanOrEqual(1.45);
      // The time on the name's line, never bigger than the name; code two points under the words, inline or fenced.
      const time = chatTimeOf(CHAT_TEXT[step]);
      expect(time).toEqual({ fontSize: Math.max(11, fontSize - 3), lineHeight: lineHeight - 3 });
      expect(time.fontSize).toBeLessThan(chatNameOf(CHAT_TEXT[step]).fontSize);
      expect(chatCodeOf(CHAT_TEXT[step])).toEqual({ fontSize: fontSize - 2, lineHeight: lineHeight - 1 });
    });

  test("the default is md: 16 on 23, a point under the system's body, the name two under it", () => {
    expect(textSizeOf(undefined)).toBe("md");
    const md = CHAT_TEXT.md;
    expect(md).toEqual({ fontSize: typeScale("ios").body.fontSize - 1, lineHeight: 23 });
    expect(chatNameOf(md)).toEqual({ fontSize: 14, lineHeight: 20 });
    expect(chatNameOf(md, true)).toEqual({ fontSize: 13, lineHeight: 16 });
    const sizes = CHAT_TEXT_SIZES.map((s) => CHAT_TEXT[s].fontSize);
    expect([...sizes].sort((a, b) => a - b)).toEqual(sizes);
  });

  test("the user's size applies to both rows and the preview, including large system fonts", () => {
    for (const size of CHAT_TEXT_SIZES) {
      const selected = textSizeOf({ textSize: size });
      for (const style of ["comfortable", "left", "bubbles", "compact"] as const) {
        const text = textOf(style, selected);
        expect(text).toEqual(isPage(style) ? PAGE_TEXT[size] : CHAT_TEXT[size]);
        const time = isPage(style) ? pageTimeOf(text) : chatTimeOf(text);
        const name = isPage(style) ? pageNameOf(text) : chatNameOf(text, style === "bubbles");
        expect(time.fontSize * CHAT_TEXT_MAX_SCALE).toBeLessThanOrEqual(name.fontSize * CHAT_TEXT_MAX_SCALE);
        expect(chatCodeOf(text).fontSize).toBeLessThan(text.fontSize);
      }
    }
  });

  test("a list item keeps its words in a bubble as wide as its words", async () => {
    const words = await read("chat/MessageText.tsx");
    expect(words).toContain("style={[line, styles.item, inked]}");
    expect(words).toContain("item: { flexShrink: 1 },");
  });

  test("the preview writes its times in the reader's clock, and its bubbles hold theirs after the words", async () => {
    const page = await read("me/ChatLookPage.tsx");
    expect(page).not.toMatch(/time: "\d/);
    expect(page).toContain("when.time(new Date(2026, 0, 5, 14, 30 + minute).toISOString())");
    expect(page).toContain("{...(bubbled ? { stamp: { time: line.time, marks: false } } : {})}");
    expect(page.match(/\{words\}\n\s*\{stamp\}/g)).toHaveLength(2);
  });

  test("a table's cells grow and shrink with the words, by the same points, the default table as it is", async () => {
    for (const os of ["ios", "android"] as const) {
      const { subhead, footnote } = typeScale(os);
      for (const step of CHAT_TEXT_SIZES) {
        const by = CHAT_TEXT[step].fontSize - CHAT_TEXT.md.fontSize;
        for (const cell of [subhead, footnote]) {
          const grown = chatCellOf(cell, CHAT_TEXT[step]);
          expect(grown.fontSize).toBe(cell.fontSize + by);
          expect(grown.lineHeight - cell.lineHeight).toBe(Math.round(by * 1.4));
          expect(grown.lineHeight).toBeGreaterThan(grown.fontSize);
        }
      }
      expect(chatCellOf(subhead, CHAT_TEXT.md)).toEqual({ fontSize: subhead.fontSize, lineHeight: subhead.lineHeight });
    }
    const spans = await read("chat/MessageSpans.tsx");
    expect(spans).toContain('sized ? chatCellOf(variantStyle(head ? "label" : "subhead"), sized) : null');
    expect(spans).toContain("maxFontSizeMultiplier={sized ? CHAT_TEXT_MAX_SCALE : undefined}");
  });

  test("a page's default is the system's own reading size, a speaker's face as tall as its line", () => {
    expect(PAGE_TEXT.md.fontSize).toBe(typeScale("ios").body.fontSize);
    // The face and the name share one middle at every text size: the smaller of the two stands in.
    const line = pageNameOf(PAGE_TEXT.md).lineHeight;
    for (const scale of [1, 1.3, 1.5, 2, 3]) {
      const { face, words } = pageHeadOf(line, scale);
      const middle = words + (line * Math.min(scale, CHAT_TEXT_MAX_SCALE)) / 2;
      expect(face + PAGE_FACE / 2).toBeCloseTo(middle, 5);
      expect(Math.min(face, words)).toBe(0);
    }
  });
});
