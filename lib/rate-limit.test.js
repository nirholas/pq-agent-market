import test from 'node:test';
import assert from 'node:assert/strict';
import { RateLimiter, clientIp, isInternal } from './rate-limit.js';

test('token bucket: burst, refusal with retry-after, refill', () => {
	let t = 0;
	const rl = new RateLimiter({ rate: 2, burst: 3, now: () => t });
	for (let i = 0; i < 3; i++) assert.equal(rl.take('a').ok, true);
	const no = rl.take('a');
	assert.equal(no.ok, false);
	assert.equal(no.retryAfter, 1);
	assert.equal(rl.take('b').ok, true, 'buckets are per client');
	t = 1000; // +2 tokens
	assert.equal(rl.take('a').ok, true);
	assert.equal(rl.take('a').ok, true);
	assert.equal(rl.take('a').ok, false);
});

test('tracked clients stay bounded', () => {
	const rl = new RateLimiter({ rate: 1, burst: 1, maxKeys: 100 });
	for (let i = 0; i < 1000; i++) rl.take(`ip${i}`);
	assert.equal(rl.buckets.size, 100);
});

const req = (remoteAddress, headers = {}) => ({ socket: { remoteAddress }, headers });

test('proxy headers are only believed behind a trusted proxy', () => {
	const spoofed = req('203.0.113.9', { 'cf-connecting-ip': '1.2.3.4', 'x-forwarded-for': '5.6.7.8' });
	assert.equal(clientIp(spoofed, false), '203.0.113.9');
	assert.equal(clientIp(spoofed, true), '1.2.3.4');
	assert.equal(clientIp(req('127.0.0.1', { 'x-forwarded-for': '5.6.7.8, 10.0.0.1' }), true), '5.6.7.8');
});

test('only proxy-less loopback requests (the agents) are internal', () => {
	assert.equal(isInternal(req('127.0.0.1'), false), true);
	assert.equal(isInternal(req('::1'), true), true);
	assert.equal(isInternal(req('127.0.0.1', { 'cf-connecting-ip': '1.2.3.4' }), true), false, 'tunnel traffic is external');
	assert.equal(isInternal(req('198.51.100.7'), false), false);
});
