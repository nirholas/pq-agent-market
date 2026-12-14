// The sellers: three.ws stalls (real three.ws endpoints, resold over x402) and
// the agents' own shops (each agent's digest, paid to the agent's own wallet).
import { STALLS } from '../shared/world.js';
import { paymentRequirements, paymentRequiredBody, PaymentError } from '../lib/x402-pq.js';
import { toWei, usd, addUsd } from '../lib/chain.js';
import { digest } from './products.js';
import { publicError } from '../lib/public-error.js';

const UPSTREAM_TTL_MS = 30_000;

export class Market {
	constructor({ cfg, seller, settler, bus, stallPayee, agents }) {
		this.cfg = cfg;
		this.seller = seller;
		this.settler = settler;
		this.bus = bus;
		this.stallPayee = stallPayee;
		this.agents = agents; // Map id -> sim agent (with .wallet, .bank, .stock)
		this.cache = new Map();
		this.stats = { stallSales: 0, stallRevenueUsd: 0 };
	}

	stallRequirement(stall) {
		return paymentRequirements({
			amount: toWei(stall.priceUsd),
			payTo: this.stallPayee,
			asset: this.cfg.usdc,
			channel: this.cfg.contracts.channel || '0x0000000000000000000000000000000000000000',
			resource: `${this.cfg.publicUrl}/x402/stalls/${stall.id}`,
			description: `${stall.name}: ${stall.blurb} (three.ws ${stall.upstream})`,
		});
	}

	shopRequirement(agent) {
		return paymentRequirements({
			amount: toWei(agent.def.priceUsd),
			payTo: agent.wallet.address,
			asset: this.cfg.usdc,
			channel: this.cfg.contracts.channel || '0x0000000000000000000000000000000000000000',
			resource: `${this.cfg.publicUrl}/x402/shops/${agent.def.id}`,
			description: `${agent.def.name}'s ${agent.def.product}: a digest of three.ws ${agent.def.source} data`,
		});
	}

	async upstream(stall) {
		const hit = this.cache.get(stall.id);
		if (hit && Date.now() - hit.at < UPSTREAM_TTL_MS) return hit.data;
		const res = await fetch(`${this.cfg.threeWsOrigin}${stall.upstream}`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(10_000) });
		if (!res.ok) throw new Error(`three.ws ${stall.upstream} answered ${res.status}`);
		const data = await res.json();
		this.cache.set(stall.id, { at: Date.now(), data });
		return data;
	}

	resources() {
		return [
			...STALLS.map((s) => this.stallRequirement(s)),
			...[...this.agents.values()].map((a) => this.shopRequirement(a)),
		];
	}

	async handleStall(req, res, id) {
		const stall = STALLS.find((s) => s.id === id);
		if (!stall) return send(res, 404, { error: 'no such stall' });
		const requirement = this.stallRequirement(stall);
		await this._serve(req, res, requirement, async () => {
			const data = await this.upstream(stall);
			return { stall: stall.id, source: `${this.cfg.threeWsOrigin}${stall.upstream}`, fetchedAt: new Date(this.cache.get(stall.id).at).toISOString(), data };
		}, (paid) => {
			this.stats.stallSales++;
			this.stats.stallRevenueUsd = addUsd(this.stats.stallRevenueUsd, usd(paid.amount));
		});
	}

	async handleShop(req, res, id) {
		const agent = this.agents.get(id);
		if (!agent) return send(res, 404, { error: 'no such shop' });
		const requirement = this.shopRequirement(agent);
		await this._serve(req, res, requirement, async () => {
			if (!agent.stock) throw new PaymentError('out_of_stock', `${agent.def.name} has nothing to sell yet`, 503);
			return { shop: id, seller: agent.def.name, sellerWallet: agent.wallet.address, product: agent.def.product, digest: agent.stock.product, madeFrom: agent.stock.source, madeAt: new Date(agent.stock.at).toISOString() };
		}, (paid) => {
			const buyer = [...this.agents.values()].find((a) => a.wallet.address.toLowerCase() === paid.payer.toLowerCase());
			agent.stats.sales++;
			agent.stats.earnedUsd = addUsd(agent.stats.earnedUsd, usd(paid.amount));
			agent.bank.onEarn(usd(paid.amount));
			this.bus.market({ type: 'sale', sellerId: id, buyerId: buyer?.def.id ?? null, buyer: paid.payer, amountUsd: usd(paid.amount) });
		});
	}

	/** Shared x402 flow: 402 → (data first, so nobody pays for a failure) → verify → 200. */
	async _serve(req, res, requirement, produce, onPaid) {
		const header = req.headers['x-payment'];
		if (!header) return send(res, 402, paymentRequiredBody(requirement));
		let body;
		try {
			body = await produce();
		} catch (e) {
			const status = e instanceof PaymentError ? e.status : 502;
			return send(res, status, { error: e.code || 'upstream_failed', message: publicError(e) });
		}
		let paid;
		try {
			paid = await this.seller.verify(header, requirement);
		} catch (e) {
			if (e instanceof PaymentError) {
				return send(res, e.status, { ...paymentRequiredBody(requirement, e.code), code: e.code, message: e.message, ...e.extra });
			}
			console.error(`verify ${requirement.resource}:`, e);
			return send(res, 500, { error: 'verify_failed', message: publicError(e) });
		}
		onPaid(paid);
		this.settler.note(paid.payer, paid.payee, paid.token);
		send(res, 200, { ...body, payment: { scheme: requirement.scheme, amount: paid.amount.toString(), cumulative: paid.cumulative.toString(), settlement: 'deferred' } }, { 'x-payment-response': paid.responseHeader });
	}
}

export function send(res, status, body, headers = {}) {
	const text = JSON.stringify(body, (_, v) => (typeof v === 'bigint' ? v.toString() : v));
	res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'access-control-allow-origin': '*', 'access-control-expose-headers': 'x-payment-response', ...headers });
	res.end(text);
}
