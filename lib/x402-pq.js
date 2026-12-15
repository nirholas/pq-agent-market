// x402 scheme `pq-channel`: pay-per-request over a PQPaymentChannel on BNB Smart
// Chain, authorised by post-quantum (ML-DSA-44) vouchers.
//
// Wire format (x402 v2 shapes, carried in the v1 X-PAYMENT header that three.ws
// clients already send):
//
//   402 body   { x402Version: 2, error, resource, accepts: [PaymentRequirements] }
//   PaymentRequirements = { scheme: "pq-channel", network: "eip155:56", amount,
//     asset, payTo, maxTimeoutSeconds, extra: { channel, eip712, signatures } }
//   X-PAYMENT  base64(JSON { x402Version: 2, scheme, network, accepted,
//     payload: { payer, payee, token, cumulative, signature, publicKey? } })
//   X-PAYMENT-RESPONSE  base64(JSON { success, scheme, network, payer,
//     cumulative, amount, settlement: "deferred" })
//
// `cumulative` is the payer's new running total on the channel; the payment for
// this request is cumulative minus the last total the seller accepted.
// `signature` signs the EIP-712 Voucher(payer, payee, token, cumulative) digest
// of the channel contract. A PQAgentAccount signs with ML-DSA-44 (checked on-chain
// through ERC-1271); an EOA signs with ECDSA. `publicKey` (1,312 bytes) is sent
// once so the seller can verify later vouchers off-chain in about a millisecond
// instead of an eth_call.

import { hashTypedData, getAddress, keccak256, parseAbi, isAddressEqual, recoverAddress } from 'viem';
import { prepareBlob, verifyBytes, hexToBytes, bytesToHex, assertNonDegenerate, PK_BYTES } from './pq.js';
import { replaySafeHash } from './replay-safe.js';

export { replaySafeHash };

export const SCHEME = 'pq-channel';
export const NETWORK = 'eip155:56';
export const DOMAIN_NAME = 'three.ws PQ x402 channel';
export const DOMAIN_VERSION = '1';

export const CHANNEL_ABI = parseAbi([
	'struct Channel { uint256 deposit; uint256 claimed; uint64 closeAt; }',
	'function channel(address payer, address payee, address token) view returns (Channel)',
	'function deposit(address payee, address token, uint256 amount)',
	'function redeem(address payer, address payee, address token, uint256 cumulative, bytes signature)',
	'function voucherDigest(address payer, address payee, address token, uint256 cumulative) view returns (bytes32)',
	'event Redeemed(address indexed payer, address indexed payee, address indexed token, uint256 amount, uint256 cumulative)',
]);
const ACCOUNT_ABI = parseAbi([
	'function pkBlob() view returns (address)',
	'function isValidSignature(bytes32 hash, bytes signature) view returns (bytes4)',
]);

export const VOUCHER_TYPES = {
	Voucher: [
		{ name: 'payer', type: 'address' },
		{ name: 'payee', type: 'address' },
		{ name: 'token', type: 'address' },
		{ name: 'cumulative', type: 'uint256' },
	],
};

export function domain(channel, chainId = 56) {
	return { name: DOMAIN_NAME, version: DOMAIN_VERSION, chainId, verifyingContract: channel };
}

export function voucherDigest({ channel, chainId = 56, payer, payee, token, cumulative }) {
	return hashTypedData({
		domain: domain(channel, chainId),
		types: VOUCHER_TYPES,
		primaryType: 'Voucher',
		message: { payer, payee, token, cumulative: BigInt(cumulative) },
	});
}

const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64');
const unb64 = (s) => JSON.parse(Buffer.from(s, 'base64').toString('utf8'));

export function paymentRequirements({ amount, payTo, asset, channel, chainId = 56, resource, description, mimeType = 'application/json' }) {
	return {
		scheme: SCHEME,
		network: NETWORK,
		amount: amount.toString(),
		asset,
		payTo,
		resource,
		description,
		mimeType,
		maxTimeoutSeconds: 60,
		extra: {
			channel,
			eip712: { ...domain(channel, chainId), primaryType: 'Voucher', types: VOUCHER_TYPES },
			signatures: ['ML-DSA-44 (FIPS 204) via ERC-1271', 'ECDSA secp256k1'],
			spec: 'https://github.com/nirholas/pq-agent-market/blob/main/docs/X402-PQ-CHANNEL.md',
		},
	};
}

export function paymentRequiredBody(requirements, error = 'payment_required') {
	return { x402Version: 2, error, resource: { url: requirements.resource, description: requirements.description, mimeType: requirements.mimeType }, accepts: [requirements] };
}

export const encodePaymentHeader = (p) => b64(p);
export const decodePaymentHeader = (h) => unb64(h);
export const encodeResponseHeader = (r) => b64(r);
export const decodeResponseHeader = (h) => unb64(h);

const ZERO = '0x0000000000000000000000000000000000000000';
// A cache entry per payer address; without a cap, requests naming random payers grow it forever.
const DEPOSIT_CACHE_MAX = 10_000;
// ML-DSA-44 signatures are 2,420 bytes and ECDSA 65; nothing longer is a voucher.
const MAX_SIG_BYTES = 2420;

export class PaymentError extends Error {
	constructor(code, message, status = 402, extra = {}) {
		super(message);
		this.code = code;
		this.status = status;
		this.extra = extra;
	}
}

/**
 * Seller-side verification of one X-PAYMENT header against one requirement.
 * Accepting is atomic per channel (compare-and-swap in the store), so two
 * concurrent requests can never both spend the same increment.
 */
const DEPOSIT_TTL_MS = 15_000;
const MIN_REFRESH_MS = 3_000;

export class ChannelSeller {
	/** @param {{ cfg, pub, store, depositCache?: Map }} o */
	constructor({ cfg, pub, store }) {
		this.cfg = cfg;
		this.pub = pub;
		this.store = store;
		this.deposits = new Map();
		this.locks = new Map();
	}

	async _lock(key, fn) {
		const prev = this.locks.get(key) || Promise.resolve();
		let release;
		const next = new Promise((r) => (release = r));
		const tail = prev.then(() => next);
		this.locks.set(key, tail);
		await prev;
		try {
			return await fn();
		} finally {
			release();
			// Only the last waiter removes the entry; compare with what was stored.
			if (this.locks.get(key) === tail) this.locks.delete(key);
		}
	}

	/**
	 * The channel's usable deposit (0 while closing), cached for 15 s. `force`
	 * re-reads the chain, but never more often than every MIN_REFRESH_MS per
	 * channel, so a stream of bad vouchers cannot turn into a stream of RPC calls.
	 */
	async onChainDeposit(payer, payee, token, force = false) {
		if (this.cfg.mode === 'dry') return 10n ** 30n;
		const k = `${payer}:${payee}:${token}`.toLowerCase();
		const hit = this.deposits.get(k);
		const age = hit ? Date.now() - hit.at : Infinity;
		if (hit && (age < MIN_REFRESH_MS || (!force && age < DEPOSIT_TTL_MS))) return hit.value;
		const c = await this.pub.readContract({ address: this.cfg.contracts.channel, abi: CHANNEL_ABI, functionName: 'channel', args: [payer, payee, token] });
		const value = c.closeAt === 0n ? c.deposit : 0n; // a closing channel takes no new vouchers
		this.deposits.delete(k); // re-insert so the Map's order is least recently refreshed first
		this.deposits.set(k, { value, claimed: c.claimed, at: Date.now() });
		if (this.deposits.size > DEPOSIT_CACHE_MAX) this.deposits.delete(this.deposits.keys().next().value);
		return value;
	}

	/** Prove `publicKeyHex` controls `account` by matching its on-chain key blob. */
	async registerKey(account, publicKeyHex) {
		const pk = hexToBytes(publicKeyHex);
		if (pk.length !== PK_BYTES) throw new PaymentError('bad_key', 'publicKey must be 1312 bytes', 400);
		assertNonDegenerate(pk);
		if (this.cfg.mode !== 'dry') {
			const blob = bytesToHex(prepareBlob(pk));
			const onchainBlob = await this.pub.readContract({ address: account, abi: ACCOUNT_ABI, functionName: 'pkBlob' }).catch(() => null);
			if (!onchainBlob) throw new PaymentError('not_pq_account', 'payer is not a deployed PQAgentAccount', 400);
			const code = await this.pub.getCode({ address: onchainBlob });
			if (!code || keccak256(code) !== keccak256(blob)) throw new PaymentError('key_mismatch', 'publicKey does not match the account key blob', 400);
		}
		this.store.putKey(account, publicKeyHex);
	}

	async _signatureOk(payer, digest, signature) {
		const sigBytes = (signature.length - 2) / 2;
		if (sigBytes === 65) {
			return isAddressEqual(await recoverAddress({ hash: digest, signature }), payer);
		}
		const pkHex = this.store.getKey(payer);
		if (pkHex) {
			const signed = replaySafeHash({ account: payer, chainId: this.cfg.chainId, hash: digest });
			if (verifyBytes(hexToBytes(signature), hexToBytes(signed), hexToBytes(pkHex))) return true;
			// The account may have rotated its key: forget the cached one and ask the chain,
			// which also honours the previous key during its grace period.
			if (this.cfg.mode === 'dry') return false;
			this.store.deleteKey(payer);
		}
		if (this.cfg.mode === 'dry') return false;
		const magic = await this.pub
			.readContract({ address: payer, abi: ACCOUNT_ABI, functionName: 'isValidSignature', args: [digest, signature] })
			.catch(() => '0x');
		return magic === '0x1626ba7e';
	}

	/**
	 * @returns {Promise<{ payer, amount, cumulative, responseHeader }>}
	 */
	async verify(header, requirement) {
		let p;
		try {
			p = decodePaymentHeader(header);
		} catch {
			throw new PaymentError('bad_header', 'X-PAYMENT is not base64 JSON');
		}
		if (!p || typeof p !== 'object' || Array.isArray(p)) throw new PaymentError('bad_header', 'X-PAYMENT must be a JSON object');
		if (p.scheme !== SCHEME || p.network !== NETWORK) throw new PaymentError('wrong_scheme', `expected ${SCHEME} on ${NETWORK}`);
		const { payload } = p;
		if (!payload || typeof payload !== 'object') throw new PaymentError('bad_header', 'missing payload');
		let payer, payee, token, cumulative;
		try {
			payer = getAddress(payload.payer);
			payee = getAddress(payload.payee);
			token = getAddress(payload.token);
			cumulative = BigInt(payload.cumulative);
		} catch {
			throw new PaymentError('bad_header', 'payer, payee, token and cumulative are required');
		}
		if (!isAddressEqual(payee, requirement.payTo)) throw new PaymentError('wrong_payee', 'voucher is for a different payee');
		if (!isAddressEqual(token, requirement.asset)) throw new PaymentError('wrong_asset', 'voucher is for a different token');
		if (typeof payload.signature !== 'string' || !/^0x(?:[0-9a-fA-F]{2})+$/.test(payload.signature) || payload.signature.length > 2 + 2 * MAX_SIG_BYTES) {
			throw new PaymentError('bad_header', 'signature must be whole bytes of hex, at most 2420 bytes');
		}
		if (cumulative <= 0n || cumulative >= 2n ** 256n) throw new PaymentError('bad_header', 'cumulative must be a positive uint256');

		if (payload.publicKey != null && typeof payload.publicKey !== 'string') throw new PaymentError('bad_header', 'publicKey must be hex');

		const price = BigInt(requirement.amount);
		return this._lock(`${payer}:${payee}:${token}`.toLowerCase(), async () => {
			// Cheapest checks first: arithmetic, then one (cached) channel read. Only a
			// payer that has really deposited for this payee reaches the expensive
			// steps below (key blob derivation, signature verification).
			const row = this.store.getIn(payer, payee, token);
			const prev = row ? BigInt(row.cumulative) : await this._claimedOnChain(payer, payee, token);
			if (cumulative - prev < price) {
				throw new PaymentError('insufficient_increment', `voucher adds ${cumulative - prev}, price is ${price}; last accepted total is ${prev}`, 402, { lastAccepted: prev.toString() });
			}
			let dep = await this.onChainDeposit(payer, payee, token);
			if (cumulative > dep) dep = await this.onChainDeposit(payer, payee, token, true);
			if (cumulative > dep) throw new PaymentError('insufficient_deposit', `channel deposit ${dep} is below voucher total ${cumulative}`);

			if (payload.publicKey && !this.store.getKey(payer)) await this.registerKey(payer, payload.publicKey);

			const digest = voucherDigest({ channel: this.cfg.contracts.channel || requirement.extra.channel, chainId: this.cfg.chainId, payer, payee, token, cumulative });
			if (!(await this._signatureOk(payer, digest, payload.signature))) throw new PaymentError('bad_signature', 'voucher signature does not verify');

			if (!this.store.acceptIn(payer, payee, token, prev, cumulative, payload.signature)) {
				throw new PaymentError('race', 'a newer voucher was accepted first; retry with the current total', 409);
			}
			const amount = cumulative - prev;
			return {
				payer,
				payee,
				token,
				amount,
				cumulative,
				responseHeader: encodeResponseHeader({ success: true, scheme: SCHEME, network: NETWORK, payer, cumulative: cumulative.toString(), amount: amount.toString(), settlement: 'deferred' }),
			};
		});
	}

	async _claimedOnChain(payer, payee, token) {
		if (this.cfg.mode === 'dry') return 0n;
		await this.onChainDeposit(payer, payee, token);
		return this.deposits.get(`${payer}:${payee}:${token}`.toLowerCase())?.claimed ?? 0n;
	}
}

/**
 * Buyer-side fetch: GET → 402 → sign a voucher for (last total + price) → retry.
 * `wallet` is an AgentWallet; `ensureDeposit(payee, needed)` tops the channel up.
 */
export async function payingFetch(url, { wallet, store, cfg, ensureDeposit, maxPrice, expectPayTo, onEvent = () => {}, sendPublicKey }) {
	const first = await fetch(url, { headers: { accept: 'application/json' } });
	if (first.status !== 402) return { response: first, paid: null };
	const body = await first.json();
	const req = (body.accepts || []).find((a) => a.scheme === SCHEME && a.network === NETWORK);
	if (!req) throw new Error(`no ${SCHEME} option in 402 from ${url}`);
	const price = BigInt(req.amount);
	if (maxPrice != null && price > maxPrice) throw new Error(`price ${price} above limit ${maxPrice}`);
	onEvent({ type: 'challenge', requirement: req });

	// The voucher's EIP-712 domain and token come from the seller's 402. Only sign for the
	// channel, chain and token this buyer is configured for: otherwise a seller could have
	// our running total signed over a domain where it is worth something else.
	if (cfg) {
		const channel = cfg.contracts?.channel || ZERO;
		if (!req.extra?.channel || !isAddressEqual(req.extra.channel, channel)) throw new Error(`402 from ${url} names channel ${req.extra?.channel}, expected ${channel}`);
		if (Number(req.extra.eip712?.chainId) !== cfg.chainId) throw new Error(`402 from ${url} names chain ${req.extra.eip712?.chainId}, expected ${cfg.chainId}`);
		if (cfg.usdc && !isAddressEqual(req.asset, cfg.usdc)) throw new Error(`402 from ${url} asks for token ${req.asset}, expected ${cfg.usdc}`);
	}
	// A buyer that knows who it is paying refuses any other payee before depositing.
	if (expectPayTo && !isAddressEqual(req.payTo, expectPayTo)) throw new Error(`402 from ${url} pays ${req.payTo}, expected ${expectPayTo}`);
	const payee = getAddress(req.payTo);
	const token = getAddress(req.asset);
	const prev = store.getOut(wallet.address, payee, token);
	const cumulative = prev + price;
	await ensureDeposit(payee, cumulative);
	const digest = voucherDigest({ channel: req.extra.channel, chainId: req.extra.eip712.chainId, payer: wallet.address, payee, token, cumulative });
	const signature = wallet.signErc1271(digest, Number(req.extra.eip712.chainId));
	onEvent({ type: 'voucher', amount: price, cumulative, sigBytes: (signature.length - 2) / 2 });
	const payload = { payer: wallet.address, payee, token, cumulative: cumulative.toString(), signature };
	// 'auto': send the 1,312-byte key only with the first voucher on a channel; the seller
	// keeps it (and can always fall back to the chain).
	if (sendPublicKey === 'auto' ? prev === 0n : sendPublicKey) payload.publicKey = bytesToHex(wallet.publicKey);
	const header = encodePaymentHeader({ x402Version: 2, scheme: SCHEME, network: NETWORK, accepted: req, payload });
	const t0 = Date.now();
	const second = await fetch(url, { headers: { accept: 'application/json', 'x-payment': header } });
	if (second.status === 200) {
		store.setOut(wallet.address, payee, token, cumulative);
		const resp = second.headers.get('x-payment-response');
		return { response: second, paid: { amount: price, cumulative, payee, latencyMs: Date.now() - t0, receipt: resp ? decodeResponseHeader(resp) : null } };
	}
	const err = await second.json().catch(() => ({}));
	// If the seller accepted a voucher whose 200 we never saw, its total is ahead of ours: resync.
	// Only within what we have actually signed (up to `cumulative`, just sent). A seller can't
	// have accepted more, and believing a bigger number would make our next voucher hand it
	// the rest of the deposit.
	if (err.code === 'insufficient_increment' && err.lastAccepted != null) {
		let seen = null;
		try {
			seen = BigInt(err.lastAccepted);
		} catch {}
		if (seen != null && seen > prev && seen <= cumulative) store.setOut(wallet.address, payee, token, seen);
		else onEvent({ type: 'resync_refused', payee, lastAccepted: String(err.lastAccepted), ours: prev });
	}
	throw new Error(`payment refused (${second.status} ${err.code || ''}): ${err.message || ''}`);
}
