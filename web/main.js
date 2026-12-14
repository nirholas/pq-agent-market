import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { STALLS, SHOP_SLOTS, counterOf } from '/shared/world.js';
import { createScene } from './scene.js';
import { AgentView, INTERP_DELAY } from './agents.js';
import { Effects } from './effects.js';
import { Overlay, usd, esc } from './ui.js';
import { connectLive } from './net.js';

// Without WebGL the renderer throws and the page would just stop; say why and where the data is.
function createSceneOrExplain(canvas) {
	try {
		return createScene(canvas);
	} catch (e) {
		const box = document.createElement('div');
		box.id = 'no-webgl';
		box.setAttribute('role', 'alert');
		const data = new URLSearchParams(location.search).get('mock') === '1'
			? 'The project and its docs are at <a href="https://github.com/nirholas/pq-agent-market">github.com/nirholas/pq-agent-market</a>.'
			: 'The market is still running: its state is at <a href="/api/world/state">/api/world/state</a> and settlements at <a href="/api/world/ledger">/api/world/ledger</a>.';
		box.innerHTML = `<h2>This 3D view needs WebGL</h2><p>Your browser or device has WebGL turned off or unavailable. Turn on hardware acceleration, or try another browser.</p><p>${data}</p>`;
		document.body.append(box);
		document.getElementById('conn').textContent = '○ no WebGL';
		document.getElementById('hint')?.remove(); // its drag/click instructions need the 3D view
		throw e;
	}
}

const params = new URLSearchParams(location.search);
const MOCK = params.get('mock') === '1';

const canvas = document.getElementById('scene');
const world = createSceneOrExplain(canvas);
const { scene, camera, renderer } = world;
const effects = new Effects(scene);
const ui = new Overlay();

const agents = new Map();
let stalls = new Map(STALLS.map((s) => [s.id, { ...s }]));
let shops = new Map(); // shop id -> shop
let selectedId = null;
let serverOffset = null; // Date.now() - server t, smoothed

// ── camera ───────────────────────────────────────────────────────────────

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.maxPolarAngle = Math.PI * 0.47;
controls.minDistance = 3;
controls.maxDistance = 90;
controls.target.set(0, 1.5, 0);
let camMode = 'cinematic'; // cinematic | manual | follow
let lastInteract = 0;
const lookTarget = new THREE.Vector3(0, 1.5, 0);
const camGoal = new THREE.Vector3();
controls.addEventListener('start', () => {
	if (camMode === 'cinematic') controls.target.copy(lookTarget);
	if (camMode !== 'follow') camMode = 'manual';
	lastInteract = performance.now();
});
controls.addEventListener('end', () => (lastInteract = performance.now()));

let cinematicStarted = false;
function cinematic(t) {
	// A slow crane shot up and down the street: low over the cobbles, rising to
	// clear the fountain, always looking a little ahead along the market.
	const u = t * 0.014;
	const z = Math.sin(u) * 34;
	const lift = 4.5 * Math.exp(-((z / 8) ** 2));
	camGoal.set(Math.sin(u * 0.7 + 1) * 3.2, 4.2 + Math.sin(u * 1.3) * 1.6 + lift, z);
	const ahead = new THREE.Vector3(Math.sin(u * 0.5) * 1.2, 1.4, Math.sin(u + 0.42) * 34 + Math.sign(Math.cos(u)) * 4);
	if (!cinematicStarted) {
		cinematicStarted = true;
		lookTarget.copy(ahead);
		camera.position.copy(camGoal);
	}
	lookTarget.lerp(ahead, 0.03);
	camera.position.lerp(camGoal, 0.025);
	camera.lookAt(lookTarget);
}

function follow(dt) {
	const a = agents.get(selectedId);
	if (!a) return;
	const p = a.root.position;
	controls.target.lerp(new THREE.Vector3(p.x, 1.25, p.z), Math.min(1, dt * 4));
	// keep the user's chosen orbit angle; just pull the camera along
	const off = camera.position.clone().sub(controls.target);
	if (off.length() > 9) off.setLength(9);
	if (off.length() < 4) off.setLength(4);
	camera.position.copy(controls.target).add(off);
}

function select(id) {
	selectedId = id;
	const a = agents.get(id);
	ui.showCard(a || null);
	if (a) {
		if (camMode === 'cinematic') controls.target.copy(lookTarget);
		camMode = 'follow';
		const p = a.root.position;
		controls.target.set(p.x, 1.25, p.z);
		const side = p.x < 0 ? 1 : -1;
		camera.position.set(p.x + side * 4.5, 3.2, p.z + 5.5);
	} else {
		camMode = 'manual';
		lastInteract = performance.now();
	}
}
ui.onPick = select;
ui.onClose = () => select(null);

const raycaster = new THREE.Raycaster();
const ndc = new THREE.Vector2();
let downAt = null;
renderer.domElement.addEventListener('pointerdown', (e) => (downAt = [e.clientX, e.clientY]));
renderer.domElement.addEventListener('pointerup', (e) => {
	if (!downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 5) return;
	ndc.set((e.clientX / window.innerWidth) * 2 - 1, -(e.clientY / window.innerHeight) * 2 + 1);
	raycaster.setFromCamera(ndc, camera);
	const hits = raycaster.intersectObjects([...agents.values()].map((a) => a.hit), false);
	if (hits.length) select(hits[0].object.userData.agentId);
});
window.addEventListener('keydown', (e) => {
	if (e.key === 'Escape') select(null);
});

// ── stream handlers ──────────────────────────────────────────────────────

function serverNow() {
	return serverOffset == null ? Date.now() : Date.now() - serverOffset;
}

function noteServerTime(t) {
	if (!t) return;
	const off = Date.now() - t;
	serverOffset = serverOffset == null ? off : serverOffset + (off - serverOffset) * 0.05;
}

function anchorFor(target) {
	if (!target) return null;
	const st = stalls.get(target);
	if (st) {
		const [x, z] = counterOf(st);
		return new THREE.Vector3(x, 1.5, z);
	}
	const sh = shops.get(target);
	if (sh) {
		const [x, z] = counterOf(sh);
		return new THREE.Vector3(x, 1.5, z);
	}
	return null;
}

function anchorForAddress(addr) {
	if (!addr) return null;
	const a = addr.toLowerCase();
	for (const s of stalls.values()) if (s.payTo?.toLowerCase() === a) return anchorFor(s.id);
	for (const ag of agents.values()) {
		if (ag.state.address?.toLowerCase() === a) {
			const shop = [...shops.values()].find((s) => s.agentId === ag.id);
			return shop ? anchorFor(shop.id) : ag.root.position.clone().setY(1.5);
		}
	}
	return null;
}

const handlers = {
	status: (s) => ui.setStatus(s),
	snapshot(snap) {
		noteServerTime(snap.t);
		ui.setChain(snap.chain);
		if (snap.stalls) {
			stalls = new Map(snap.stalls.map((s) => [s.id, { ...STALLS.find((x) => x.id === s.id), ...s }]));
		}
		if (snap.shops) {
			shops = new Map(snap.shops.map((s) => [s.id, s]));
			snap.shops.forEach((s) => {
				const idx = SHOP_SLOTS.findIndex((slot) => slot.z === s.z && slot.side === s.side);
				const mesh = world.shopMeshes[idx];
				const owner = snap.agents?.find((a) => a.id === s.agentId);
				mesh?.setOwner(s.name, s.product, owner?.color || s.color || '#7f8a94', s.priceUsd);
			});
		}
		const seen = new Set();
		for (const st of snap.agents || []) {
			seen.add(st.id);
			ui.register(st.id, st.name, st.address);
			const existing = agents.get(st.id);
			if (existing) existing.apply(st, snap.t);
			else agents.set(st.id, new AgentView(scene, st));
			if (st.speech) ui.speech(st.id, st.speech);
		}
		for (const [id, a] of agents) {
			if (!seen.has(id)) {
				a.dispose(scene);
				agents.delete(id);
				ui.removeTag(id);
			}
		}
		for (const s of stalls.values()) if (s.payTo) ui.names.set(s.payTo.toLowerCase(), s.name);
		for (const s of shops.values()) {
			const owner = snap.agents?.find((a) => a.id === s.agentId);
			if (owner?.address) ui.names.set(owner.address.toLowerCase(), owner.name);
		}
		updateStats();
		if (selectedId) ui.showCard(agents.get(selectedId));
	},
	tick(tk) {
		noteServerTime(tk.t);
		for (const p of tk.agents || []) {
			const a = agents.get(p.id);
			if (!a) continue;
			const prevSpeech = a.state.speech;
			a.apply(p, tk.t);
			if ('speech' in p && p.speech !== prevSpeech) ui.speech(p.id, p.speech, 6000);
		}
		if (selectedId) refreshCardSoon();
	},
	market(ev) {
		const a = agents.get(ev.agentId);
		const name = esc(ui.nameOf(ev.agentId));
		const tname = esc(stalls.get(ev.target)?.name || shops.get(ev.target)?.name || ev.target || '');
		switch (ev.type) {
			case 'request':
				ui.feedItem(ev, `<b>${name}</b> calls <span class="t">${tname}</span>`, 'req');
				break;
			case 'challenge':
				ui.chip(ev.agentId, `<b>402</b> Payment Required · ${usd(ev.priceUsd)}`, 'c402', 2600);
				ui.feedItem(ev, `<span class="pill p402">402</span> ${tname} asks ${usd(ev.priceUsd)} from <b>${name}</b>`, 'chal');
				break;
			case 'voucher':
				ui.chip(ev.agentId, `✍ ML-DSA-44 voucher · ${(ev.sigBytes || 2420).toLocaleString()} B`, 'cvou', 2200);
				ui.feedItem(ev, `<b>${name}</b> signs a post-quantum voucher · ${usd(ev.amountUsd)} (running ${usd(ev.cumulativeUsd)})`, 'vou');
				break;
			case 'paid': {
				ui.chip(ev.agentId, `<b>200</b> paid ${usd(ev.amountUsd)}${ev.latencyMs ? ` · ${ev.latencyMs} ms` : ''}`, 'c200', 2200);
				ui.feedItem(ev, `<span class="pill p200">200</span> <b>${name}</b> paid ${usd(ev.amountUsd)} → ${tname}`, 'paid');
				const to = anchorFor(ev.target);
				if (a && to) effects.token(a.root.position.clone().setY(1.3), to);
				a?.gesture('pay');
				if (a) {
					a.state.spentUsd = (Number(a.state.spentUsd) || 0) + (Number(ev.amountUsd) || 0);
					a.state.purchases = (a.state.purchases || 0) + 1;
				}
				updateStats(ev.amountUsd);
				break;
			}
			case 'data':
				if (ev.summary) ui.speech(ev.agentId, ev.summary, 5200);
				a?.gesture('read');
				ui.feedItem(ev, `<b>${name}</b>: “${esc(ev.summary)}”`, 'data');
				break;
			case 'sale': {
				const seller = agents.get(ev.sellerId);
				const buyer = agents.get(ev.buyerId);
				ui.feedItem(ev, `<span class="pill psale">sale</span> <b>${esc(ui.nameOf(ev.sellerId))}</b>'s shop sold to <b>${esc(ui.nameOf(ev.buyerId))}</b> · ${usd(ev.amountUsd)}`, 'sale');
				seller?.gesture('sell');
				if (seller) {
					seller.state.earnedUsd = (Number(seller.state.earnedUsd) || 0) + (Number(ev.amountUsd) || 0);
					seller.state.sales = (seller.state.sales || 0) + 1;
					ui.chip(seller.id, `+${usd(ev.amountUsd)} from ${esc(ui.nameOf(ev.buyerId))}`, 'csale', 2400);
				}
				if (buyer && seller) {
					const shop = [...shops.values()].find((s) => s.agentId === seller.id);
					const to = shop ? anchorFor(shop.id) : seller.root.position.clone().setY(1.3);
					// the buyer's `paid` already flew a coin to the shop counter; this
					// one carries the takings from the counter to the owner.
					if (shop) effects.token(to, seller.root.position.clone().setY(1.3), { color: '#9ff0b8' });
				}
				break;
			}
			case 'settle': {
				ui.settlement(ev);
				ui.feedItem(ev, `<span class="pill pset">on-chain</span> ${esc(ui.nameOf(ev.payer))} → ${esc(ui.nameOf(ev.payee))} settled ${usd(ev.amountUsd)} · ${ui.txLink(ev)}`, 'set');
				const at = anchorForAddress(ev.payee);
				if (at) effects.pillar(at);
				settledTotal += Number(ev.amountUsd) || 0;
				updateStats();
				break;
			}
			case 'userop':
				ui.settlement(ev);
				ui.feedItem(ev, `<span class="pill pset">UserOp</span> <b>${name}</b>'s PQ wallet · ${esc(ev.kind)} · ${ui.txLink(ev)}`, 'set');
				if (a) effects.pillar(a.root.position, '#8fd3ff');
				break;
			case 'error':
				ui.feedItem(ev, `<span class="pill perr">error</span> ${esc(ev.message)}`, 'err');
				break;
		}
	},
};

let volume = 0;
let settledTotal = 0;
let purchases = 0;
function updateStats(add) {
	if (add) {
		volume += Number(add) || 0;
		purchases++;
	}
	document.getElementById('stat-agents').textContent = agents.size;
	document.getElementById('stat-purchases').textContent = purchases;
	document.getElementById('stat-volume').textContent = usd(volume);
	document.getElementById('stat-settled').textContent = usd(settledTotal);
}

let cardTimer = 0;
function refreshCardSoon() {
	if (cardTimer) return;
	cardTimer = setTimeout(() => {
		cardTimer = 0;
		if (selectedId) ui.showCard(agents.get(selectedId));
	}, 500);
}

// ── go ───────────────────────────────────────────────────────────────────

let conn;
if (MOCK) {
	const { connectMock } = await import('./mock.js');
	conn = connectMock(handlers);
} else {
	conn = connectLive(handlers);
	conn.ledger(30).then((l) => {
		for (const s of (l.settlements || []).slice().reverse()) ui.settlement({ ...s, type: s.type || 'settle' });
		if (l.totals?.settledUsd != null) {
			settledTotal = Number(l.totals.settledUsd) || 0;
			updateStats();
		}
	}).catch(() => {});
}

const clock = new THREE.Timer();
clock.connect?.(document);
let elapsed = 0;
let frozen = false; // debugging/screenshots only: stop rendering so a capture can complete
function frame(ts) {
	clock.update(ts);
	if (frozen) {
		requestAnimationFrame(frame);
		return;
	}
	const rawDt = Math.min(clock.getDelta(), 1);
	const dt = Math.min(rawDt, 0.1);
	elapsed += dt;
	const renderT = serverNow() - INTERP_DELAY;
	for (const a of agents.values()) a.update(dt, renderT);

	if (camMode === 'cinematic') cinematic(elapsed);
	else {
		if (camMode === 'follow') follow(dt);
		controls.update();
		if (camMode === 'manual' && performance.now() - lastInteract > 30000) {
			camMode = 'cinematic';
			lookTarget.copy(controls.target);
		}
	}

	world.update(dt, elapsed);
	effects.update(rawDt); // wall-clock, so effects fade on time even on slow frames
	renderer.render(scene, camera);
	ui.updateTags(agents, camera, window.innerWidth, window.innerHeight, selectedId);
	requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

window.__market = {
	agents, stalls, shops, select, world,
	/** Render one frame now and return it as a JPEG data URL (3D only). */
	capture(quality = 0.88) {
		renderer.render(scene, camera);
		return renderer.domElement.toDataURL('image/jpeg', quality);
	},
	freeze(on = true) {
		frozen = on;
	},
	// for screenshots and debugging: park the camera at a fixed view
	view(pos, target) {
		camMode = 'manual';
		lastInteract = performance.now() + 1e9;
		camera.position.set(...pos);
		controls.target.set(...target);
		controls.update();
	},
};
