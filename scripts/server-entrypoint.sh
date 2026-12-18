#!/bin/sh
# The image build selects the entrypoint. Never infer it from the working directory.
set -eu
if [ -x /app/bin/agentes-server ]; then
  exec /app/bin/agentes-server "$@"
fi
exec bun /app/apps/server/src/main.ts "$@"
