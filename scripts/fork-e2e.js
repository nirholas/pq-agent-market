#!/usr/bin/env node
// End-to-end check of one agent's whole life cycle against an anvil fork of BSC
// mainnet (real EntryPoint v0.8, real Binance-Peg USDC, real ERC-8004 registry):
//   fund → deploy wallet + register ERC-8004 + approve (1 UserOp) → deposit
//   (1 UserOp) → three ML-DSA-44 vouchers verified by the x402 seller → redeem.
//
//   ./scripts/fork.sh &   MODE=fork node scripts/deploy.js   node scripts/fork-e2e.js
import { encodeFunctionData, parseEventLogs, formatEther, getAddress, parseAbi } from 'viem';
import { randomBytes } from '@noble/hashes/utils.js';
import { loadConfig, makeClients, ERC20_ABI, IDENTITY_ABI, toWei, usd, ensureRelayerReady } from '../lib/chain.js';
import { AgentWallet, Relay } from '../lib/wallet.js';
import { Store } from '../lib/store.js';
import { ChannelSeller, CHANNEL_ABI, voucherDigest, replaySafeHash, paymentRequirements, encodePaymentHeader, SCHEME, NETWORK } from '../lib/x402-pq.js';
import { forkMintUsdc, sendBnb, sendUsdc } from '../lib/funding.js';
import { bytesToHex } from '../lib/pq.js';

const cfg = loadConfig({ ...process.env, MODE: 'fork' });
const clients = makeClients(cfg);
const { pub, relayer } = clients;
await ensureRelayerReady(cfg, clients);
const relay = new Relay({ cfg, clients });
const store = new Store(':memory:');
const gasPrice = 50_000_000n; // price every gas figure at mainnet's 0.05 gwei
const cost = (g) => `${g} gas = ${formatEther(g * gasPrice)} BNB`;

const agent = new AgentWallet({ seed: randomBytes(32), cfg, clients, relay });
await agent.assertAddressMatchesFactory();
console.log('agent PQ account', agent.address, 'blob', agent.blobAddress);

await forkMintUsdc(cfg, pub, relayer.address, toWei(1000));
await sendBnb(cfg, clients, agent.address, 10n ** 16n);
await sendUsdc(cfg, clients, agent.address, toWei(1));

// 1. deploy + ERC-8004 register + approve, all in the first UserOperation
const r1 = await agent.execute([
	{ to: cfg.identityRegistry, data: encodeFunctionData({ abi: IDENTITY_ABI, functionName: 'register', args: [`${cfg.publicUrl}/agents/e2e.json`] }) },
	{ to: cfg.usdc, data: encodeFunctionData({ abi: ERC20_ABI, functionName: 'approve', args: [cfg.contracts.channel, 2n ** 256n - 1n] }) },
]);
const reg = parseEventLogs({ abi: IDENTITY_ABI, logs: r1.receipt.logs }).find((e) => e.eventName === 'Registered');
console.log('deploy+register+approve', r1.txHash, cost(r1.gasUsed), 'ERC-8004 id', reg?.args.agentId?.toString());
if (!reg || getAddress(reg.args.owner) !== getAddress(agent.address)) throw new Error('ERC-8004 registration not owned by the PQ account');

// 2. deposit into a channel to the seller
const payee = relayer.address;
const r2 = await agent.execute([
	{ to: cfg.contracts.channel, data: encodeFunctionData({ abi: CHANNEL_ABI, functionName: 'deposit', args: [payee, cfg.usdc, toWei(0.05)] }) },
]);
console.log('deposit', r2.txHash, cost(r2.gasUsed));

// local EIP-712 digest must equal the contract's
const onchainDigest = await pub.readContract({ address: cfg.contracts.channel, abi: CHANNEL_ABI, functionName: 'voucherDigest', args: [agent.address, payee, cfg.usdc, 123n] });
const localDigest = voucherDigest({ channel: cfg.contracts.channel, payer: agent.address, payee, token: cfg.usdc, cumulative: 123n });
if (onchainDigest !== localDigest) throw new Error('voucher digest mismatch');
// and the account's ERC-1271 wrapper must match lib/replay-safe.js
const onchainSafe = await pub.readContract({ address: agent.address, abi: parseAbi(['function replaySafeHash(bytes32) view returns (bytes32)']), functionName: 'replaySafeHash', args: [localDigest] });
if (onchainSafe !== replaySafeHash({ account: agent.address, chainId: 56, hash: localDigest })) throw new Error('replaySafeHash mismatch');

// 3. three paid requests, verified by the x402 seller
const seller = new ChannelSeller({ cfg, pub, store });
const req = paymentRequirements({ amount: toWei(0.001), payTo: payee, asset: cfg.usdc, channel: cfg.contracts.channel, resource: 'http://local/x', description: 'test' });
let cumulative = 0n;
for (let i = 0; i < 3; i++) {
	cumulative += toWei(0.001);
	const digest = voucherDigest({ channel: cfg.contracts.channel, payer: agent.address, payee, token: cfg.usdc, cumulative });
	const payload = { payer: agent.address, payee, token: cfg.usdc, cumulative: cumulative.toString(), signature: agent.signErc1271(digest) };
	if (i === 0) payload.publicKey = bytesToHex(agent.publicKey);
	const t0 = performance.now();
	const ok = await seller.verify(encodePaymentHeader({ x402Version: 2, scheme: SCHEME, network: NETWORK, accepted: req, payload }), req);
	console.log(`voucher ${i + 1}: +${usd(ok.amount)} USDC, total ${usd(ok.cumulative)}, verified in ${(performance.now() - t0).toFixed(1)} ms`);
}
// replay of the last voucher must fail
const replayPayload = { payer: agent.address, payee, token: cfg.usdc, cumulative: cumulative.toString(), signature: agent.signErc1271(voucherDigest({ channel: cfg.contracts.channel, payer: agent.address, payee, token: cfg.usdc, cumulative })) };
await seller.verify(encodePaymentHeader({ x402Version: 2, scheme: SCHEME, network: NETWORK, accepted: req, payload: replayPayload }), req).then(
	() => {
		throw new Error('replayed voucher was accepted');
	},
	(e) => console.log('replay refused:', e.code),
);

// 4. redeem the latest voucher on-chain
const row = store.getIn(agent.address, payee, cfg.usdc);
const before = await pub.readContract({ address: cfg.usdc, abi: ERC20_ABI, functionName: 'balanceOf', args: [payee] });
const hash = await clients.wallet.writeContract({
	address: cfg.contracts.channel,
	abi: CHANNEL_ABI,
	functionName: 'redeem',
	args: [agent.address, payee, cfg.usdc, BigInt(row.cumulative), row.signature],
	gasPrice: await pub.getGasPrice(),
	type: 'legacy',
});
const r4 = await pub.waitForTransactionReceipt({ hash });
const after = await pub.readContract({ address: cfg.usdc, abi: ERC20_ABI, functionName: 'balanceOf', args: [payee] });
console.log('redeem', hash, cost(r4.gasUsed), 'payee received', usd(after - before), 'USDC');
if (after - before !== cumulative) throw new Error('redeemed amount mismatch');
console.log('fork e2e OK');
process.exit(0);
