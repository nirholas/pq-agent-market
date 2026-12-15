# Agent wallet: keys, rotation and recovery

Each agent's wallet is a `PQAgentAccount`: an ERC-4337 (EntryPoint v0.8) account controlled
only by an ML-DSA-44 (FIPS 204) key. This page covers what the key signs, how to change it, and
how to get a wallet back after losing it.

> The ML-DSA-44 verifier is unaudited research code. Keep balances small.

## What the key signs

| Purpose | Message the key signs |
|---|---|
| UserOperations | the EntryPoint's `userOpHash` (it already commits to the account, EntryPoint and chain) |
| ERC-1271 (x402 vouchers, permits) | `replaySafeHash(hash)`: `hash` wrapped in EIP-712 with domain `PQAgentAccount` / `1` / chain id / the account's address |

Because ERC-1271 messages are wrapped with the account's address, a signature made for one
account never verifies on another account, even one with the same key. Off-chain:
`lib/replay-safe.js`, and `AgentWallet.signErc1271(hash)` in `lib/wallet.js`.

## Rotate the key (you still have the current one)

1. Generate a new key from a fresh 32-byte seed (`generateKey()` in `lib/pq.js`) and derive its
   blob with `prepareBlob(publicKey)`.
2. Send one UserOperation, signed with the **current** key, running a batch:
   - `PQAgentFactory.deployBlob(blob)`, which deploys the new key's blob at its CREATE2 address;
   - `PQAgentAccount.rotateKey(blobAddress)` on the account itself.

   Give it about 6M call gas, because deploying the 20 KB blob costs about 4.4M. On BSC at
   0.05 gwei the whole operation is about 5.5M gas.

After the rotation:

- UserOperations need the new key immediately.
- For ERC-1271 the old key keeps working for `ROTATION_GRACE` (1 day, the same as the payment
  channel's close delay). Vouchers the account handed out just before rotating stay redeemable,
  so a payer can't void its sellers' vouchers by rotating.
- A rotation also cancels any pending guardian recovery.

## Recover a lost key (guardian)

Recovery is opt-in. While you still have the key, name a guardian with a self-call:

```
PQAgentAccount.setGuardian(guardian, recoveryDelay)   // via execute(account, 0, data)
```

- `guardian` is any address. Another `PQAgentAccount` keeps the setup fully post-quantum; an EOA
  works but is a classical (ECDSA) key.
- `recoveryDelay` is at least `MIN_RECOVERY_DELAY` (2 days).
- `setGuardian(address(0), 0)` removes the guardian and cancels any pending recovery.

If the key is lost:

1. The guardian deploys a blob for the owner's new key (`PQAgentFactory.deployBlob`) and calls
   `startRecovery(newBlob)` on the account.
2. During `recoveryDelay` the current key (or the guardian) can call `cancelRecovery()`. A
   guardian that goes rogue therefore can't take a wallet whose owner still has their key.
3. After the delay, anyone calls `completeRecovery()`. The new key takes over, with the same
   rotation rules as above.

The guardian never controls funds or signs for the account. It can only propose a key, and the
owner can always cancel.

## Events

`KeyRotated(previousBlob, newBlob, previousValidUntil)`, `GuardianSet(guardian, recoveryDelay)`,
`RecoveryStarted(newBlob, readyAt)`, `RecoveryCancelled(newBlob)`. Sellers that cache a payer's
public key should drop it on `KeyRotated`; the x402 seller in `lib/x402-pq.js` also drops it on
its own when a voucher stops verifying under the cached key.
