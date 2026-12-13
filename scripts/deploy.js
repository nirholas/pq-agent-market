#!/usr/bin/env node
// Deploys the shared contracts at deterministic CREATE2 addresses (Arachnid
// deployer, salt 0), so they have the same address on a fork and on mainnet:
//   1. Keccak-f[1600] helper (raw runtime code, bound by code hash in the verifier)
//   2. MLDSA44Verifier(helper)
//   3. PQAgentFactory(EntryPoint v0.8, verifier)
//   4. PQPaymentChannel(closeDelay)
// Anything already deployed is skipped. Writes data/deployments-[fork-]56.json.
//
//   MODE=fork node scripts/deploy.js
//   MODE=mainnet RELAYER_KEY=0x… CONFIRM_MAINNET=yes node scripts/deploy.js
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { concat, encodeAbiParameters, formatEther } from 'viem';
import { loadConfig, makeClients, rawCodeInitCode, deterministicAddress, deploymentsPath, MAINNET, gasPriceOf } from '../lib/chain.js';
import { artifact } from './lib/artifacts.js';

const CLOSE_DELAY = BigInt(process.env.CLOSE_DELAY_SECONDS || 86_400);
const cfg = loadConfig({ ...process.env, MODE: process.env.MODE || 'fork', SKIP_DEPLOYMENTS: '1' });
const { pub, wallet, relayer } = makeClients(cfg);

const helperRuntime = '0x' + readFileSync(new URL('../contracts/vendor/fireblocks-mldsa/f1600_170.hex', import.meta.url), 'utf8').trim();
const enc = (types, values) => encodeAbiParameters(types.map((type) => ({ type })), values);

const plan = [];
const helperInit = rawCodeInitCode(helperRuntime);
const helper = deterministicAddress(helperInit);
plan.push({ name: 'f1600Helper', initCode: helperInit, address: helper });
const verifierInit = concat([artifact('MLDSA44Verifier').bytecode, enc(['address'], [helper])]);
const verifier = deterministicAddress(verifierInit);
plan.push({ name: 'verifier', initCode: verifierInit, address: verifier });
const factoryInit = concat([artifact('PQAgentFactory').bytecode, enc(['address', 'address'], [MAINNET.entryPoint, verifier])]);
const factory = deterministicAddress(factoryInit);
plan.push({ name: 'factory', initCode: factoryInit, address: factory });
const channelInit = concat([artifact('PQPaymentChannel').bytecode, enc(['uint64'], [CLOSE_DELAY])]);
const channel = deterministicAddress(channelInit);
plan.push({ name: 'channel', initCode: channelInit, address: channel });

const chainId = await pub.getChainId();
if (chainId !== 56) throw new Error(`expected chain 56, RPC reports ${chainId}`);
for (const addr of [MAINNET.entryPoint, MAINNET.create2Deployer, MAINNET.usdc]) {
	const code = await pub.getCode({ address: addr });
	if (!code || code === '0x') throw new Error(`${addr} has no code on this chain`);
}

const gasPrice = await gasPriceOf(cfg, pub);
let total = 0n;
for (const step of plan) {
	const code = await pub.getCode({ address: step.address });
	step.exists = !!code && code !== '0x';
	if (!step.exists) {
		// The verifier's constructor checks the helper's code hash, so simulate it
		// with the helper already in place.
		const stateOverride = step.name === 'verifier' ? [{ address: helper, code: helperRuntime }] : undefined;
		step.gas = await pub.estimateGas({ account: relayer, gasPrice: 0n, to: MAINNET.create2Deployer, data: concat(['0x' + '00'.repeat(32), step.initCode]), stateOverride });
		total += step.gas;
	}
}
const balance = await pub.getBalance({ address: relayer.address });
console.log(`mode=${cfg.mode} relayer=${relayer.address} balance=${formatEther(balance)} BNB gasPrice=${Number(gasPrice) / 1e9} gwei`);
for (const s of plan) console.log(`  ${s.name.padEnd(12)} ${s.address} ${s.exists ? 'already deployed' : `~${s.gas} gas`}`);
const cost = (total * 12n * gasPrice) / 10n;
console.log(`  estimated cost ${formatEther(cost)} BNB`);
if (cfg.mode === 'mainnet' && total > 0n && process.env.CONFIRM_MAINNET !== 'yes') {
	console.log('Dry run only. Re-run with CONFIRM_MAINNET=yes to broadcast to BSC mainnet.');
	process.exit(0);
}
if (balance < cost) throw new Error('relayer balance is below the estimated cost');

const txs = {};
for (const step of plan) {
	if (step.exists) continue;
	const hash = await wallet.sendTransaction({
		to: MAINNET.create2Deployer,
		data: concat(['0x' + '00'.repeat(32), step.initCode]),
		gas: (step.gas * 12n) / 10n,
		gasPrice,
		type: 'legacy',
	});
	const r = await pub.waitForTransactionReceipt({ hash, timeout: 180_000 });
	if (r.status !== 'success') throw new Error(`${step.name} deployment reverted (${hash})`);
	const code = await pub.getCode({ address: step.address });
	if (!code || code === '0x') throw new Error(`${step.name} not found at ${step.address} after ${hash}`);
	txs[step.name] = hash;
	console.log(`  deployed ${step.name} in ${hash} (gas ${r.gasUsed})`);
}

const out = {
	chainId,
	mode: cfg.mode,
	entryPoint: MAINNET.entryPoint,
	f1600Helper: helper,
	verifier,
	factory,
	channel,
	closeDelaySeconds: Number(CLOSE_DELAY),
	txs,
	updatedAt: new Date().toISOString(),
};
mkdirSync(new URL('../data/', import.meta.url), { recursive: true });
writeFileSync(deploymentsPath(chainId, cfg.mode), JSON.stringify(out, null, 2) + '\n');
console.log(JSON.stringify(out, null, 2));
