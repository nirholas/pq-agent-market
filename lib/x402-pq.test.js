import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from '@noble/hashes/utils.js';
import { Store } from './store.js';
import { AgentWallet } from './wallet.js';
import { ChannelSeller, paymentRequirements, encodePaymentHeader, voucherDigest, replaySafeHash, payingFetch, SCHEME, NETWORK } from './x402-pq.js';
import { bytesToHex } from './pq.js';

const cfg = { mode: 'dry', chainId: 56, usdc: '0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d', contracts: { channel: null } };
const CHANNEL = '0x0000000000000000000000000000000000000000';
const PAYEE = '0x00000000000000000000000000000000000074e5';
const PRICE = 10n ** 15n;

function setup() {
	const store = new Store(':memory:');
	const seller = new ChannelSeller({ cfg, pub: null, store });
	const wallet = new AgentWallet({ seed: randomBytes(32), cfg, clients: { pub: null } });
	const req = paymentRequirements({ amount: PRICE, payTo: PAYEE, asset: cfg.usdc, channel: CHANNEL, resource: 'x', description: 'x' });
	const pay = (cumulative, { signer = wallet, publicKey = true, payee = PAYEE } = {}) => {
		const digest = voucherDigest({ channel: CHANNEL, payer: wallet.address, payee, token: cfg.usdc, cumulative });
		const payload = { payer: wallet.address, payee, token: cfg.usdc, cumulative: cumulative.toString(), signature: signer.signDigest(replaySafeHash({ account: wallet.address, chainId: 56, hash: digest })) };
		if (publicKey) payload.publicKey = bytesToHex(wallet.publicKey);
		return encodePaymentHeader({ x402Version: 2, scheme: SCHEME, network: NETWORK, accepted: req, payload });
	};
	return { store, seller, wallet, req, pay };
}

test('accepts increasing vouchers and reports the increment', async () => {
	const { seller, req, pay } = setup();
	const a = await seller.verify(pay(PRICE), req);
	assert.equal(a.amount, PRICE);
	const b = await seller.verify(pay(3n * PRICE, { publicKey: false }), req);
	assert.equal(b.amount, 2n * PRICE);
});

test('refuses replay and under-payment, and says what the last total was', async () => {
	const { seller, req, pay } = setup();
	await seller.verify(pay(PRICE), req);
	await assert.rejects(seller.verify(pay(PRICE), req), (e) => e.code === 'insufficient_increment' && e.extra.lastAccepted === PRICE.toString());
	await assert.rejects(seller.verify(pay(PRICE + PRICE / 2n), req), /insufficient_increment|voucher adds/);
});

test('refuses a voucher signed by a different key', async () => {
	const { seller, req, pay } = setup();
	await seller.verify(pay(PRICE), req); // registers the real key
	const impostor = new AgentWallet({ seed: randomBytes(32), cfg, clients: { pub: null } });
	await assert.rejects(seller.verify(pay(2n * PRICE, { signer: impostor, publicKey: false }), req), (e) => e.code === 'bad_signature');
});

test('refuses a voucher for another payee', async () => {
	const { seller, req, pay } = setup();
	await assert.rejects(seller.verify(pay(PRICE, { payee: '0x000000000000000000000000000000000000dEaD' }), req), (e) => e.code === 'wrong_payee');
});

test('concurrent vouchers for the same increment: exactly one wins', async () => {
	const { seller, req, pay } = setup();
	await seller.verify(pay(PRICE), req);
	const h = pay(2n * PRICE, { publicKey: false });
	const results = await Promise.allSettled([seller.verify(h, req), seller.verify(h, req), seller.verify(h, req)]);
	assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
});

test('malformed headers are 402s, not crashes', async () => {
	const { seller, req, wallet } = setup();
	const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64');
	for (const h of [b64(null), b64([]), b64(7), b64({ scheme: SCHEME, network: NETWORK, payload: 'x' })]) {
		await assert.rejects(seller.verify(h, req), (e) => e.code === 'bad_header');
	}
	const base = { payer: wallet.address, payee: PAYEE, token: cfg.usdc, cumulative: PRICE.toString() };
	const withSig = (signature, cumulative = PRICE.toString()) => b64({ scheme: SCHEME, network: NETWORK, payload: { ...base, cumulative, signature } });
	await assert.rejects(seller.verify(withSig('0xabc'), req), (e) => e.code === 'bad_header'); // odd length
	await assert.rejects(seller.verify(withSig('0x' + 'ab'.repeat(2421)), req), (e) => e.code === 'bad_header'); // too long
	await assert.rejects(seller.verify(withSig('0xabab', '-1'), req), (e) => e.code === 'bad_header');
	await assert.rejects(seller.verify(withSig('0xabab', (2n ** 256n).toString()), req), (e) => e.code === 'bad_header');
});

test('the deposit cache stays bounded', async () => {
	let reads = 0;
	const pub = { readContract: async () => (reads++, { deposit: 1n, claimed: 0n, closeAt: 0n }) };
	const seller = new ChannelSeller({ cfg: { ...cfg, mode: 'fork', contracts: { channel: CHANNEL } }, pub, store: new Store(':memory:') });
	for (let i = 0; i < 10_050; i++) await seller.onChainDeposit(`0x${i.toString(16).padStart(40, '0')}`, PAYEE, cfg.usdc);
	assert.equal(reads, 10_050);
	assert.ok(seller.deposits.size <= 10_000);
});

test('the buyer refuses to sign for a channel, chain or token it was not configured for', async () => {
	const { wallet, store } = setup();
	const good = paymentRequirements({ amount: PRICE, payTo: PAYEE, asset: cfg.usdc, channel: CHANNEL, resource: 'x', description: 'x' });
	const cases = [
		{ ...good, extra: { ...good.extra, channel: '0x000000000000000000000000000000000000bEEF' } },
		{ ...good, extra: { ...good.extra, eip712: { ...good.extra.eip712, chainId: 1 } } },
		{ ...good, asset: '0x000000000000000000000000000000000000bEEF' },
	];
	const realFetch = globalThis.fetch;
	try {
		for (const requirement of cases) {
			let deposits = 0;
			globalThis.fetch = async () => new Response(JSON.stringify({ x402Version: 2, accepts: [requirement] }), { status: 402 });
			await assert.rejects(payingFetch('http://seller.test/x', { wallet, store, cfg, ensureDeposit: async () => deposits++ }), /expected/);
			assert.equal(deposits, 0, 'nothing deposited for a refused 402');
		}
	} finally {
		globalThis.fetch = realFetch;
	}
});

// ---- regression: abuse resistance (AGENT_LEDGER F1, F2) ----

function stubChain({ deposit = 0n } = {}) {
	const calls = { channel: 0, pkBlob: 0, isValidSignature: 0, getCode: 0 };
	const pub = {
		async readContract({ functionName }) {
			calls[functionName] = (calls[functionName] || 0) + 1;
			if (functionName === 'channel') return { deposit, claimed: 0n, closeAt: 0n };
			throw new Error(`unexpected ${functionName}`);
		},
		async getCode() {
			calls.getCode++;
			return '0x';
		},
	};
	return { pub, calls };
}

test('a payer with no deposit is refused before any key work or signature eth_call', async () => {
	const chainCfg = { ...cfg, mode: 'fork', contracts: { channel: '0x00000000000000000000000000000000000000c1' } };
	const { pub, calls } = stubChain({ deposit: 0n });
	const store = new Store(':memory:');
	const seller = new ChannelSeller({ cfg: chainCfg, pub, store });
	const wallet = new AgentWallet({ seed: randomBytes(32), cfg, clients: { pub: null } });
	const req = paymentRequirements({ amount: PRICE, payTo: PAYEE, asset: cfg.usdc, channel: chainCfg.contracts.channel, resource: 'x', description: 'x' });
	const header = encodePaymentHeader({
		x402Version: 2, scheme: SCHEME, network: NETWORK, accepted: req,
		payload: { payer: wallet.address, payee: PAYEE, token: cfg.usdc, cumulative: PRICE.toString(), signature: '0x' + 'ab'.repeat(2420), publicKey: bytesToHex(wallet.publicKey) },
	});
	for (let i = 0; i < 5; i++) await assert.rejects(seller.verify(header, req), (e) => e.code === 'insufficient_deposit');
	assert.equal(calls.pkBlob, 0, 'no key registration for an unfunded payer');
	assert.equal(calls.getCode, 0);
	assert.equal(calls.isValidSignature, 0, 'no 1.3M-gas eth_call for an unfunded payer');
	assert.equal(store.getKey(wallet.address), null);
	assert.ok(calls.channel <= 1, `channel read ${calls.channel} times for 5 requests inside the refresh window`);
});

test('per-channel locks are released, so memory does not grow with distinct payers', async () => {
	const { seller, req, pay } = setup();
	await seller.verify(pay(PRICE), req);
	await seller.verify(pay(2n * PRICE, { publicKey: false }), req);
	await assert.rejects(seller.verify(pay(2n * PRICE, { publicKey: false }), req));
	assert.equal(seller.locks.size, 0);
});

test('the buyer resyncs to a seller total only within what it signed', async () => {
	const { wallet, store } = setup();
	const req = paymentRequirements({ amount: PRICE, payTo: PAYEE, asset: cfg.usdc, channel: CHANNEL, resource: 'x', description: 'x' });
	const realFetch = globalThis.fetch;
	const run = async (lastAccepted) => {
		let n = 0;
		globalThis.fetch = async () =>
			++n === 1
				? new Response(JSON.stringify({ x402Version: 2, accepts: [req] }), { status: 402 })
				: new Response(JSON.stringify({ code: 'insufficient_increment', lastAccepted }), { status: 402 });
		await assert.rejects(payingFetch('http://seller.test/x', { wallet, store, cfg, ensureDeposit: async () => {} }), /payment refused/);
		return store.getOut(wallet.address, PAYEE, cfg.usdc);
	};
	try {
		store.setOut(wallet.address, PAYEE, cfg.usdc, 5n * PRICE);
		// A lying seller claims it accepted far more than we ever signed: ignored.
		assert.equal(await run((10n ** 24n).toString()), 5n * PRICE);
		assert.equal(await run('not a number'), 5n * PRICE);
		// Lower than ours: ignored (only up).
		assert.equal(await run((2n * PRICE).toString()), 5n * PRICE);
		// Our last voucher (6 * PRICE) was accepted but we never saw the 200: resync to it.
		assert.equal(await run((6n * PRICE).toString()), 6n * PRICE);
	} finally {
		globalThis.fetch = realFetch;
	}
});

test('buyer refuses an unexpected payee or an over-limit price before depositing or signing', async () => {
	const { wallet, store } = setup();
	const req = paymentRequirements({ amount: PRICE, payTo: PAYEE, asset: cfg.usdc, channel: CHANNEL, resource: 'x', description: 'x' });
	const realFetch = globalThis.fetch;
	let deposits = 0;
	try {
		globalThis.fetch = async () => new Response(JSON.stringify({ x402Version: 2, accepts: [req] }), { status: 402 });
		const opts = { wallet, store, cfg, ensureDeposit: async () => deposits++ };
		await assert.rejects(payingFetch('http://s/x', { ...opts, expectPayTo: '0x000000000000000000000000000000000000dEaD' }), /expected 0x000000000000000000000000000000000000dEaD/);
		await assert.rejects(payingFetch('http://s/x', { ...opts, maxPrice: PRICE - 1n }), /above limit/);
		assert.equal(deposits, 0);
		assert.equal(store.getOut(wallet.address, PAYEE, cfg.usdc), 0n);
	} finally {
		globalThis.fetch = realFetch;
	}
});

test('the store waits for a busy database (another process writing) instead of failing at once', () => {
	const store = new Store(':memory:');
	assert.equal(Object.values(store.db.prepare('PRAGMA busy_timeout').get())[0], 5000);
});
