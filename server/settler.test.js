import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../lib/store.js';
import { Settler } from './settler.js';

const PAYER = '0x1bF90562f81763Bc72503a9Ac85Cb6b52d6fCC31';
const PAYEE = '0x637066d3bFC3D6BE0fC8fB0e7Aa5C5e97297245e';
const TOKEN = '0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d';
const CHANNEL = '0xCbc9B019BbA79a12b166093cccfF469247777A62';

function harness({ closing, overBudget }) {
	const store = new Store(':memory:');
	store.acceptIn(PAYER, PAYEE, TOKEN, 0n, 10n ** 16n, '0x' + 'ab'.repeat(2420));
	if (overBudget) store.addSettlement({ kind: 'deploy', gasCost: 10n ** 18n }); // far over a 0.01 BNB day
	const sent = [];
	const events = [];
	const pub = {
		readContract: async ({ functionName }) => {
			assert.equal(functionName, 'channel');
			return { deposit: 10n ** 17n, claimed: 0n, closeAt: closing ? 1n : 0n };
		},
		estimateContractGas: async () => 1_400_000n,
		waitForTransactionReceipt: async () => ({ status: 'success', gasUsed: 1_345_000n, effectiveGasPrice: 50_000_000n }),
	};
	const wallet = { account: { address: PAYEE }, writeContract: async (tx) => (sent.push(tx), '0x' + '11'.repeat(32)) };
	const settler = new Settler({
		cfg: { mode: 'fork', contracts: { channel: CHANNEL }, explorer: null },
		clients: { pub, wallet, sendLocked: (fn) => fn() },
		store,
		bus: { market: (e) => events.push(e) },
		nameOf: (a) => a.slice(0, 6),
		env: { GAS_BUDGET_BNB_PER_DAY: '0.01' },
	});
	return { settler, store, sent, events };
}

test('over budget, an open channel waits (one throttled warning, no transaction)', async () => {
	const { settler, sent, events } = harness({ closing: false, overBudget: true });
	await settler.sweep(); // not old enough and not closing: nothing queued
	settler.enqueue(settler.store.getIn(PAYER, PAYEE, TOKEN));
	await settler.queue;
	settler.enqueue(settler.store.getIn(PAYER, PAYEE, TOKEN));
	await settler.queue;
	assert.equal(sent.length, 0);
	assert.equal(events.filter((e) => e.type === 'error').length, 1, 'the budget warning is throttled');
});

test('a channel whose payer is closing is redeemed even over budget, and the sweep finds it early', async () => {
	const { settler, store, sent, events } = harness({ closing: true, overBudget: true });
	await settler.sweep();
	await settler.queue;
	assert.equal(sent.length, 1);
	assert.equal(sent[0].functionName, 'redeem');
	assert.equal(events.find((e) => e.type === 'settle')?.amountUsd, 0.01);
	assert.equal(store.unredeemed().length, 0);
});

test('dry mode never tries to settle, even with old vouchers on disk', async () => {
	const store = new Store(':memory:');
	store.acceptIn(PAYER, PAYEE, TOKEN, 0n, 10n ** 16n, '0x' + 'ab'.repeat(2420));
	store.db.exec('UPDATE vouchers_in SET updated_at = 0'); // a day-old voucher
	const events = [];
	const settler = new Settler({ cfg: { mode: 'dry', contracts: {} }, clients: { pub: null, wallet: null, sendLocked: (fn) => fn() }, store, bus: { market: (e) => events.push(e) }, nameOf: (a) => a, env: {} });
	await settler.sweep();
	await settler.queue;
	assert.deepEqual(events, []);
});
