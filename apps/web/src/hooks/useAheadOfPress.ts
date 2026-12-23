import { conversationKept, useApi } from "@agenteschat/client";
import { movesByKeys } from "@agenteschat/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import {
  type Ahead,
  aheadPane,
  type ConversationPlace,
  conversationAt,
  createAhead,
  KEYS_REST_MS,
  REST_MS,
  thriftyLink,
} from "@/lib/ahead";
import { channelOfPlace, prefetchPlace, rowStamp } from "@/lib/prefetch";

let current: Ahead<ConversationPlace> | null = null;

/** A list that lights one row at a time (the command menu's): the conversation of the lit one, or null. */
export function litConversation(place: ConversationPlace | null) {
  if (place && !thriftyLink()) current?.rest(place, KEYS_REST_MS);
  else current?.leave();
}

/**
 * Reads a conversation, and draws its page out of sight, while the pointer or the keys rest on a link to it, and as it
 * is pressed (a finger has no rest before its press). One pair of ears for every link in the workspace, the sidebar's
 * rows included: `createAhead` says when. It only reads: what marks a message as here, seen or read, and what joins a
 * call, are effects, which React runs once the page shows.
 */
export function useAheadOfPress(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  useEffect(() => {
    const ahead = createAhead<ConversationPlace>({
      keyOf: (p) => `${p.kind}:${p.id}`,
      read: (place, pressed) => prefetchPlace(qc, api, place, !pressed),
      ready: (place) => {
        const channelId = channelOfPlace(qc, place);
        // Whole, or it would be drawn as its skeleton and again as it opens.
        if (!place.within && channelId && conversationKept(qc, orgId, channelId, null, true))
          aheadPane.draw(place, rowStamp(qc, place));
      },
    });
    current = ahead;
    const placeOf = (target: EventTarget | null) => {
      const link = target instanceof Element ? target.closest<HTMLAnchorElement>("a[href]") : null;
      if (!link || link.target === "_blank") return null;
      const place = conversationAt(link.href, location.href);
      return place?.orgId === orgId ? place : null;
    };
    const reach = (target: EventTarget | null, ms: number) => {
      const place = placeOf(target);
      if (place && !thriftyLink()) ahead.rest(place, ms);
      else ahead.leave();
    };
    const over = (e: PointerEvent) => {
      // A finger's "over" is its press.
      if (e.pointerType !== "touch") reach(e.target, REST_MS);
    };
    const move = (e: PointerEvent) => {
      // A hand at rest still trembles.
      if (Math.abs(e.movementX) + Math.abs(e.movementY) > 2) ahead.stir();
    };
    const out = (e: PointerEvent) => {
      if (e.relatedTarget === null && e.pointerType !== "touch") ahead.leave();
    };
    const focus = (e: FocusEvent) => {
      if (movesByKeys()) reach(e.target, KEYS_REST_MS);
    };
    const down = (e: PointerEvent) => {
      if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return;
      const place = placeOf(e.target);
      if (!place) return;
      aheadPane.settle();
      ahead.press(place);
    };
    const how = { capture: true, passive: true };
    document.addEventListener("pointerover", over, how);
    document.addEventListener("pointermove", move, how);
    document.addEventListener("pointerout", out, how);
    document.addEventListener("focusin", focus, how);
    document.addEventListener("pointerdown", down, how);
    return () => {
      document.removeEventListener("pointerover", over, how);
      document.removeEventListener("pointermove", move, how);
      document.removeEventListener("pointerout", out, how);
      document.removeEventListener("focusin", focus, how);
      document.removeEventListener("pointerdown", down, how);
      ahead.leave();
      aheadPane.drop();
      if (current === ahead) current = null;
    };
  }, [qc, api, orgId]);
}
