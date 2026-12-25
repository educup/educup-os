import { type EmojiEntry, searchEmoji } from "@agenteschat/ui/emoji-data";
import { memo, useCallback, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  ScrollView,
  type ScrollViewInstance,
  StyleSheet,
  View,
} from "react-native";
import { readValueSync, STORED, writeValueSync } from "@/lib/storage";
import { Button, EmptyState, Filters, IconButton, PressScale, SearchField, SHEET_X, Text } from "@/ui";
import { CHROME_MAX_SCALE } from "@/ui/type-scale";
import {
  EMOJI_CELL,
  type EmojiSection,
  type EmojiSectionId,
  emojiLines,
  emojiLinesNear,
  emojiSectionAt,
  emojiSections,
  recentEmoji,
  withRecentEmoji,
} from "./emoji";

/** Which rows are mounted changes in steps of this much scroll (points), not on every scroll event. */
const SCROLL_STEP = 44;
/** A section's name over its rows (points). */
const HEADING = 28;

/**
 * The emojis' tab: the box, the categories, the emoji. A tap adds one to those at the foot, as many as one wants, and
 * they go into the text together when the sheet closes (`picked` is the opener's: the sheet covers the field, so what
 * was picked is read here, and the last one taken back here).
 */
export function EmojiTab({
  start,
  onPicked,
  onDone,
}: {
  /** What was picked since the sheet opened (another tab was looked at meanwhile). */
  start: readonly string[];
  onPicked: (picked: readonly string[]) => void;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  // The last used as they were when the tab showed: a pick never moves the emoji under the finger.
  const [recent] = useState(() => recentEmoji(readValueSync(STORED.emojiRecent)));
  const [picked, setPicked] = useState(start);
  const pickedRef = useRef(picked);
  const [room, setRoom] = useState({ width: 0, height: 0 });
  const [top, setTop] = useState(0);
  const list = useRef<ScrollViewInstance>(null);
  const searching = query.trim().length > 0;
  const sections = useMemo<EmojiSection[]>(
    () => (searching ? [{ id: "results", items: searchEmoji(query) }] : emojiSections(recent)),
    [searching, query, recent],
  );
  const { lines, columns, height } = useMemo(() => emojiLines(sections, room.width, HEADING), [sections, room.width]);
  const name = (id: EmojiSection["id"]) =>
    id === "results" ? t("emoji.results") : id === "recent" ? t("emoji.recent") : t(`emoji.categories.${id}`);

  const change = useCallback(
    (next: readonly string[]) => {
      pickedRef.current = next;
      setPicked(next);
      onPicked(next);
    },
    [onPicked],
  );
  const pick = useCallback(
    (emoji: string) => {
      change([...pickedRef.current, emoji]);
      const used = recentEmoji(readValueSync(STORED.emojiRecent));
      writeValueSync(STORED.emojiRecent, JSON.stringify(withRecentEmoji(used, emoji)));
    },
    [change],
  );
  const toTop = () => {
    list.current?.scrollTo({ y: 0, animated: false });
    setTop(0);
  };
  const onScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) =>
    setTop(Math.round(e.nativeEvent.contentOffset.y / SCROLL_STEP) * SCROLL_STEP);
  return (
    <>
      <SearchField
        value={query}
        onChangeText={(next) => {
          setQuery(next);
          toTop();
        }}
        placeholder={t("emoji.search")}
        accessibilityLabel={t("emoji.search")}
        autoCorrect={false}
        returnKeyType="search"
      />
      {searching ? null : (
        <View style={styles.chips}>
          <Filters
            items={sections.map((s) => ({ key: s.id, label: name(s.id) }))}
            value={emojiSectionAt(lines, top) ?? ""}
            onChange={(key) => {
              const y = lines.find((line) => line.section === (key as EmojiSectionId))?.y ?? 0;
              list.current?.scrollTo({ y, animated: false });
              setTop(y);
            }}
          />
        </View>
      )}
      <ScrollView
        ref={list}
        style={styles.grow}
        onLayout={(e) => setRoom(e.nativeEvent.layout)}
        onScroll={onScroll}
        scrollEventThrottle={32}
        nestedScrollEnabled
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        showsVerticalScrollIndicator={false}
      >
        {lines.length === 0 ? (
          <EmptyState size="inline" title={t("common.noMatch", { q: query.trim() })} />
        ) : (
          <View style={{ height }}>
            {emojiLinesNear(lines, top, room.height).map((line) => (
              <View key={line.key} style={[styles.line, { top: line.y, height: line.height }]}>
                {line.kind === "heading" ? (
                  <Text variant="footnote" tone="muted" numberOfLines={1} accessibilityRole="header">
                    {name(line.section)}
                  </Text>
                ) : (
                  line.items.map((entry) => (
                    <EmojiCell key={entry.emoji} entry={entry} width={room.width / columns} onPick={pick} />
                  ))
                )}
              </View>
            ))}
          </View>
        )}
      </ScrollView>
      <View style={styles.foot}>
        <View
          style={styles.grow}
          accessible={picked.length > 0}
          accessibilityLiveRegion="polite"
          accessibilityLabel={picked.join(" ")}
        >
          {/* The newest always in sight: a long run is cut at its start. */}
          <Text variant="title3" numberOfLines={1} ellipsizeMode="head" maxFontSizeMultiplier={CHROME_MAX_SCALE}>
            {picked.join("")}
          </Text>
        </View>
        <IconButton
          icon="undo"
          label={t("mobile.activity.undo")}
          small
          disabled={picked.length === 0}
          onPress={() => change(pickedRef.current.slice(0, -1))}
        />
        <Button size="sm" variant="primary" label={t("mobile.common.done")} onPress={onDone} />
      </View>
    </>
  );
}

/** One emoji to tap, a finger's square at least. */
const EmojiCell = memo(function EmojiCell({
  entry,
  width,
  onPick,
}: {
  entry: EmojiEntry;
  width: number;
  onPick: (emoji: string) => void;
}) {
  return (
    <PressScale
      to={0.86}
      onPress={() => onPick(entry.emoji)}
      accessibilityRole="button"
      accessibilityLabel={entry.name}
      style={{ width, height: EMOJI_CELL }}
      contentStyle={styles.cell}
    >
      <Text style={styles.emoji} maxFontSizeMultiplier={1}>
        {entry.emoji}
      </Text>
    </PressScale>
  );
});

const styles = StyleSheet.create({
  grow: { flex: 1 },
  // Runs past the sheet's padding, so a long last chip scrolls instead of being cut at it.
  chips: { marginHorizontal: -SHEET_X },
  line: { position: "absolute", left: 0, right: 0, flexDirection: "row", alignItems: "center" },
  cell: { flex: 1, alignItems: "center", justifyContent: "center" },
  emoji: { fontSize: 28, lineHeight: 34 },
  foot: { flexDirection: "row", alignItems: "center", gap: 8 },
});
