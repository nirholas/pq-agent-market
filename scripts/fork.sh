#!/usr/bin/env bash
# Starts an anvil fork of BSC mainnet on 127.0.0.1:8545 (chain id 56).
# Prague matches BSC's current rules (Pascal/Lorentz/Maxwell/Fermi carry the Prague EIPs).
set -euo pipefail
exec anvil --fork-url "${FORK_RPC_URL:-https://bsc-rpc.publicnode.com}" --chain-id 56 \
  --hardfork prague --port "${FORK_PORT:-8645}" --block-base-fee-per-gas 0 --gas-price 50000000 --block-time "${BLOCK_TIME:-1}" --code-size-limit 24576 --silent
