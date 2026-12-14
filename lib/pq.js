// Post-quantum key handling for agent wallets: FIPS 204 ML-DSA-44 keys, the
// pk blob the on-chain Solidity verifier reads, and signing.
//
// The blob builder is a line-for-line port of the vendored
// contracts/vendor/fireblocks-mldsa/prepare/prepare.py (+ mldsa_min.py) and is
// checked byte-for-byte against it in lib/pq.test.js.
//
// Safety (vendor docs/SAFETY.md section 3, shape (b)): an agent's key is always
// generated here from a fresh 32-byte seed, and the account is bound at
// creation to the blob derived from that key. assertNonDegenerate() is kept as
// a hard floor on top, so a hand-supplied key can never slip through either.

import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';
import { shake128, shake256 } from '@noble/hashes/sha3.js';
import { randomBytes } from '@noble/hashes/utils.js';

export const PK_BYTES = 1312;
export const SIG_BYTES = 2420;
export const BLOB_BYTES = 20545;

const Q = 8380417;
const N = 256;
const D = 13;
const K = 4;
const L = 4;
const GAMMA2 = (Q - 1) / 88;
const ZETA = 1753n;

const brv8 = (i) => parseInt(i.toString(2).padStart(8, '0').split('').reverse().join(''), 2);
const powmod = (b, e, m) => {
	let r = 1n;
	b %= m;
	while (e > 0n) {
		if (e & 1n) r = (r * b) % m;
		b = (b * b) % m;
		e >>= 1n;
	}
	return r;
};
const ZETAS = Array.from({ length: 256 }, (_, i) => Number(powmod(ZETA, BigInt(brv8(i)), BigInt(Q))));
// (a * b) mod q without leaving the safe-integer range: q < 2^23, so the
// product can reach 2^46, which is exact in a double.
const mulmod = (a, b) => (a * b) % Q;
const mod = (a) => ((a % Q) + Q) % Q;

/** FIPS 204 Algorithm 41 in standard coefficient order (mldsa_min.ntt). */
export function ntt(a) {
	const w = a.slice();
	let m = 0;
	for (let len = 128; len >= 1; len >>= 1) {
		for (let start = 0; start < N; start += 2 * len) {
			const z = ZETAS[++m];
			for (let j = start; j < start + len; j++) {
				const t = mulmod(z, w[j + len]);
				w[j + len] = mod(w[j] - t);
				w[j] = (w[j] + t) % Q;
			}
		}
	}
	return w;
}

/** FIPS 204 Algorithm 30: rejection sampling in the NTT domain. */
function rejNttPoly(seed) {
	let want = 3 * N + 96;
	for (;;) {
		const buf = shake128(seed, { dkLen: want });
		const out = [];
		for (let i = 0; i + 3 <= buf.length && out.length < N; i += 3) {
			const v = buf[i] | (buf[i + 1] << 8) | ((buf[i + 2] & 0x7f) << 16);
			if (v < Q) out.push(v);
		}
		if (out.length === N) return out;
		want *= 2; // XOF prefix property keeps this deterministic
	}
}

function concat(...parts) {
	const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
	let o = 0;
	for (const p of parts) {
		out.set(p, o);
		o += p.length;
	}
	return out;
}

/** A_hat[i][j] = RejNTTPoly(rho || j || i) (FIPS 204 Algorithm 32). */
function expandA(rho) {
	const a = [];
	for (let i = 0; i < K; i++) {
		const row = [];
		for (let j = 0; j < L; j++) row.push(rejNttPoly(concat(rho, Uint8Array.of(j, i))));
		a.push(row);
	}
	return a;
}

/** pkDecode: rho and t1 (coefficients in [0, 2^10)). */
export function pkDecode(pk) {
	if (!(pk instanceof Uint8Array) || pk.length !== PK_BYTES) {
		throw new Error(`ML-DSA-44 public key must be ${PK_BYTES} bytes`);
	}
	const rho = pk.slice(0, 32);
	const t1 = [];
	for (let r = 0; r < K; r++) {
		const chunk = pk.subarray(32 + r * 320, 32 + (r + 1) * 320);
		const row = new Array(N);
		for (let i = 0; i < N; i++) {
			const bit = 10 * i;
			const byte = bit >> 3;
			const shift = bit & 7;
			const v = chunk[byte] | (chunk[byte + 1] << 8) | ((chunk[byte + 2] ?? 0) << 16);
			row[i] = (v >> shift) & 0x3ff;
		}
		t1.push(row);
	}
	return { rho, t1 };
}

/** 32 words of 8 x 32-bit fields, coefficient (8w+s) at bit 32*s, big-endian words. */
function compact32(coeffs) {
	const out = new Uint8Array(32 * 32);
	for (let w = 0; w < 32; w++) {
		for (let s = 0; s < 8; s++) {
			const v = coeffs[8 * w + s] >>> 0;
			// field s occupies bits [32s, 32s+32) of a big-endian 256-bit word,
			// i.e. bytes [32 - 4(s+1), 32 - 4s) of the word.
			const base = w * 32 + 32 - 4 * (s + 1);
			out[base] = (v >>> 24) & 0xff;
			out[base + 1] = (v >>> 16) & 0xff;
			out[base + 2] = (v >>> 8) & 0xff;
			out[base + 3] = v & 0xff;
		}
	}
	return out;
}

/** The 20,545-byte data-contract code the MLDSA44Verifier reads for this key. */
export function prepareBlob(pk) {
	const { rho, t1 } = pkDecode(pk);
	const aHat = expandA(rho);
	const parts = [Uint8Array.of(0), shake256(pk, { dkLen: 64 })];
	for (let i = 0; i < K; i++) parts.push(compact32(ntt(t1[i].map((c) => (c * (1 << D)) % Q))));
	for (let i = 0; i < K; i++) for (let j = 0; j < L; j++) parts.push(compact32(aHat[i][j]));
	const blob = concat(...parts);
	if (blob.length !== BLOB_BYTES) throw new Error(`blob is ${blob.length} bytes`);
	return blob;
}

/**
 * Hard floor from vendor docs/SAFETY.md 3.1(2)(i): refuse a key unless at least
 * half of its t1 coefficients have a centred lift larger than gamma2.
 */
export function assertNonDegenerate(pk) {
	const { t1 } = pkDecode(pk);
	let big = 0;
	for (const row of t1) {
		for (const v of row) {
			let t = (v * (1 << D)) % Q;
			if (t > Math.floor(Q / 2)) t -= Q;
			if (Math.abs(t) > GAMMA2) big++;
		}
	}
	if (big < (K * N) / 2) throw new Error('degenerate ML-DSA-44 public key refused');
}

/** A fresh agent key. Keep `seed` secret: it regenerates the whole keypair. */
export function generateKey(seed = randomBytes(32)) {
	if (!(seed instanceof Uint8Array) || seed.length !== 32) throw new Error('seed must be 32 bytes');
	const { publicKey, secretKey } = ml_dsa44.keygen(seed);
	assertNonDegenerate(publicKey);
	return { seed, publicKey, secretKey };
}

/**
 * Sign the raw bytes the contracts hand to the verifier. The on-chain verifier
 * runs pure ML-DSA-44 with an empty context (M' = 0x00 || 0x00 || M), which is
 * noble's default.
 */
export function signBytes(message, secretKey) {
	const sig = ml_dsa44.sign(message, secretKey);
	if (sig.length !== SIG_BYTES) throw new Error('unexpected signature length');
	return sig;
}

export function verifyBytes(signature, message, publicKey) {
	try {
		return ml_dsa44.verify(signature, message, publicKey);
	} catch {
		return false;
	}
}

export const hexToBytes = (hex) => {
	const h = hex.startsWith('0x') ? hex.slice(2) : hex;
	if (h.length % 2) throw new Error('odd hex');
	const out = new Uint8Array(h.length / 2);
	for (let i = 0; i < out.length; i++) out[i] = parseInt(h.substr(i * 2, 2), 16);
	return out;
};
export const bytesToHex = (b) => '0x' + Buffer.from(b).toString('hex');
