import { enc, type Requester } from "./http";
export type Summary = {
  externalId: string;
  updatedAt: string;
  version: number;
  title: string;
  canReadDetail?: boolean;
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
      detail: ({ externalId, version }: Summary, page: number, signal: AbortSignal) =>
        request<{ parts: { id: string; type: string; body: string | null; createdAt: string }[]; next: number | null }>(
          `${path}/${enc(externalId)}`,
          { query: { version, page }, signal },
        ),
      read: ({ externalId, version }: Summary) =>
        request<{ read: boolean }>(`${path}/read`, { json: { externalId, version } }),
    };
  };
}
