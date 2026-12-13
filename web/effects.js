// Payment visuals: a glowing token arcing from payer to payee, and a light
// pillar where vouchers settle on-chain.

import * as THREE from 'three';

function glowTexture() {
	const c = document.createElement('canvas');
	c.width = c.height = 128;
	const g = c.getContext('2d');
	const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
	grad.addColorStop(0, 'rgba(255,255,255,1)');
	grad.addColorStop(0.25, 'rgba(255,230,150,0.9)');
	grad.addColorStop(0.6, 'rgba(255,190,60,0.25)');
	grad.addColorStop(1, 'rgba(255,170,40,0)');
	g.fillStyle = grad;
	g.fillRect(0, 0, 128, 128);
	const t = new THREE.CanvasTexture(c);
	t.colorSpace = THREE.SRGBColorSpace;
	return t;
}

export class Effects {
	constructor(scene) {
		this.scene = scene;
		this.items = [];
		this.glow = glowTexture();
		this.coinGeo = new THREE.CylinderGeometry(0.11, 0.11, 0.025, 24);
		this.coinMat = new THREE.MeshStandardMaterial({ color: '#f3c14b', metalness: 1, roughness: 0.25, emissive: '#7a5200', emissiveIntensity: 0.6 });
		this.pillarGeo = new THREE.CylinderGeometry(0.28, 0.6, 16, 24, 1, true);
	}

	/** Coin arc from `from` to `to` (Vector3s), with a sprite trail. */
	token(from, to, { color = '#ffd36b', label } = {}) {
		const g = new THREE.Group();
		const coin = new THREE.Mesh(this.coinGeo, this.coinMat);
		coin.rotation.x = Math.PI / 2;
		g.add(coin);
		const spriteMat = new THREE.SpriteMaterial({ map: this.glow, color, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
		const halo = new THREE.Sprite(spriteMat);
		halo.scale.setScalar(0.9);
		g.add(halo);
		const trail = [];
		for (let i = 0; i < 7; i++) {
			const s = new THREE.Sprite(spriteMat.clone());
			s.material.opacity = 0.5 * (1 - i / 7);
			s.scale.setScalar(0.5 * (1 - i / 9));
			this.scene.add(s);
			trail.push(s);
		}
		this.scene.add(g);
		const mid = from.clone().lerp(to, 0.5);
		mid.y += 1.4 + from.distanceTo(to) * 0.12;
		const curve = new THREE.QuadraticBezierCurve3(from.clone(), mid, to.clone());
		const dur = 0.9 + from.distanceTo(to) * 0.05;
		this.items.push({
			kind: 'token', g, trail, curve, t: 0, dur, label,
			update(dt) {
				this.t += dt;
				const u = Math.min(1, this.t / this.dur);
				const e = u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2;
				curve.getPoint(e, g.position);
				coin.rotation.z += dt * 12;
				trail.forEach((s, i) => curve.getPoint(Math.max(0, e - (i + 1) * 0.035), s.position));
				if (u >= 1) {
					halo.scale.setScalar(0.9 + (this.t - this.dur) * 6);
					spriteMat.opacity = Math.max(0, 1 - (this.t - this.dur) * 4);
				}
				return this.t < this.dur + 0.3;
			},
		});
	}

	/** Light pillar marking an on-chain settlement at `at`. */
	pillar(at, color = '#f3c14b') {
		const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide });
		const m = new THREE.Mesh(this.pillarGeo, mat);
		m.position.set(at.x, 8, at.z);
		this.scene.add(m);
		this.items.push({
			kind: 'pillar', g: m, t: 0,
			update(dt) {
				this.t += dt;
				const u = this.t / 3.2;
				mat.opacity = u < 0.15 ? (u / 0.15) * 0.22 : 0.22 * Math.max(0, 1 - (u - 0.15) / 0.85);
				m.scale.x = m.scale.z = 1 + u * 0.6;
				return u < 1;
			},
		});
	}

	update(dt) {
		this.items = this.items.filter((it) => {
			const alive = it.update(dt);
			if (!alive) {
				this.scene.remove(it.g);
				it.trail?.forEach((s) => {
					this.scene.remove(s);
					s.material.dispose();
				});
				if (it.g.material) it.g.material.dispose();
			}
			return alive;
		});
	}
}
