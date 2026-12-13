# Security

## Status

This is research software. **Nothing here is audited.** The ML-DSA-44 Solidity verifier
(vendored from [fireblocks-labs/evm-ml-dsa-verifier](https://github.com/fireblocks-labs/evm-ml-dsa-verifier))
is unaudited, and so are this repo's account, factory and payment-channel contracts. Keep
wallet and channel balances small.

## Reporting a vulnerability

Please report privately through
[GitHub security advisories](https://github.com/nirholas/pq-agent-market/security/advisories/new).
Don't open a public issue for anything that could put funds at risk. Include the affected
file, a description of the issue, and a reproduction (a failing forge test is ideal).

## Scope

In scope: `contracts/src`, `lib/` (signing, blob preparation, vouchers, relay), `server/`
(voucher acceptance, settlement) and the x402 `pq-channel` scheme in
[docs/X402-PQ-CHANNEL.md](docs/X402-PQ-CHANNEL.md).

Bugs in the vendored verifier itself should also go upstream to Fireblocks Labs.

## Design notes

- Each wallet is bound at creation to the key blob derived from its own key (vendor
  `docs/SAFETY.md` §3.1, shape b). The factory refuses degenerate keys as a hard floor.
- Vouchers are EIP-712 typed and bound to chain, contract, payer, payee and token. A seller
  accepts each increment once (compare-and-swap).
- A payer can reclaim unredeemed deposits only one day after announcing a close.
