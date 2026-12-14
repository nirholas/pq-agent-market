import test from 'node:test';
import assert from 'node:assert/strict';
import { addUsd, toWei, usd } from './chain.js';

test('addUsd keeps running USD totals exact (no float drift in the public ledger)', () => {
	let total = 0;
	for (let i = 0; i < 9; i++) total = addUsd(total, usd(toWei(0.0005)));
	assert.equal(total, 0.0045);
	let naive = 0;
	for (let i = 0; i < 9; i++) naive += 0.0005;
	assert.notEqual(naive, 0.0045); // what the ledger used to report
	assert.equal(addUsd(0.1, 0.2), 0.3);
});

test('a relayer with code on chain (EIP-7702 delegation) is refused; fork relayers get funded', async () => {
	const { ensureRelayerReady, FORK_RELAYER_KEY } = await import('./chain.js');
	const relayer = { address: '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266' };
	const calls = [];
	const pub = (code) => ({ request: async (r) => calls.push(r.method), getCode: async () => code });
	await assert.rejects(ensureRelayerReady({ mode: 'mainnet' }, { pub: pub('0xef01008a67b5020ee254ef48e3b6a04927f39baf7e408a'), relayer }), /has code/);
	await ensureRelayerReady({ mode: 'fork' }, { pub: pub('0x'), relayer });
	assert.deepEqual(calls, ['anvil_setBalance']);
	await ensureRelayerReady({ mode: 'dry' }, { pub: null, relayer });
	assert.notEqual(FORK_RELAYER_KEY, '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80');
});
