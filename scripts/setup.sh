#!/usr/bin/env bash
# Fetch the pinned Solidity libraries and JS deps. Set DEPS_DIR to keep them off a small disk.
set -euo pipefail
cd "$(dirname "$0")/.."
DEPS_DIR="${DEPS_DIR:-$PWD/.deps}"
mkdir -p "$DEPS_DIR/forge-lib" "$DEPS_DIR/node_modules"
[ -e contracts/lib ] || ln -s "$DEPS_DIR/forge-lib" contracts/lib
clone() { [ -d "contracts/lib/$1" ] || git clone -q --depth 1 --branch "$3" "$2" "contracts/lib/$1"; }
clone forge-std https://github.com/foundry-rs/forge-std.git master
clone openzeppelin-contracts https://github.com/OpenZeppelin/openzeppelin-contracts.git v5.4.0
clone account-abstraction https://github.com/eth-infinitism/account-abstraction.git v0.8.0
npm ci --no-audit --no-fund
