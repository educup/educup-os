import { enc, type Requester } from "./http";
export type Summary = {
  externalId: string;
  updatedAt: string;
  version: number;
  title: string;
  unread: boolean;
  state: string;
};
export function createSupportApi(request: Requester) {
  return (orgId: string, connectionId: string) => {
    const path = `/api/app/organizations/${enc(orgId)}/support/${enc(connectionId)}/conversations`;
    return {
      list: (signal: AbortSignal, before?: Summary) =>
        request<{ conversations: Summary[] }>(path, {
          signal,
          query: before ? { before: before.updatedAt, beforeId: before.externalId } : {},
        }),
      read: ({ externalId, version }: Summary) =>
        request<{ read: boolean }>(`${path}/read`, { json: { externalId, version } }),
    };
  };
}
