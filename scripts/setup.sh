#!/usr/bin/env bash
# Fetch the pinned Solidity libraries and JS deps. Set DEPS_DIR to keep them off a small disk:
# node_modules and Foundry's lib/out/cache then live there and are symlinked into the repo.
# Safe to re-run, including after DEPS_DIR was wiped (the old symlinks dangle and get re-pointed).
set -euo pipefail
cd "$(dirname "$0")/.."
DEPS_DIR="${DEPS_DIR:-$PWD/.deps}"
mkdir -p "$DEPS_DIR/forge-lib" "$DEPS_DIR/forge-out" "$DEPS_DIR/forge-cache" "$DEPS_DIR/node_modules"

# Point $2 at $1 unless $2 is a real directory. `-e` is false for a dangling symlink, so test -L too.
link() {
	if [ -L "$2" ] || [ ! -e "$2" ]; then ln -sfn "$1" "$2"; fi
}
link "$DEPS_DIR/forge-lib" contracts/lib
link "$DEPS_DIR/forge-out" contracts/out
link "$DEPS_DIR/forge-cache" contracts/cache
link "$DEPS_DIR/node_modules" node_modules

clone() { [ -d "contracts/lib/$1" ] || git clone -q --depth 1 --branch "$3" "$2" "contracts/lib/$1"; }
clone forge-std https://github.com/foundry-rs/forge-std.git v1.18.0
clone openzeppelin-contracts https://github.com/OpenZeppelin/openzeppelin-contracts.git v5.4.0
clone account-abstraction https://github.com/eth-infinitism/account-abstraction.git v0.8.0

# npm ci deletes node_modules before installing; a symlinked node_modules would be replaced by a
# real directory on the small disk, so install into DEPS_DIR and keep the link.
if [ -L node_modules ]; then
	cp package.json package-lock.json "$DEPS_DIR/"
	(cd "$DEPS_DIR" && npm ci --no-audit --no-fund)
else
	npm ci --no-audit --no-fund
fi
