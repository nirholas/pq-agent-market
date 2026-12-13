// Moves BNB and USDC from the treasury (the relayer EOA) to agent wallets. On a
// fork, the treasury's USDC is minted by writing the token's balance slot.
import { encodeFunctionData, keccak256, encodeAbiParameters, pad, toHex } from 'viem';
import { ERC20_ABI, gasPriceOf } from './chain.js';

export async function treasuryUsdc(cfg, pub, address) {
	return pub.readContract({ address: cfg.usdc, abi: ERC20_ABI, functionName: 'balanceOf', args: [address] });
}

/** Fork only: give `holder` `amount` USDC by finding and writing the balance mapping slot. */
export async function forkMintUsdc(cfg, pub, holder, amount) {
	if (cfg.mode !== 'fork') throw new Error('forkMintUsdc is fork-only');
	for (let slot = 0n; slot < 64n; slot++) {
		const key = keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [holder, slot]));
		const before = await pub.request({ method: 'eth_getStorageAt', params: [cfg.usdc, key, 'latest'] });
		await pub.request({ method: 'anvil_setStorageAt', params: [cfg.usdc, key, pad(toHex(amount), { size: 32 })] });
		if ((await treasuryUsdc(cfg, pub, holder)) === amount) return slot;
		await pub.request({ method: 'anvil_setStorageAt', params: [cfg.usdc, key, before] });
	}
	throw new Error('could not find the USDC balance slot');
}

export async function sendBnb(cfg, { pub, wallet, sendLocked }, to, value) {
	const gasPrice = await gasPriceOf(cfg, pub);
	const hash = await sendLocked(() => wallet.sendTransaction({ to, value, gasPrice, type: 'legacy' }));
	return pub.waitForTransactionReceipt({ hash, timeout: 120_000 });
}

export async function sendUsdc(cfg, { pub, wallet, sendLocked }, to, amount) {
	const gasPrice = await gasPriceOf(cfg, pub);
	const hash = await sendLocked(() => wallet.sendTransaction({
		to: cfg.usdc,
		data: encodeFunctionData({ abi: ERC20_ABI, functionName: 'transfer', args: [to, amount] }),
		gasPrice,
		type: 'legacy',
	}));
	return pub.waitForTransactionReceipt({ hash, timeout: 120_000 });
}
