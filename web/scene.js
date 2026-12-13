// The market street: renderer, light, sky and every static prop. Layout comes
// from /shared/world.js so the server simulation and this scene agree on where
// stalls, shops and lanes are.

import * as THREE from 'three';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { WORLD, STALLS, SHOP_SLOTS, STALL_DEPTH } from '/shared/world.js';

const TEX = '/assets/tex/';

// ── helpers ──────────────────────────────────────────────────────────────

const texLoader = new THREE.TextureLoader();

function loadTex(file, srgb) {
	const t = texLoader.load(TEX + file);
	t.wrapS = t.wrapT = THREE.RepeatWrapping;
	t.anisotropy = 8;
	if (srgb) t.colorSpace = THREE.SRGBColorSpace;
	return t;
}

/** One PBR material per Poly Haven set; tiling is baked into geometry UVs. */
function pbr(name, opts = {}) {
	const arm = loadTex(`${name}_arm_1k.jpg`);
	return new THREE.MeshStandardMaterial({
		map: loadTex(`${name}_diff_1k.jpg`, true),
		normalMap: loadTex(`${name}_nor_gl_1k.jpg`),
		aoMap: arm,
		roughnessMap: arm,
		metalnessMap: arm,
		roughness: 1,
		metalness: 1,
		...opts,
	});
}

/** Scale a BoxGeometry's UVs so one texture repeat covers `tile` metres. */
function boxUVs(geo, w, h, d, tile) {
	const uv = geo.attributes.uv;
	const dims = [
		[d, h], [d, h], // +x, -x
		[w, d], [w, d], // +y, -y
		[w, h], [w, h], // +z, -z
	];
	for (let f = 0; f < 6; f++) {
		const [fu, fv] = dims[f];
		for (let k = 0; k < 4; k++) {
			const i = f * 4 + k;
			uv.setXY(i, (uv.getX(i) * fu) / tile, (uv.getY(i) * fv) / tile);
		}
	}
	uv.needsUpdate = true;
	return geo;
}

function planeUVs(geo, w, h, tile) {
	const uv = geo.attributes.uv;
	for (let i = 0; i < uv.count; i++) uv.setXY(i, (uv.getX(i) * w) / tile, (uv.getY(i) * h) / tile);
	uv.needsUpdate = true;
	return geo;
}

function shadowed(mesh, cast = true, receive = true) {
	mesh.castShadow = cast;
	mesh.receiveShadow = receive;
	return mesh;
}

// Seeded PRNG so the street looks the same on every visit.
function rng(seed) {
	let s = seed >>> 0;
	return () => {
		s = (s + 0x6d2b79f5) >>> 0;
		let t = s;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

function striped(color, stripes = 8) {
	const c = document.createElement('canvas');
	c.width = 256;
	c.height = 64;
	const g = c.getContext('2d');
	for (let i = 0; i < stripes; i++) {
		g.fillStyle = i % 2 ? '#f4efe6' : color;
		g.fillRect((i * c.width) / stripes, 0, c.width / stripes + 1, c.height);
	}
	// scalloped hem shading
	const grad = g.createLinearGradient(0, 0, 0, 64);
	grad.addColorStop(0, 'rgba(0,0,0,0)');
	grad.addColorStop(1, 'rgba(0,0,0,0.18)');
	g.fillStyle = grad;
	g.fillRect(0, 0, 256, 64);
	const t = new THREE.CanvasTexture(c);
	t.colorSpace = THREE.SRGBColorSpace;
	t.anisotropy = 8;
	return t;
}

/** A signboard texture: title line + subtitle line. */
export function signTexture(title, subtitle, color) {
	const c = document.createElement('canvas');
	c.width = 1024;
	c.height = 256;
	const g = c.getContext('2d');
	g.fillStyle = '#1d1a17';
	g.fillRect(0, 0, 1024, 256);
	g.strokeStyle = color;
	g.lineWidth = 10;
	g.strokeRect(14, 14, 996, 228);
	g.fillStyle = '#f6efe2';
	g.font = '600 92px Georgia, "Times New Roman", serif';
	g.textAlign = 'center';
	g.textBaseline = 'middle';
	g.fillText(title, 512, 104, 940);
	g.fillStyle = color;
	g.font = '500 50px ui-sans-serif, system-ui, sans-serif';
	g.fillText(subtitle, 512, 190, 940);
	const t = new THREE.CanvasTexture(c);
	t.colorSpace = THREE.SRGBColorSpace;
	t.anisotropy = 8;
	return t;
}

// ── build ────────────────────────────────────────────────────────────────

export function createScene(canvas) {
	const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
	renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
	renderer.setSize(window.innerWidth, window.innerHeight, false);
	renderer.outputColorSpace = THREE.SRGBColorSpace;
	renderer.toneMapping = THREE.ACESFilmicToneMapping;
	renderer.toneMappingExposure = 0.95;
	renderer.shadowMap.enabled = true;
	renderer.shadowMap.type = THREE.PCFShadowMap;

	const scene = new THREE.Scene();
	const fogColor = new THREE.Color('#c9d6e2');
	scene.fog = new THREE.Fog(fogColor, 55, 170);
	scene.background = fogColor;

	const camera = new THREE.PerspectiveCamera(48, window.innerWidth / window.innerHeight, 0.1, 400);
	camera.position.set(18, 12, 30);

	// Sky + image-based light.
	const pmrem = new THREE.PMREMGenerator(renderer);
	new HDRLoader().load('/assets/hdri/sky_1k.hdr', (hdr) => {
		hdr.mapping = THREE.EquirectangularReflectionMapping;
		scene.environment = pmrem.fromEquirectangular(hdr).texture;
		scene.background = hdr;
		scene.backgroundIntensity = 0.9;
		scene.environmentIntensity = 0.75;
	});

	// Sun.
	const sun = new THREE.DirectionalLight('#fff1dc', 2.6);
	sun.position.set(-26, 38, 14);
	sun.target.position.set(0, 0, 0);
	sun.castShadow = true;
	sun.shadow.mapSize.set(2048, 2048);
	const sc = sun.shadow.camera;
	sc.left = -30;
	sc.right = 30;
	sc.top = 52;
	sc.bottom = -52;
	sc.near = 1;
	sc.far = 120;
	sun.shadow.bias = -0.0004;
	sun.shadow.normalBias = 0.03;
	sun.shadow.radius = 3;
	scene.add(sun, sun.target);
	scene.add(new THREE.HemisphereLight('#dfe9f5', '#6b5a48', 0.35));

	const mats = {
		cobble: pbr('cobblestone_floor_08'),
		pave: pbr('concrete_pavement'),
		brick: pbr('red_brick_03'),
		plaster: pbr('painted_plaster_wall'),
		plaster2: pbr('plastered_wall_04'),
		wood: pbr('weathered_planks'),
	};
	mats.plasterTints = ['#efe3cf', '#e7c9a9', '#d9e1d6', '#f1d9c4', '#dcd3e6', '#e9e0b8'].map((c) => {
		const m = mats.plaster.clone();
		m.color = new THREE.Color(c);
		return m;
	});
	mats.plaster2Tints = ['#f3eee4', '#d8c2a6', '#c9d4dc'].map((c) => {
		const m = mats.plaster2.clone();
		m.color = new THREE.Color(c);
		return m;
	});
	const stone = new THREE.MeshStandardMaterial({ color: '#b8b1a6', roughness: 0.85 });
	const darkMetal = new THREE.MeshStandardMaterial({ color: '#2a2c2e', roughness: 0.45, metalness: 0.85 });
	const trim = new THREE.MeshStandardMaterial({ color: '#efe9de', roughness: 0.7 });

	const statics = new THREE.Group();
	statics.name = 'statics';
	scene.add(statics);

	const { halfWidth, minZ, maxZ } = WORLD.street;
	const len = maxZ - minZ + 30;
	const sw = WORLD.sidewalk.width;

	// Ground beyond the street (seen down side alleys and at the ends).
	const ground = new THREE.Mesh(
		planeUVs(new THREE.PlaneGeometry(240, 240), 240, 240, 3),
		mats.pave,
	);
	ground.rotation.x = -Math.PI / 2;
	ground.position.y = -0.02;
	statics.add(shadowed(ground, false, true));

	// Cobbled roadway.
	const road = new THREE.Mesh(planeUVs(new THREE.PlaneGeometry(halfWidth * 2, len), halfWidth * 2, len, 2.2), mats.cobble);
	road.rotation.x = -Math.PI / 2;
	statics.add(shadowed(road, false, true));

	// Raised sidewalks with stone curbs.
	for (const side of [-1, 1]) {
		const w = sw, h = 0.16;
		const geo = boxUVs(new THREE.BoxGeometry(w, h, len), w, h, len, 2.5);
		const walk = new THREE.Mesh(geo, mats.pave);
		walk.position.set(side * (halfWidth + w / 2), h / 2, 0);
		statics.add(shadowed(walk, false, true));
		const curb = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.18, len), stone);
		curb.position.set(side * (halfWidth + 0.11), 0.09, 0);
		statics.add(shadowed(curb, false, true));
	}

	// Plaza: a ring of pale paving around the fountain.
	const plazaGeo = new THREE.CircleGeometry(WORLD.plaza.radius, 64);
	planeUVs(plazaGeo, WORLD.plaza.radius * 2, WORLD.plaza.radius * 2, 2.5);
	const plaza = new THREE.Mesh(plazaGeo, mats.pave);
	plaza.rotation.x = -Math.PI / 2;
	plaza.position.y = 0.012;
	statics.add(shadowed(plaza, false, true));
	const plazaRing = new THREE.Mesh(new THREE.RingGeometry(WORLD.plaza.radius - 0.25, WORLD.plaza.radius, 96), stone);
	plazaRing.rotation.x = -Math.PI / 2;
	plazaRing.position.y = 0.016;
	statics.add(shadowed(plazaRing, false, true));

	const fountainStone = mats.plaster2.clone();
	fountainStone.color = new THREE.Color('#d6cdbd');
	const fountain = buildFountain(statics, fountainStone, mats);

	// Buildings both sides.
	const windows = buildBuildings(statics, mats, trim, minZ - 14, maxZ + 14);
	buildSkyline(statics, mats, minZ - 14, maxZ + 14);

	// Stalls (three.ws endpoints) and agent shops.
	const stallMeshes = new Map();
	for (const s of STALLS) stallMeshes.set(s.id, buildStall(statics, s, mats, darkMetal));
	const shopMeshes = SHOP_SLOTS.map((slot, i) => buildShop(statics, slot, i, mats, trim));

	buildLamps(statics, darkMetal, minZ, maxZ);
	buildTrees(statics, mats, stone);
	buildBunting(statics);
	mergeStatics(statics);

	function resize() {
		const w = window.innerWidth, h = window.innerHeight;
		renderer.setSize(w, h, false);
		camera.aspect = w / h;
		camera.updateProjectionMatrix();
	}
	window.addEventListener('resize', resize);

	return {
		renderer, scene, camera, sun, statics, stallMeshes, shopMeshes,
		update(dt, t) {
			fountain.update(dt, t);
			windows?.update?.(t);
		},
	};
}

// ── fountain ─────────────────────────────────────────────────────────────

function buildFountain(parent, stone, mats) {
	const g = new THREE.Group();
	const r = WORLD.plaza.fountainRadius;
	const basinOuter = new THREE.Mesh(new THREE.CylinderGeometry(r, r + 0.12, 0.62, 48, 1, true), stone);
	basinOuter.position.y = 0.31;
	const rim = new THREE.Mesh(new THREE.TorusGeometry(r - 0.06, 0.13, 12, 64), stone);
	rim.rotation.x = Math.PI / 2;
	rim.position.y = 0.62;
	const inner = new THREE.Mesh(new THREE.CylinderGeometry(r - 0.18, r - 0.18, 0.6, 48, 1, true), stone);
	inner.material = stone.clone();
	inner.material.side = THREE.BackSide;
	inner.position.y = 0.3;
	const water = new THREE.Mesh(
		new THREE.CircleGeometry(r - 0.18, 48),
		new THREE.MeshPhysicalMaterial({ color: '#3d6f7a', roughness: 0.04, metalness: 0, transmission: 0, clearcoat: 1, clearcoatRoughness: 0.05, envMapIntensity: 1.4 }),
	);
	water.rotation.x = -Math.PI / 2;
	water.position.y = 0.5;
	const pillar = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.34, 1.6, 20), stone);
	pillar.position.y = 1.1;
	const bowl = new THREE.Mesh(new THREE.CylinderGeometry(0.95, 0.35, 0.28, 32), stone);
	bowl.position.y = 1.95;
	const bowlWater = new THREE.Mesh(new THREE.CircleGeometry(0.86, 32), water.material);
	bowlWater.rotation.x = -Math.PI / 2;
	bowlWater.position.y = 2.07;
	const finial = new THREE.Mesh(new THREE.SphereGeometry(0.16, 16, 12), stone);
	finial.position.y = 2.4;
	for (const m of [basinOuter, rim, inner, pillar, bowl, finial]) shadowed(m);
	water.receiveShadow = true;
	g.add(basinOuter, rim, inner, water, pillar, bowl, bowlWater, finial);

	// Spray: particles falling from the upper bowl into the basin.
	const COUNT = 420;
	const pos = new Float32Array(COUNT * 3);
	const vel = new Float32Array(COUNT * 3);
	const life = new Float32Array(COUNT);
	const spawn = (i) => {
		const a = Math.random() * Math.PI * 2;
		const sp = 0.6 + Math.random() * 0.5;
		pos[i * 3] = Math.cos(a) * 0.12;
		pos[i * 3 + 1] = 2.45;
		pos[i * 3 + 2] = Math.sin(a) * 0.12;
		vel[i * 3] = Math.cos(a) * sp;
		vel[i * 3 + 1] = 1.6 + Math.random() * 0.8;
		vel[i * 3 + 2] = Math.sin(a) * sp;
		life[i] = 0;
	};
	for (let i = 0; i < COUNT; i++) {
		spawn(i);
		life[i] = Math.random() * 1.6;
	}
	const geo = new THREE.BufferGeometry();
	geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
	const spray = new THREE.Points(geo, new THREE.PointsMaterial({ color: '#dff3ff', size: 0.05, transparent: true, opacity: 0.75, depthWrite: false }));
	g.add(spray);
	parent.add(g);

	return {
		update(dt) {
			const d = Math.min(dt, 0.05);
			for (let i = 0; i < COUNT; i++) {
				life[i] += d;
				vel[i * 3 + 1] -= 9.8 * d;
				pos[i * 3] += vel[i * 3] * d;
				pos[i * 3 + 1] += vel[i * 3 + 1] * d;
				pos[i * 3 + 2] += vel[i * 3 + 2] * d;
				if (pos[i * 3 + 1] < 2.07 && Math.hypot(pos[i * 3], pos[i * 3 + 2]) < 0.86 && vel[i * 3 + 1] < 0) {
					// lands in the upper bowl: spill over its lip instead
					const a = Math.atan2(pos[i * 3 + 2], pos[i * 3]);
					pos[i * 3] = Math.cos(a) * 0.95;
					pos[i * 3 + 2] = Math.sin(a) * 0.95;
					vel[i * 3] = Math.cos(a) * 0.25;
					vel[i * 3 + 2] = Math.sin(a) * 0.25;
					vel[i * 3 + 1] = -0.2;
				}
				if (pos[i * 3 + 1] < 0.5 || life[i] > 2.2) spawn(i);
			}
			geo.attributes.position.needsUpdate = true;
		},
	};
}

// ── buildings ────────────────────────────────────────────────────────────

function buildBuildings(parent, mats, trim, z0, z1) {
	const rand = rng(1729);
	const glass = new THREE.MeshPhysicalMaterial({ color: '#1c252e', roughness: 0.06, metalness: 0.15, clearcoat: 1, envMapIntensity: 0.55 });
	const shopGlass = new THREE.MeshPhysicalMaterial({ color: '#33414d', roughness: 0.05, metalness: 0.1, clearcoat: 1, envMapIntensity: 0.7 });
	const frameMat = new THREE.MeshStandardMaterial({ color: '#f2ede4', roughness: 0.6 });
	const shutterMats = ['#35594a', '#5a3b2e', '#2f4b66', '#6b6a3a'].map((c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.7 }));
	const winGeo = new THREE.BoxGeometry(1.12, 1.56, 0.02);
	const frameGeo = new THREE.BoxGeometry(1.4, 1.85, 0.08);
	const sillGeo = new THREE.BoxGeometry(1.55, 0.1, 0.28);
	const shutterGeo = new THREE.BoxGeometry(0.55, 1.65, 0.05);
	const roofMat = new THREE.MeshStandardMaterial({ color: '#5d5752', roughness: 0.95 });
	const wins = [];
	const shutters = [];

	const facadeX = WORLD.street.halfWidth + WORLD.sidewalk.width; // 9
	for (const side of [-1, 1]) {
		let z = z0;
		let k = 0;
		while (z < z1) {
			const w = 6 + Math.floor(rand() * 5);
			const floors = 2 + Math.floor(rand() * 3);
			const floorH = 3.3;
			const h = floors * floorH + 1.1;
			const d = 9;
			const kind = rand();
			const mat = kind < 0.33 ? mats.brick : kind < 0.8 ? mats.plasterTints[k % mats.plasterTints.length] : mats.plaster2Tints[k % mats.plaster2Tints.length];
			const tile = mat === mats.brick ? 2.2 : 3.2;
			const geo = boxUVs(new THREE.BoxGeometry(d, h, w - 0.08), d, h, w - 0.08, tile);
			const b = new THREE.Mesh(geo, mat);
			b.position.set(side * (facadeX + d / 2), h / 2, z + w / 2);
			parent.add(shadowed(b));

			// cornice + ground-floor band
			const cornice = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.35, w - 0.08), trim);
			cornice.position.set(side * (facadeX + 0.12), h - 0.25, z + w / 2);
			parent.add(shadowed(cornice));
			const band = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.22, w - 0.08), trim);
			band.position.set(side * (facadeX + 0.05), floorH, z + w / 2);
			parent.add(shadowed(band, true, true));

			// windows on upper floors, facing the street
			const cols = Math.max(1, Math.floor((w - 1.2) / 2.1));
			const shutter = shutterMats[Math.floor(rand() * shutterMats.length)];
			const hasShutters = rand() < 0.55;
			for (let f = 1; f < floors; f++) {
				for (let c = 0; c < cols; c++) {
					const wz = z + w / 2 + (c - (cols - 1) / 2) * 2.1;
					const wy = f * floorH + 1.65;
					wins.push({ x: side * facadeX, y: wy, z: wz, side });
					if (hasShutters) shutters.push({ x: side * facadeX, y: wy, z: wz, side, mat: shutter });
				}
			}
			// ground floor: a darker shop window strip behind the stalls
			const gfW = Math.max(1, w - 2.2);
			const gfFrame = new THREE.Mesh(new THREE.BoxGeometry(0.1, 2.5, gfW + 0.3), trim);
			gfFrame.position.set(side * (facadeX - 0.01), 1.55, z + w / 2); // 1 cm proud of the wall
			parent.add(shadowed(gfFrame, false, true));
			const gf = new THREE.Mesh(new THREE.BoxGeometry(0.04, 2.2, gfW), shopGlass);
			gf.position.set(side * (facadeX - 0.065), 1.5, z + w / 2);
			parent.add(gf);
			// roof slab
			const roof = new THREE.Mesh(new THREE.BoxGeometry(d, 0.25, w - 0.08), roofMat);
			roof.position.set(side * (facadeX + d / 2), h + 0.1, z + w / 2);
			parent.add(shadowed(roof, false, true));
			z += w;
			k++;
		}
	}

	const dummy = new THREE.Object3D();
	const inst = (geo, mat, list, dx, dy = 0, cast = false) => {
		const m = new THREE.InstancedMesh(geo, mat, list.length);
		list.forEach((p, i) => {
			dummy.position.set(p.x + dx * -p.side, p.y + dy, p.z);
			dummy.rotation.set(0, Math.PI / 2, 0);
			dummy.updateMatrix();
			m.setMatrixAt(i, dummy.matrix);
		});
		m.castShadow = cast;
		m.receiveShadow = true;
		parent.add(m);
		return m;
	};
	// offsets are outward from the facade (positive = toward the street)
	inst(frameGeo, frameMat, wins, -0.01);
	inst(winGeo, glass, wins, 0.035);
	inst(sillGeo, frameMat, wins, 0.12, -0.95, true);
	for (const mat of shutterMats) {
		const list = shutters.filter((s) => s.mat === mat);
		if (!list.length) continue;
		const left = list.map((s) => ({ ...s, z: s.z - 0.98 }));
		const right = list.map((s) => ({ ...s, z: s.z + 0.98 }));
		inst(shutterGeo, mat, left.concat(right), 0.03);
	}
	return null;
}

// Taller blocks behind the street and across both ends, so the market reads
// as part of a town rather than a strip on an empty plane.
function buildSkyline(parent, mats, z0, z1) {
	const rand = rng(4242);
	const tints = mats.plasterTints.concat(mats.plaster2Tints);
	const roofMat = new THREE.MeshStandardMaterial({ color: '#57524e', roughness: 0.95 });
	const add = (x, z, w, d, h, mat) => {
		const tile = mat === mats.brick ? 2.2 : 3.2;
		const b = new THREE.Mesh(boxUVs(new THREE.BoxGeometry(w, h, d), w, h, d, tile), mat);
		b.position.set(x, h / 2, z);
		parent.add(shadowed(b, true, true));
		const r = new THREE.Mesh(new THREE.BoxGeometry(w + 0.3, 0.3, d + 0.3), roofMat);
		r.position.set(x, h + 0.15, z);
		parent.add(r);
	};
	for (const side of [-1, 1]) {
		for (let z = z0 - 10; z < z1 + 10; ) {
			const w = 8 + rand() * 8;
			const h = 14 + rand() * 12;
			add(side * (22 + rand() * 4), z + w / 2, 9, w - 0.5, h, rand() < 0.3 ? mats.brick : tints[Math.floor(rand() * tints.length)]);
			z += w;
		}
	}
	// close both ends of the street with a row of facades, leaving it framed
	for (const end of [-1, 1]) {
		let x = -26;
		while (x < 26) {
			const w = 7 + rand() * 5;
			const h = 9 + rand() * 7;
			add(x + w / 2, end * (z1 + 14), w - 0.3, 10, h, rand() < 0.35 ? mats.brick : tints[Math.floor(rand() * tints.length)]);
			x += w;
		}
	}
}

// ── stalls & shops ───────────────────────────────────────────────────────

function awning(color, w, depth) {
	const geo = new THREE.PlaneGeometry(w, depth, 1, 1);
	const mat = new THREE.MeshStandardMaterial({ map: striped(color), roughness: 0.9, side: THREE.DoubleSide });
	return new THREE.Mesh(geo, mat);
}

function buildStall(parent, s, mats, darkMetal) {
	const g = new THREE.Group();
	const x = s.side * STALL_DEPTH;
	g.position.set(x, 0.16, s.z);
	// face the street: local +z points toward the road
	g.rotation.y = s.side < 0 ? Math.PI / 2 : -Math.PI / 2;

	const W = 3.4, H = 1.05, D = 1.1;
	const counter = new THREE.Mesh(boxUVs(new THREE.BoxGeometry(W, H, D), W, H, D, 1.6), mats.wood);
	counter.position.set(0, H / 2, 0);
	g.add(shadowed(counter));
	const top = new THREE.Mesh(new THREE.BoxGeometry(W + 0.15, 0.07, D + 0.2), new THREE.MeshStandardMaterial({ color: '#d8cbb3', roughness: 0.55 }));
	top.position.set(0, H + 0.035, 0.04);
	g.add(shadowed(top));

	const postGeo = new THREE.CylinderGeometry(0.05, 0.05, 2.7, 10);
	for (const [px, pz] of [[-W / 2, -0.6], [W / 2, -0.6], [-W / 2, 0.75], [W / 2, 0.75]]) {
		const p = new THREE.Mesh(postGeo, darkMetal);
		p.position.set(px, 1.35 + (pz > 0 ? -0.12 : 0), pz);
		g.add(shadowed(p));
	}
	const aw = awning(s.color, W + 0.5, 1.9);
	aw.position.set(0, 2.62, 0.15);
	aw.rotation.x = -Math.PI / 2 + 0.32;
	g.add(shadowed(aw, true, false));

	const sign = new THREE.Mesh(
		new THREE.PlaneGeometry(2.9, 0.72),
		new THREE.MeshStandardMaterial({ map: signTexture(s.name, `$${s.priceUsd} per call · x402`, s.color), roughness: 0.6 }),
	);
	sign.position.set(0, 3.2, -0.62);
	const signBack = new THREE.Mesh(new THREE.BoxGeometry(3.0, 0.82, 0.06), darkMetal);
	signBack.position.set(0, 3.2, -0.66);
	g.add(shadowed(signBack), sign);

	// glowing terminal on the counter
	const screen = new THREE.Mesh(
		new THREE.BoxGeometry(0.62, 0.42, 0.04),
		new THREE.MeshStandardMaterial({ color: '#0d1114', emissive: new THREE.Color(s.color), emissiveIntensity: 0.9, roughness: 0.3 }),
	);
	screen.position.set(0.9, H + 0.3, -0.15);
	screen.rotation.x = -0.25;
	g.add(screen);
	// crates of "data"
	const crate = new THREE.Mesh(boxUVs(new THREE.BoxGeometry(0.55, 0.4, 0.45), 0.55, 0.4, 0.45, 0.8), mats.wood);
	crate.position.set(-1.0, H + 0.27, -0.1);
	g.add(shadowed(crate));
	const crate2 = crate.clone();
	crate2.position.set(-0.45, H + 0.22, -0.2);
	crate2.scale.setScalar(0.8);
	g.add(crate2);

	parent.add(g);
	return { group: g, screen, anchor: new THREE.Vector3(x, 1.4, s.z) };
}

function buildShop(parent, slot, i, mats, trim) {
	const g = new THREE.Group();
	const x = slot.side * STALL_DEPTH;
	g.position.set(x, 0.16, slot.z);
	g.rotation.y = slot.side < 0 ? Math.PI / 2 : -Math.PI / 2;
	const color = '#7f8a94';

	const W = 3.2, H = 1.0, D = 0.9;
	const counter = new THREE.Mesh(new THREE.BoxGeometry(W, H, D), new THREE.MeshStandardMaterial({ color: '#2f3a40', roughness: 0.5, metalness: 0.2 }));
	counter.position.set(0, H / 2, 0);
	g.add(shadowed(counter));
	const top = new THREE.Mesh(new THREE.BoxGeometry(W + 0.1, 0.06, D + 0.15), trim);
	top.position.set(0, H + 0.03, 0.03);
	g.add(shadowed(top));
	// kiosk frame
	const frameMat = new THREE.MeshStandardMaterial({ color: '#23292d', roughness: 0.4, metalness: 0.6 });
	for (const px of [-W / 2, W / 2]) {
		const p = new THREE.Mesh(new THREE.BoxGeometry(0.12, 2.9, 0.12), frameMat);
		p.position.set(px, 1.45, -0.35);
		g.add(shadowed(p));
	}
	const aw = awning(color, W + 0.4, 1.4);
	aw.position.set(0, 2.75, 0.2);
	aw.rotation.x = -Math.PI / 2 + 0.4;
	g.add(shadowed(aw, true, false));

	const signMat = new THREE.MeshStandardMaterial({ map: signTexture(`Shop ${i + 1}`, 'agent-owned · x402', color), roughness: 0.6 });
	const sign = new THREE.Mesh(new THREE.PlaneGeometry(2.9, 0.72), signMat);
	sign.position.set(0, 3.35, -0.3);
	g.add(sign);
	const signBack = new THREE.Mesh(new THREE.BoxGeometry(3.0, 0.82, 0.06), frameMat);
	signBack.position.set(0, 3.35, -0.34);
	g.add(shadowed(signBack));
	// a lit product display
	const display = new THREE.Mesh(
		new THREE.BoxGeometry(1.2, 0.5, 0.35),
		new THREE.MeshPhysicalMaterial({ color: '#ffffff', roughness: 0.05, transmission: 0.6, thickness: 0.2, emissive: new THREE.Color(color), emissiveIntensity: 0.25 }),
	);
	display.position.set(0.6, H + 0.3, -0.1);
	g.add(display);

	parent.add(g);
	return {
		group: g, sign, signMat, aw, display, anchor: new THREE.Vector3(x, 1.4, slot.z),
		setOwner(name, product, ownerColor, priceUsd) {
			signMat.map?.dispose();
			const sub = product ? `${product} · $${priceUsd ?? ''}` : 'agent-owned · x402';
			signMat.map = signTexture(name, sub, ownerColor);
			signMat.needsUpdate = true;
			aw.material.map?.dispose();
			aw.material.map = striped(ownerColor);
			aw.material.needsUpdate = true;
			display.material.emissive = new THREE.Color(ownerColor);
		},
	};
}

// ── lamps, trees, bunting ────────────────────────────────────────────────

function buildLamps(parent, metal, minZ, maxZ) {
	const spots = [];
	for (let z = minZ + 4; z <= maxZ - 2; z += 11) {
		if (Math.abs(z) < WORLD.plaza.radius + 1) continue;
		spots.push([-6.55, z], [6.55, z + 5.5]);
	}
	const dummy = new THREE.Object3D();
	const postGeo = new THREE.CylinderGeometry(0.06, 0.1, 4.2, 10);
	const baseGeo = new THREE.CylinderGeometry(0.18, 0.22, 0.4, 12);
	const headGeo = new THREE.CylinderGeometry(0.16, 0.26, 0.42, 8);
	const glassGeo = new THREE.SphereGeometry(0.15, 12, 8);
	const glow = new THREE.MeshStandardMaterial({ color: '#fff4d6', emissive: '#ffd590', emissiveIntensity: 1.6, roughness: 0.3 });
	const mk = (geo, mat, y) => {
		const m = new THREE.InstancedMesh(geo, mat, spots.length);
		spots.forEach(([x, z], i) => {
			dummy.position.set(x, y, z);
			dummy.updateMatrix();
			m.setMatrixAt(i, dummy.matrix);
		});
		m.castShadow = true;
		parent.add(m);
	};
	mk(postGeo, metal, 2.26);
	mk(baseGeo, metal, 0.36);
	mk(headGeo, metal, 4.55);
	mk(glassGeo, glow, 4.3);
}

function buildTrees(parent, mats, stone) {
	const spots = [];
	const taken = [...SHOP_SLOTS.map((s) => [s.side, s.z]), ...STALLS.map((s) => [s.side, s.z])];
	for (const side of [-1, 1]) {
		for (let z = -42; z <= 42; z += 7) {
			if (Math.abs(z) < WORLD.plaza.radius + 2) continue;
			if (taken.some(([sd, tz]) => sd === side && Math.abs(tz - z) < 3.4)) continue;
			spots.push([side * 7.9, z]);
		}
	}
	// plaza planters
	for (let k = 0; k < 6; k++) {
		const a = (k / 6) * Math.PI * 2 + Math.PI / 6;
		const r = WORLD.plaza.radius - 1.2;
		const x = Math.cos(a) * r, z = Math.sin(a) * r;
		if (Math.abs(x) < 5.6) continue; // keep the lanes clear
		spots.push([x, z]);
	}
	const rand = rng(99);
	const dummy = new THREE.Object3D();
	const planterGeo = boxUVs(new THREE.BoxGeometry(1.2, 0.55, 1.2), 1.2, 0.55, 1.2, 1.2);
	const soilGeo = new THREE.BoxGeometry(1.05, 0.05, 1.05);
	const trunkGeo = new THREE.CylinderGeometry(0.07, 0.12, 2.2, 8);
	const leafGeo = new THREE.IcosahedronGeometry(0.75, 2);
	const leafMat = new THREE.MeshStandardMaterial({ color: '#4e7a3a', roughness: 0.85 });
	const leafMat2 = new THREE.MeshStandardMaterial({ color: '#6a8f43', roughness: 0.85 });
	const trunkMat = new THREE.MeshStandardMaterial({ color: '#5a4332', roughness: 0.9 });
	const soilMat = new THREE.MeshStandardMaterial({ color: '#3b2d22', roughness: 1 });
	const planters = new THREE.InstancedMesh(planterGeo, mats.wood, spots.length);
	const soil = new THREE.InstancedMesh(soilGeo, soilMat, spots.length);
	const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, spots.length);
	const leaves = new THREE.InstancedMesh(leafGeo, leafMat, spots.length * 3);
	const leaves2 = new THREE.InstancedMesh(leafGeo, leafMat2, spots.length * 2);
	spots.forEach(([x, z], i) => {
		const y0 = 0.16;
		dummy.rotation.set(0, 0, 0);
		dummy.scale.set(1, 1, 1);
		dummy.position.set(x, y0 + 0.275, z);
		dummy.updateMatrix();
		planters.setMatrixAt(i, dummy.matrix);
		dummy.position.set(x, y0 + 0.55, z);
		dummy.updateMatrix();
		soil.setMatrixAt(i, dummy.matrix);
		dummy.position.set(x, y0 + 1.6, z);
		dummy.updateMatrix();
		trunks.setMatrixAt(i, dummy.matrix);
		for (let k = 0; k < 5; k++) {
			const s = 0.75 + rand() * 0.5;
			dummy.scale.set(s, s * 0.85, s);
			dummy.rotation.set(rand(), rand() * 6, rand());
			dummy.position.set(x + (rand() - 0.5) * 0.9, y0 + 2.7 + rand() * 0.9, z + (rand() - 0.5) * 0.9);
			dummy.updateMatrix();
			if (k < 3) leaves.setMatrixAt(i * 3 + k, dummy.matrix);
			else leaves2.setMatrixAt(i * 2 + (k - 3), dummy.matrix);
		}
	});
	for (const m of [planters, trunks, leaves, leaves2]) {
		m.castShadow = true;
		m.receiveShadow = true;
		parent.add(m);
	}
	parent.add(soil);
}

function buildBunting(parent) {
	const colors = ['#d9534f', '#f0ad4e', '#5bc0de', '#5cb85c', '#f7f1e3', '#8a6fe8'];
	const flagGeo = new THREE.BufferGeometry();
	flagGeo.setAttribute('position', new THREE.Float32BufferAttribute([-0.16, 0, 0, 0.16, 0, 0, 0, -0.36, 0], 3));
	flagGeo.computeVertexNormals();
	const lines = [-36, -20, 20, 36];
	const per = 26;
	const mats = colors.map((c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.8, side: THREE.DoubleSide }));
	const insts = mats.map((m) => new THREE.InstancedMesh(flagGeo, m, lines.length * per));
	const counts = mats.map(() => 0);
	const dummy = new THREE.Object3D();
	const ropeMat = new THREE.LineBasicMaterial({ color: '#3a3330' });
	for (const z of lines) {
		const pts = [];
		for (let i = 0; i <= per; i++) {
			const u = i / per;
			const x = -9 + 18 * u;
			const y = 7.4 - Math.sin(u * Math.PI) * 1.3;
			pts.push(new THREE.Vector3(x, y, z));
			if (i > 0 && i < per) {
				const k = i % colors.length;
				dummy.position.set(x, y, z);
				dummy.rotation.set(0, 0, 0);
				dummy.updateMatrix();
				insts[k].setMatrixAt(counts[k]++, dummy.matrix);
			}
		}
		parent.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), ropeMat));
	}
	insts.forEach((m, k) => {
		m.count = counts[k];
		m.castShadow = true;
		parent.add(m);
	});
}

// ── draw-call reduction ──────────────────────────────────────────────────

/**
 * Bake every plain static mesh into one merged mesh per (material, shadow
 * flags). Materials are kept by reference, so later edits to a material (shop
 * signs changing owner) still show. Instanced meshes, points and lines stay.
 */
function mergeStatics(root) {
	root.updateMatrixWorld(true);
	const buckets = new Map();
	const doomed = [];
	root.traverse((o) => {
		if (!o.isMesh || o.isInstancedMesh || o.userData.keep) return;
		if (Array.isArray(o.material)) return;
		const g = o.geometry.index ? o.geometry.clone() : null;
		if (!g) return;
		for (const name of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(name)) g.deleteAttribute(name);
		if (!g.attributes.uv || !g.attributes.normal) return;
		g.applyMatrix4(o.matrixWorld);
		const key = `${o.material.uuid}|${o.castShadow ? 1 : 0}${o.receiveShadow ? 1 : 0}|${o.renderOrder}`;
		if (!buckets.has(key)) buckets.set(key, { material: o.material, cast: o.castShadow, receive: o.receiveShadow, geos: [] });
		buckets.get(key).geos.push(g);
		doomed.push(o);
	});
	for (const o of doomed) o.parent.remove(o);
	for (const b of buckets.values()) {
		const merged = mergeGeometries(b.geos, false);
		if (!merged) continue;
		const m = new THREE.Mesh(merged, b.material);
		m.castShadow = b.cast;
		m.receiveShadow = b.receive;
		m.matrixAutoUpdate = false;
		root.add(m);
	}
}
