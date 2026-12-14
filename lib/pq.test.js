import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { generateKey, prepareBlob, signBytes, verifyBytes, assertNonDegenerate, BLOB_BYTES } from './pq.js';

const here = dirname(fileURLToPath(import.meta.url));
const PREPARE_PY = join(here, '../contracts/vendor/fireblocks-mldsa/prepare/prepare.py');

test('prepareBlob matches the vendored prepare.py byte for byte', () => {
	for (let i = 0; i < 3; i++) {
		const { publicKey } = generateKey();
		const js = Buffer.from(prepareBlob(publicKey)).toString('hex');
		const py = execFileSync('python3', ['-I', '-B', PREPARE_PY], { input: Buffer.from(publicKey).toString('hex') }).toString();
		assert.equal(js.length, BLOB_BYTES * 2);
		assert.equal(js, py);
	}
});

test('sign/verify round trip; tampered message fails', () => {
	const { publicKey, secretKey } = generateKey();
	const msg = new Uint8Array(32).fill(7);
	const sig = signBytes(msg, secretKey);
	assert.equal(verifyBytes(sig, msg, publicKey), true);
	msg[0] ^= 1;
	assert.equal(verifyBytes(sig, msg, publicKey), false);
});

test('degenerate keys are refused', () => {
	const { publicKey } = generateKey();
	const bad = publicKey.slice();
	bad.fill(0xff, 32); // t1 = 1023 everywhere, the maximal degenerate key
	assert.throws(() => assertNonDegenerate(bad), /degenerate/);
	const zero = publicKey.slice();
	zero.fill(0, 32);
	assert.throws(() => assertNonDegenerate(zero), /degenerate/);
});

test('same seed, same key', () => {
	const seed = new Uint8Array(32).fill(9);
	assert.deepEqual(generateKey(seed).publicKey, generateKey(seed).publicKey);
});
