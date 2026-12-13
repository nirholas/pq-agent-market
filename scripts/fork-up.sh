#!/usr/bin/env bash
# One command for a full local run against a fresh fork of BSC mainnet:
# starts anvil, deploys the contracts, and starts the market server.
# Forks age out of public RPC history after ~30 min; just re-run this.
set -euo pipefail
cd "$(dirname "$0")/.."
FORK_PORT="${FORK_PORT:-8645}" ./scripts/fork.sh &
ANVIL=$!
trap 'kill $ANVIL 2>/dev/null' EXIT
until curl -s -m 2 -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}' "http://127.0.0.1:${FORK_PORT:-8645}" >/dev/null; do sleep 1; done
rm -f data/market-fork.sqlite* data/deployments-fork-56.json
MODE=fork node scripts/deploy.js >/dev/null
MODE=fork node server/index.js
