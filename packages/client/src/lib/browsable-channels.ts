import { useMemo } from "react";
import { queryWith, useChannels, useHidesAdminChannels } from "../api/queries";
import { browsableChannels } from "./channel-access";

/**
 * The channels I browse (pickers, `#`): `useChannels` less the ones "Hide private channels I'm not in" hides
 * (`browsableChannels`, ADR 0151 addendum of 2026-12-14), `keep` (a picker's current channel) shown anyway. Lookups by
 * id keep `useChannels`: a hidden channel still has its name. Apart from the queries so only the screens that pick
 * load it.
 */
export function useBrowsableChannels(orgId: string, keep?: string | null) {
  const hide = useHidesAdminChannels(orgId);
  const channels = useChannels(orgId);
  const data = useMemo(
    () =>
      channels.data ? browsableChannels(channels.data, { hideAdminChannels: hide }, keep ? [keep] : []) : undefined,
    [channels.data, hide, keep],
  );
  return queryWith(channels, { data });
}
