import test from 'node:test';
import assert from 'node:assert/strict';
import { publicError } from './public-error.js';

test('drops RPC URLs and everything after the first line', () => {
	const e = new Error('HTTP request failed.\n\nURL: https://bsc.example/v1/SECRETKEY\nRequest body: {"method":"eth_call"}');
	assert.equal(publicError(e), 'HTTP request failed.');
	assert.equal(publicError(new Error('fetch https://rpc.example/key123 failed')), 'fetch <url> failed');
});

test('prefers viem shortMessage', () => {
	assert.equal(publicError({ shortMessage: 'Execution reverted.', message: 'long\nURL: https://x/y' }), 'Execution reverted.');
	assert.equal(publicError('plain'), 'plain');
	assert.equal(publicError(undefined), 'error');
});
