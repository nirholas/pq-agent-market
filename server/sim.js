// The agents: where they walk and what they buy. Movement is simulated here
// (10 Hz) so every viewer sees the same world; every purchase is a real x402
// request with a real ML-DSA-44 voucher, made over HTTP to this server.
import { WORLD, STALLS, SHOP_SLOTS, frontOf } from '../shared/world.js';
import { payingFetch } from '../lib/x402-pq.js';
import { publicError } from '../lib/public-error.js';
import { usd, addUsd, toWei } from '../lib/chain.js';
import { digest, reaction } from './products.js';

export const AGENT_DEFS = [
	{ id: 'ada', name: 'Ada', color: '#f2a65a', source: 'yields', product: 'Yield Digest', priceUsd: 0.0015 },
	{ id: 'bo', name: 'Bo', color: '#5fb8ff', source: 'heatmap', product: 'Momentum Notes', priceUsd: 0.0015 },
	{ id: 'cyd', name: 'Cyd', color: '#b98cff', source: 'oracle', product: 'Oracle Picks', priceUsd: 0.003 },
	{ id: 'dex', name: 'Dex', color: '#6fdc8c', source: 'leaderboard', product: 'Top Trader Watch', priceUsd: 0.001 },
	{ id: 'eve', name: 'Eve', color: '#ff7aa8', source: 'datadesk', product: 'Data Drops', priceUsd: 0.0015 },
];

const RESTOCK_MS = 150_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (a, b) => a + Math.random() * (b - a);
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

export class Sim {
	constructor({ cfg, store, bus, agents, internalUrl, stallPayee, env = process.env }) {
		this.cfg = cfg;
		this.store = store;
		this.bus = bus;
		this.agents = agents; // Map id -> agent
		this.internalUrl = internalUrl;
		this.stallPayee = stallPayee;
		// Agents never pay more than this for one request, whatever a 402 asks.
		this.maxPrice = toWei(Number(env.AGENT_MAX_PRICE_USD || 0.01));
		this.dailyCapUsd = Number(env.AGENT_DAILY_USD || 1);
		this.running = false;
		let i = 0;
		for (const a of agents.values()) {
			a.index = i;
			a.shop = { id: `shop-${a.def.id}`, ...SHOP_SLOTS[i % SHOP_SLOTS.length] };
			const s = WORLD.spawn[i % WORLD.spawn.length];
			a.pos = [s[0], s[1]];
			a.heading = 0;
			a.state = 'idle';
			a.target = null;
			a.speech = null;
			a.speechUntil = 0;
			a.path = [];
			a.speed = rand(1.3, 1.6);
			a.stock = null;
			a.stats = { spentUsd: 0, earnedUsd: 0, purchases: 0, sales: 0 };
			i++;
		}
	}

	shops() {
		return [...this.agents.values()].map((a) => ({ id: a.shop.id, agentId: a.def.id, name: `${a.def.name}'s ${a.def.product}`, product: a.def.product, priceUsd: a.def.priceUsd, side: a.shop.side, z: a.shop.z, color: a.def.color, payTo: a.wallet.address }));
	}

	agentState(a, full = true) {
		const base = { id: a.def.id, pos: [+a.pos[0].toFixed(3), +a.pos[1].toFixed(3)], heading: +a.heading.toFixed(3), state: a.state, speech: Date.now() < a.speechUntil ? a.speech : null };
		if (!full) return base;
		return {
			...base,
			name: a.def.name,
			color: a.def.color,
			avatarUrl: a.def.avatarUrl || `${this.cfg.threeWsOrigin}/avatars/default.glb`,
			address: a.wallet.address,
			erc8004Id: a.erc8004Id ?? null,
			target: a.target,
			usdc: a.bank.balances.usdc,
			bnb: a.bank.balances.bnb,
			...a.stats,
			ready: a.bank.ready,
		};
	}

	start() {
		this.running = true;
		let last = Date.now();
		let n = 0;
		this.timer = setInterval(() => {
			const now = Date.now();
			this.step((now - last) / 1000);
			last = now;
			// every 2nd step (5 Hz) positions; every 20th (each 2 s) full state incl. balances and stats
			if (++n % 2 === 0) this.bus.send('tick', { t: now, agents: [...this.agents.values()].map((a) => this.agentState(a, n % 20 === 0)) });
		}, 100);
		for (const a of this.agents.values()) this.brain(a).catch((e) => this.bus.market({ type: 'error', agentId: a.def.id, message: `brain stopped: ${publicError(e)}` }));
		setInterval(() => {
			for (const a of this.agents.values()) a.bank.refresh().catch(() => {});
		}, 30_000).unref();
	}

	step(dt) {
		for (const a of this.agents.values()) {
			if (!a.path.length) continue;
			const [tx, tz] = a.path[0];
			const dx = tx - a.pos[0];
			const dz = tz - a.pos[1];
			const d = Math.hypot(dx, dz);
			const stepLen = a.speed * dt;
			if (d <= stepLen) {
				a.pos = [tx, tz];
				a.path.shift();
				if (!a.path.length) {
					a.onArrive?.();
					a.onArrive = null;
				}
			} else {
				a.pos = [a.pos[0] + (dx / d) * stepLen, a.pos[1] + (dz / d) * stepLen];
				const want = Math.atan2(dx, dz);
				let diff = want - a.heading;
				while (diff > Math.PI) diff -= 2 * Math.PI;
				while (diff < -Math.PI) diff += 2 * Math.PI;
				a.heading += diff * Math.min(1, dt * 8);
			}
		}
	}

	say(a, text, ms = 5000) {
		a.speech = text;
		a.speechUntil = Date.now() + ms;
	}

	/** Walk along the lane on the target's side, then step up to the counter. */
	walkTo(a, spot, targetId) {
		const front = frontOf(spot);
		const queued = [...this.agents.values()].filter((o) => o !== a && o.target === targetId).length;
		const dest = [front[0], front[1] + queued * 1.1 * (front[1] > 0 ? -1 : 1)];
		const laneX = (spot.side > 0 ? WORLD.lanes[1] : WORLD.lanes[0]) + (a.index - 2) * 0.3;
		const path = [];
		if (Math.abs(a.pos[0] - laneX) > 0.4) path.push([laneX, a.pos[1]]);
		path.push([laneX, dest[1]]);
		path.push(dest);
		a.path = path;
		a.target = targetId;
		a.state = 'walking';
		return new Promise((resolve) => (a.onArrive = resolve));
	}

	async brain(a) {
		await sleep(rand(500, 4000));
		while (this.running) {
			try {
				if (!a.bank.ready) {
					a.state = 'idle';
					this.say(a, 'Setting up my post-quantum wallet…', 8000);
					await a.bank.ensureReady();
					this.say(a, `Wallet live: ${a.wallet.address.slice(0, 6)}…${a.wallet.address.slice(-4)}`, 6000);
				}
				if (this.store.spentToday(a.def.id) >= this.dailyCapUsd) {
					this.say(a, 'Daily budget spent. Just browsing now.', 6000);
					await this.wander(a);
					continue;
				}
				if (!a.stock || Date.now() - a.stock.at > RESTOCK_MS) await this.restock(a);
				else await this.shop(a);
			} catch (e) {
				a.state = 'idle';
				this.say(a, 'Something went wrong, retrying soon.', 5000);
				this.bus.market({ type: 'error', agentId: a.def.id, message: publicError(e) });
				await sleep(rand(15_000, 25_000));
			}
			await sleep(rand(1500, 4000));
		}
	}

	async wander(a) {
		const spot = { side: Math.random() < 0.5 ? -1 : 1, z: rand(-35, 35) };
		await this.walkTo(a, spot, null);
		a.state = 'idle';
		a.target = null;
		await sleep(rand(8000, 15000));
	}

	async restock(a) {
		const stall = STALLS.find((s) => s.id === a.def.source);
		this.say(a, `Off to the ${stall.name} for fresh data.`, 4000);
		await this.walkTo(a, stall, stall.id);
		const body = await this.buy(a, `/x402/stalls/${stall.id}`, stall.id, this.stallPayee);
		const product = digest(stall.id, body.data);
		if (product) {
			a.stock = { at: Date.now(), source: body.source, product };
			this.say(a, product.summary, 7000);
			this.bus.market({ type: 'data', agentId: a.def.id, target: stall.id, summary: product.summary });
		}
		a.state = 'reading';
		await sleep(rand(2500, 4000));
		a.state = 'restocking';
		this.say(a, `Back to my shop to sell ${a.def.product}.`, 4000);
		await this.walkTo(a, a.shop, a.shop.id);
		a.state = 'selling';
		a.target = null;
		await sleep(rand(7000, 12000));
	}

	async shop(a) {
		// Prefer nearby places: other agents' shops with stock, and stalls that are not our own source.
		const options = [];
		for (const o of this.agents.values()) {
			if (o !== a && o.stock && o.bank.ready) options.push({ kind: 'shop', spot: o.shop, id: o.shop.id, path: `/x402/shops/${o.def.id}`, seller: o });
		}
		for (const s of STALLS) if (s.id !== a.def.source) options.push({ kind: 'stall', spot: s, id: s.id, path: `/x402/stalls/${s.id}` });
		if (!options.length) return this.wander(a);
		const weights = options.map((o) => (o.kind === 'shop' ? 1.6 : 1) / (8 + dist(a.pos, frontOf(o.spot))));
		let r = Math.random() * weights.reduce((x, y) => x + y, 0);
		const pick = options.find((_, i) => (r -= weights[i]) <= 0) || options[0];
		this.say(a, pick.kind === 'shop' ? `Let's see what ${pick.seller.def.name} has.` : `Checking the ${pick.spot.name}.`, 3500);
		await this.walkTo(a, pick.spot, pick.id);
		const body = await this.buy(a, pick.path, pick.id, pick.kind === 'shop' ? pick.seller.wallet.address : this.stallPayee);
		const line = pick.kind === 'shop' ? reaction(body.digest) : digest(pick.id, body.data)?.summary;
		if (line) {
			this.say(a, line, 6500);
			this.bus.market({ type: 'data', agentId: a.def.id, target: pick.id, summary: line });
		}
		a.state = 'reading';
		await sleep(rand(3000, 5000));
		a.target = null;
	}

	async buy(a, path, targetId, expectPayTo) {
		const url = `${this.internalUrl}${path}`;
		this.bus.market({ type: 'request', agentId: a.def.id, target: targetId, url: `${this.cfg.publicUrl}${path}` });
		a.state = 'queueing';
		const sendPublicKey = !a.keySent;
		const { response, paid } = await payingFetch(url, {
			wallet: a.wallet,
			store: this.store,
			cfg: this.cfg,
			sendPublicKey,
			maxPrice: this.maxPrice,
			expectPayTo,
			ensureDeposit: (payee, needed) => a.bank.ensureDeposit(payee, needed),
			onEvent: (e) => {
				if (e.type === 'challenge') {
					a.state = 'paying';
					this.bus.market({ type: 'challenge', agentId: a.def.id, target: targetId, priceUsd: usd(BigInt(e.requirement.amount)), payTo: e.requirement.payTo, scheme: e.requirement.scheme });
				} else if (e.type === 'voucher') {
					this.bus.market({ type: 'voucher', agentId: a.def.id, target: targetId, amountUsd: usd(e.amount), cumulativeUsd: usd(e.cumulative), sigBytes: e.sigBytes });
				}
			},
		});
		if (!paid) throw new Error(`${path} did not ask for payment (HTTP ${response.status})`);
		a.keySent = true;
		const body = await response.json();
		const amountUsd = usd(paid.amount);
		a.stats.purchases++;
		a.stats.spentUsd = addUsd(a.stats.spentUsd, amountUsd);
		a.bank.onSpend(amountUsd);
		this.store.addSpend(a.def.id, amountUsd);
		this.bus.market({ type: 'paid', agentId: a.def.id, target: targetId, amountUsd, latencyMs: paid.latencyMs });
		return body;
	}
}
