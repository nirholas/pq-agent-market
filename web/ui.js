// HTML overlays: name tags, bubbles, the market feed, settlements and the agent
// card. Pure DOM; positions come from projecting 3D points each frame.

import * as THREE from 'three';

const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const short = (a) => (a && a.length > 12 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a || '');
const usd = (n) => {
	const v = Number(n);
	if (!Number.isFinite(v)) return '$0';
	if (v === 0) return '$0';
	if (Math.abs(v) < 0.01) return `$${v.toFixed(4)}`;
	return `$${v.toFixed(3)}`;
};

export class Overlay {
	constructor() {
		this.layer = $('#labels');
		this.tags = new Map();
		this.feed = $('#feed-list');
		this.settleList = $('#settle-list');
		this.card = $('#agent-card');
		this.explorer = 'https://bscscan.com';
		this.mode = null;
		this.names = new Map(); // id/address -> display name
		this.v = new THREE.Vector3();
		$('#card-close').addEventListener('click', () => this.onClose?.());
	}

	setChain(chain) {
		// fork and dry runs have no explorer: their transactions do not exist on BscScan
		if (chain) this.explorer = chain.explorer || null;
		this.mode = chain?.mode || 'unknown';
		const badge = $('#mode-badge');
		const labels = { mainnet: 'BSC mainnet', fork: 'BSC mainnet fork (test)', dry: 'Dry run · no chain', mock: 'MOCK DATA · offline demo' };
		badge.textContent = labels[this.mode] || this.mode;
		badge.dataset.mode = this.mode;
	}

	setStatus(s) {
		const el = $('#conn');
		el.textContent = { live: '● live', connecting: '○ connecting', reconnecting: '○ reconnecting', mock: '● mock' }[s] || s;
		el.dataset.state = s;
	}

	nameOf(idOrAddr) {
		if (!idOrAddr) return '?';
		return this.names.get(idOrAddr) || this.names.get(String(idOrAddr).toLowerCase()) || short(idOrAddr);
	}

	register(id, name, address) {
		this.names.set(id, name);
		if (address) this.names.set(address.toLowerCase(), name);
	}

	// ── per-agent tags ──

	ensureTag(agent) {
		let tag = this.tags.get(agent.id);
		if (tag) return tag;
		const el = document.createElement('div');
		el.className = 'tag';
		el.innerHTML = `<div class="bubble"></div><div class="chip"></div><div class="name"><i></i><b></b><span></span></div>`;
		el.querySelector('i').style.background = agent.state.color;
		el.addEventListener('click', () => this.onPick?.(agent.id));
		this.layer.appendChild(el);
		tag = { el, bubble: el.querySelector('.bubble'), chip: el.querySelector('.chip'), nameB: el.querySelector('b'), bal: el.querySelector('span'), bubbleUntil: 0, chipUntil: 0 };
		this.tags.set(agent.id, tag);
		return tag;
	}

	removeTag(id) {
		this.tags.get(id)?.el.remove();
		this.tags.delete(id);
	}

	speech(id, text, ms = 4200) {
		const tag = this.tags.get(id);
		if (!tag) return;
		if (!text) {
			tag.bubble.classList.remove('on');
			return;
		}
		tag.bubble.textContent = text;
		tag.bubble.classList.add('on');
		tag.bubbleUntil = performance.now() + ms;
	}

	chip(id, html, cls, ms = 2400) {
		const tag = this.tags.get(id);
		if (!tag) return;
		tag.chip.innerHTML = html;
		tag.chip.className = `chip on ${cls || ''}`;
		tag.chipUntil = performance.now() + ms;
	}

	updateTags(agents, camera, w, h, selectedId) {
		const now = performance.now();
		for (const a of agents.values()) {
			const tag = this.ensureTag(a);
			a.headWorld(this.v);
			const dist = this.v.distanceTo(camera.position);
			this.v.project(camera);
			const visible = this.v.z < 1 && this.v.z > -1 && dist < 75;
			if (!visible) {
				tag.el.style.display = 'none';
				continue;
			}
			tag.el.style.display = '';
			const x = (this.v.x * 0.5 + 0.5) * w;
			const y = (-this.v.y * 0.5 + 0.5) * h;
			const s = Math.max(0.62, Math.min(1.1, 14 / dist));
			tag.el.style.transform = `translate(-50%, -100%) translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) scale(${s.toFixed(3)})`;
			tag.el.style.zIndex = String(1000 - Math.round(dist));
			tag.el.classList.toggle('selected', a.id === selectedId);
			tag.nameB.textContent = a.state.name;
			const bal = a.state.usdc != null ? `${Number(a.state.usdc).toFixed(3)} USDC` : '';
			if (tag.bal.textContent !== bal) tag.bal.textContent = bal;
			if (tag.bubbleUntil && now > tag.bubbleUntil) {
				tag.bubble.classList.remove('on');
				tag.bubbleUntil = 0;
			}
			if (tag.chipUntil && now > tag.chipUntil) {
				tag.chip.classList.remove('on');
				tag.chipUntil = 0;
			}
		}
	}

	// ── feed ──

	feedItem(ev, text, cls = '') {
		const li = document.createElement('li');
		li.className = cls;
		const time = new Date(ev.t || Date.now()).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
		li.innerHTML = `<time>${time}</time><div>${text}</div>`;
		this.feed.prepend(li);
		while (this.feed.children.length > 60) this.feed.lastChild.remove();
	}

	txLink(ev) {
		const url = ev.url || (ev.txHash && this.explorer && this.mode !== 'mock' && !ev.mock ? `${this.explorer}/tx/${ev.txHash}` : null);
		const label = short(ev.txHash);
		if (ev.mock || this.mode === 'mock') return `<span class="mock-tx" title="mock: not a real transaction">${esc(label)} (mock)</span>`;
		return url ? `<a href="${esc(url)}" target="_blank" rel="noopener">${esc(label)} ↗</a>` : esc(label);
	}

	settlement(ev) {
		const li = document.createElement('li');
		const time = new Date(ev.t || Date.now()).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
		let what;
		if (ev.type === 'userop') {
			what = `<b>${esc(this.nameOf(ev.agentId))}</b> wallet · ${esc(ev.kind)} UserOp`;
		} else {
			what = `<b>${esc(this.nameOf(ev.payer))}</b> → <b>${esc(this.nameOf(ev.payee))}</b> · ${usd(ev.amountUsd)}`;
		}
		const gas = ev.gasUsed ? `<em>${Number(ev.gasUsed).toLocaleString()} gas</em>` : '';
		li.innerHTML = `<time>${time}</time><div>${what}<br>${this.txLink(ev)} ${gas}</div>`;
		this.settleList.prepend(li);
		while (this.settleList.children.length > 30) this.settleList.lastChild.remove();
		$('#settle-empty')?.remove();
	}

	// ── card ──

	showCard(agent) {
		if (!agent) {
			this.card.classList.remove('on');
			return;
		}
		const s = agent.state;
		const addr = s.address ? (this.explorer ? `<a href="${esc(this.explorer)}/address/${esc(s.address)}" target="_blank" rel="noopener">${esc(short(s.address))} ↗</a>` : esc(short(s.address))) : '—';
		$('#card-body').innerHTML = `
			<h3><i style="background:${esc(s.color)}"></i>${esc(s.name)}</h3>
			<p class="state">${esc(s.state || '')}${s.target ? ` · ${esc(s.target)}` : ''}</p>
			<dl>
				<dt>PQ wallet</dt><dd>${addr}</dd>
				<dt>Key</dt><dd>ML-DSA-44 (FIPS 204)</dd>
				<dt>ERC-8004 id</dt><dd>${s.erc8004Id ? esc(s.erc8004Id) : '—'}</dd>
				<dt>USDC</dt><dd>${s.usdc != null ? esc(s.usdc) : '—'}</dd>
				<dt>BNB</dt><dd>${s.bnb != null ? esc(s.bnb) : '—'}</dd>
				<dt>Spent</dt><dd>${usd(s.spentUsd)} · ${s.purchases ?? 0} buys</dd>
				<dt>Earned</dt><dd>${usd(s.earnedUsd)} · ${s.sales ?? 0} sales</dd>
			</dl>`;
		this.card.classList.add('on');
	}
}

export { usd, esc, short };
