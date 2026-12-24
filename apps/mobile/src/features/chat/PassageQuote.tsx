import type { ReplyRef } from "@agenteschat/client";
import { type PassageRef, passageParts } from "@agenteschat/client/lib/passage";
import { aimPassage, usePassageGone } from "@agenteschat/client/lib/passage-aim";
import type { QuoteSource } from "@agenteschat/client/lib/quotes";
import { quoteExcerpt } from "@agenteschat/client/lib/reply";
import { type ComponentProps, useContext, useMemo } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { Icon, Text, useTheme } from "@/ui";
import { RADIUS } from "@/ui/radius";
import { SPACE } from "@/ui/rhythm";
import { useOpenFile } from "../files/open";
import type { Directory } from "../shared/hooks";
import { useColors } from "../shared/hooks";
import { agentMentionTint, blocksOf } from "./logic";
import { MessageText } from "./MessageText";
import { LitPassageContext, litBlocks } from "./passage-lit";
import { useRowDirectory } from "./row-data";
import { useRowEnv } from "./row-env";

/** Whose words a passage is: their name (a file's title), and an agent's own tone for the bar. */
export function quoteSourceOf(
  source: QuoteSource | null,
  dir: Pick<Directory, "nameOf" | "agentById">,
  scheme: "light" | "dark",
): { name: string; tone: string | undefined } {
  if (!source) return { name: "", tone: undefined };
  if (source.kind === "file") return { name: source.title ?? "", tone: undefined };
  const { author, authorName } = source;
  const agent = author?.type === "agent" ? dir.agentById.get(author.id ?? "") : undefined;
  return {
    name: (author && dir.nameOf(author)) || authorName || "",
    tone: agent ? agentMentionTint(agent, scheme).color : undefined,
  };
}

/** The web's `PassageQuote`: whose words, the words, a mark in the corner; a tap goes to them, or opens their file. */
function PassageQuote({
  passage,
  onJump,
  ...words
}: Omit<ComponentProps<typeof MessageText>, "body"> & { passage: PassageRef; onJump?: (reply: ReplyRef) => void }) {
  const { t } = useRowEnv();
  const c = useColors();
  const { scheme } = useTheme();
  const dir = useRowDirectory();
  const openFile = useOpenFile();
  const { source, text } = passage;
  const { name, tone } = quoteSourceOf(source, dir, scheme);
  const messageId = source?.kind === "message" ? source.messageId : null;
  const gone = usePassageGone(messageId);
  const { ink } = words;
  const excerpt = quoteExcerpt(text);
  const go =
    source?.kind === "file"
      ? () => void openFile({ id: source.artifactId, title: name })
      : source && onJump && !gone && !source.messageId.startsWith("local-")
        ? () => {
            aimPassage(source.messageId, text);
            onJump({
              messageId: source.messageId,
              threadId: source.threadId ?? null,
              author: source.author ?? { type: "person", id: null },
              authorName: name,
              excerpt,
            });
          }
        : undefined;
  return (
    <Pressable
      onPress={go}
      disabled={!go}
      accessibilityRole={go ? "button" : undefined}
      accessibilityLabel={
        !go
          ? undefined
          : source?.kind === "file"
            ? t("share.fileRef", { title: name })
            : t("channel.quoteOf", { name, excerpt })
      }
      style={({ pressed }) => [
        styles.quote,
        { backgroundColor: ink ? `${ink}26` : c.plate, borderLeftColor: ink ?? tone ?? c.line2 },
        pressed && styles.pressed,
      ]}
    >
      {name ? (
        <Text variant="footnote" tone="ink2" style={[styles.who, ink ? { color: ink } : undefined]}>
          {name}
        </Text>
      ) : null}
      <MessageText {...words} body={text} muted />
      <View style={styles.mark} pointerEvents="none">
        <Icon name="quote" size={14} color={ink ?? c.muted} />
      </View>
    </Pressable>
  );
}

/**
 * A message's words, its quoted passages (`meta.quotes`) drawn as what they are; one that quotes nothing is its
 * `MessageText`. A passage gone to lights in the first part that says it.
 */
export function QuotingText({
  meta,
  onJump,
  ...words
}: ComponentProps<typeof MessageText> & {
  meta: Record<string, unknown> | null | undefined;
  onJump?: ((reply: ReplyRef) => void) | undefined;
}) {
  const { body } = words;
  const quotes = meta?.quotes;
  const parts = useMemo(() => (quotes ? passageParts(body, { quotes }) : null), [body, quotes]);
  const lit = useContext(LitPassageContext);
  const text = lit?.text;
  const litAt = useMemo(
    () => (parts && text ? parts.findIndex((p) => litBlocks(blocksOf(p.body), text)) : -1),
    [parts, text],
  );
  if (!parts) return <MessageText {...words} />;
  return (
    <View style={styles.parts}>
      {parts.map((part, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one text, in order
        <LitPassageContext.Provider key={i} value={i === litAt ? lit : null}>
          {part.passage ? (
            <PassageQuote {...words} passage={part.passage} {...(onJump ? { onJump } : {})} />
          ) : (
            <MessageText {...words} body={part.body} />
          )}
        </LitPassageContext.Provider>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  // Its blocks as far apart as a message's own (`blockGap`).
  parts: { gap: SPACE[3] },
  // The plate a typed quote stands on, with its author's bar at its side and room for the mark in its corner.
  quote: {
    borderLeftWidth: 3,
    borderRadius: RADIUS.md,
    paddingLeft: SPACE[3],
    paddingRight: SPACE[8],
    paddingVertical: SPACE[2],
  },
  pressed: { opacity: 0.6 },
  who: { fontWeight: "600" },
  mark: { position: "absolute", top: SPACE[2], right: SPACE[2] },
});
