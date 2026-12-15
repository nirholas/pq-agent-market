# pq-agent-market — agent ledger
Last run: 2026-12-14 · Status: done for now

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
  ignored; the blob test runs `python3 -I -B` so it no longer writes bytecode. (b1ef5b4)
- F3 · fork relayer (21a4a39): fork mode used anvil dev key 0 (0xf39F…2266), which on BSC
  mainnet carries an EIP-7702 delegation to a sweeper (eth_getCode = 0xef0100 8a67b5…408a),
  inherited by every fork. EntryPoint repayments and treasury funds sent to it could be swept.
  Fork mode now uses a key derived from a public label, funded with anvil_setBalance.
  `ensureRelayerReady` refuses, in every chain mode, a relayer whose address has code, so a
  delegated mainnet key is caught before it sends anything. Unit test in lib/chain.test.js.
  (Reported by the SEO session.)
- Contract fuzz and invariant suites: `contracts/test/PQPaymentChannel.invariant.t.sol`
  (solvency, conservation, claimed ≤ deposit, plus 4 fuzz properties) and
  `contracts/test/PQPaymentChannel.fuzz.t.sol` (exact increments, no replay or rollback,
  binding to payee, chain and deployment, payee redeems during close, withdraw retires old
  vouchers, top-up cancels close; handed off by the "10k+ changes strategy" session). Fixed a
  test bug in the handoff: under via-IR `block.chainid` was re-read after `vm.chainId()`.
- F4 · server hardening (this commit): security headers on every response, including a CSP
  that pins the client's inline importmap by sha256, `nosniff`, a referrer policy, COOP and a
  permissions policy. Per-client token-bucket limits (lib/rate-limit.js): /x402/* 30 burst +
  1/s, stream connects 10 + 0.2/s, other API 60 + 5/s. Proxy headers are believed only with
  `TRUST_PROXY=1` (set it behind the Cloudflare tunnel); the agents' loopback calls are exempt.
- F5 · buyer limits: the agents now refuse a 402 above AGENT_MAX_PRICE_USD (default $0.01) or
  naming any payee other than the one they meant to pay (stall owner or shop owner), before
  depositing or signing. `payingFetch` gains `expectPayTo`.
- F6 · lib/store.js: `PRAGMA busy_timeout = 5000`. A second writer on the market database (a
  script, a second instance) failed at once with "database is locked".
- F7 · server/settler.js: with the daily gas budget spent, every redemption waited "until
  tomorrow", even for a channel whose payer had called `startClose`. Such a payer can withdraw
  unredeemed funds when the one-day close delay ends. Closing channels are now redeemed
  regardless of budget, the minute sweep looks for closing channels as well as old ones, and
  the budget warning is sent once an hour per channel instead of every minute. Tests:
  server/settler.test.js (now part of `npm test`).
- a6bb4fe: the startup sweep no longer tries to settle old vouchers in dry mode (it surfaced
  as "settlement failed" after every dry restart). Test added.
- `.env.example`: every variable the server and scripts read, with defaults and which are
  required on mainnet; loads with `node --env-file=.env server/index.js` (parsing checked).
- Slither (src only, informational/optimization excluded): 5 results, all by design and
  recorded under Skipped.
- `TRUST_PROXY=1` added to the service env template; the pq-channel spec gains the buyer payee
  and price checks and a "Seller operations" section.
- By the "10k+ changes strategy" session (it stopped working here and asked to be recorded):
  c681689 setup.sh re-points every dependency link after a scratch wipe, installs npm into
  DEPS_DIR, pins forge-std v1.18.0. 6a259b9 buyer pins the voucher's EIP-712 channel, chain
  and asset to its own config; verify rejects malformed headers, signatures and totals as
  bad_header; lib/public-error.js keeps RPC URLs out of 500 bodies and stream errors; a bad
  %-escape is a 400; the SSE bus caps viewers at 1000 and drops slow readers. 2661bdd a
  seller can no longer inflate the buyer's running total through `lastAccepted`.
  Later: 72a8a9a mcp/ input patterns refuse odd-length hex and totals above uint256 (ToolError,
  regression test; the live Worker needs a redeploy). b81bba3 deploy/: env template has
  CONFIRM_MAINNET, restart limits, chown'd tree, data/ 0700, systemd sandboxing, sqlite
  backup steps. 2bef87e web dev server: a bad %-escape no longer crashes it; binds 127.0.0.1.
  2cd0968 no-WebGL fallback message. 3214fde 390px mobile layout.
- By the SEO session (distribution and presentation): 01e3873 README install, status and
  badges, CHANGELOG, issue forms, PR template, CODE_OF_CONDUCT, SUPPORT, CI workflow
  (SHA-pinned, contents: read), GEMINI/Copilot/Cursor pointers. 59f7d74 docs/launch/.
  9ea8192 + d553b80 /learn/ explainer with JSON-LD. 08c2e89 README.zh-CN.md.

- LICENSE: MIT (owner approved 2026-12-14 "complete everything"; matches the SPDX headers, the
  vendored verifier and pq-agent-wallets). `license` set in package.json, mcp/package.json and
  CITATION.cff. [1bb135]

- Ops 2026-12-14 (owner said "complete everything"): https://pq-agent-market.pages.dev/ deployed
  (every sitemap URL, /world/, llms.txt, .well-known files and og.jpg return 200; unknown paths 404)
  and set as the repo homepage; GitHub Discussions enabled; MCP Worker redeployed (version
  73c7ff5d), live check: oversized totals get the clear 422, digests still compute, OpenAPI
  reports 1.0.2, MCP initialize answers 200. Redeploys: Worker `npx wrangler deploy` with
  ~/.config/agent-api-kit/cloudflare-2.env; site as in scripts/build-site.mjs with
  ~/.config/forklift-simulator/cloudflare.env. [1bb135]

- 12-15 (backlog 3 + 4, handed over by the owner session), 9f194cf: the settler follows the
  channel's CloseStarted/Deposited/Withdrawn logs (a top-up cancels a close) instead of reading up
  to 50 channels a minute; it reads each open channel once at start or after SETTLE_LOG_MAX_LAG
  blocks, and reads again whenever getLogs fails. `GET /api/metrics` (Prometheus) for vouchers,
  redemptions by result, gas vs budget, unredeemed/closing channels, agents, 429s. 47/47 JS tests;
  dry-mode smoke 200 with the right content type. Also `scripts/check-links.mjs` (0 broken, 36 URLs).
- 12-15: both Pages sites redeployed so the GPC change (b7d1ab1 here, 37ca880 in wallets) is live:
  /.well-known/gpc.json 200 on both, the notice is on both homepages.

## Verified
- Baseline before changes: `npm test` 20/20 pass; `forge test` 8/8 pass (real ML-DSA-44
  signatures through FFI).
- After F1 and F2: `node --test lib/x402-pq.test.js` 7/7 pass; full `npm test` 29/29 after
  merging with the 10k session's security commits.
- F3 on a fresh BSC mainnet fork (anvil, publicnode, port 8745): deploy.js deployed all four
  contracts from the new relayer; fork-e2e.js passed (wallet + ERC-8004 id 425045 + approve
  6.57M gas, deposit 1.41M, three vouchers verified, replay refused, redeem 1.35M gas).
- F4/F5/F6: `npm test` 36/36. Dry server: `curl -I /` shows the CSP and headers. Behind a
  simulated tunnel (TRUST_PROXY=1, cf-connecting-ip), 60 quick /x402 calls from one client
  gave 42 × 402 and then 18 × 429 with retry-after: 1; another client and the agents were
  unaffected. Headless Chromium loaded the client under the CSP: 38 local, 7 three.ws and 13
  blob/data responses, all 200, with no CSP violations, page errors or failed requests.
- `forge test` channel suites: 8/8 edge fuzz (128 runs), 4/4 fuzz (256 runs), 3/3 invariants
  (64 runs × depth 40, 22 s; default depth took 20 min, so depth is capped inline).
- SEO session: static site check (one h1 per page, JSON-LD parses, no broken internal links),
  README links and anchors, live MCP endpoint answers tools/list (npm 1.0.1).

- Slither 0.11 on contracts/src: 5 results, triaged below; no contract change needed.
- F7: `node --test server/settler.test.js` 2/2.

## Failed
- Full 3D screenshots on this shared box: SwiftShader starves the page under load (screenshot
  timeouts, also seen by the 10k session). The 3D view was last checked visually on 2026-12-13
  (fork run). The CSP check above covers what changed.

## Skipped
- CI → the SEO session added a workflow (01e3873), but GitHub Actions is billing-locked on this
  account, so it won't run until billing is fixed. Tests were run locally instead.
- Slither results, by design: arbitrary-send-eth and calls-loop (the wallet's execute and
  executeBatch, callable only by the EntryPoint after an ML-DSA check); unused-return of
  Create2.deploy (address computed beforehand); missing zero-check on pkBlob (the factory always
  passes a deployed blob); timestamp in withdraw (one-day delay, block-time skew is
  irrelevant). Changing the contracts would also move the pinned CREATE2 addresses.
- `web/` XSS → audited every innerHTML sink (`web/ui.js`, `web/main.js`): all upstream and
  server text is escaped or set with `textContent`. Nothing to fix.

## Awaiting owner
- npm publish of `@nirholas/pq-agent-market` 1.0.2 (committed in 6a71229; npm still has 1.0.1).
  The permission classifier blocked `npm publish` from the agent, so run it yourself:
  `node scripts/pack-mcp.js && npm_config_cache=/tmp/npm-cache npm publish ./dist-npm --access public`.
  After the factory-address change in the backlog, publish 1.1.0 the same way.
- MCP Registry publish, after npm has 1.0.2 (server.json already points at it):
  `mcp-publisher login github && mcp-publisher publish` (interactive GitHub device login).
- Social preview upload (site/og.jpg; GitHub has no API for it), the listings in docs/launch/,
  and the Actions billing lock.
- Mainnet deployment of the shared contracts (about 0.00074 BNB):
  `MODE=mainnet RELAYER_KEY=0x… CONFIRM_MAINNET=yes node scripts/deploy.js`. Needs a funded BSC
  key (about 0.03 BNB plus USDC for agents).
- Running the market on mainnet: `deploy/README.md` (systemd unit + Cloudflare tunnel
  ingress). Needs `RELAYER_KEY`, a public `PUBLIC_URL`, and approval to use the Oracle VM.

## Backlog
Ranked by impact / effort.
1. **Before the mainnet deploy, decide on ERC-7739-style domain wrapping for
   `PQAgentAccount.isValidSignature`** (high impact, medium effort). Today a signature is
   checked against the raw hash, which is safe only because each key controls exactly one
   account. Wrapping binds signatures to the account. It changes the account bytecode, so
   the factory's CREATE2 addresses move, and the MCP server, site and tests that publish them
   would need updating. It's free now and impossible after deployment.
2. Key rotation or recovery for agent wallets (high, medium): a lost seed strands the wallet;
   today the only defence is the backup in deploy/README.md.
5. Switch verification to BSC's PQ precompile `0x71` once BEP-713 is live (high, medium):
   about 1.2M gas less per signature. Watch bnb-chain/bsc#3917.
6. Commit a Playwright screenshot script for the 3D view (low, low); run it on a quiet machine.
7. Persist per-agent `keySent` so a restart doesn't resend the 1,312-byte key once per seller
   (low, low).

## Ideas for other repos
- Launch kit drafts (posts, listings, copy) live in `docs/launch/` (SEO session).
