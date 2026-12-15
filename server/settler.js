// Redeems accepted vouchers on-chain. Each seller channel settles when its
// unredeemed balance reaches SETTLE_MIN_USD, after SETTLE_EVERY vouchers, or once
// its oldest unredeemed voucher is SETTLE_MAX_AGE_MIN old. A daily gas budget
// caps what settlements and agent UserOperations may spend together.
//
// A payer who starts a close can withdraw the unredeemed balance once the close delay passes,
// so such channels settle at once. The settler learns about closes from the channel's
// CloseStarted / Deposited / Withdrawn logs (a top-up cancels a close). Its starting state, and
// its state after a gap too long to replay, comes from one channel() read per open row. If
// getLogs fails, that sweep falls back to reading up to 50 channels.
import { formatEther, decodeErrorResult, parseAbi } from 'viem';
import { CHANNEL_ABI } from '../lib/x402-pq.js';
import { artifact } from '../scripts/lib/artifacts.js';
import { txUrl, usd, toWei, gasPriceOf } from '../lib/chain.js';
import { publicError } from '../lib/public-error.js';
import { Metrics } from './metrics.js';

const CHANNEL_ERRORS = artifact('PQPaymentChannel').abi;
const CHANNEL_EVENTS = parseAbi([
	'event Deposited(address indexed payer, address indexed payee, address indexed token, uint256 amount, uint256 deposit)',
	'event CloseStarted(address indexed payer, address indexed payee, address indexed token, uint64 closeAt)',
	'event Withdrawn(address indexed payer, address indexed payee, address indexed token, uint256 amount)',
]);

const chanKey = (payer, payee, token) => `${payer}:${payee}:${token}`.toLowerCase();

export class Settler {
	constructor({ cfg, clients, store, bus, nameOf, env = process.env, metrics = new Metrics() }) {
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
		// Log following: closing channels, the last block replayed (null = not started), how
		// many blocks one getLogs may span, and the gap beyond which a re-read is cheaper.
		this.closing = new Set();
		this.logBlock = null;
		this.logRange = BigInt(env.SETTLE_LOG_RANGE || 1000);
		this.maxLag = BigInt(env.SETTLE_LOG_MAX_LAG || 20_000);
		this.m = {
			vouchers: metrics.counter('market_vouchers_accepted_total', 'Vouchers accepted by the sellers'),
			redemptions: metrics.counter('market_redemptions_total', 'Redemption attempts by result (ok, failed, nothing_to_redeem, over_budget)'),
			gas: metrics.counter('market_redeem_gas_bnb_total', 'BNB spent on redeem transactions since start'),
			logErrors: metrics.counter('market_settler_log_errors_total', 'Sweeps where following channel logs failed (getLogs or the start-up reads) and the settler read channels instead'),
		};
		metrics.gauge('market_closing_channels', 'Channels whose payer has started a close', () => this.closing.size);
		metrics.gauge('market_settler_log_block', 'Last block whose channel logs the settler has applied (0 = not following yet)', () => Number(this.logBlock ?? 0n));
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
		this.m.vouchers.inc();
		if (this.cfg.mode === 'dry') return;
		const row = this.store.getIn(payer, payee, token);
		if (!row) return;
		const unredeemed = BigInt(row.cumulative) - BigInt(row.redeemed);
		if (row.since_redeem >= this.every || unredeemed >= this.minWei) this.enqueue(row);
	}

	/**
	 * Every minute: settle channels whose oldest voucher is old enough, and any channel
	 * whose payer has started a close.
	 */
	async sweep() {
		if (this.cfg.mode === 'dry') return; // nothing settles without a chain
		const following = await this._follow();
		let checks = 0;
		for (const row of this.store.unredeemed()) {
			if (Date.now() - row.updated_at >= this.maxAgeMs) {
				this.enqueue(row);
				continue;
			}
			const closing = following ? this.closing.has(chanKey(row.payer, row.payee, row.token)) : checks++ < 50 && (await this._closing(row));
			if (closing) this.enqueue(row);
		}
	}

	/** Brings `closing` up to the chain head. Returns false when this sweep must poll instead. */
	async _follow() {
		try {
			const head = await this.pub.getBlockNumber();
			if (this.logBlock === null || head - this.logBlock > this.maxLag) return await this._resync(head);
			for (let from = this.logBlock + 1n; from <= head; ) {
				const to = from + this.logRange - 1n < head ? from + this.logRange - 1n : head;
				const logs = await this.pub.getLogs({ address: this.cfg.contracts.channel, events: CHANNEL_EVENTS, fromBlock: from, toBlock: to });
				this._apply(logs);
				this.logBlock = to;
				from = to + 1n;
			}
			return true;
		} catch {
			this.m.logErrors.inc();
			return false;
		}
	}

	/**
	 * Reads every open row's channel once, then follows logs from `head`. A change mined while
	 * the reads ran is seen twice (by a read and again in the logs after `head`); applying the
	 * logs in order still ends at the chain's current state.
	 */
	async _resync(head) {
		const closing = new Set();
		for (const row of this.store.unredeemed()) {
			const c = await this.pub.readContract({ address: this.cfg.contracts.channel, abi: CHANNEL_ABI, functionName: 'channel', args: [row.payer, row.payee, row.token] });
			if (c.closeAt !== 0n) closing.add(chanKey(row.payer, row.payee, row.token));
		}
		this.closing = closing;
		this.logBlock = head;
		return true;
	}

	_apply(logs) {
		const ordered = [...logs].sort((a, b) => (a.blockNumber === b.blockNumber ? a.logIndex - b.logIndex : a.blockNumber < b.blockNumber ? -1 : 1));
		for (const log of ordered) {
			const k = chanKey(log.args.payer, log.args.payee, log.args.token);
			if (log.eventName === 'CloseStarted') this.closing.add(k);
			else if (log.eventName === 'Deposited' || log.eventName === 'Withdrawn') this.closing.delete(k);
		}
	}

	async _closing(row) {
		const k = chanKey(row.payer, row.payee, row.token);
		if (this.logBlock !== null && this.closing.has(k)) return true;
		try {
			const c = await this.pub.readContract({ address: this.cfg.contracts.channel, abi: CHANNEL_ABI, functionName: 'channel', args: [row.payer, row.payee, row.token] });
			if (c.closeAt !== 0n) this.closing.add(k);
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
			this.m.redemptions.inc({ result: 'over_budget' });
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
			this.m.redemptions.inc({ result: 'ok' });
			this.m.gas.inc({}, Number(gasCost) / 1e18);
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
				this.m.redemptions.inc({ result: 'nothing_to_redeem' });
				this.store.markRedeemed(row.payer, row.payee, row.token, row.cumulative);
				return;
			}
			this.m.redemptions.inc({ result: 'failed' });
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
