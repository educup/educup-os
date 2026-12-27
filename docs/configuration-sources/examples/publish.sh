#!/usr/bin/env bash
# bash, curl, jq and openssl. No redirects, command-line credentials, dotenv or body logs.
set -euo pipefail
set +x
origin=${1:?server origin}
id=${2:?source UUID}
[[ $origin =~ ^https://[A-Za-z0-9.-]+(:[0-9]+)?$ || $origin =~ ^http://127\.0\.0\.1:[0-9]+$ ]]
[[ $id =~ ^[0-9a-fA-F-]{36}$ && ${EDUCUP_SOURCE_TOKEN:-} =~ ^ecs_[a-zA-Z0-9_-]+$ ]]
base="$origin/api/v1/configuration-sources/$id"
cd "$(dirname "$0")"
request() {
  local path=$1
  shift
  printf 'header = "Authorization: Bearer %s"\n' "$EDUCUP_SOURCE_TOKEN" |
    curl -q -sfS --config - --max-time 30 -H 'Content-Type: application/json' "$@" "$base/$path"
}
revision=$(request status | jq -er .revision)
package=skill.bundle
digest="sha256:$(openssl dgst -sha256 -r "$package" | cut -d' ' -f1)"
manifest=$(jq -ce --arg hash "$digest" --argjson revision "$revision" \
 '.baseRevision=$revision | select(.resources[0].digest==$hash)' manifest.json)
plan=$(request plan --data-binary "$manifest")
jq -e '(.conflicts|length)==0 and (.requiredApprovals|length)==0' <<<"$plan" >/dev/null || {
  echo 'Resolve conflicts or use the review workflow in the guide.' >&2
  exit 1
}
key=$(jq -er .planId <<<"$plan")
if jq -e --arg hash "$digest" '.missingBlobs|index($hash)!=null' <<<"$plan" >/dev/null; then
  body=$(jq -cn --arg planId "$key" --arg digest "$digest" --arg content "$(openssl base64 -A -in "$package")" \
    '{planId:$planId,digest:$digest,content:$content}')
  request uploads --data-binary "$body" >/dev/null
fi
request apply -H "Idempotency-Key: $key" --data-binary "$(jq -c '{planId,manifestDigest,baseRevision}' <<<"$plan")"
echo
