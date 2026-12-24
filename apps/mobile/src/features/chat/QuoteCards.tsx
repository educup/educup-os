import type { QuoteCard } from "@agenteschat/client/lib/quotes";
import { quoteExcerpt } from "@agenteschat/client/lib/reply";
import { type ComponentRef, useRef } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { Icon, IconButton, Text, TOUCH, useTheme } from "@/ui";
import { RADIUS } from "@/ui/radius";
import { SPACE } from "@/ui/rhythm";
import { useColors } from "../shared/hooks";
import { quoteSourceOf } from "./PassageQuote";
import { useRowDirectory } from "./row-data";
import { useRowEnv } from "./row-env";

/** Three cards are seen; past them the strip scrolls. */
const CARD = TOUCH + SPACE[1];
const SEEN = 3 * CARD + 2 * SPACE[1];

/** The passages the next message quotes, over the field (the web's `QuoteCards`): whose, their words, and an × each. */
export function QuoteCards({ cards, onRemove }: { cards: readonly QuoteCard[]; onRemove: (id: number) => void }) {
  const { t } = useRowEnv();
  const c = useColors();
  const { scheme } = useTheme();
  const dir = useRowDirectory();
  const strip = useRef<ComponentRef<typeof ScrollView>>(null);
  if (cards.length === 0) return null;
  return (
    <ScrollView
      ref={strip}
      style={styles.strip}
      contentContainerStyle={styles.cards}
      keyboardShouldPersistTaps="always"
      scrollEnabled={cards.length > 3}
      // The one just quoted is the one on screen.
      onContentSizeChange={() => strip.current?.scrollToEnd({ animated: false })}
    >
      {cards.map((card) => {
        const { name, tone } = quoteSourceOf(card.source, dir, scheme);
        const words = quoteExcerpt(card.text);
        return (
          <View key={card.id} style={[styles.card, { backgroundColor: c.sunken, borderLeftColor: tone ?? c.line2 }]}>
            <Icon name="quote" size={16} color={c.muted} />
            <View style={styles.said}>
              {name ? (
                <Text variant="footnote" tone="ink2" numberOfLines={1} style={styles.who}>
                  {name}
                </Text>
              ) : null}
              <Text variant="footnote" tone="muted" numberOfLines={1}>
                {words}
              </Text>
            </View>
            <IconButton
              icon="x"
              small
              label={t("common.removeName", { name: quoteExcerpt(card.text, 60) })}
              onPress={() => onRemove(card.id)}
            />
          </View>
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  strip: { maxHeight: SEEN, flexGrow: 0, marginBottom: SPACE[2] },
  cards: { gap: SPACE[1] },
  card: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE[2],
    minHeight: CARD,
    paddingLeft: SPACE[2],
    paddingRight: SPACE[1],
    borderLeftWidth: 3,
    borderRadius: RADIUS.md,
  },
  said: { flex: 1 },
  who: { fontWeight: "600" },
});
