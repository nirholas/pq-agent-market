#!/usr/bin/env node
// Agent Market server: x402 sellers, the agents, settlement, and the world stream.
//   MODE=dry node server/index.js                      (no chain)
//   MODE=fork node server/index.js                     (anvil fork of BSC mainnet)
//   MODE=mainnet RELAYER_KEY=… PUBLIC_URL=https://… node server/index.js
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { readFileSync, writeFileSync, existsSync, mkdirSync, chmodSync } from 'node:fs';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { randomBytes } from '@noble/hashes/utils.js';
import { loadConfig, makeClients, addressUrl, txUrl, usd, toWei, ensureRelayerReady } from '../lib/chain.js';
import { AgentWallet, Relay } from '../lib/wallet.js';
import { Store } from '../lib/store.js';
import { publicError } from '../lib/public-error.js';
import { RateLimiter, clientIp, isInternal } from '../lib/rate-limit.js';
import { ChannelSeller } from '../lib/x402-pq.js';
import { forkMintUsdc, treasuryUsdc } from '../lib/funding.js';
import { STALLS } from '../shared/world.js';
import { Bus } from './bus.js';
import { Bank } from './bank.js';
import { Market, send } from './market.js';
import { Settler } from './settler.js';
import { Metrics } from './metrics.js';
import { Sim, AGENT_DEFS } from './sim.js';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '127.0.0.1';
const DRY_PAYEE = '0x00000000000000000000000000000000000074e5';

const cfg = loadConfig({ ...process.env, PUBLIC_URL: process.env.PUBLIC_URL || `http://localhost:${PORT}` });
if (cfg.mode === 'mainnet') {
	if (process.env.CONFIRM_MAINNET !== 'yes') {
		console.error('MODE=mainnet spends real BNB and USDC from RELAYER_KEY. Re-run with CONFIRM_MAINNET=yes.');
		process.exit(1);
	}
	if (process.env.REGISTER_ERC8004 !== '0' && /localhost|127\.0\.0\.1/.test(cfg.publicUrl)) {
		console.error('On mainnet each agent registers PUBLIC_URL/agents/<id>.json on ERC-8004; set a public PUBLIC_URL or REGISTER_ERC8004=0.');
		process.exit(1);
	}
}
const clients = makeClients(cfg);
const dataDir = join(ROOT, 'data');
mkdirSync(dataDir, { recursive: true });
const store = new Store(join(dataDir, `market-${cfg.mode}.sqlite`));
const bus = new Bus();
const relay = cfg.mode === 'dry' ? null : new Relay({ cfg, clients });

// Agent seeds are the agents' ML-DSA-44 private keys. Kept server-side, mode 0600.
const seedFile = join(dataDir, `agent-seeds-${cfg.mode}.json`);
const seeds = existsSync(seedFile) ? JSON.parse(readFileSync(seedFile, 'utf8')) : {};
for (const d of AGENT_DEFS) if (!seeds[d.id]) seeds[d.id] = Buffer.from(randomBytes(32)).toString('hex');
writeFileSync(seedFile, JSON.stringify(seeds, null, 2));
chmodSync(seedFile, 0o600);

const stallPayee = cfg.mode === 'dry' ? DRY_PAYEE : cfg.threeWsPayee || clients.relayer.address;
const agents = new Map();
const nameByAddress = new Map([[stallPayee.toLowerCase(), 'three.ws']]);
const nameOf = (addr) => nameByAddress.get(addr.toLowerCase()) || `${addr.slice(0, 6)}…${addr.slice(-4)}`;
const metrics = new Metrics();
const settler = new Settler({ cfg, clients, store, bus, nameOf, metrics });

for (const def of AGENT_DEFS) {
	const wallet = new AgentWallet({ seed: Buffer.from(seeds[def.id], 'hex'), cfg, clients, relay });
	const agent = { def, wallet, erc8004Id: store.getAgent(def.id)?.erc8004_id ?? null };
	agent.bank = new Bank({ agent, wallet, cfg, clients, store, bus, settler });
	agents.set(def.id, agent);
	nameByAddress.set(wallet.address.toLowerCase(), def.name);
}

const seller = new ChannelSeller({ cfg, pub: clients.pub, store });
const market = new Market({ cfg, seller, settler, bus, stallPayee, agents });

// GET /api/metrics (Prometheus). Gauges come from the store so they survive restarts;
// counters (vouchers, redemptions, 429s) are per process. Loopback scrapes skip the rate limit.
const bnb = (wei) => Number(wei) / 1e18;
metrics.gauge('market_gas_spent_today_bnb', 'BNB spent on settlements and agent UserOperations in the last 24 hours', () => bnb(settler.gasSpentToday()));
metrics.gauge('market_gas_budget_bnb', 'Daily gas budget (GAS_BUDGET_BNB_PER_DAY)', () => bnb(settler.budgetWei));
metrics.gauge('market_unredeemed_channels', 'Seller channels holding vouchers not yet redeemed on-chain', () => store.unredeemed().length);
metrics.gauge('market_unredeemed_usd', 'USDC value of accepted vouchers not yet redeemed', () => usd(store.unredeemed().reduce((n, r) => n + BigInt(r.cumulative) - BigInt(r.redeemed), 0n)));
metrics.gauge('market_settled_usd', 'USDC redeemed on-chain, all time', () => store.settledTotal());
metrics.gauge('market_redemptions_recorded', 'Redeem transactions in the ledger, all time', () => store.settlementCount('redeem'));
metrics.gauge('market_agents', 'Agents by state', () => [
	{ labels: { state: 'total' }, value: agents.size },
	{ labels: { state: 'ready' }, value: [...agents.values()].filter((a) => a.bank.ready).length },
]);
const rateLimited = metrics.counter('market_rate_limited_total', 'Requests answered 429, by limiter (x402, stream, api)');

const sim = new Sim({ cfg, store, bus, agents, internalUrl: `http://127.0.0.1:${PORT}`, stallPayee });

function snapshot() {
	return {
		t: Date.now(),
		chain: { id: cfg.chainId, name: 'BNB Smart Chain', explorer: cfg.explorer, mode: cfg.mode },
		contracts: { entryPoint: cfg.entryPoint, verifier: cfg.contracts.verifier, factory: cfg.contracts.factory, channel: cfg.contracts.channel, usdc: cfg.usdc, identityRegistry: cfg.identityRegistry },
		stalls: STALLS.map((s) => ({ id: s.id, name: s.name, blurb: s.blurb, priceUsd: s.priceUsd, payTo: stallPayee, side: s.side, z: s.z, color: s.color, upstream: `${cfg.threeWsOrigin}${s.upstream}` })),
		shops: sim.shops(),
		agents: [...agents.values()].map((a) => sim.agentState(a)),
		gas: { spentTodayBnb: Number(settler.gasSpentToday()) / 1e18, budgetBnb: Number(settler.budgetWei) / 1e18 },
	};
}

function ledger(limit) {
	const rows = store.settlements(Math.min(Number(limit) || 50, 200));
	return {
		settlements: rows.map((r) => ({
			kind: r.kind,
			payer: r.payer,
			payee: r.payee,
			payerName: r.payer ? nameOf(r.payer) : null,
			payeeName: r.payee ? nameOf(r.payee) : null,
			agentId: r.agent_id,
			amountUsd: r.amount ? usd(BigInt(r.amount)) : null,
			txHash: r.tx_hash,
			url: txUrl(cfg, r.tx_hash),
			gasUsed: r.gas_used,
			at: r.at,
		})),
		totals: {
			gasSpentTodayBnb: Number(settler.gasSpentToday()) / 1e18,
			settledUsd: store.settledTotal(),
			settlements: store.settlementCount('redeem'),
			stallSales: market.stats.stallSales,
			stallRevenueUsd: market.stats.stallRevenueUsd,
		},
	};
}

function registrationFile(agent) {
	// ERC-8004 agent registration file (served at the agentURI the agent registered).
	return {
		type: 'https://eips.ethereum.org/EIPS/eip-8004#registration-v1',
		name: `${agent.def.name} (three.ws agent)`,
		description: `A three.ws 3D AI agent in the Agent Market. It buys three.ws ${agent.def.source} data over x402 and resells its ${agent.def.product}. Its wallet is an ERC-4337 account controlled only by an ML-DSA-44 (FIPS 204) post-quantum key.`,
		image: `${cfg.threeWsOrigin}/avatars/default.glb`,
		services: [
			{ name: 'x402', endpoint: `${cfg.publicUrl}/x402/shops/${agent.def.id}`, scheme: 'pq-channel', network: 'eip155:56' },
			{ name: 'agentWallet', endpoint: `eip155:56:${agent.wallet.address}` },
			{ name: 'web', endpoint: cfg.publicUrl },
		],
		x402Support: true,
		postQuantum: { scheme: 'ML-DSA-44', standard: 'FIPS 204', keyBlob: agent.wallet.blobAddress, verifier: cfg.contracts.verifier },
		registrations: agent.erc8004Id ? [{ agentId: Number(agent.erc8004Id), agentRegistry: `eip155:56:${cfg.identityRegistry}` }] : [],
	};
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.hdr': 'application/octet-stream', '.exr': 'application/octet-stream', '.glb': 'model/gltf-binary', '.svg': 'image/svg+xml', '.ktx2': 'image/ktx2', '.wasm': 'application/wasm', '.md': 'text/markdown; charset=utf-8' };

async function serveStatic(res, baseDir, rel) {
	const base = resolve(ROOT, baseDir);
	let decoded;
	try {
		decoded = decodeURIComponent(rel);
	} catch {
		return send(res, 400, { error: 'bad path' });
	}
	const file = resolve(base, normalize(decoded).replace(/^([/\\])+/, ''));
	if (file !== base && !file.startsWith(base + sep)) return send(res, 403, { error: 'forbidden' });
	let target = file;
	try {
		if ((await stat(target)).isDirectory()) target = join(target, 'index.html');
		const body = await readFile(target);
		res.writeHead(200, { 'content-type': TYPES[extname(target)] || 'application/octet-stream', 'cache-control': baseDir === 'web' ? 'no-cache' : 'public, max-age=3600' });
		res.end(body);
	} catch {
		send(res, 404, { error: 'not found' });
	}
}

// Security headers. The client's only inline script is its importmap, pinned by hash;
// meshopt needs wasm; avatars and animation clips load from three.ws.
const importMap = readFileSync(join(ROOT, 'web/index.html'), 'utf8').match(/<script type="importmap">([\s\S]*?)<\/script>/);
const importMapHash = importMap ? `'sha256-${createHash('sha256').update(importMap[1]).digest('base64')}'` : '';
const CSP = [
	"default-src 'self'",
	`script-src 'self' 'wasm-unsafe-eval' ${importMapHash}`.trim(),
	"style-src 'self' 'unsafe-inline'",
	"img-src 'self' data: blob: https:",
	`connect-src 'self' data: blob: ${cfg.threeWsOrigin}`,
	"worker-src 'self' blob:",
	"font-src 'self' data:",
	"object-src 'none'",
	"base-uri 'none'",
	"form-action 'none'",
	"frame-ancestors 'self'",
].join('; ');
const SECURITY_HEADERS = {
	'content-security-policy': CSP,
	'x-content-type-options': 'nosniff',
	'referrer-policy': 'strict-origin-when-cross-origin',
	'cross-origin-opener-policy': 'same-origin',
	'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=()',
};

// Per-client limits. Behind the Cloudflare tunnel set TRUST_PROXY=1 so the limiter
// sees cf-connecting-ip; the agents' own loopback calls are never limited.
const TRUST_PROXY = process.env.TRUST_PROXY === '1';
const limits = {
	x402: new RateLimiter({ rate: Number(process.env.RATE_X402_PER_SEC || 1), burst: Number(process.env.RATE_X402_BURST || 30) }),
	stream: new RateLimiter({ rate: 0.2, burst: 10 }),
	api: new RateLimiter({ rate: 5, burst: 60 }),
};
function limited(req, res, kind) {
	if (isInternal(req, TRUST_PROXY)) return false;
	const r = limits[kind].take(clientIp(req, TRUST_PROXY));
	if (r.ok) return false;
	rateLimited.inc({ kind });
	send(res, 429, { error: 'rate_limited', message: `too many requests; retry in ${r.retryAfter}s` }, { 'retry-after': String(r.retryAfter) });
	return true;
}

const server = http.createServer(async (req, res) => {
	const url = new URL(req.url, 'http://x');
	const p = url.pathname;
	for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
	try {
		if (req.method === 'OPTIONS') {
			res.writeHead(204, { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'x-payment, content-type', 'access-control-allow-methods': 'GET, OPTIONS' });
			return res.end();
		}
		if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'method not allowed' });
		if (p.startsWith('/x402/') && limited(req, res, 'x402')) return;
		if (p === '/api/world/stream' && limited(req, res, 'stream')) return;
		if ((p.startsWith('/api/') || p.startsWith('/agents/') || p.startsWith('/.well-known/')) && limited(req, res, 'api')) return;
		if (p === '/api/world/state') return send(res, 200, snapshot());
		if (p === '/api/world/stream') return bus.attach(req, res, snapshot());
		if (p === '/api/world/ledger') return send(res, 200, ledger(url.searchParams.get('limit')));
		if (p === '/api/metrics') return metrics.serve(res);
		if (p === '/api/health') return send(res, 200, { ok: true, mode: cfg.mode, agents: agents.size, ready: [...agents.values()].filter((a) => a.bank.ready).length });
		let m;
		if ((m = p.match(/^\/x402\/stalls\/([a-z0-9-]+)$/))) return await market.handleStall(req, res, m[1]);
		if ((m = p.match(/^\/x402\/shops\/([a-z0-9-]+)$/))) return await market.handleShop(req, res, m[1]);
		if ((m = p.match(/^\/agents\/([a-z0-9-]+)\.json$/))) {
			const a = agents.get(m[1]);
			return a ? send(res, 200, registrationFile(a)) : send(res, 404, { error: 'no such agent' });
		}
		if (p === '/.well-known/x402') return send(res, 200, { x402Version: 2, resources: market.resources() });
		if (p.startsWith('/shared/')) return await serveStatic(res, 'shared', p.slice('/shared/'.length));
		if (p.startsWith('/vendor/three/')) return await serveStatic(res, 'node_modules/three', p.slice('/vendor/three/'.length));
		if (p.startsWith('/docs/')) return await serveStatic(res, 'docs', p.slice('/docs/'.length));
		return await serveStatic(res, 'web', p === '/' ? 'index.html' : p.slice(1));
	} catch (e) {
		console.error(`${req.method} ${p}:`, e);
		if (!res.headersSent) send(res, 500, { error: 'internal', message: publicError(e) });
	}
});

async function preflight() {
	if (cfg.mode === 'dry') return;
	const chainId = await clients.pub.getChainId();
	if (chainId !== 56) throw new Error(`RPC is chain ${chainId}, expected 56`);
	await ensureRelayerReady(cfg, clients);
	for (const [name, addr] of Object.entries({ verifier: cfg.contracts.verifier, factory: cfg.contracts.factory, channel: cfg.contracts.channel })) {
		const code = await clients.pub.getCode({ address: addr });
		if (!code || code === '0x') throw new Error(`${name} ${addr} has no code; deploy first`);
	}
	if (cfg.mode === 'fork') {
		const bal = await treasuryUsdc(cfg, clients.pub, clients.relayer.address);
		if (bal < toWei(50)) await forkMintUsdc(cfg, clients.pub, clients.relayer.address, toWei(1000));
	}
	const t = await treasuryUsdc(cfg, clients.pub, clients.relayer.address);
	console.log(`treasury ${clients.relayer.address}: ${usd(t)} USDC`);
}

await preflight();
server.listen(PORT, HOST, () => {
	console.log(`Agent Market (${cfg.mode}) on http://${HOST}:${PORT}  public ${cfg.publicUrl}`);
	for (const a of agents.values()) console.log(`  ${a.def.name.padEnd(4)} ${a.wallet.address} ${addressUrl(cfg, a.wallet.address) || ''}`);
	sim.start();
	settler.sweep().catch(() => {});
});
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(0));
