---
name: x402-pq-channel
description: Charge for or pay for HTTP requests with the x402 `pq-channel` scheme, using post-quantum (ML-DSA-44) ERC-4337 wallets and payment-channel vouchers on BNB Smart Chain. Use when adding a paid endpoint, writing an x402 client that pays with pq-channel vouchers, or debugging 402 / X-PAYMENT / voucher verification in pq-agent-market.
---

# x402 `pq-channel`

The spec is [docs/X402-PQ-CHANNEL.md](../../docs/X402-PQ-CHANNEL.md) and the code is
[lib/x402-pq.js](../../lib/x402-pq.js). Read both before changing either.

## The flow

1. The client requests a resource. The server answers `402` with the body from
   `paymentRequiredBody(paymentRequirements({ amount, payTo, asset, channel, resource }))`.
   `scheme` is `pq-channel` and `network` is `eip155:56`.
2. The client has a deposit in `PQPaymentChannel`. It signs an EIP-712
   `Voucher(payer, payee, token, cumulative)` for its new running total (`voucherDigest`). A
   `PQAgentAccount` signs with ML-DSA-44; an EOA signs with ECDSA.
3. It retries with `X-PAYMENT: encodePaymentHeader({ x402Version: 2, scheme, network, accepted, payload })`.
   The payload is `{ payer, payee, token, cumulative, signature, publicKey? }`. Send `publicKey`
   (1,312 bytes) once, so the seller can verify later vouchers off-chain.
4. `ChannelSeller` checks the voucher: binding, increment (each increment is accepted once,
   compare-and-swap), deposit coverage, and the signature (off-chain ML-DSA-44 with a cached
   key, otherwise ERC-1271 `isValidSignature`). It fetches what it serves, then accepts.
5. It answers with `X-PAYMENT-RESPONSE` (`settlement: "deferred"`) and redeems the latest
   voucher on-chain later, in a batch.

`payingFetch(url, { wallet, store, cfg, ensureDeposit, maxPrice })` is the paying client.
It handles the 402, tops up the deposit and retries.

## Rules

- The payment for a request is `cumulative` minus the last total the seller accepted. Never
  accept a voucher whose increment is below the price, and never accept the same increment twice.
- Vouchers are bound to chain id, channel contract, payer, payee and token. Keep all five in
  the digest.
- Run `npm test` (it includes `lib/x402-pq.test.js`) after any change to the scheme.
- Gas: an on-chain ML-DSA-44 check costs about 1.3M gas, so never verify per request on-chain.
  That is the reason the channel exists.
