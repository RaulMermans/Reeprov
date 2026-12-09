#!/bin/sh
set -eu

# Ordinary Docker / Compose deployments keep the existing private behavior.
# Cloud Run supplies K_SERVICE. A credential-free Cloud Run deployment is a
# synthetic read-only portfolio demo, not an unlocked self-hosted instance.
deployment="${REEPROV_DEPLOYMENT:-auto}"
case "$deployment" in
  auto)
    if [ -n "${K_SERVICE:-}" ] && [ -z "${REEPROV_ACCESS_KEY:-}${REEPROV_INGEST_KEY:-}${AGENTPULSE_ACCESS_KEY:-}${AGENTPULSE_INGEST_KEY:-}${DATABASE_URL:-}" ]; then
      deployment=demo
    else
      deployment=private
    fi
    ;;
  demo|private) ;;
  *) echo "Invalid REEPROV_DEPLOYMENT; expected auto, demo or private" >&2; exit 1 ;;
esac

if [ "$deployment" = demo ]; then
  export REEPROV_HOSTED_DEMO=1
  exec node scripts/cloud-demo-server.mjs
fi

export REEPROV_HOSTED_DEMO=0
export REEPROV_MODE=self_hosted
exec node .next/standalone/server.js
