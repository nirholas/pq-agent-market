// Turns raw three.ws data into (a) a one-line summary an agent says out loud and
// (b) the digest the agent resells at its shop. Pure functions over real data.

const pct = (n) => `${n >= 0 ? '+' : ''}${Number(n).toFixed(1)}%`;
const money = (n) => (n >= 1e9 ? `$${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `$${(n / 1e6).toFixed(1)}M` : `$${Math.round(n).toLocaleString('en-US')}`);

export function digest(stallId, data) {
	switch (stallId) {
		case 'yields': {
			const pools = (data?.pools || []).filter((p) => p.tvlUsd > 10_000_000 && Number.isFinite(p.apy));
			pools.sort((a, b) => b.apy - a.apy);
			const top = pools.slice(0, 3).map((p) => ({ symbol: p.symbol, project: p.project, chain: p.chain, apy: +p.apy.toFixed(2), tvlUsd: p.tvlUsd }));
			if (!top.length) return null;
			return { summary: `Best big pool: ${top[0].symbol} on ${top[0].project} at ${top[0].apy}% (${money(top[0].tvlUsd)} TVL)`, items: top };
		}
		case 'heatmap': {
			const tokens = (data?.tokens || []).filter((t) => Number.isFinite(t.change24h));
			tokens.sort((a, b) => b.change24h - a.change24h);
			const top = tokens.slice(0, 3).map((t) => ({ symbol: t.symbol, change24h: t.change24h, volume24h: t.volume24h, buyPct: t.flow?.buyPct ?? null }));
			if (!top.length) return null;
			return { summary: `Hottest token: $${top[0].symbol} ${pct(top[0].change24h)} in 24h`, items: top };
		}
		case 'oracle': {
			const items = (data?.items || []).slice().sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
			const top = items.slice(0, 3).map((i) => ({ symbol: i.symbol, name: i.name, score: i.score, tier: i.tier, reason: i.reasons?.[0]?.text ?? null }));
			if (!top.length) return null;
			return { summary: `Strongest oracle call: $${top[0].symbol} scored ${top[0].score} (${top[0].tier})`, items: top };
		}
		case 'leaderboard': {
			const a = (data?.agents || [])[0];
			if (!a) return null;
			const items = (data.agents || []).slice(0, 3).map((x) => ({ name: x.name, winRate: x.win_rate, total: x.total, url: x.trader_url }));
			return { summary: `Top oracle trader: ${a.name}, ${a.win_rate}% wins over ${a.total} calls`, items };
		}
		case 'datadesk': {
			const recent = data?.recent || data?.datasets || [];
			const items = recent.slice(0, 3).map((r) => ({ title: r.title, slug: r.slug, priceUsdc: r.price_usdc ?? null }));
			if (!items.length) return null;
			return { summary: `${data?.stats?.datasets_live ?? recent.length} datasets live; latest: ${items[0].title}`, items };
		}
		default:
			return null;
	}
}

/** One line a buyer says after reading another agent's digest. */
export function reaction(product) {
	return product?.summary ? `Noted: ${product.summary.charAt(0).toLowerCase()}${product.summary.slice(1)}` : 'Thanks!';
}
