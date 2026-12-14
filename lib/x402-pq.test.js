import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from '@noble/hashes/utils.js';
import { Store } from './store.js';
import { AgentWallet } from './wallet.js';
import { ChannelSeller, paymentRequirements, encodePaymentHeader, voucherDigest, SCHEME, NETWORK } from './x402-pq.js';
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
		const payload = { payer: wallet.address, payee, token: cfg.usdc, cumulative: cumulative.toString(), signature: signer.signDigest(digest) };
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
