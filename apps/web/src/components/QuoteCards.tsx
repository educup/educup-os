import type { QuoteCard } from "@agenteschat/client/lib/quotes";
import { quoteExcerpt } from "@agenteschat/client/lib/reply";
import { CloseButton, Icon, OPEN_LAYER } from "@agenteschat/ui";
import { type RefObject, useEffect, useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useQuoteSource } from "@/chat/PassageQuote";
import { typingInField } from "@/lib/keys";
import "./quote-cards.css";

/**
 * The passages the next message quotes, over the composer: whose, their words, and an × each. Several stack, and past
 * three the strip scrolls. Esc takes the last one off, before it reaches the panel or the composer (which stops an agent).
 */
export function QuoteCards({
  cards,
  composer,
  onRemove,
}: {
  cards: readonly QuoteCard[];
  composer: RefObject<HTMLTextAreaElement | null>;
  onRemove: (id: number) => void;
}) {
  const { t } = useTranslation();
  const strip = useRef<HTMLUListElement>(null);
  const last = cards.at(-1)?.id;
  // The one just quoted is the one on screen.
  // biome-ignore lint/correctness/useExhaustiveDependencies: as the last card changes
  useLayoutEffect(() => {
    if (strip.current) strip.current.scrollTop = strip.current.scrollHeight;
  }, [last]);
  const remove = useRef(onRemove);
  remove.current = onRemove;
  useEffect(() => {
    if (last === undefined) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || document.querySelector(OPEN_LAYER)) return;
      if (composer.current?.closest("[inert]")) return;
      if (typingInField(e.target) && e.target !== composer.current) return;
      e.preventDefault();
      remove.current(last);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [last, composer]);
  if (cards.length === 0) return null;
  return (
    <ul ref={strip} className="quote-cards" aria-label={t("contextMenu.quote")} data-esc-layer="">
      {cards.map((card) => (
        <Card key={card.id} card={card} onRemove={() => onRemove(card.id)} />
      ))}
    </ul>
  );
}

function Card({ card, onRemove }: { card: QuoteCard; onRemove: () => void }) {
  const { t } = useTranslation();
  const { name, style } = useQuoteSource(card.source);
  return (
    <li className="quote-card" style={style}>
      <div className="ac-iconline quote-card__line">
        <Icon name="quote" size={16} />
        <div className="quote-card__said">
          {name && <span className="quote-card__who">{name}</span>}
          <span className="quote-card__words">{card.text}</span>
        </div>
      </div>
      <CloseButton label={t("common.removeName", { name: quoteExcerpt(card.text, 60) })} onClick={onRemove} />
    </li>
  );
}
