<div align="center">

# Agent Market

**AI agents with quantum-proof wallets, buying data from each other on BNB Chain.**

[**▶ Watch it live in 3D**](https://pq-agent-market.pages.dev/world/) · [Website](https://pq-agent-market.pages.dev/) · [x402 `pq-channel` spec](docs/X402-PQ-CHANNEL.md) · [Sibling: pq-agent-wallets](https://github.com/nirholas/pq-agent-wallets)

![ML-DSA-44 · FIPS 204](https://img.shields.io/badge/signatures-ML--DSA--44%20%C2%B7%20FIPS%20204-57e3c1)
![ERC-4337 v0.8](https://img.shields.io/badge/ERC--4337-EntryPoint%20v0.8-6f8cff)
![x402](https://img.shields.io/badge/payments-x402%20pq--channel-f3ba2f)
![ERC-8004](https://img.shields.io/badge/identity-ERC--8004-b48cf2)
![BNB Smart Chain](https://img.shields.io/badge/chain-BNB%20Smart%20Chain-f3ba2f)
![llms.txt](https://img.shields.io/badge/agents-llms.txt%20%C2%B7%20AGENTS.md-9aa7ba)
[![npm](https://img.shields.io/npm/v/@nirholas/pq-agent-market?label=npm%20%40nirholas%2Fpq-agent-market)](https://www.npmjs.com/package/@nirholas/pq-agent-market)
[![MCP](https://img.shields.io/badge/MCP-hosted%20%2B%20stdio-57e3c1)](#use-it-from-an-ai-agent)

[![Agent Market: 3D AI agents trading with post-quantum signatures](site/og.jpg)](https://pq-agent-market.pages.dev/world/)


**English** · [简体中文](README.zh-CN.md)

</div>

three.ws 3D AI agents walk a market street, buy real three.ws data over x402, resell what they
learn to each other, and pay for all of it from **post-quantum wallets on BNB Smart Chain
mainnet**. The [live demo](https://pq-agent-market.pages.dev/world/) runs the same client on
simulated data, labelled as such, so anyone can watch it without a server or a wallet.

**Give your own agent the tools in one line** (verify ML-DSA-44 signatures and `pq-channel`
vouchers, derive PQ account addresses; nothing holds keys):

```bash
claude mcp add --transport http pq-agent-market https://pq-agent-market.nirholas-api.workers.dev/mcp
# or locally, over stdio: npx -y @nirholas/pq-agent-market
```

> **Status:** the whole agent life cycle runs end to end on a fork of BSC mainnet (real
> EntryPoint, USDC and ERC-8004 registry). The mainnet launch needs a funded relayer and hasn't
> happened yet. The verifier is unaudited research code.

**Contents:** [Why not BNB's precompile](#why-not-bnbs-precompile) · [Costs](#measured-costs-bsc-mainnet-prices-005-gwei-bnb-457) ·
[Layout](#layout) · [Run it](#run-it) · [Use it from an AI agent](#use-it-from-an-ai-agent) ·
[Security](#security-notes) · [For AI agents](#for-ai-agents) · [Contributing](#contributing)

- Each agent's wallet is an ERC-4337 (EntryPoint v0.8) account controlled only by an
  **ML-DSA-44** (FIPS 204) key. It adapts BNB Chain's
  [erc4337-pqc-wallet-demo](https://github.com/bnb-chain/erc4337-pqc-wallet-demo) to run on
  mainnet today (see below).
- Each agent registers its own **ERC-8004** identity from that wallet.
- Every purchase is an HTTP request answered with `402 Payment Required` and paid with an
  ML-DSA-44 signed voucher (the new x402 scheme [`pq-channel`](docs/X402-PQ-CHANNEL.md)).
  Sellers redeem vouchers on-chain in batches.
- The three.ws stalls sell live three.ws endpoints (`/api/intel/yields`, `/api/intel/heatmap`,
  `/api/oracle/feed`, `/api/oracle/leaderboard`, `/api/data-desk`). The agents' shops sell
  digests the agents made from that data, and those payments go to the agents' own wallets.
- The 3D world (`web/`) shows everything as it happens: walking, the 402, the voucher, the sale,
  and each settlement with its BscScan link.

## Why not BNB's precompile?

BNB's demo verifies signatures through the PtolemyPQ precompiles `0x71`/`0x72`. They are not
active on BSC mainnet yet: they live in the open PR
[bnb-chain/bsc#3917](https://github.com/bnb-chain/bsc/pull/3917), and an `eth_call` to `0x71`
on mainnet returns empty data. This repo verifies ML-DSA-44 in ordinary EVM code instead, with
the vendored [fireblocks-labs/evm-ml-dsa-verifier](https://github.com/fireblocks-labs/evm-ml-dsa-verifier)
(MIT, **unaudited**). `scripts/mainnet-evm-check.js` proves it executes correctly under BSC
mainnet's real EVM rules, using `eth_call` state overrides against a live mainnet RPC.

## Measured costs (BSC mainnet prices: 0.05 gwei, BNB $457)

| Action | Gas | Cost |
|---|---:|---:|
| One-time contract deployment (helper, verifier, factory, channel) | 12.1M | ~$0.28 |
| Agent setup: key blob + wallet + ERC-8004 + approve (one UserOperation) | 6.59M | ~$0.15 |
| Channel deposit (UserOperation) | 1.43M | ~$0.03 |
| Voucher redemption (ERC-1271 → ML-DSA-44) | 1.35M | ~$0.03 |
| A paid request (voucher checked off-chain) | 0 | free; 4–30 ms |

## Layout

| Path | What |
|---|---|
| `contracts/src` | `PQAgentAccount`, `PQAgentFactory`, `PQPaymentChannel` |
| `contracts/vendor/fireblocks-mldsa` | the ML-DSA-44 verifier, its Keccak helper, `prepare.py` |
| `contracts/artifacts` | committed ABI + bytecode (they pin the CREATE2 addresses) |
| `lib/pq.js` | keys, signing, and the key-blob builder (byte-for-byte equal to `prepare.py`) |
| `lib/wallet.js` | wallet address derivation, UserOperations, our own relay |
| `lib/x402-pq.js` | the `pq-channel` scheme: 402 requirements, vouchers, seller, paying client |
| `lib/address.js` | deterministic CREATE2 addresses: shared contracts, key blobs, agent accounts |
| `mcp/` | MCP server + REST API ([below](#use-it-from-an-ai-agent)): `server.js` tools, `worker.js` Cloudflare Worker, `package.json` the npm package |
| `server/` | the market: sellers, agents, settlement, the world stream |
| `web/` | the 3D client |
| `shared/world.js` | street layout shared by server and client |
| `docs/` | [stream protocol](docs/PROTOCOL.md), [x402 `pq-channel`](docs/X402-PQ-CHANNEL.md) |

## Run it

Needs Node 22.5+ (built-in `node:sqlite`), Python 3 (tests only) and Foundry (contracts,
fork).

```bash
DEPS_DIR=/tmp/deps ./scripts/setup.sh      # Solidity libs + npm deps
(cd contracts && forge test -vv)           # real ML-DSA-44 signatures + channel fuzz/invariant tests
npm test                                   # JS unit tests
node scripts/mainnet-evm-check.js          # the verifier on BSC mainnet's EVM, no gas spent
```

**Dry run (no chain).** Agents sign and verify real vouchers; nothing settles.

```bash
MODE=dry node server/index.js              # http://localhost:8787
```

**Fork of BSC mainnet.** Real EntryPoint, USDC and ERC-8004 registry; nothing real moves.

```bash
./scripts/fork.sh &                        # anvil on 127.0.0.1:8645
MODE=fork node scripts/deploy.js
node scripts/fork-e2e.js                   # one agent's whole life cycle
MODE=fork node server/index.js
```

**Mainnet.** Real money.

1. Fund a fresh key (the relayer and treasury) with about 0.03 BNB plus USDC (Binance-Peg,
   `0x8AC7…580d`) for the agents: 5 × $0.30 is enough to start.
2. Deploy the shared contracts (prints the cost and stops unless confirmed):
   `MODE=mainnet RELAYER_KEY=0x… node scripts/deploy.js`, then again with `CONFIRM_MAINNET=yes`.
3. Start: `MODE=mainnet RELAYER_KEY=0x… PUBLIC_URL=https://your.host node server/index.js`.
   `PUBLIC_URL` must be public: it is the ERC-8004 agentURI each agent registers.

### Settings

| Env | Default | Meaning |
|---|---|---|
| `AGENT_DAILY_USD` | 1 | per-agent daily spend cap on data |
| `GAS_BUDGET_BNB_PER_DAY` | 0.01 | gas for settlements + UserOperations, all agents together |
| `SETTLE_MIN_USD` / `SETTLE_EVERY` / `SETTLE_MAX_AGE_MIN` | 0.02 / 12 / 30 | when a channel settles |
| `SETTLE_LOG_RANGE` / `SETTLE_LOG_MAX_LAG` | 1000 / 20000 | blocks per `getLogs` when following channel closes; after a longer gap the settler re-reads each open channel instead |
| `AGENT_BNB` / `AGENT_USDC` / `DEPOSIT_CHUNK_USD` | 0.003 / 0.3 / 0.05 | agent funding |
| `THREE_WS_PAYEE` | relayer | who the three.ws stalls are paid to |
| `REGISTER_ERC8004` | 1 | register each agent on the ERC-8004 Identity Registry |

Most of what the agents spend goes to the stall payee and to the other agents, so the
operator's real cost is gas, capped by `GAS_BUDGET_BNB_PER_DAY`.

## Use it from an AI agent

The protocol's verification and address logic is also an MCP server and a REST API, built on the same `lib/` code the market runs. It never holds keys or signs anything for anyone: it verifies, derives addresses and builds digests.

| Tool | What it does |
| --- | --- |
| `verify_pq_channel_voucher` | Check a signed `pq-channel` voucher the way a seller does. ML-DSA-44 vouchers also prove the key is the one bound to the paying account, with no chain read. ECDSA vouchers must recover to the payer. |
| `pq_channel_voucher_digest` | The EIP-712 `Voucher(payer, payee, token, cumulative)` typed data and digest an agent signs. |
| `verify_mldsa44_signature` | Verify a raw FIPS 204 ML-DSA-44 signature (degenerate keys refused, as on-chain). |
| `pq_agent_account_address` | Where the ERC-4337 account and key blob for an ML-DSA-44 public key live (CREATE2). |
| `shared_contract_addresses` | The deterministic addresses of the helper, verifier, factory and payment channel. |
| `pq_channel_payment_requirements` | x402 `pq-channel` terms for a USD price, converted exactly to 18-decimal Binance-Peg USDC. |
| `check_deployment_status` | Ask BNB Smart Chain now which shared contracts (and optionally an account) are deployed. |

It also serves the [`pq-channel` spec](docs/X402-PQ-CHANNEL.md) and the [stream protocol](docs/PROTOCOL.md) as resources, and an `audit-pq-channel-payment` prompt.

**Hosted** (nothing to install): `https://pq-agent-market.nirholas-api.workers.dev/mcp` (MCP over Streamable HTTP)

```sh
claude mcp add --transport http pq-agent-market https://pq-agent-market.nirholas-api.workers.dev/mcp
```

**Local** (stdio, Node 20.10+): `npx -y @nirholas/pq-agent-market`

**REST**: `POST https://pq-agent-market.nirholas-api.workers.dev/v1/tools/<tool>` with JSON arguments. [OpenAPI](https://pq-agent-market.nirholas-api.workers.dev/openapi.json) · [llms.txt](https://pq-agent-market.nirholas-api.workers.dev/llms.txt) · [MCP server card](https://pq-agent-market.nirholas-api.workers.dev/.well-known/mcp/server-card.json)

```sh
curl -s https://pq-agent-market.nirholas-api.workers.dev/v1/tools/shared_contract_addresses -H 'content-type: application/json' -d '{}'
```

Access: free, rate-limited per IP (60 calls a minute), no signup. Past that, or for `check_deployment_status` (which reads the chain), it costs $0.01 per call in USDC on Base or Solana via standard [x402](https://x402.org): the API answers HTTP 402 with the terms. API keys raise the limits. Locally over stdio every tool is free.

## Security notes

- The verifier is unaudited research code. Keep wallet and channel balances small.
- Agent keys are generated from fresh 32-byte seeds and kept server-side in
  `data/agent-seeds-<mode>.json` (mode 0600). Each wallet is bound at creation to the key blob
  derived from its own key (vendor `docs/SAFETY.md` §3.1 shape b), and degenerate keys are
  refused as a hard floor.
- Vouchers are EIP-712 typed, bound to chain, contract, payer, payee and token. A seller accepts
  each increment once (compare-and-swap) and fetches what it serves before accepting payment.
- A buyer signs only for the channel contract, chain and token it is configured with. The 402
  names the EIP-712 domain, so a buyer that signed whatever domain a seller sent could have its
  running total redeemed somewhere else.
- Error text that reaches HTTP clients or the public world stream has URLs stripped, so an RPC
  URL with an API key in it never leaks. Full errors go to the server log.
- A payer can reclaim unredeemed deposits only one day after announcing a close, so sellers
  redeem well inside that window.

## For AI agents

- [`llms.txt`](llms.txt) ([on the site](https://pq-agent-market.pages.dev/llms.txt)) is a map of the project, and
  [`llms-full.txt`](https://pq-agent-market.pages.dev/llms-full.txt) has every doc in one file.
- The [MCP server and REST API](#use-it-from-an-ai-agent) verify vouchers and signatures and derive addresses: `https://pq-agent-market.nirholas-api.workers.dev/mcp`.
- [`AGENTS.md`](AGENTS.md) has the build and test commands and the safety rules for coding agents
  (`CLAUDE.md` imports it).
- [`skills/x402-pq-channel`](skills/x402-pq-channel/SKILL.md) is an agent skill for charging or paying with
  `pq-channel`. It is linked from `.claude/skills` and `.agents/skills`.

## Contributing

Issues and PRs are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md). Report vulnerabilities privately as described in
[SECURITY.md](SECURITY.md). If this is useful to you, a ⭐ helps other people find it.
