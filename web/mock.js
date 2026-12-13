// ?mock=1 only: a local stand-in for the market server so the client can be
// built and demoed offline. Everything here is invented and labelled MOCK: the
// snapshot reports mode "mock", tx hashes start with 0x00000000 and carry
// mock: true, and explorer links point nowhere.

import { WORLD, STALLS, SHOP_SLOTS, frontOf } from '/shared/world.js';

const NAMES = [
	['ada', 'Ada', '#f2a65a', 'Top-3 yield digest', 0.0015],
	['bo', 'Bo', '#5ab0f2', 'Momentum brief', 0.0015],
	['cy', 'Cy', '#7bd389', 'Oracle summary', 0.0025],
	['dee', 'Dee', '#e56b9f', 'Leaderboard notes', 0.001],
	['eli', 'Eli', '#b48cf2', 'Dataset picks', 0.0012],
];
const LINES = {
	yields: ['Best pool today pays 18.4% APY', 'Stablecoin pools are flat around 6%', 'A new pool jumped into the top 5'],
	heatmap: ['Momentum is hot on 4 tokens', 'Majors cooling off this hour', 'One token up 22% in 24h'],
	oracle: ['Oracle flagged 4 calls; backtests 3/5 green', 'New high-confidence call posted', 'Backtest win rate holding at 61%'],
	leaderboard: ['Top oracle agent: 71% hit rate', 'Leaderboard reshuffled at the top', 'Five agents above 50 actions'],
	datadesk: ['18 datasets, 2 dropped today', 'New dataset: DEX volume by hour', 'Catalogue grew by 3 sources'],
};

const rand = (a, b) => a + Math.random() * (b - a);
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const hex = (n) => Array.from({ length: n }, () => Math.floor(Math.random() * 16).toString(16)).join('');
const fakeAddr = () => '0x' + hex(40);
const mockTx = () => '0x00000000' + hex(56);

export function connectMock(handlers) {
	const now = () => Date.now();
	const shops = NAMES.map(([id, name, color, product, price], i) => ({
		id: `shop-${id}`, agentId: id, name: `${name}'s Shop`, priceUsd: price, side: SHOP_SLOTS[i].side, z: SHOP_SLOTS[i].z, product, color,
	}));
	const agents = NAMES.map(([id, name, color], i) => {
		const sp = WORLD.spawn[i];
		return {
			id, name, color,
			avatarUrl: 'https://three.ws/avatars/default.glb',
			address: fakeAddr(),
			erc8004Id: String(400 + i),
			pos: [sp[0], sp[1]], heading: 0, state: 'idle', target: null, speech: null,
			usdc: '0.5000', bnb: '0.0030', spentUsd: 0, earnedUsd: 0, purchases: 0, sales: 0,
			_path: [], _wait: rand(0.5, 3), _cum: {}, _speed: rand(1.3, 1.6),
		};
	});
	const stalls = STALLS.map((s) => ({ ...s, payTo: fakeAddr() }));
	const snapshot = () => ({
		t: now(),
		chain: { id: 56, name: 'BNB Smart Chain', explorer: 'https://bscscan.com', mode: 'mock' },
		contracts: {},
		stalls,
		shops,
		agents: agents.map(publicState),
	});
	function publicState(a) {
		const { _path, _wait, _cum, _speed, _job, ...rest } = a;
		return rest;
	}

	const emit = (data) => handlers.market?.({ t: now(), ...data });
	let unsettled = [];

	function planPath(a, dest) {
		// spread agents so two never share a walking line or a queue spot
		const k = agents.indexOf(a) - 2;
		dest = [dest[0] - Math.sign(dest[0]) * Math.abs(k) * 0.25, dest[1] + k * 0.6];
		const lane = WORLD.lanes[dest[0] < 0 ? 0 : 1] + k * 0.35;
		const pts = [];
		if (Math.abs(a.pos[0] - lane) > 0.3) pts.push([lane, a.pos[1]]);
		pts.push([lane, dest[1]]);
		pts.push(dest);
		a._path = pts;
	}

	function chooseJob(a) {
		const me = agents.indexOf(a);
		if (Math.random() < 0.3) {
			const others = shops.filter((s) => s.agentId !== a.id);
			const shop = pick(others);
			return { kind: 'shop', target: shop.id, spot: shop, price: shop.priceUsd, payTo: agents.find((x) => x.id === shop.agentId).address, seller: shop.agentId };
		}
		const stall = pick(stalls);
		return { kind: 'stall', target: stall.id, spot: stall, price: stall.priceUsd, payTo: stall.payTo };
		void me;
	}

	function step(a, dt) {
		if (a._path.length) {
			const [tx, tz] = a._path[0];
			const dx = tx - a.pos[0], dz = tz - a.pos[1];
			const d = Math.hypot(dx, dz);
			const mv = a._speed * dt;
			if (d <= mv) {
				a.pos = [tx, tz];
				a._path.shift();
				if (!a._path.length) arrive(a);
			} else {
				a.pos = [a.pos[0] + (dx / d) * mv, a.pos[1] + (dz / d) * mv];
				a.heading = Math.atan2(dx, dz);
			}
			return;
		}
		a._wait -= dt;
		if (a._wait > 0 || a._job) return;
		const job = chooseJob(a);
		a._job = job;
		a.target = job.target;
		a.state = 'walking';
		a.speech = null;
		planPath(a, frontOf(job.spot));
	}

	function arrive(a) {
		const job = a._job;
		a.state = 'queueing';
		a.heading = job.spot.side < 0 ? -Math.PI / 2 : Math.PI / 2;
		const url = job.kind === 'stall' ? `https://three.ws${job.spot.upstream}` : `/x402/agents/${job.seller}/report`;
		const seq = [
			[300, () => emit({ type: 'request', agentId: a.id, target: job.target, url })],
			[900, () => {
				a.state = 'paying';
				emit({ type: 'challenge', agentId: a.id, target: job.target, priceUsd: job.price, payTo: job.payTo, scheme: 'pq-channel' });
			}],
			[1700, () => {
				a._cum[job.payTo] = (a._cum[job.payTo] || 0) + job.price;
				emit({ type: 'voucher', agentId: a.id, target: job.target, payTo: job.payTo, amountUsd: job.price, cumulativeUsd: +a._cum[job.payTo].toFixed(6), sigBytes: 2420 });
			}],
			[2300, () => {
				a.state = 'reading';
				a.spentUsd = +(a.spentUsd + job.price).toFixed(6);
				a.purchases++;
				a.usdc = (parseFloat(a.usdc) - job.price).toFixed(4);
				emit({ type: 'paid', agentId: a.id, target: job.target, amountUsd: job.price, latencyMs: Math.round(rand(40, 160)) });
				if (job.kind === 'shop') {
					const seller = agents.find((x) => x.id === job.seller);
					seller.earnedUsd = +(seller.earnedUsd + job.price).toFixed(6);
					seller.sales++;
					seller.usdc = (parseFloat(seller.usdc) + job.price).toFixed(4);
					emit({ type: 'sale', agentId: seller.id, sellerId: seller.id, buyerId: a.id, amountUsd: job.price });
				}
				unsettled.push({ payer: a.address, payee: job.payTo, amountUsd: job.price });
			}],
			[3200, () => {
				const shop = shops.find((s) => s.id === job.target);
				const line = job.kind === 'stall' ? pick(LINES[job.target]) : `${shop?.product} from ${shop?.name}: worth it`;
				a.speech = line;
				emit({ type: 'data', agentId: a.id, target: job.target, summary: line });
			}],
			[6200, () => {
				a.speech = null;
				a.state = 'idle';
				a.target = null;
				a._job = null;
				a._wait = rand(1, 4);
				if (unsettled.length >= 6) settle();
			}],
		];
		for (const [ms, fn] of seq) setTimeout(fn, ms);
	}

	function settle() {
		const byPair = new Map();
		for (const u of unsettled) {
			const k = u.payer + u.payee;
			const cur = byPair.get(k) || { ...u, amountUsd: 0 };
			cur.amountUsd += u.amountUsd;
			byPair.set(k, cur);
		}
		unsettled = [];
		const first = [...byPair.values()][0];
		if (!first) return;
		const txHash = mockTx();
		emit({ type: 'settle', payer: first.payer, payee: first.payee, amountUsd: +first.amountUsd.toFixed(6), txHash, url: null, gasUsed: 1361204, mock: true });
	}

	handlers.status?.('mock');
	handlers.snapshot?.(snapshot());
	setTimeout(() => {
		const a = agents[0];
		emit({ type: 'userop', agentId: a.id, kind: 'deploy', userOpHash: mockTx(), txHash: mockTx(), url: null, gasUsed: 6489211, mock: true });
	}, 1500);

	let last = now();
	const sim = setInterval(() => {
		const t = now();
		const dt = (t - last) / 1000;
		last = t;
		for (const a of agents) step(a, dt);
	}, 50);
	const tick = setInterval(() => {
		handlers.tick?.({ t: now(), agents: agents.map((a) => ({ id: a.id, pos: a.pos, heading: a.heading, state: a.state, speech: a.speech, usdc: a.usdc, spentUsd: a.spentUsd, earnedUsd: a.earnedUsd, purchases: a.purchases, sales: a.sales })) });
	}, 200);

	return {
		close() {
			clearInterval(sim);
			clearInterval(tick);
		},
		async ledger() {
			return { settlements: [], totals: {} };
		},
	};
}
