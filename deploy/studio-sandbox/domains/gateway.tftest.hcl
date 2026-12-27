mock_provider "cloudflare" {}

variables {
  gateway = {
    account_id         = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    workspace_hostname = "chat.example.com"
    control_zone       = { id = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", name = "example.net" }
    preview_zone       = { id = "cccccccccccccccccccccccccccccccc", name = "example.org" }
  }
}

override_data {
  target = data.cloudflare_zone.target["control"]
  values = {
    id      = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
    name    = "example.net"
    account = { id = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }
    type    = "full"
    status  = "active"
    paused  = false
  }
}

override_data {
  target = data.cloudflare_zone.target["preview"]
  values = {
    id      = "cccccccccccccccccccccccccccccccc"
    name    = "example.org"
    account = { id = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }
    type    = "full"
    status  = "active"
    paused  = false
  }
}

run "gateway_only" {
  command = plan

  assert {
    condition = (length(cloudflare_dns_record.gateway) == 2 && alltrue([for record in cloudflare_dns_record.gateway :
    record.proxied && record.type == "AAAA" && record.content == "100::"]))
    error_message = "There must be exactly two proxied, originless records."
  }
  assert {
    condition = (length(cloudflare_workers_route.gateway) == 2 &&
      cloudflare_workers_route.gateway["control"].pattern == "https://control.example.net/*" &&
      cloudflare_workers_route.gateway["preview"].pattern == "https://*.example.org/*" &&
      cloudflare_workers_route.gateway["preview"].zone_id == var.gateway.preview_zone.id &&
      cloudflare_workers_route.gateway["control"].zone_id == var.gateway.control_zone.id &&
    alltrue([for route in cloudflare_workers_route.gateway : route.script == "workspace-preview"]))
    error_message = "Only the gateway's HTTPS hosts belong to this plan."
  }
  assert {
    condition     = output.origins.control == "https://control.example.net" && output.origins.preview == "https://example.org"
    error_message = "The server must receive the preview parent without a wildcard."
  }
}

run "reject_shared_workspace_site" {
  command = plan
  variables {
    gateway = {
      account_id         = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
      workspace_hostname = "chat.example.org"
      control_zone       = { id = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", name = "example.net" }
      preview_zone       = { id = "cccccccccccccccccccccccccccccccc", name = "example.org" }
    }
  }
  expect_failures = [var.gateway]
}

run "reject_wrong_account" {
  command = plan
  override_data {
    target = data.cloudflare_zone.target["preview"]
    values = {
      account = { id = "dddddddddddddddddddddddddddddddd" }
      name    = "example.org"
      type    = "full"
      status  = "active"
      paused  = false
    }
  }
  expect_failures = [data.cloudflare_zone.target["preview"]]
}
