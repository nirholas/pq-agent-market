// Redeems accepted vouchers on-chain. Each seller channel settles when its
// unredeemed balance reaches SETTLE_MIN_USD, after SETTLE_EVERY vouchers, or once
// its oldest unredeemed voucher is SETTLE_MAX_AGE_MIN old. A daily gas budget
// caps what settlements and agent UserOperations may spend together.
import { formatEther, decodeErrorResult } from 'viem';
import { CHANNEL_ABI } from '../lib/x402-pq.js';
import { artifact } from '../scripts/lib/artifacts.js';
import { txUrl, usd, toWei, gasPriceOf } from '../lib/chain.js';
import { publicError } from '../lib/public-error.js';

const CHANNEL_ERRORS = artifact('PQPaymentChannel').abi;

export class Settler {
	constructor({ cfg, clients, store, bus, nameOf, env = process.env }) {
		this.cfg = cfg;
		this.pub = clients.pub;
		this.wallet = clients.wallet;
		this.sendLocked = clients.sendLocked;
		this.store = store;
		this.bus = bus;
		this.nameOf = nameOf;
		this.every = Number(env.SETTLE_EVERY || 12);
		this.minWei = toWei(Number(env.SETTLE_MIN_USD || 0.02));
		this.maxAgeMs = Number(env.SETTLE_MAX_AGE_MIN || 30) * 60_000;
		this.budgetWei = BigInt(Math.round(Number(env.GAS_BUDGET_BNB_PER_DAY || 0.01) * 1e18));
		this.queue = Promise.resolve();
		this.pending = new Set();
		this.warned = new Map();
		if (cfg.mode !== 'dry') setInterval(() => this.sweep().catch(() => {}), 60_000).unref();
	}

	gasSpentToday() {
		return this.store.gasCostSince(Date.now() - 86_400_000);
	}

	withinBudget() {
		return this.gasSpentToday() < this.budgetWei;
	}

	/** Called after every accepted voucher. */
	note(payer, payee, token) {
		if (this.cfg.mode === 'dry') return;
		const row = this.store.getIn(payer, payee, token);
		if (!row) return;
		const unredeemed = BigInt(row.cumulative) - BigInt(row.redeemed);
		if (row.since_redeem >= this.every || unredeemed >= this.minWei) this.enqueue(row);
	}

	/**
	 * Every minute: settle channels whose oldest voucher is old enough, and any channel
	 * whose payer has started a close (it could withdraw unredeemed funds once the close
	 * delay passes). The close check costs one read per waiting channel, capped per sweep.
	 */
	async sweep() {
		if (this.cfg.mode === 'dry') return; // nothing settles without a chain
		let checks = 0;
		for (const row of this.store.unredeemed()) {
			if (Date.now() - row.updated_at >= this.maxAgeMs) this.enqueue(row);
			else if (checks++ < 50 && (await this._closing(row))) this.enqueue(row);
		}
	}

	async _closing(row) {
		try {
			const c = await this.pub.readContract({ address: this.cfg.contracts.channel, abi: CHANNEL_ABI, functionName: 'channel', args: [row.payer, row.payee, row.token] });
			return c.closeAt !== 0n;
		} catch {
			return false; // unknown: the next sweep asks again
		}
	}

	enqueue(row) {
		const k = `${row.payer}:${row.payee}:${row.token}`;
		if (this.pending.has(k)) return;
		this.pending.add(k);
		const run = () => this._redeem(row).finally(() => this.pending.delete(k));
		this.queue = this.queue.then(run, run);
	}

	async _redeem(stale) {
		const row = this.store.getIn(stale.payer, stale.payee, stale.token);
		if (!row || BigInt(row.cumulative) <= BigInt(row.redeemed)) return;
		// Over budget, settlement waits, unless the payer is closing the channel: then the
		// vouchers must be redeemed before the close delay ends or their value is lost.
		if (!this.withinBudget() && !(await this._closing(row))) {
			const k = `${row.payer}:${row.payee}`;
			if (Date.now() - (this.warned.get(k) || 0) > 3_600_000) {
				this.warned.set(k, Date.now());
				this.bus.market({ type: 'error', message: `Daily gas budget reached (${formatEther(this.budgetWei)} BNB); settlement of ${this.nameOf(row.payer)} → ${this.nameOf(row.payee)} waits. Vouchers stay valid.` });
			}
			return;
		}
		const amount = BigInt(row.cumulative) - BigInt(row.redeemed);
		try {
			const gasPrice = await gasPriceOf(this.cfg, this.pub);
			const args = [row.payer, row.payee, row.token, BigInt(row.cumulative), row.signature];
			const gas = await this.pub.estimateContractGas({ address: this.cfg.contracts.channel, abi: CHANNEL_ABI, functionName: 'redeem', args, account: this.wallet.account, gasPrice });
			const hash = await this.sendLocked(() => this.wallet.writeContract({ address: this.cfg.contracts.channel, abi: CHANNEL_ABI, functionName: 'redeem', args, gas: (gas * 12n) / 10n, gasPrice, type: 'legacy' }));
			const r = await this.pub.waitForTransactionReceipt({ hash, timeout: 120_000 });
			if (r.status !== 'success') throw new Error(`redeem reverted (${hash})`);
			const gasCost = r.gasUsed * (r.effectiveGasPrice ?? gasPrice);
			this.store.markRedeemed(row.payer, row.payee, row.token, row.cumulative);
			this.store.addSettlement({ kind: 'redeem', payer: row.payer, payee: row.payee, amount, txHash: hash, gasUsed: r.gasUsed, gasCost });
			this.bus.market({
				type: 'settle',
				payer: row.payer,
				payee: row.payee,
				payerName: this.nameOf(row.payer),
				payeeName: this.nameOf(row.payee),
				amountUsd: usd(amount),
				txHash: hash,
				url: txUrl(this.cfg, hash),
				gasUsed: r.gasUsed.toString(),
			});
		} catch (e) {
			const reason = decode(e);
			if (reason === 'NothingToRedeem') {
				this.store.markRedeemed(row.payer, row.payee, row.token, row.cumulative);
				return;
			}
			this.bus.market({ type: 'error', message: `Settlement ${this.nameOf(row.payer)} → ${this.nameOf(row.payee)} failed: ${reason}` });
		}
	}
}

function decode(e) {
	const data = e?.walk?.((x) => typeof x?.data === 'string')?.data;
	if (data) {
		try {
			return decodeErrorResult({ abi: CHANNEL_ERRORS, data }).errorName;
		} catch {}
	}
	return publicError(e);
}
