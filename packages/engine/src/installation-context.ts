/** Resolved by the host on each request. A context identifies a binding, never a grant. */
export type InstallationContextV1 = Readonly<{
  version: 1;
  orgId: string;
  installationId: string;
  connectionId: string;
  resource: string;
  audience: string;
  revision: string;
}>;

export function sameInstallation(a: InstallationContextV1, b: InstallationContextV1): boolean {
  return (
    a.version === 1 &&
    b.version === 1 &&
    a.orgId === b.orgId &&
    a.installationId === b.installationId &&
    a.connectionId === b.connectionId &&
    a.resource === b.resource &&
    a.audience === b.audience &&
    a.revision === b.revision
  );
}
