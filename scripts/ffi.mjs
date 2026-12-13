#!/usr/bin/env node
// Foundry FFI bridge so Solidity tests use real ML-DSA-44 keys and signatures.
//   node ffi.mjs key  <seedHex>            -> abi.encode(bytes publicKey, bytes blob)
//   node ffi.mjs sign <seedHex> <msgHex>   -> abi.encode(bytes signature)
import { encodeAbiParameters } from 'viem';
import { generateKey, prepareBlob, signBytes, hexToBytes, bytesToHex } from '../lib/pq.js';

const [cmd, seedHex, msgHex] = process.argv.slice(2);
const key = generateKey(hexToBytes(seedHex));
let out;
if (cmd === 'key') {
	out = encodeAbiParameters(
		[{ type: 'bytes' }, { type: 'bytes' }],
		[bytesToHex(key.publicKey), bytesToHex(prepareBlob(key.publicKey))],
	);
} else if (cmd === 'sign') {
	out = encodeAbiParameters([{ type: 'bytes' }], [bytesToHex(signBytes(hexToBytes(msgHex), key.secretKey))]);
} else {
	console.error('usage: ffi.mjs key|sign <seedHex> [msgHex]');
	process.exit(2);
}
process.stdout.write(out);
