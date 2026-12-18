#!/usr/bin/env bash
# From the repo root. Prints one JSON sample per round. Never use the caller's database.
set -euo pipefail
umask 077
d=$(mktemp -d)
pg=
cleanup() {
  if [[ -n "$pg" ]]; then docker rm -fv "$pg" >/dev/null; fi
  rm -rf -- "$d"
}
trap cleanup EXIT
password=$(openssl rand -hex 24)
image=$(awk '/image: pgvector\/pgvector:/ {print $2; exit}' docker-compose.yml)
pg=$(docker run --rm -d -p 127.0.0.1::5432 -e POSTGRES_PASSWORD="$password" "$image")
export DATABASE_URL
DATABASE_URL="postgres://postgres:$password@$(docker port "$pg" 5432)/bench"
AGENTES_SECRET=$(openssl rand -hex 32)
export AGENTES_SECRET TELEMETRY=off FILES_DIR="$d/files" HOST=127.0.0.1 PORT=38477
export PUBLIC_URL="http://$HOST:$PORT" DO_NOT_TRACK=1 BUN_ENABLE_CRASH_REPORTING=0
bun -e '
  const {compiler,compileArgs}=await import("./scripts/compile-aot.ts");
  const dir=process.argv[1];
  const bun=await compiler(dir,"bun-linux-x64-baseline");
  const run=Bun.spawnSync([bun,"compile","--no-script",...compileArgs(process.cwd(),"server",dir+"/server")],{stdout:"inherit",stderr:"inherit"});
  if(!run.success)process.exit(1);
' "$d" >&2
docker exec "$pg" pg_isready -U postgres >&2
docker exec "$pg" createdb -U postgres trial
DATABASE_URL="${DATABASE_URL%/*}/trial" "$d/server" migrate >&2
for mode in stable aot jit jit aot stable aot jit stable; do
  docker exec "$pg" createdb -U postgres -T trial bench
  bun scripts/bench-runtime.ts "$mode" "${1:-18}" "$d" "${2:-0}"
  docker exec "$pg" dropdb -U postgres bench
done
