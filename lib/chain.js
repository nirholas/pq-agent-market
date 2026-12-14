// Chain configuration and clients. One place decides which chain we talk to and
// which contracts we use, so nothing else hard-codes an address.
//
// MODE
//   mainnet  BNB Smart Chain (56) through BSC_RPC_URL. Real money.
//   fork     an anvil fork of BSC mainnet at BSC_RPC_URL (default 127.0.0.1:8545).
//            Same contracts and rules as mainnet, nothing real moves.
//   dry      no chain at all: vouchers are signed and verified, never settled.

import { readFileSync, existsSync } from 'node:fs';
import { createPublicClient, createWalletClient, http, getAddress, keccak256, encodeAbiParameters, parseAbi, toBytes } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { CREATE2_DEPLOYER, ENTRY_POINT_V08, rawCodeInitCode, deterministicAddress } from './address.js';
import { bsc } from 'viem/chains';

export const MAINNET = {
	chainId: 56,
	entryPoint: ENTRY_POINT_V08, // EntryPoint v0.8 (canonical)
	create2Deployer: CREATE2_DEPLOYER, // Arachnid deterministic deployer
	usdc: '0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d', // Binance-Peg USDC, 18 decimals
	identityRegistry: '0x8004A169FB4a3325136EB29fA0ceB6D2e539a432', // ERC-8004 Identity Registry
	explorer: 'https://bscscan.com',
};

export const USDC_DECIMALS = 18;

export const ENTRY_POINT_ABI = parseAbi([
	'struct PackedUserOperation { address sender; uint256 nonce; bytes initCode; bytes callData; bytes32 accountGasLimits; uint256 preVerificationGas; bytes32 gasFees; bytes paymasterAndData; bytes signature; }',
	'function handleOps(PackedUserOperation[] ops, address beneficiary)',
	'function getUserOpHash(PackedUserOperation userOp) view returns (bytes32)',
	'function getNonce(address sender, uint192 key) view returns (uint256)',
	'function balanceOf(address account) view returns (uint256)',
	'event UserOperationEvent(bytes32 indexed userOpHash, address indexed sender, address indexed paymaster, uint256 nonce, bool success, uint256 actualGasCost, uint256 actualGasUsed)',
	'event AccountDeployed(bytes32 indexed userOpHash, address indexed sender, address factory, address paymaster)',
	'event UserOperationRevertReason(bytes32 indexed userOpHash, address indexed sender, uint256 nonce, bytes revertReason)',
	'error FailedOp(uint256 opIndex, string reason)',
	'error FailedOpWithRevert(uint256 opIndex, string reason, bytes inner)',
]);

export const ERC20_ABI = parseAbi([
	'function balanceOf(address) view returns (uint256)',
	'function approve(address spender, uint256 amount) returns (bool)',
	'function transfer(address to, uint256 amount) returns (bool)',
	'function allowance(address owner, address spender) view returns (uint256)',
]);

export const IDENTITY_ABI = parseAbi([
	'function register(string agentURI) returns (uint256 agentId)',
	'function tokenURI(uint256 tokenId) view returns (string)',
	'function balanceOf(address owner) view returns (uint256)',
	'function tokenOfOwnerByIndex(address owner, uint256 index) view returns (uint256)',
	'event Registered(uint256 indexed agentId, string agentURI, address indexed owner)',
	'event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)',
]);

// Address math lives in lib/address.js (no file system, shared with the worker).
export { rawCodeInitCode, deterministicAddress };

export function deploymentsPath(chainId, mode) {
	return new URL(`../data/deployments-${mode === 'fork' ? 'fork-' : ''}${chainId}.json`, import.meta.url);
}

export function loadDeployments(chainId, mode) {
	const p = deploymentsPath(chainId, mode);
	return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null;
}

// Fork-only relayer key, derived from a public label (it guards nothing real).
// Not anvil's dev key 0: on BSC mainnet 0xf39F…2266 carries an EIP-7702 delegation
// to a sweeper, which a fork inherits, so funds sent to it on a fork get swept.
export const FORK_RELAYER_KEY = keccak256(toBytes('pq-agent-market/fork-relayer/v1'));

/**
 * Before the relayer sends anything: on a fork, give it BNB; on any chain, refuse a
 * relayer whose address has code (an EIP-7702 delegation or a contract could take
 * the EntryPoint repayments and treasury funds that flow to it).
 */
export async function ensureRelayerReady(cfg, { pub, relayer }) {
	if (cfg.mode === 'dry') return;
	if (cfg.mode === 'fork') {
		await pub.request({ method: 'anvil_setBalance', params: [relayer.address, '0x3635c9adc5dea00000'] }); // 1000 BNB
	}
	const code = await pub.getCode({ address: relayer.address });
	if (code && code !== '0x') {
		throw new Error(`relayer ${relayer.address} has code on chain (${code.slice(0, 10)}…, e.g. an EIP-7702 delegation); use a plain key with no code`);
	}
}

export function loadConfig(env = process.env) {
	const mode = env.MODE || 'dry';
	if (!['mainnet', 'fork', 'dry'].includes(mode)) throw new Error(`MODE must be mainnet, fork or dry (got ${mode})`);
	const rpcUrl = env.BSC_RPC_URL || (mode === 'fork' ? 'http://127.0.0.1:8645' : 'https://bsc-dataseed.bnbchain.org');
	const cfg = {
		mode,
		rpcUrl,
		chainId: 56,
		...MAINNET,
		explorer: mode === 'mainnet' ? MAINNET.explorer : null,
		publicUrl: (env.PUBLIC_URL || `http://localhost:${env.PORT || 8787}`).replace(/\/$/, ''),
		threeWsOrigin: (env.THREE_WS_ORIGIN || 'https://three.ws').replace(/\/$/, ''),
		relayerKey: env.RELAYER_KEY || null,
		dataDir: new URL('../data/', import.meta.url),
	};
	if (mode === 'fork' && !cfg.relayerKey) cfg.relayerKey = FORK_RELAYER_KEY;
	if (mode === 'mainnet' && !cfg.relayerKey) throw new Error('MODE=mainnet needs RELAYER_KEY (a funded BSC key)');
	if (mode !== 'dry') {
		const dep = loadDeployments(cfg.chainId, mode);
		if (!dep && !env.SKIP_DEPLOYMENTS) throw new Error(`no deployments file for ${mode}; run: MODE=${mode} node scripts/deploy.js`);
		cfg.contracts = dep || {};
	} else {
		cfg.contracts = { verifier: null, factory: null, channel: null };
	}
	cfg.threeWsPayee = env.THREE_WS_PAYEE ? getAddress(env.THREE_WS_PAYEE) : null;
	return cfg;
}

export function makeClients(cfg) {
	if (cfg.mode === 'dry') return { pub: null, wallet: null, relayer: null, sendLocked: (fn) => fn() };
	const chain = { ...bsc, rpcUrls: { default: { http: [cfg.rpcUrl] } } };
	const transport = http(cfg.rpcUrl, { timeout: 30_000, retryCount: 2 });
	const pub = createPublicClient({ chain, transport, batch: { multicall: false } });
	const relayer = privateKeyToAccount(cfg.relayerKey);
	const wallet = createWalletClient({ chain, transport, account: relayer });
	// Every transaction the relayer sends goes through one lock, so concurrent
	// funding, UserOperations and settlements never race for a nonce.
	let tail = Promise.resolve();
	const sendLocked = (fn) => {
		const run = tail.then(fn, fn);
		tail = run.catch(() => {});
		return run;
	};
	return { pub, wallet, relayer, sendLocked };
}

/** Gas price for every transaction we send. Fork mode prices like mainnet (0.05 gwei). */
export async function gasPriceOf(cfg, pub) {
	if (process.env.GAS_PRICE_WEI) return BigInt(process.env.GAS_PRICE_WEI);
	if (cfg.mode === 'fork') return 50_000_000n;
	const p = await pub.getGasPrice();
	return p > 0n ? p : 50_000_000n;
}

export function txUrl(cfg, hash) {
	return cfg.explorer && hash ? `${cfg.explorer}/tx/${hash}` : null;
}

export function addressUrl(cfg, address) {
	return cfg.explorer && address ? `${cfg.explorer}/address/${address}` : null;
}

export const usd = (wei) => Number(wei) / 1e18;
/** Prices are whole nano-dollars (see toWei), so running USD totals round to 9 places without losing anything. */
export const addUsd = (total, delta) => Math.round((total + delta) * 1e9) / 1e9;
export const toWei = (usdAmount) => BigInt(Math.round(usdAmount * 1e9)) * 10n ** 9n;

export { keccak256, encodeAbiParameters };
