import type { CodingProvider, ConnectorDef } from "@agenteschat/client";
import { codingApps, useCatalog } from "@agenteschat/client";
import type { ConnectedItem } from "@agenteschat/client/lib/connected";
import type { TFunction } from "i18next";
import { Suspense, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { lazyDialog } from "@/lib/lazy-dialog";
import { takeUnfinishedSignIn } from "@/lib/relay-retry";
import { useToast } from "@/lib/toast";

/** A workspace-only MCP integration can supply its name and directions for finding the server URL. */
export type TeamServer = { name: string; help: string; mark: CodingProvider };

/** A coding connection is shared with the team whether opened from the store or an agent. */
export function codingConnectFlow(t: TFunction, provider: CodingProvider): FlowState {
  const app = codingApps[provider];
  if (app.target !== "mcp") throw new Error("This coding app uses a paired computer");
  return {
    step: 0,
    def: null,
    teamServer: {
      mark: provider,
      name: app.label,
      help: [t(app.setup), t(app.access)].join(" "),
    },
  };
}

export type FlowState =
  /**
   * Connecting: a catalog entry, or `null` for any MCP server by address. `add`: another account of `item`'s server
   * (an MCP server takes several); `reconnect`: a new sign-in for `item`, whose name, tools and agents stay. `url`: the
   * address already typed in (an agent's card). `account`: GitHub's sign-in alone, without the agentes.chat app first.
   * `personal`: a connection of the person's own (who may not add the team's always connects their own). `dialog`: the
   * form, not straight to the service's page (the store's "Configurações avançadas"; GitHub's organizations after a
   * new sign-in). `viaComputer`: its sign-in comes back through the desktop app (ADR 0299), asked after the server
   * refused our return address.
   */
  | {
      step: 0;
      def: ConnectorDef | null;
      mode?: "add" | "reconnect";
      item?: ConnectedItem;
      url?: string;
      account?: boolean;
      personal?: boolean;
      teamServer?: TeamServer;
      /** A package requires a separate personal sign-in for the agents named on its card. */
      initialAgentIds?: string[];
      giveTo?: string[];
      dialog?: boolean;
      viaComputer?: boolean;
    }
  /** Connected: a notice says it (with "Ajustar") and the app's routine starts; nothing to press. */
  | { step: "done"; item: ConnectedItem; giveTo?: string[] }
  /** A connection's dialog (`page`: who uses it, or what they can do). */
  | { step: "open"; item: ConnectedItem; page?: "who" | "tools" };

export interface ConnectFlowProps {
  flow: FlowState | null;
  onChange: (flow: FlowState) => void;
  onClose: () => void;
  /** Where signing in elsewhere comes back to (a path on the site); Conectores by default. */
  returnTo?: string | undefined;
}

const Steps = lazyDialog(() => import("./ConnectFlow").then((m) => m.ConnectFlowSteps), "idle");

/**
 * Connecting a service from a card or a dialog of the conversation: the flow's code (`ConnectFlow.tsx`, with every way to
 * sign in and a connection's own dialog) comes while the workspace is idle, or when one first starts.
 */
export function ConnectFlow(props: ConnectFlowProps) {
  useSignInLeftOffer(props.onChange);
  if (!props.flow) return null;
  return (
    <Suspense fallback={null}>
      <Steps {...props} />
    </Suspense>
  );
}

/**
 * Back from a server's own page without connecting (Back from its error page): it may have refused our return address,
 * so one notice offers to connect through the desktop app instead (ADR 0299). Once per sign-in left, also when the
 * browser shows the page again from its cache.
 */
export function useSignInLeftOffer(onChange: (flow: FlowState) => void) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const toast = useToast();
  const catalog = useCatalog();
  const offer = useRef(() => {});
  offer.current = () => {
    const left = takeUnfinishedSignIn(window.location.search);
    if (!left) return;
    const access = left.packageAccess;
    if (access && (access.orgId !== org.id || access.userId !== me.user.id)) return;
    const def = catalog.data?.connectors.find((c) => c.id === left.defId) ?? null;
    toast.show(t("connectFlow.computer.retry", { name: left.name }), "neutral", {
      label: t("connectFlow.computer.retryAction"),
      run: () =>
        onChange({
          step: 0,
          def,
          url: access || !def ? left.serverUrl : undefined,
          viaComputer: true,
          ...(access ? { personal: true, initialAgentIds: access.agentIds } : { giveTo: left.giveTo }),
        }),
    });
  };
  useEffect(() => {
    offer.current();
    const shown = (e: PageTransitionEvent) => {
      if (e.persisted) offer.current();
    };
    window.addEventListener("pageshow", shown);
    return () => window.removeEventListener("pageshow", shown);
  }, []);
}
