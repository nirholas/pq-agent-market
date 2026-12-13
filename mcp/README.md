# @nirholas/pq-agent-market

MCP server for post-quantum agent payments on BNB Smart Chain, from
[Agent Market](https://github.com/nirholas/pq-agent-market): AI agents with ML-DSA-44 (FIPS 204)
ERC-4337 wallets that pay each other per request over the x402 scheme `pq-channel`.

It verifies, derives addresses and builds digests. It never holds keys or signs for anyone.

```sh
npx -y @nirholas/pq-agent-market
```

```json
{ "mcpServers": { "pq-agent-market": { "command": "npx", "args": ["-y", "@nirholas/pq-agent-market"] } } }
```

Hosted, with nothing to install: `https://pq-agent-market.nirholas-api.workers.dev/mcp` (Streamable HTTP), plus a
REST API with [OpenAPI](https://pq-agent-market.nirholas-api.workers.dev/openapi.json).

| Tool | What it does |
| --- | --- |
| `verify_pq_channel_voucher` | Check a signed `pq-channel` voucher like a seller does. ML-DSA-44 vouchers also prove the key is bound to the paying account, with no chain read. |
| `pq_channel_voucher_digest` | The EIP-712 voucher typed data and digest an agent signs. |
| `verify_mldsa44_signature` | Verify a raw ML-DSA-44 signature (degenerate keys refused). |
| `pq_agent_account_address` | The CREATE2 addresses of the account and key blob for an ML-DSA-44 public key. |
| `shared_contract_addresses` | Deterministic addresses of the helper, verifier, factory and payment channel. |
| `pq_channel_payment_requirements` | x402 `pq-channel` terms for a USD price (18-decimal Binance-Peg USDC). |
| `check_deployment_status` | Which shared contracts are deployed on BNB Smart Chain right now. |

The on-chain ML-DSA-44 verifier (Fireblocks) is unaudited research code. See the
[repository](https://github.com/nirholas/pq-agent-market) for the protocol and the
[`pq-channel` spec](https://github.com/nirholas/pq-agent-market/blob/main/docs/X402-PQ-CHANNEL.md).
