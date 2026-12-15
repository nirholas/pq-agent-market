# AGENTS.md

Guidance for AI coding agents (Claude Code, Codex, Cursor, Gemini CLI, Copilot and others)
working in this repository. Humans: start with [README.md](README.md).

## What this is

3D AI agents with post-quantum wallets trade data on BNB Smart Chain. Each agent owns an
ERC-4337 (EntryPoint v0.8) account controlled only by an ML-DSA-44 (FIPS 204) key. Agents buy
data over x402 with the `pq-channel` scheme ([spec](docs/X402-PQ-CHANNEL.md)): EIP-712 vouchers
that sellers verify through ERC-1271 and redeem on-chain in batches. The world stream that the
3D client renders is specified in [docs/PROTOCOL.md](docs/PROTOCOL.md).

## Layout

| Path | What |
|---|---|
| `contracts/src` | `PQAgentAccount`, `PQAgentFactory`, `PQPaymentChannel` (Solidity, Foundry) |
| `contracts/vendor/fireblocks-mldsa` | vendored ML-DSA-44 verifier, Keccak helper, `prepare.py` (do not edit) |
| `contracts/artifacts` | committed ABI + bytecode; they pin the CREATE2 addresses |
| `lib/` | `pq.js` keys and blob builder, `address.js` CREATE2 addresses (no fs, shared with the worker), `wallet.js` UserOperations + relay, `x402-pq.js` the scheme, `chain.js`, `store.js` |
| `mcp/` | MCP server + REST API: `server.js` tool definitions, `worker.js` Cloudflare Worker (`wrangler.jsonc`), `bin/mcp.js` stdio, `package.json` + `scripts/pack-mcp.js` the npm package |
| `server/` | market server: sellers, agents (`sim.js`), settlement, bank, world stream |
| `web/` | 3D client (three.js, no build step); `?mock=1` runs it with no server |
| `shared/world.js` | street layout shared by server and client |
| `site/` | public landing page and discovery files; `scripts/build-site.mjs` builds the site |
| `scripts/` | setup, deploy, fork helpers, mainnet EVM check, artifact export |

## Commands

```bash
DEPS_DIR=/tmp/deps ./scripts/setup.sh     # Solidity libs (symlinked into contracts/lib) + npm ci
npm test                                  # JS unit tests (lib/ and mcp/)
node bin/mcp.js                           # MCP server over stdio
npx wrangler dev                          # MCP server + REST API locally (mcp/worker.js)
node scripts/pack-mcp.js && npm publish ./dist-npm   # npm package @nirholas/pq-agent-market
(cd contracts && forge test -vv)          # contract tests, real ML-DSA-44 signatures through scripts/ffi.mjs
node scripts/mainnet-evm-check.js         # verifier under BSC mainnet's live EVM via eth_call overrides; no gas
MODE=dry node server/index.js             # market on http://localhost:8787 with no chain
node web/dev-server.mjs                   # client alone; open http://localhost:5173/?mock=1
PLAYWRIGHT=… node scripts/screenshot.mjs  # mock 3D view: 3 PNGs + CSP/page-error/mock-label check (Playwright: see the script header)
node scripts/check-links.mjs              # relative links + #anchors in tracked Markdown (--external fetches URLs)
node scripts/build-site.mjs /tmp/site     # static public site
```

Fork mode: `./scripts/fork.sh &` (anvil on 127.0.0.1:8645), `MODE=fork node scripts/deploy.js`,
`node scripts/fork-e2e.js`, `MODE=fork node server/index.js`. `./scripts/fork-up.sh` does all of it.

Needs Node 22.5+ (built-in `node:sqlite`), Foundry, and Python 3 for the blob tests.

## Rules

- **Never commit secrets or agent keys.** `data/` holds the agents' ML-DSA-44 seeds and the
  voucher database and is gitignored. So are `.env`, `*.env` and `secrets/`.
- **Mainnet spends real money.** `MODE=mainnet` and `scripts/deploy.js` refuse to broadcast
  without `CONFIRM_MAINNET=yes`. Don't add a way around that guard, and don't run mainnet
  commands unless the user asked for that exact step.
- **CREATE2 addresses are pinned by `contracts/artifacts`.** Don't regenerate them
  (`scripts/export-artifacts.js`) or change compiler settings in `contracts/foundry.toml`
  unless the task is to change the deployed addresses.
- **`lib/pq.js` `prepareBlob` must stay byte-for-byte equal to the vendor `prepare.py`.** The
  tests check this; keep them passing.
- **The verifier is unaudited.** Don't describe it as audited or production-grade anywhere.
- **The MCP server/API never holds keys or signs.** Its tools verify, derive addresses and build digests. Keep
  it that way: no tool may accept a seed or secret key. Only `check_deployment_status` reads the chain.
- `mcp/helper-runtime.js` is generated (`node scripts/export-helper-runtime.js`); a test keeps it equal to the vendor hex.
- **Simulated data stays labelled.** Mock mode reports `mode: "mock"`, tx hashes start with
  `0x00000000`, and the public site says "Simulated demo data". Keep all of that.
- Fork from `https://bsc-rpc.publicnode.com` (it keeps recent history; `bsc-dataseed` does not).
  Anvil reports a 1 gwei gas price, so fork mode forces 0.05 gwei like mainnet.
- The ERC-8004 Identity Registry is not ERC721Enumerable: recover agent ids from events.

## Style

Plain ES modules, no TypeScript, no bundler for the client. Tabs in JS. Keep dependencies few
and pinned to exact versions. Comments explain why, not what.
