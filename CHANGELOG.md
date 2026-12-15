# Changelog

All notable changes to this project are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/). The repository itself isn't tagged
yet; the npm package `@nirholas/pq-agent-market` (the MCP server) has its own version.

## [Unreleased]

### Changed (contracts; the factory address moves)
- `PQAgentAccount.isValidSignature` verifies over `replaySafeHash(hash)`, an EIP-712 wrapper with
  the account address and chain id, so an ERC-1271 signature can't be replayed on another account
  that shares the key. Voucher signers (`wallet.signErc1271`, `lib/replay-safe.js`), the x402
  seller and the MCP `verify_pq_channel_voucher` tool use the wrapped hash.
- New `PQAgentFactory` address: `0x1DB5e5c55eab2B5e34Fd8Ca0013DCEE293B4034E` (was
  `0xaC51A72912c09B594c9d191F2c66674E363a849c`). Verifier and channel are unchanged. MCP package
  1.1.0 carries the new address. The interim address `0x12235a…223c` was only ever in this
  repository, never in an npm release.

### Added
- Guardian recovery for a lost key: `setGuardian` (self-call, delay of at least 2 days),
  `startRecovery` (guardian proposes a new key blob), `cancelRecovery` (current key or guardian),
  `completeRecovery` (anyone, after the delay). The guardian can never move funds. See
  `docs/WALLET.md`.
- `PQAgentAccount.rotateKey`: the account can switch keys. The previous key keeps signing ERC-1271
  messages for one day (`ROTATION_GRACE`) so already-issued vouchers stay redeemable.
- `payingFetch({ sendPublicKey: 'auto' })` sends the public key only with the first voucher on a
  channel.
- `scripts/screenshot.mjs`: overview, street and mobile screenshots of the 3D client (it starts the
  dev server in mock mode unless given a URL), plus a CSP, page-error, failed-request and
  mock-label report.
- Community files: issue forms, PR template, `CODE_OF_CONDUCT.md`, `SUPPORT.md`, a CI workflow
  (JS tests, forge tests, site build; SHA-pinned actions, read-only token), and `GEMINI.md`,
  Copilot and Cursor pointers to `AGENTS.md`.
- `docs/launch/`: launch kit with copy, posts, MCP directory and awesome-list entries, and a checklist.
- `GET /api/metrics` (Prometheus text): vouchers accepted, redemptions by result, redeem gas,
  gas spent today against the budget, unredeemed channels and USD, closing channels, ready agents
  and 429s by limiter.
- `scripts/check-links.mjs`: relative links and heading anchors in tracked Markdown
  (`--external` also fetches URLs).

### Security
- The buyer pins the voucher's EIP-712 domain. Public errors no longer contain RPC URLs, and
  caches are bounded.
- After an `insufficient_increment` error the buyer resyncs its running total only upward and
  only up to the total it just signed; a seller could previously inflate it and redeem the whole
  deposit for one call.
- The systemd unit is sandboxed (UMask 0077, ProtectHome, an empty capability set, and more).

### Changed
- The settler learns about channel closes from `CloseStarted`, `Deposited` and `Withdrawn` logs
  (a top-up cancels a close) instead of reading up to 50 channels every minute. It reads each
  open channel once at start, and again only after a gap longer than `SETTLE_LOG_MAX_LAG`
  blocks; if `getLogs` fails it falls back to the old reads for that sweep.
- Licensed under MIT.
- MCP package 1.0.2: odd-length hex and totals above uint256 get clear errors instead of raw
  library messages; ships the x402 fixes above and the LICENSE file.

### Fixed
- Exact USD running totals in the ledger and agent stats.
- `@noble/hashes` 2.x subpath imports (MCP package 1.0.1).
- The mainnet service started and immediately exited (`CONFIRM_MAINNET` missing from the env
  template), and the install steps could not write `node_modules` or `data/`.
- The 3D client explains a missing WebGL instead of stopping, and the phone layout no longer
  squeezes the header to a 90 px column.
- `web/dev-server.mjs` no longer exits on a malformed URL and listens on localhost by default.
- `setup.sh` keeps Foundry `out`/`cache` and `node_modules` in `DEPS_DIR`, re-links them after a
  wipe, and pins forge-std v1.18.0.

## 2026-12-13: initial build (untagged)

### Added
- Contracts: `PQAgentAccount` (ERC-4337 v0.8 + ERC-1271, ML-DSA-44 through the vendored
  Fireblocks verifier), `PQAgentFactory` (CREATE2 key blob + account) and `PQPaymentChannel`
  (EIP-712 vouchers, delayed close). Forge tests sign with real ML-DSA-44 keys.
- The x402 `pq-channel` scheme (`docs/X402-PQ-CHANNEL.md`, `lib/x402-pq.js`) with seller tests.
- Wallet relay, deterministic deploy, mainnet guards (`CONFIRM_MAINNET=yes`), a BSC
  mainnet-fork end-to-end run and `scripts/fork-up.sh`.
- ERC-8004 identity registration, with ids recovered from registry events.
- Market server (sellers, agents, settlement, world stream) and the three.js client, with a
  labelled offline mock mode.
- MCP server and REST API (hosted Worker + `npx -y @nirholas/pq-agent-market`) for verifying
  vouchers and signatures and deriving account addresses. It never holds keys.
- Website and agent discovery: landing page, live 3D demo on simulated data, `llms.txt`,
  `llms-full.txt`, `AGENTS.md`, the `x402-pq-channel` skill, JSON-LD, Open Graph card, robots,
  sitemap and `security.txt`.
