import {
  useCatalog,
  useConnections,
  useCustomServers,
  useDatabases,
  useMailAccounts,
  useMailProviders,
  usePluginCatalog,
  usePlugins,
} from "@agenteschat/client";

/**
 * The lists the app store opens with. Its holder asks for them while the store's code is on its way
 * (`app-store-context.tsx`), so they arrive beside it instead of after it. `admin`: who manages the team's connectors.
 */
export const useAppStoreReads = (orgId: string, admin: boolean) => ({
  catalog: useCatalog(),
  connections: useConnections(orgId),
  servers: useCustomServers(orgId),
  mailProviders: useMailProviders(orgId),
  mailAccounts: useMailAccounts(orgId),
  databases: useDatabases(orgId),
  pluginCatalog: usePluginCatalog(orgId, admin),
  installs: usePlugins(orgId, admin),
});
