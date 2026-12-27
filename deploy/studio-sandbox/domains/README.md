# Preview gateway DNS

Use this optional module with the existing OS server and an already deployed preview Worker. It owns exactly two proxied [originless records](https://developers.cloudflare.com/dns/manage-dns-records/how-to/create-dns-records/) and their HTTPS [Worker routes](https://developers.cloudflare.com/workers/configuration/routing/routes/). The deployment in the parent directory owns the Worker, container and Durable Object. The server owns individual sessions and generated app resources. Keep routes out of other deployment tools when using this module.

## Verify offline

Run `terraform init -backend=false`, `terraform validate` and `terraform test` in this directory. Initialization needs the locked provider or a local mirror. The tests use a mocked Cloudflare provider and synthetic zones. They validate the plan, separate-site policy and account check without credentials. No live DNS changes are made by the tests.

## Configure a deployment

1. Reserve two active full zones in the selected Cloudflare account. The preview apex must be dedicated to untrusted previews. Never put workspace users, login cookies, other production routes or a fallback web server on it. Verify registration boundaries, active [certificate coverage](https://developers.cloudflare.com/ssl/edge-certificates/universal-ssl/limitations/) and absence of overlapping wildcard, exact record and zone route owners before planning. The module uses a conservative last-two-label check and may reject sites that share a multi-label suffix.
2. From a separate infrastructure root, use a private encrypted remote backend with versioning, locking, recovery and access limited to the operators of this environment. Keep credentials in the execution environment. Use one state key per deployment. Commit the root dependency lock file. Never commit a plan, state, provider token, control secret or secret-bearing output.
3. Supply a Cloudflare provider scoped to read the two zones and manage their DNS records and Worker routes. Pin this checkout to the reviewed revision. Here is a sample root adjacent to a checkout named `educup-os`. The example assumes an existing private state bucket and authenticated access to it.

```hcl
terraform {
  required_version = ">= 1.11.0, < 2.0.0"
  backend "s3" {
    encrypt      = true
    use_lockfile = true
  }
  required_providers {
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "~> 5.30.0"
    }
  }
}

module "gateway" {
  source = "../educup-os/deploy/studio-sandbox/domains"
  gateway = {
    account_id         = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    workspace_hostname = "chat.example.com"
    control_zone       = { id = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", name = "example.net" }
    preview_zone       = { id = "cccccccccccccccccccccccccccccccc", name = "example.org" }
  }
}

output "origins" {
  value = module.gateway.origins
}
```

4. Initialize the infrastructure root with `terraform init -backend-config=environment.tfbackend`. Supply the bucket, region and state key through the private backend configuration. Confirm the expected state and provider account. Run `terraform plan -out=gateway.tfplan`. A fresh installation adds four resources. Stop for any other change. Resolve pre-existing ownership by agreement with its operator and import only confirmed resources. After review apply the exact saved plan, then remove the local plan file.
5. Copy the two non-secret origins to the [operator settings](../../../docs/workspace-apps/operations.md#isolated-live-previews). Verify TLS, a refused unauthenticated control request, denial at an unknown preview ID, one scoped preview and expiry after suspension. The control host and the disposable preview host must resolve to the same gateway. The preview apex itself has no session.
6. For recovery, disable new sessions, suspend containers and restore the correct state version under lock. Reconcile the two zone IDs, route owners and Worker name before planning. A Worker rollback leaves these routes intact. Destruction is guarded in the module. For permanent retirement first drain sessions, revoke credentials and confirm DNS ownership. Review explicit route and record removals while the Worker still denies access. Removing the module block also removes Terraform's lifecycle guard.
