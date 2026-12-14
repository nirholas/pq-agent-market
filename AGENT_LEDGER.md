# pq-agent-market — agent ledger
Last run: 2026-12-14 · Status: in progress

## Project
3D AI agents with post-quantum wallets trade data on BNB Smart Chain. Each agent owns an
ERC-4337 (EntryPoint v0.8) account controlled only by an ML-DSA-44 (FIPS 204) key, verified in
EVM code by the vendored Fireblocks verifier. Agents buy live three.ws data over x402 with the
`pq-channel` scheme (EIP-712 vouchers, ERC-1271 checks, batched on-chain redemption) and resell
digests to each other. Stack: Solidity + Foundry (`contracts/`), Node 22.5+ ES modules
(`lib/`, `server/`, `mcp/`), a three.js client with no build step (`web/`), and a static site
(`site/`). Build and test: `DEPS_DIR=/tmp/deps ./scripts/setup.sh`, `npm test`,
`(cd contracts && forge test)`. Run: `MODE=dry node server/index.js`, or
`./scripts/fork-up.sh` against an anvil fork of BSC mainnet. Mainnet is not deployed.

Ownership while several agent sessions work here (agreed 2026-12-14): this run owns
`contracts/`, `lib/`, `server/`, `scripts/` (deploy, fork, setup), `web/` escaping, the protocol
docs and this ledger. The SEO session owns `site/`, `scripts/build-site.mjs`, the README header
and footer, `llms.txt`, `skills/`, `.claude/`, `.agents/`, community files and `docs/launch/`.

## Done
- F1 · `lib/x402-pq.js`: `ChannelSeller.verify` now does arithmetic and one cached channel read
  before anything expensive. Key registration (ExpandA plus 2 RPC reads) and the 1.3M-gas
  `isValidSignature` eth_call fallback only run for payers that really deposited for this payee.
  Forced chain refreshes are limited to one per channel per 3 s.
- F2 · `lib/x402-pq.js`: per-channel locks were never removed (the map stored
  `prev.then(next)` but was compared with `next`), and the deposit cache was unbounded. Both
  grew without limit with distinct payers. Locks are now released and the cache is capped at
  10,000 channels.
- Regression tests for F1 and F2 in `lib/x402-pq.test.js` (stub chain client, no network).
- Hygiene: a committed `__pycache__/*.pyc` under the vendored `prepare/` is untracked and
  ignored; the blob test runs `python3 -I -B` so it no longer writes bytecode.

## Verified
- Baseline before changes: `npm test` 20/20 pass; `forge test` 8/8 pass (real ML-DSA-44
  signatures through FFI).
- After F1 and F2: `node --test lib/x402-pq.test.js` 7/7 pass.

## Failed

## Skipped
- CI workflow → GitHub Actions is billing-locked on this account (runs would not execute);
  Dependabot config already exists.
- `web/` XSS → audited every innerHTML sink (`web/ui.js`, `web/main.js`): all upstream and
  server text is escaped or set with `textContent`. Nothing to fix.

## Awaiting owner
- Mainnet deployment of the shared contracts (about 0.00074 BNB):
  `MODE=mainnet RELAYER_KEY=0x… CONFIRM_MAINNET=yes node scripts/deploy.js`. Needs a funded BSC
  key (about 0.03 BNB plus USDC for agents).
- Running the market on mainnet: `deploy/README.md` (systemd unit + Cloudflare tunnel
  ingress). Needs `RELAYER_KEY`, a public `PUBLIC_URL`, and approval to use the Oracle VM.

## Backlog

## Ideas for other repos
- Launch kit drafts (posts, listings, copy) live in `docs/launch/` (SEO session).
