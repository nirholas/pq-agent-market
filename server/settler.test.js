import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../lib/store.js';
import { Settler } from './settler.js';
import { Metrics } from './metrics.js';

const PAYER = '0x1bF90562f81763Bc72503a9Ac85Cb6b52d6fCC31';
const PAYEE = '0x637066d3bFC3D6BE0fC8fB0e7Aa5C5e97297245e';
const TOKEN = '0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d';
const CHANNEL = '0xCbc9B019BbA79a12b166093cccfF469247777A62';

function harness({ closing, overBudget, logsFail = false }) {
	const store = new Store(':memory:');
	store.acceptIn(PAYER, PAYEE, TOKEN, 0n, 10n ** 16n, '0x' + 'ab'.repeat(2420));
	if (overBudget) store.addSettlement({ kind: 'deploy', gasCost: 10n ** 18n }); // far over a 0.01 BNB day
	const sent = [];
	const events = [];
	// chain.head and chain.logs drive log following; chain.reads counts channel() reads.
	const chain = { head: 100n, logs: [], reads: 0, closing };
	const pub = {
		readContract: async ({ functionName }) => {
			assert.equal(functionName, 'channel');
			chain.reads++;
			return { deposit: 10n ** 17n, claimed: 0n, closeAt: chain.closing ? 1n : 0n };
		},
		getBlockNumber: async () => chain.head,
		getLogs: async ({ address, fromBlock, toBlock }) => {
			if (logsFail) throw new Error('getLogs: range too large');
			assert.equal(address, CHANNEL);
			return chain.logs.filter((l) => l.blockNumber >= fromBlock && l.blockNumber <= toBlock);
		},
		estimateContractGas: async () => 1_400_000n,
		waitForTransactionReceipt: async () => ({ status: 'success', gasUsed: 1_345_000n, effectiveGasPrice: 50_000_000n }),
	};
	const wallet = { account: { address: PAYEE }, writeContract: async (tx) => (sent.push(tx), '0x' + '11'.repeat(32)) };
	const metrics = new Metrics();
	const settler = new Settler({
		cfg: { mode: 'fork', contracts: { channel: CHANNEL }, explorer: null },
		clients: { pub, wallet, sendLocked: (fn) => fn() },
		store,
		bus: { market: (e) => events.push(e) },
		nameOf: (a) => a.slice(0, 6),
		env: { GAS_BUDGET_BNB_PER_DAY: '0.01', SETTLE_LOG_RANGE: '10' },
		metrics,
	});
	return { settler, store, sent, events, chain, metrics };
}

const log = (eventName, blockNumber, logIndex = 0) => ({ eventName, blockNumber, logIndex, args: { payer: PAYER, payee: PAYEE, token: TOKEN } });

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

test('after the first read, closes are found from CloseStarted logs with no further channel() reads', async () => {
	const { settler, sent, chain } = harness({ closing: false, overBudget: false });
	await settler.sweep(); // starts following at block 100 with one read
	await settler.queue;
	assert.equal(chain.reads, 1);
	assert.equal(sent.length, 0);
	await settler.sweep(); // nothing new
	assert.equal(chain.reads, 1);

	chain.head = 135n; // more than one SETTLE_LOG_RANGE (10) of blocks: replayed in chunks
	chain.logs.push(log('CloseStarted', 131n));
	await settler.sweep();
	await settler.queue;
	assert.equal(chain.reads, 1, 'no channel() reads while following');
	assert.equal(settler.logBlock, 135n);
	assert.equal(sent.length, 1);
	assert.equal(sent[0].functionName, 'redeem');
});

test('a top-up after CloseStarted cancels the close, applied in log order', async () => {
	const { settler, sent, chain } = harness({ closing: false, overBudget: false });
	await settler.sweep();
	chain.head = 120n;
	// Delivered out of order on purpose: the settler sorts by block and log index.
	chain.logs.push(log('Deposited', 112n, 0), log('CloseStarted', 112n, 1), log('Deposited', 115n), log('CloseStarted', 110n));
	await settler.sweep();
	await settler.queue;
	assert.equal(settler.closing.size, 0);
	assert.equal(sent.length, 0);
});

test('when getLogs fails, the sweep falls back to reading channels and counts the error', async () => {
	const { settler, sent, chain, metrics } = harness({ closing: false, overBudget: false, logsFail: true });
	await settler.sweep(); // first sweep: the start-up read finds the channel open
	await settler.queue;
	assert.equal(sent.length, 0);
	chain.head = 101n;
	chain.closing = true; // the payer starts a close; its log can't be fetched
	const reads = chain.reads;
	await settler.sweep(); // getLogs throws: reads the channel instead
	await settler.queue;
	assert.equal(chain.reads, reads + 1, 'read the channel');
	assert.equal(sent.length, 1);
	assert.match(metrics.render(), /^market_settler_log_errors_total 1$/m);
});

test('metrics count vouchers, redemptions by result and gas', async () => {
	const { settler, metrics } = harness({ closing: true, overBudget: false });
	settler.note(PAYER, PAYEE, TOKEN); // $0.01 is under SETTLE_MIN_USD: counted, not redeemed
	await settler.sweep(); // the channel is closing: redeemed
	await settler.queue;
	const text = metrics.render();
	assert.match(text, /^market_vouchers_accepted_total 1$/m);
	assert.match(text, /^market_redemptions_total\{result="ok"\} 1$/m);
	assert.match(text, /^market_redeem_gas_bnb_total 0\.00006725$/m); // 1,345,000 gas at 0.05 gwei
});
