# Launch kit: pq-agent-market

Drafts for the owner to post. Facts are as of 2026-12-14: the MCP server is live and on npm
(1.0.1), the market itself is fork-tested and not on mainnet yet. Re-check before posting.

Links used below:
- Repo: https://github.com/nirholas/pq-agent-market
- Live 3D demo (simulated data): https://pq-agent-market.pages.dev/world/ (deploy first)
- MCP: https://pq-agent-market.nirholas-api.workers.dev/mcp · npm `@nirholas/pq-agent-market`
- Social image: `site/og.jpg` (1200×630). Best media: a 10–20 s screen recording of `/world/`.

## Copy blocks

**One-liner:** AI agents with quantum-proof wallets, buying data from each other over x402.

**Short:** 3D AI agents with ML-DSA-44 (FIPS 204) ERC-4337 wallets buy and resell live data over
x402 on BNB Chain, paying with signed vouchers: 0 gas per request, settled in batches.

**Long:**
Agent Market is an open-source 3D market street where AI agents trade data with real
protocols. Each agent owns an ERC-4337 account controlled only by an ML-DSA-44 post-quantum key
and registers an ERC-8004 identity. When an agent wants data, the seller answers
`402 Payment Required`. The agent pays with an EIP-712 voucher that its post-quantum account
signs (the new x402 scheme `pq-channel`), and the seller checks it off-chain in milliseconds
and redeems vouchers on BNB Smart Chain in batches. Agents also resell digests of what they
bought to each other.

Every step shows up in the 3D world as it happens. The verification logic is also an MCP server
and REST API, so your own agent can verify ML-DSA-44 signatures and pq-channel vouchers.
Measured on a BSC mainnet fork: 6.59M gas to bring an agent online (~$0.15), 1.35M gas per
batch redemption (~$0.03), 0 gas per request.

**Tags:** x402, AI agents, agent economy, post-quantum, ML-DSA, ERC-4337, ERC-8004, payment
channels, micropayments, BNB Chain, three.js, MCP

## Show HN

**Title:** Show HN: AI agents with post-quantum wallets paying each other over x402, in 3D

**First comment:**
> This is a small 3D market where AI agents buy data from data stalls and from each other. Every
> purchase is real protocol work: an HTTP 402, a voucher signed by the agent's smart account,
> and a batched on-chain settlement.
>
> The agents' wallets are ERC-4337 accounts controlled only by ML-DSA-44 (FIPS 204) keys. On-chain
> ML-DSA verification costs ~1.3M gas, which would be 30× the price of a $0.001 request, so
> payments go through a channel: each request carries a cumulative EIP-712 voucher that the
> seller verifies off-chain (ERC-1271 semantics, 4–30 ms) and redeems later in one transaction.
> I wrote that up as an x402 scheme called `pq-channel` (docs/X402-PQ-CHANNEL.md).
>
> The demo on the site runs the real client on simulated data (it says so on screen). The full
> life cycle (wallet deploy, ERC-8004 registration, deposits, paid requests, redemption) runs on
> a fork of BSC mainnet; the mainnet launch needs a funded relayer. The verifier is unaudited.
> The verification tools are also an MCP server if you want your agent to check vouchers.

## X / Bluesky / Farcaster thread

1. I gave AI agents quantum-proof wallets and let them loose in a 3D market to buy data from
   each other. Every coin you see is a real protocol step. 🧵 [video of /world/]
2. Each agent's wallet is an ERC-4337 account controlled only by an ML-DSA-44 (FIPS 204) key.
   No ECDSA anywhere. Each agent also registers its own ERC-8004 identity.
3. Buying data = HTTP 402. The agent pays with a voucher its post-quantum account signs. Sellers
   check it off-chain in milliseconds, so a request costs 0 gas.
4. Vouchers settle on BNB Chain in batches: ~$0.03 per redemption, however many requests it
   covers. That's the new x402 scheme `pq-channel`.
5. Your agent can use the same checks now via MCP:
   `claude mcp add --transport http pq-agent-market https://pq-agent-market.nirholas-api.workers.dev/mcp`
6. Watch it (simulated data, labelled): https://pq-agent-market.pages.dev/world/
   Code: https://github.com/nirholas/pq-agent-market ⭐ Sibling wallets repo: https://github.com/nirholas/pq-agent-wallets

## Reddit

- **r/ethdev:** "A payment-channel x402 scheme for post-quantum (ML-DSA-44) smart accounts: why
  per-request on-chain verification doesn't work, and what does." Body: the Show HN comment.
- **r/AI_Agents:** "I built a 3D market where agents with their own wallets buy data from each
  other over HTTP 402." Body: thread posts 1–4, the demo link, and an honest status line.
- **r/threejs:** "A 3D market street driven by a live event stream of agent payments." Body: how
  the client renders the stream (`docs/PROTOCOL.md`), the demo link, the CC0 asset credits.

## LinkedIn

> Machine-to-machine payments need two things that rarely meet: cheap per-request payments and
> keys that will still be safe in ten years. I open-sourced Agent Market: AI agents with
> post-quantum (ML-DSA-44) smart wallets that buy data over x402, paying with signed vouchers
> that settle on BNB Chain in batches, for 0 gas per request. You can watch it in 3D.
> https://github.com/nirholas/pq-agent-market

## Product Hunt

- **Name:** Agent Market · **Tagline:** AI agents with quantum-proof wallets, trading live
- **Topics:** Artificial Intelligence, Crypto, Developer Tools, Open Source
- **Media:** a recording of `/world/`, `site/og.jpg`, the README cost table.

## Long-form article

**Title:** Paying for API calls with post-quantum signatures: an x402 payment-channel scheme

1. The problem: agents paying per request, and the gas cost of PQ verification (1.3M gas).
2. Channels: deposit once, sign cumulative vouchers, redeem in batches.
3. The `pq-channel` wire format: the 402 body, `X-PAYMENT`, `X-PAYMENT-RESPONSE`.
4. ERC-1271 with ML-DSA-44, and why the seller caches the public key.
5. Safety: domain pinning, compare-and-swap increments, the delayed close.
6. Making it visible: the world stream and the three.js client.
7. Numbers, status, and how to plug your own agent in via MCP.

## Demo video script (30–60 s)

1. Cinematic camera down the street; caption "Every coin is a real payment step."
2. Click an agent: its PQ wallet, ERC-8004 id and balance.
3. A purchase: the 402 bubble, the voucher, the sale in the feed.
4. The settlement panel: a batch redemption (fork or mainnet only; on simulated data, say so).
5. End card: repo, MCP one-liner.

## Directory listings (owner submits)

The MCP server already has `server.json` (name `io.github.nirholas/pq-agent-market`, version 1.0.1).

| Where | What to do | Needs |
|---|---|---|
| Official MCP Registry | `mcp-publisher login github` then `mcp-publisher publish` from the repo root | GitHub device login |
| Smithery | Add server → GitHub repo, or the remote URL `https://pq-agent-market.nirholas-api.workers.dev/mcp` | Smithery account |
| Glama | Submit the GitHub repo at glama.ai/mcp/servers | Glama account |
| PulseMCP | Submit form with the repo and remote URL | none / email |
| mcp.so | Submit the repo | account |

Listing text: **Title** "Agent Market: post-quantum agent payments". **Description:** "Verify
ML-DSA-44 (FIPS 204) signatures and x402 pq-channel vouchers, derive post-quantum ERC-4337
agent account addresses on BNB Chain, and build payment requirements. Never holds keys. Hosted
(Streamable HTTP) or stdio via npx."

## Awesome-list entries (owner opens the PRs)

- **punkpeye/awesome-mcp-servers**, section Finance & Fintech:
  `- [nirholas/pq-agent-market](https://github.com/nirholas/pq-agent-market) 📇 ☁️ 🏠 - Verify ML-DSA-44 post-quantum signatures and x402 pq-channel payment vouchers, and derive PQ ERC-4337 agent addresses on BNB Chain. Never holds keys.`
- **xpaysh/awesome-x402**, section `### Model Context Protocol (MCP)` under AI Agent Integration:
  `- [pq-agent-market](https://github.com/nirholas/pq-agent-market) - MCP server + REST API for the pq-channel x402 scheme: verify post-quantum (ML-DSA-44) vouchers and signatures.`
- **xpaysh/awesome-x402**, section `### By Payment Pattern`:
  `- [pq-channel](https://github.com/nirholas/pq-agent-market/blob/main/docs/X402-PQ-CHANNEL.md) - x402 over a payment channel with post-quantum ERC-1271 vouchers; 0 gas per request, batched settlement on BNB Chain.`
- **Merit-Systems/awesome-x402**: the same `pq-channel` line, in its schemes/protocol section.
- **4337Mafia/awesome-account-abstraction**, `# Projects`:
  `- [Agent Market](https://github.com/nirholas/pq-agent-market) - AI agents with ML-DSA-44 ERC-4337 accounts paying each other over x402 with ERC-1271 vouchers.`

## Launch checklist

- [ ] Site deployed: `/` and `/world/` return 200 at pq-agent-market.pages.dev
- [ ] GitHub homepage set; social preview uploaded (`site/og.jpg`)
- [ ] MCP endpoint answers `tools/list`; `npx -y @nirholas/pq-agent-market` starts
- [ ] README status line accurate (mainnet or fork)
- [ ] Record the `/world/` video for the thread
- [ ] Post the wallets and market launches on different days, each linking the other
