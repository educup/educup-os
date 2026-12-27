# Only stable gateway DNS and routes belong here. The Worker release owns its own code,
# container, Durable Object and secrets. The Apps API owns individual preview lifetimes.
variable "gateway" {
  description = "Two dedicated full zones in the same Cloudflare account. Use lower-case ASCII hostnames without a trailing dot."
  type = object({
    account_id         = string
    control_zone       = object({ id = string, name = string })
    preview_zone       = object({ id = string, name = string })
    workspace_hostname = string
    worker             = optional(string, "workspace-preview")
  })
  nullable = false

  validation {
    condition = alltrue([for id in [var.gateway.account_id, var.gateway.control_zone.id, var.gateway.preview_zone.id] :
      can(regex("^[0-9a-f]{32}$", id))
    ]) && var.gateway.control_zone.id != var.gateway.preview_zone.id
    error_message = "Supply an account and two different zone IDs as 32 lower-case hexadecimal characters each."
  }

  validation {
    condition = alltrue([for name in [
      var.gateway.workspace_hostname, var.gateway.control_zone.name, var.gateway.preview_zone.name
      ] : can(regex("^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z][a-z0-9-]{1,62}$", name))
    ]) && length(var.gateway.control_zone.name) <= 245 && length(var.gateway.preview_zone.name) <= 189 && length(var.gateway.workspace_hostname) <= 253
    error_message = "Use DNS hostnames without URLs or wildcards. Leave enough room for the control and preview labels."
  }

  # Match the gateway's conservative site check. Operators must also confirm the registrable domains.
  validation {
    condition = length(distinct([for name in [
      var.gateway.workspace_hostname, var.gateway.control_zone.name, var.gateway.preview_zone.name
    ] : join(".", slice(reverse(split(".", name)), 0, min(2, length(split(".", name)))))])) == 3
    error_message = "The installation, control and untrusted wildcard domains must be separate sites."
  }

  validation {
    condition     = can(regex("^[a-z0-9][a-z0-9-]{0,61}[a-z0-9]$", var.gateway.worker))
    error_message = "Use the name of the deployed gateway Worker."
  }
}

locals {
  zones = {
    control = var.gateway.control_zone
    preview = var.gateway.preview_zone
  }
  hosts = {
    control = "control.${var.gateway.control_zone.name}"
    preview = "*.${var.gateway.preview_zone.name}"
  }
}

data "cloudflare_zone" "target" {
  for_each = local.zones
  zone_id  = each.value.id

  lifecycle {
    postcondition {
      condition     = self.account.id == var.gateway.account_id && self.name == each.value.name && self.status == "active" && self.type == "full" && self.paused == false
      error_message = "The chosen account must own the exact active, unpaused full zone."
    }
  }
}

resource "cloudflare_dns_record" "gateway" {
  for_each = local.hosts
  zone_id  = data.cloudflare_zone.target[each.key].id
  name     = each.value
  type     = "AAAA"
  content  = "100::"
  proxied  = true
  ttl      = 1
  comment  = "Workspace preview gateway. Managed by Terraform."

  lifecycle {
    prevent_destroy = true
  }
}

resource "cloudflare_workers_route" "gateway" {
  for_each = local.hosts
  zone_id  = cloudflare_dns_record.gateway[each.key].zone_id
  pattern  = "https://${each.value}/*"
  script   = var.gateway.worker

  lifecycle {
    prevent_destroy = true
  }
}

output "origins" {
  description = "HTTPS origins for the server and gateway. Each preview gets a generated label under the preview origin."
  value = {
    control = "https://${local.hosts.control}"
    preview = "https://${var.gateway.preview_zone.name}"
  }
  depends_on = [cloudflare_workers_route.gateway]
}
