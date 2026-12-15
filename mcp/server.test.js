// MCP server and API tests: every tool through the Worker's fetch handler
// (REST and MCP over HTTP), the stdio bin, and the address refactor pinned to
// the published deterministic addresses.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { privateKeyToAccount } from 'viem/accounts';
import { generateKey, signBytes, hexToBytes, bytesToHex } from '../lib/pq.js';
import { voucherDigest } from '../lib/x402-pq.js';
import { replaySafeHash } from '../lib/replay-safe.js';
import { HELPER_RUNTIME } from './helper-runtime.js';
import worker from './worker.js';
import server from './server.js';

const ORIGIN = 'https://pq-agent-market.nirholas-api.workers.dev';
const env = { PAYTO_BASE: '0x40292Ac08AdF0F60273FEBfF29C4376868e63eB5', FACILITATOR_URL: 'https://facilitator.invalid' };
const call = (path, init) => worker.fetch(new Request(ORIGIN + path, init), env, { waitUntil() {} });
const post = async (tool, body) => {
	const r = await call(`/v1/tools/${tool}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
	return { status: r.status, body: await r.json() };
};

// Published deterministic mainnet addresses (README / docs); the refactor must not move them.
const EXPECTED = {
	verifier: '0x59B2a92128898C9c2760b84A5021971F37428fB2',
	factory: '0x1DB5e5c55eab2B5e34Fd8Ca0013DCEE293B4034E',
	channel: '0xCbc9B019BbA79a12b166093cccfF469247777A62',
};

const key = generateKey(new Uint8Array(32).fill(3));
const pkHex = bytesToHex(key.publicKey);
const USDC = '0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d';
const PAYEE = '0x000000000000000000000000000000000000dEaD';

test('helper-runtime.js matches the vendored hex', () => {
	const hex = readFileSync(new URL('../contracts/vendor/fireblocks-mldsa/f1600_170.hex', import.meta.url), 'utf8').trim().toLowerCase();
	assert.equal(HELPER_RUNTIME, `0x${hex}`);
});

test('shared contract addresses are the published deterministic ones', async () => {
	const { status, body } = await post('shared_contract_addresses', {});
	assert.equal(status, 200);
	for (const [k, v] of Object.entries(EXPECTED)) assert.equal(body[k], v, k);
	assert.equal(body.usdcDecimals, 18);
});

test('verify_mldsa44_signature: valid, tampered, wrong sizes', async () => {
	const msg = 'pay 0.001 USDC for /data';
	const sig = bytesToHex(signBytes(new TextEncoder().encode(msg), key.secretKey));
	assert.equal((await post('verify_mldsa44_signature', { publicKey: pkHex, signature: sig, message: msg })).body.valid, true);
	assert.equal((await post('verify_mldsa44_signature', { publicKey: pkHex, signature: sig, message: msg + '!' })).body.valid, false);
	const digest = '0x' + '11'.repeat(32);
	const dsig = bytesToHex(signBytes(hexToBytes(digest), key.secretKey));
	assert.equal((await post('verify_mldsa44_signature', { publicKey: pkHex, signature: dsig, message: digest, messageEncoding: 'hex' })).body.valid, true);
	const short = await post('verify_mldsa44_signature', { publicKey: '0x1234', signature: sig, message: msg });
	assert.equal(short.status, 422);
	assert.match(short.body.error, /publicKey must be 1312 bytes/);
	const degenerate = bytesToHex(new Uint8Array([...key.publicKey.slice(0, 32), ...new Uint8Array(1280).fill(0xff)]));
	assert.match((await post('verify_mldsa44_signature', { publicKey: degenerate, signature: sig, message: msg })).body.error, /degenerate/);
});

test('pq_agent_account_address is deterministic and matches the factory', async () => {
	const a = (await post('pq_agent_account_address', { publicKey: pkHex })).body;
	const b = (await post('pq_agent_account_address', { publicKey: pkHex })).body;
	assert.deepEqual(a, b);
	assert.match(a.account, /^0x[0-9a-fA-F]{40}$/);
	assert.equal(a.factory, EXPECTED.factory);
	assert.equal(a.blobBytes, 20545);
});

test('voucher digest matches lib/x402-pq.js and verifies end to end (ML-DSA-44)', async () => {
	const { account: payer } = (await post('pq_agent_account_address', { publicKey: pkHex })).body;
	const fields = { payer, payee: PAYEE, cumulative: '1000000000000000' };
	const d = (await post('pq_channel_voucher_digest', fields)).body;
	assert.equal(d.digest, voucherDigest({ channel: EXPECTED.channel, chainId: 56, payer, payee: PAYEE, token: USDC, cumulative: fields.cumulative }));
	assert.equal(d.typedData.domain.verifyingContract, EXPECTED.channel);
	const signature = bytesToHex(signBytes(hexToBytes(replaySafeHash({ account: payer, chainId: 56, hash: d.digest })), key.secretKey));
	const ok = (await post('verify_pq_channel_voucher', { ...fields, signature, publicKey: pkHex })).body;
	assert.deepEqual([ok.valid, ok.signatureValid, ok.keyMatchesPayer], [true, true, true]);
	// The right signature from a key that does not own payer is refused.
	const other = generateKey(new Uint8Array(32).fill(4));
	const otherSig = bytesToHex(signBytes(hexToBytes(replaySafeHash({ account: payer, chainId: 56, hash: d.digest })), other.secretKey));
	const wrongKey = (await post('verify_pq_channel_voucher', { ...fields, signature: otherSig, publicKey: bytesToHex(other.publicKey) })).body;
	assert.deepEqual([wrongKey.valid, wrongKey.signatureValid, wrongKey.keyMatchesPayer], [false, true, false]);
	// A changed total breaks the signature.
	const bumped = (await post('verify_pq_channel_voucher', { ...fields, cumulative: '2000000000000000', signature, publicKey: pkHex })).body;
	assert.equal(bumped.signatureValid, false);
	const missingKey = await post('verify_pq_channel_voucher', { ...fields, signature });
	assert.match(missingKey.body.error, /publicKey/);
});

test('verify_pq_channel_voucher: ECDSA vouchers from an EOA', async () => {
	const eoa = privateKeyToAccount('0x' + '22'.repeat(32));
	const fields = { payer: eoa.address, payee: PAYEE, cumulative: '5' };
	const { digest } = (await post('pq_channel_voucher_digest', fields)).body;
	const signature = await eoa.sign({ hash: digest });
	assert.equal((await post('verify_pq_channel_voucher', { ...fields, signature })).body.valid, true);
	const forged = (await post('verify_pq_channel_voucher', { ...fields, payer: PAYEE, signature })).body;
	assert.equal(forged.valid, false);
});

test('pq_channel_payment_requirements converts USD to 18-decimal USDC exactly', async () => {
	const r = (await post('pq_channel_payment_requirements', { amountUsd: '0.001', payTo: PAYEE, resource: 'https://example.com/data' })).body;
	assert.equal(r.requirements.amount, '1000000000000000');
	assert.equal(r.requirements.scheme, 'pq-channel');
	assert.equal(r.requirements.network, 'eip155:56');
	assert.equal(r.requirements.extra.channel, EXPECTED.channel);
	assert.equal((await post('pq_channel_payment_requirements', { amountUsd: '1e-3', payTo: PAYEE, resource: 'x' })).status, 422);
	assert.equal((await post('pq_channel_payment_requirements', { amountUsd: '0', payTo: PAYEE, resource: 'x' })).status, 422);
});

test('check_deployment_status is priced and reports RPC failure clearly', async () => {
	const { tools } = (await (await call('/mcp', { method: 'POST', headers: { 'content-type': 'application/json', 'mcp-protocol-version': '2025-11-25' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) })).json()).result;
	assert.deepEqual(tools.map((t) => t.name).sort(), server.tools.map((t) => t.name).sort());
	const status = tools.find((t) => t.name === 'check_deployment_status');
	assert.equal(status._meta['x402/price'].amount, '$0.01');
	assert.equal(status._meta['x402/price'].afterFreeTier, undefined);
	assert.equal(status.annotations.openWorldHint, true);
	const unreachable = await worker.fetch(new Request(`${ORIGIN}/v1/tools/check_deployment_status`, { method: 'POST', body: '{}' }), { BSC_RPC_URL: 'http://127.0.0.1:9' }, {});
	assert.equal(unreachable.status, 422);
	assert.match((await unreachable.json()).error, /RPC unavailable/);
});

test('stdio bin answers initialize and a tool call', async () => {
	const child = spawn(process.execPath, [fileURLToPath(new URL('../bin/mcp.js', import.meta.url))], { stdio: ['pipe', 'pipe', 'pipe'] });
	const lines = [];
	child.stdout.setEncoding('utf8');
	child.stdout.on('data', (d) => lines.push(...d.split('\n').filter(Boolean)));
	child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 't', version: '1' } } })}\n`);
	child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'shared_contract_addresses', arguments: {} } })}\n`);
	child.stdin.end();
	assert.equal(await new Promise((r) => child.on('exit', r)), 0);
	const [init, res] = lines.map((l) => JSON.parse(l));
	assert.equal(init.result.serverInfo.name, 'pq-agent-market');
	assert.equal(res.result.structuredContent.factory, EXPECTED.factory);
});

test('check_deployment_status falls back past a failing RPC and reports per-contract status', async () => {
	const realFetch = globalThis.fetch;
	const seen = [];
	globalThis.fetch = async (url, init) => {
		seen.push(new URL(url).host);
		if (String(url).includes('rate-limited')) return new Response('slow down', { status: 429 });
		const { params } = JSON.parse(init.body);
		return Response.json({ jsonrpc: '2.0', id: 0, result: params[0] === EXPECTED.verifier ? '0x6001' : '0x' });
	};
	try {
		const tool = server.tools.find((t) => t.name === 'check_deployment_status');
		const out = await tool.handler({}, { env: {} });
		assert.equal(out.data.contracts.verifier.deployed, true);
		assert.equal(out.data.contracts.factory.deployed, false);
		assert.equal(out.data.contracts.channel.deployed, false);
		globalThis.fetch = async (url, init) => (String(url).includes('bnbchain') ? new Response('', { status: 429 }) : Response.json({ jsonrpc: '2.0', id: 0, result: '0x' }));
		const fallback = await tool.handler({ account: PAYEE }, { env: {} });
		assert.equal(fallback.data.contracts.account.deployed, false);
	} finally {
		globalThis.fetch = realFetch;
	}
});

test('malformed hex and out-of-range totals get clear errors, not library internals', async () => {
	const big = '9'.repeat(78); // matches the decimal pattern but exceeds uint256
	for (const [tool, body, re] of [
		['verify_mldsa44_signature', { publicKey: '0xabc', signature: '0x00', message: 'x' }, /publicKey must be 0x-prefixed hex with an even number of digits/],
		['verify_pq_channel_voucher', { payer: PAYEE, payee: PAYEE, cumulative: '1', signature: '0x' + '0'.repeat(131) }, /signature must be 0x-prefixed hex/],
		['verify_pq_channel_voucher', { payer: PAYEE, payee: PAYEE, cumulative: big, signature: '0x' + '00'.repeat(65) }, /cumulative must fit in uint256/],
		['pq_channel_voucher_digest', { payer: PAYEE, payee: PAYEE, cumulative: big }, /cumulative must fit in uint256/],
	]) {
		const r = await post(tool, body);
		assert.equal(r.status, 422, tool);
		assert.match(r.body.error, re, tool);
		assert.doesNotMatch(r.body.error, /viem@|odd hex/, tool);
	}
	// The largest uint256 is still accepted.
	const max = (2n ** 256n - 1n).toString();
	assert.equal((await post('pq_channel_voucher_digest', { payer: PAYEE, payee: PAYEE, cumulative: max })).status, 200);
});
