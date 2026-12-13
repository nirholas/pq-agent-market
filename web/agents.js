// Agent avatars: one GLB load per distinct avatar URL, cloned per agent, with
// three.ws's own animation clips (Mixamo bone names, same as the default
// Ready Player Me body) adapted for in-place locomotion. Positions come from the
// server and are interpolated here; the client never invents movement.

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';

const ORIGIN = 'https://three.ws';
const DEFAULT_AVATAR = `${ORIGIN}/avatars/default.glb`;
const CLIPS = {
	idle: 'idle',
	walk: 'av-walk-feminine',
	pay: 'nod',
	sell: 'wave',
	read: 'think',
};
const NATURAL_WALK = 1.45; // m/s the walk clip was authored at
const INTERP_DELAY = 320; // ms behind the newest tick we render

const loader = new GLTFLoader();
loader.setMeshoptDecoder(MeshoptDecoder);
loader.setCrossOrigin('anonymous');

const gltfCache = new Map();
function loadGltf(url) {
	if (!gltfCache.has(url)) gltfCache.set(url, loader.loadAsync(url));
	return gltfCache.get(url);
}

let clipLibrary = null;
async function loadClipLibrary() {
	if (clipLibrary) return clipLibrary;
	clipLibrary = (async () => {
		const manifest = await fetch(`${ORIGIN}/animations/manifest.json`, { cache: 'force-cache' }).then((r) => r.json());
		const byName = new Map(manifest.map((d) => [d.name, d]));
		const out = {};
		await Promise.all(
			Object.entries(CLIPS).map(async ([key, name]) => {
				const def = byName.get(name);
				if (!def) return;
				const url = def.url.startsWith('http') ? def.url : ORIGIN + def.url;
				try {
					const json = await fetch(url, { cache: 'force-cache' }).then((r) => r.json());
					out[key] = THREE.AnimationClip.parse(json);
				} catch (e) {
					console.warn('clip load failed', name, e);
				}
			}),
		);
		return out;
	})();
	return clipLibrary;
}

/**
 * Adapt a library clip to one rig: keep rotations for bones the rig has, keep
 * the hips' height (rescaled to this rig) but drop horizontal root motion so the
 * server alone decides where the agent is.
 */
function adaptClip(clip, model) {
	const names = new Set();
	model.traverse((n) => n.name && names.add(n.name));
	const hips = model.getObjectByName('Hips');
	const restY = hips ? hips.position.y : 1;
	const tracks = [];
	for (const t of clip.tracks) {
		const [bone, prop] = t.name.split('.');
		if (!names.has(bone)) continue;
		if (prop === 'quaternion') tracks.push(t.clone());
		else if (prop === 'position' && bone === 'Hips') {
			const tr = t.clone();
			const v = tr.values;
			const baseY = v[1] || 1;
			const k = restY / baseY;
			const x0 = v[0], z0 = v[2];
			for (let i = 0; i < v.length; i += 3) {
				v[i] = hips.position.x + (v[i] - x0) * 0.15 * k; // keep a little sway
				v[i + 1] = v[i + 1] * k;
				v[i + 2] = hips.position.z;
			}
			tracks.push(tr);
		}
	}
	return new THREE.AnimationClip(clip.name, clip.duration, tracks);
}

function hexColor(c) {
	try {
		return new THREE.Color(c);
	} catch {
		return new THREE.Color('#888888');
	}
}

export class AgentView {
	constructor(scene, state) {
		this.id = state.id;
		this.state = { ...state };
		this.root = new THREE.Group();
		this.root.name = `agent:${state.id}`;
		this.root.userData.agentId = state.id;
		scene.add(this.root);
		this.samples = []; // {t, x, z, heading}
		this.pos = new THREE.Vector2(...(state.pos || [0, 0]));
		this.heading = state.heading || 0;
		this.speed = 0;
		this.motion = null;
		this.ready = false;
		this.color = hexColor(state.color || '#cccccc');

		// Ground ring in the agent's colour: tells the five apart from above.
		const ring = new THREE.Mesh(
			new THREE.RingGeometry(0.38, 0.5, 40),
			new THREE.MeshBasicMaterial({ color: this.color, transparent: true, opacity: 0.85, depthWrite: false }),
		);
		ring.rotation.x = -Math.PI / 2;
		ring.position.y = 0.03;
		ring.renderOrder = 2;
		this.ring = ring;
		this.root.add(ring);

		// Invisible pick target.
		this.hit = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.45, 1.9, 8), new THREE.MeshBasicMaterial({ visible: false }));
		this.hit.position.y = 0.95;
		this.hit.userData.agentId = state.id;
		this.root.add(this.hit);

		this.pushSample(Date.now(), state.pos, state.heading);
		this.load(state.avatarUrl || DEFAULT_AVATAR);
	}

	async load(url) {
		let gltf;
		try {
			gltf = await loadGltf(url);
		} catch {
			gltf = await loadGltf(DEFAULT_AVATAR);
		}
		const model = SkeletonUtils.clone(gltf.scene);
		model.traverse((n) => {
			if (!n.isMesh) return;
			n.castShadow = true;
			n.receiveShadow = true;
			n.frustumCulled = false; // skinned bounds are unreliable once animated
			// Tint the outfit so each agent reads as a different person.
			const name = n.material?.name || '';
			if (/Outfit_Top|Outfit_Bottom/.test(name)) {
				n.material = n.material.clone();
				const tint = this.color.clone();
				if (/Bottom/.test(name)) tint.lerp(new THREE.Color('#222831'), 0.55);
				n.material.color = tint.lerp(new THREE.Color('#ffffff'), 0.15);
			}
			if (n.material && 'envMapIntensity' in n.material) n.material.envMapIntensity = 0.8;
		});
		const box = new THREE.Box3().setFromObject(model);
		model.position.y = -box.min.y + 0.0;
		this.height = box.max.y - box.min.y;
		this.model = model;
		this.root.add(model);

		this.mixer = new THREE.AnimationMixer(model);
		const lib = await loadClipLibrary();
		this.actions = {};
		for (const [k, clip] of Object.entries(lib)) {
			const a = this.mixer.clipAction(adaptClip(clip, model));
			if (k === 'pay' || k === 'sell' || k === 'read') {
				a.setLoop(THREE.LoopOnce, 1);
				a.clampWhenFinished = false;
			}
			this.actions[k] = a;
		}
		// Desynchronise idles.
		this.mixer.addEventListener('finished', (e) => {
			if (e.action === this.actions.pay || e.action === this.actions.sell || e.action === this.actions.read) this.gesturing = false;
		});
		this.setMotion('idle', 0);
		this.mixer.update(Math.random() * 5);
		this.ready = true;
	}

	setMotion(kind, fade = 0.3) {
		if (this.motion === kind || !this.actions?.[kind]) return;
		const next = this.actions[kind];
		const prev = this.motion ? this.actions[this.motion] : null;
		next.reset().setEffectiveWeight(1).fadeIn(fade).play();
		if (prev) prev.fadeOut(fade);
		this.motion = kind;
	}

	gesture(kind) {
		const a = this.actions?.[kind];
		if (!a || this.speed > 0.3) return; // only while standing at a counter
		this.gesturing = true;
		a.reset().setEffectiveWeight(1).fadeIn(0.25).play();
		const base = this.actions[this.motion];
		if (base) base.fadeOut(0.25);
		const dur = a.getClip().duration;
		clearTimeout(this._gt);
		this._gt = setTimeout(() => {
			a.fadeOut(0.35);
			if (base) base.reset().fadeIn(0.35).play();
			this.gesturing = false;
		}, Math.min(dur, 3.2) * 1000 - 300);
	}

	pushSample(t, pos, heading) {
		if (!pos) return;
		this.samples.push({ t, x: pos[0], z: pos[1], heading: heading ?? this.heading });
		if (this.samples.length > 40) this.samples.splice(0, this.samples.length - 40);
	}

	apply(partial, serverT) {
		Object.assign(this.state, partial);
		if (partial.pos) this.pushSample(serverT ?? Date.now(), partial.pos, partial.heading);
	}

	/** Advance interpolation + animation. `renderT` is in server time. */
	update(dt, renderT) {
		const s = this.samples;
		if (!s.length) return;
		let x, z;
		if (s.length === 1 || renderT <= s[0].t) {
			x = s[0].x;
			z = s[0].z;
		} else if (renderT >= s[s.length - 1].t) {
			// Past the newest sample: hold (no extrapolation, no invented motion).
			const last = s[s.length - 1];
			x = last.x;
			z = last.z;
		} else {
			let i = s.length - 2;
			while (i > 0 && s[i].t > renderT) i--;
			const a = s[i], b = s[i + 1];
			const u = (renderT - a.t) / Math.max(1, b.t - a.t);
			x = a.x + (b.x - a.x) * u;
			z = a.z + (b.z - a.z) * u;
		}
		const dx = x - this.pos.x, dz = z - this.pos.y;
		const dist = Math.hypot(dx, dz);
		const inst = dt > 0 ? dist / dt : 0;
		this.speed += (inst - this.speed) * Math.min(1, dt * 6);
		this.pos.set(x, z);
		this.root.position.set(x, 0, z);

		// Face the direction of travel; when standing, use the server's heading
		// (atan2(dx, dz), the convention three.js uses for a +z-facing body).
		let targetHeading = this.heading;
		if (dist > 0.004) targetHeading = Math.atan2(dx, dz);
		else if (typeof this.state.heading === 'number' && this.speed < 0.15) targetHeading = this.state.heading;
		let d = targetHeading - this.heading;
		d = Math.atan2(Math.sin(d), Math.cos(d));
		this.heading += d * Math.min(1, dt * 8);
		this.root.rotation.y = this.heading;

		if (this.ready) {
			if (!this.gesturing) this.setMotion(this.speed > 0.25 ? 'walk' : 'idle', 0.35);
			if (this.actions.walk) this.actions.walk.setEffectiveTimeScale(Math.max(0.6, Math.min(1.5, this.speed / NATURAL_WALK)));
			this.mixer.update(dt);
		}
	}

	headWorld(out) {
		return out.set(this.root.position.x, (this.height || 1.8) + 0.35, this.root.position.z);
	}

	dispose(scene) {
		scene.remove(this.root);
		this.mixer?.stopAllAction();
	}
}

export { INTERP_DELAY };
