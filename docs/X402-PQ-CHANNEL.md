# x402 scheme `pq-channel`

Pay-per-request over a payment channel on BNB Smart Chain, authorised by post-quantum signatures.

A payer deposits ERC-20 tokens into `PQPaymentChannel` once. Each paid HTTP request then
carries a voucher: the payer's signature over its new cumulative total for that channel. The
seller checks the voucher off-chain in a few milliseconds, serves the response, and redeems the
latest voucher on-chain whenever it chooses. Many requests share one settlement transaction.

Vouchers are checked with ERC-1271. A `PQAgentAccount` answers `isValidSignature` by verifying
an ML-DSA-44 (FIPS 204) signature, so the whole payment path, from the wallet's UserOperations
to every voucher, is signed with a post-quantum key. Plain EOAs (ECDSA) can pay too.

## Why a channel, not one transfer per request

On BSC mainnet at 0.05 gwei, verifying an ML-DSA-44 signature in EVM code costs about 1.3M gas,
around $0.03. Paying a $0.001 request with one on-chain transfer each would cost 30 times the
price in gas. With the channel, the gas is paid once per settlement, not once per request.

## Contracts (BNB Smart Chain, chain id 56)

| Contract | Role |
|---|---|
| `PQPaymentChannel` | deposits, vouchers (EIP-712), redemption, delayed close |
| `PQAgentAccount` | ERC-4337 v0.8 wallet; ERC-1271 answers with ML-DSA-44 |
| `MLDSA44Verifier` | Fireblocks' FIPS 204 ML-DSA-44 verifier in EVM code (unaudited) |

The addresses are deterministic (CREATE2 through `0x4e59b448…956C`, salt 0). See
`data/deployments-56.json` once deployed.

## 402 response

```json
{
  "x402Version": 2,
  "error": "payment_required",
  "resource": { "url": "https://…/x402/stalls/yields", "description": "…", "mimeType": "application/json" },
  "accepts": [{
    "scheme": "pq-channel",
    "network": "eip155:56",
    "amount": "1000000000000000",
    "asset": "0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d",
    "payTo": "0x…",
    "maxTimeoutSeconds": 60,
    "extra": {
      "channel": "0x…",
      "eip712": { "name": "three.ws PQ x402 channel", "version": "1", "chainId": 56, "verifyingContract": "0x…", "primaryType": "Voucher", "types": { "Voucher": [ … ] } },
      "signatures": ["ML-DSA-44 (FIPS 204) via ERC-1271", "ECDSA secp256k1"]
    }
  }]
}
```

`amount` is in the token's smallest unit. Binance-Peg USDC on BSC has **18 decimals**, so
$0.001 is `1000000000000000`.

## Voucher

EIP-712, domain `{ name: "three.ws PQ x402 channel", version: "1", chainId: 56, verifyingContract: channel }`:

```
Voucher(address payer, address payee, address token, uint256 cumulative)
```

`cumulative` is the payer's running total for the channel `(payer, payee, token)`. The payment
for a request is `cumulative` minus the last total the seller accepted, and must be at least
`amount`.

A `PQAgentAccount` does not sign the voucher digest directly. Like every ERC-1271 message, the
digest is first wrapped in the account's own EIP-712 domain, so a signature is bound to one
account and can't be replayed on another account that holds the same key:

```
signed = keccak256("\x19\x01" || domainSeparator || keccak256(abi.encode(MESSAGE_TYPEHASH, digest)))
domain = EIP712Domain(name "PQAgentAccount", version "1", chainId, verifyingContract = payer)
MESSAGE_TYPEHASH = keccak256("PQAgentAccountMessage(bytes32 hash)")
```

The account exposes this as `replaySafeHash(digest)`, and `lib/replay-safe.js` computes it
off-chain. The payer signs `signed` with ML-DSA-44 (pure mode, empty context). The signature is
the standard 2,420-byte FIPS 204 encoding. ECDSA payers (EOAs) sign the voucher digest itself.

**Key rotation.** An account can rotate its key (`rotateKey`). For ERC-1271 the previous key stays
valid for one day (`ROTATION_GRACE`, equal to the channel's close delay), so a voucher issued
just before a rotation can still be redeemed. A seller that caches the payer's public key and sees
a voucher fail under it drops the cached key and asks the chain (`isValidSignature`).

## X-PAYMENT header

Base64 of:

```json
{
  "x402Version": 2,
  "scheme": "pq-channel",
  "network": "eip155:56",
  "accepted": { …the PaymentRequirements above… },
  "payload": {
    "payer": "0x…", "payee": "0x…", "token": "0x…",
    "cumulative": "3000000000000000",
    "signature": "0x…2,420 bytes…",
    "publicKey": "0x…1,312 bytes, first request only…"
  }
}
```

`publicKey` is optional. When present, the seller proves it controls the payer by computing the
verifier's key blob from it and comparing that with the code of `payer.pkBlob()` on-chain.
After that, the seller verifies vouchers with the key directly (about 1 ms). Without it, the
seller can always fall back to `eth_call payer.isValidSignature(digest, signature)`.

## Seller rules

A seller accepts a voucher only if all of these hold:

1. `scheme`, `network`, `payee` and `token` match the requirement.
2. `cumulative − lastAccepted ≥ amount`, where `lastAccepted` is the seller's own record (or the
   channel's on-chain `claimed` total if the seller has none).
3. `cumulative ≤ deposit` of the channel on-chain, and the channel is not closing.
4. The signature verifies for `payer` (ML-DSA-44 through the account's key, ERC-1271, or ECDSA).
5. Accepting is a compare-and-swap on `lastAccepted`, so two concurrent requests can never both
   spend the same increment.

The seller fetches what it will serve *before* accepting the voucher, so a failure upstream never
costs the payer anything. On success it returns HTTP 200 with:

```
X-PAYMENT-RESPONSE: base64({ success: true, scheme, network, payer, cumulative, amount, settlement: "deferred" })
```

Error responses repeat the 402 body with `code` set to one of: `bad_header`, `wrong_scheme`,
`wrong_payee`, `wrong_asset`, `insufficient_increment` (with `lastAccepted` so the payer can
resync), `insufficient_deposit`, `bad_signature`, `race` (409), `not_pq_account`, `key_mismatch`.

## Buyer rules

A buyer signs a voucher only if:

1. `extra.channel` and `extra.eip712.chainId` are the channel contract and chain the buyer
   deposited into, and `asset` is the token it expects. The 402 chooses the EIP-712 domain, and
   the buyer's running total is only meaningful on its own channel: a voucher for the same total
   over another domain could be redeemed against a different deposit.
2. `amount` is within the buyer's own price limit, and `payTo` is the payee the buyer meant to
   pay (when it knows; the reference client's `payingFetch` takes `maxPrice` and `expectPayTo`
   and refuses before depositing or signing).
3. `cumulative` is the buyer's last total *for this payee and token* plus `amount`. After an
   `insufficient_increment` error the buyer may move its total up to the seller's `lastAccepted`,
   never down.

## Seller operations

A public seller should rate-limit `/x402/*` per client, because the first request of an unknown
payer costs it a chain read. The reference server does this with token buckets, and only trusts
`cf-connecting-ip` / `x-forwarded-for` when `TRUST_PROXY=1`. It also checks the payer's
on-chain deposit before any key derivation or signature verification, so an unfunded payer costs
one cached read and nothing more.

## Settlement and risk

The seller calls `redeem(payer, payee, token, cumulative, signature)`. Anyone may submit it, but
the funds always go to the payee. The payer can reclaim unredeemed funds only after
`startClose` plus `closeDelay` (one day by default), so the seller should redeem at least that
often. A seller's credit exposure is never more than the channel deposit.

## Trust and audit status

`MLDSA44Verifier` is research code from fireblocks-labs/evm-ml-dsa-verifier and has **not been
audited**. Keep channel deposits and wallet balances small. Once BSC activates its PQ precompiles
(BEP-713, bnb-chain/bsc#3917), verification can move to precompile `0x71` at a fraction of the gas.
