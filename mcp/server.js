// MCP server and API definition for Agent Market: post-quantum (ML-DSA-44)
// agent wallets and the x402 `pq-channel` payment scheme, as tools.
//
// Runtime-agnostic: served over stdio by bin/mcp.js (npm) and over HTTP by
// mcp/worker.js (Cloudflare). Every tool wraps code the market itself runs
// (lib/pq.js, lib/address.js, lib/x402-pq.js), so answers match the protocol
// exactly. Nothing here holds keys or signs on anyone's behalf: verification,
// address derivation and digests only. check_deployment_status is the one tool
// that reads the chain.

import { defineServer, ToolError } from '@nirholas/agent-api-kit';
import { getAddress, isAddress, isAddressEqual, recoverAddress } from 'viem';
import pkg from './package.json' with { type: 'json' };
import accountArtifact from '../contracts/artifacts/PQAgentAccount.json' with { type: 'json' };
import verifierArtifact from '../contracts/artifacts/MLDSA44Verifier.json' with { type: 'json' };
import factoryArtifact from '../contracts/artifacts/PQAgentFactory.json' with { type: 'json' };
import channelArtifact from '../contracts/artifacts/PQPaymentChannel.json' with { type: 'json' };
import { HELPER_RUNTIME } from './helper-runtime.js';
import { PK_BYTES, SIG_BYTES, BLOB_BYTES, verifyBytes, hexToBytes, assertNonDegenerate } from '../lib/pq.js';
import { deploymentPlan, accountAddresses, ENTRY_POINT_V08 } from '../lib/address.js';
import { SCHEME, NETWORK, VOUCHER_TYPES, domain, voucherDigest, paymentRequirements } from '../lib/x402-pq.js';
import { replaySafeHash } from '../lib/replay-safe.js';

const REPO = 'https://github.com/nirholas/pq-agent-market';
const SITE = 'https://pq-agent-market.pages.dev';
const CHAIN_ID = 56;
/** Binance-Peg USDC on BNB Smart Chain: 18 decimals, not 6. */
const BSC_USDC = '0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d';
// Public BSC RPCs, tried in order; some rate-limit shared cloud egress IPs, so one failing is normal.
const DEFAULT_RPCS = ['https://bsc-dataseed.bnbchain.org', 'https://bsc-dataseed1.defibit.io', 'https://bsc-dataseed1.ninicoin.io', 'https://bsc.drpc.org', 'https://bsc-rpc.publicnode.com'];

/** eth_getCode for each address, from the first RPC that answers every call. */
async function getCodes(rpcs, addresses) {
	const errors = [];
	for (const rpc of rpcs) {
		try {
			return await Promise.all(
				addresses.map(async (a, id) => {
					const r = await fetch(rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id, method: 'eth_getCode', params: [a, 'latest'] }), signal: AbortSignal.timeout(8_000) });
					if (!r.ok) throw new Error(`HTTP ${r.status}`);
					const j = await r.json();
					if (typeof j.result !== 'string') throw new Error(j.error?.message || 'no result');
					return j.result;
				}),
			);
		} catch (e) {
			errors.push(`${new URL(rpc).host}: ${e.message}`);
		}
	}
	throw new Error(errors.join('; '));
}

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

// The shared contracts' CREATE2 addresses follow from the committed bytecode alone.
const PLAN = deploymentPlan({
	helperRuntime: HELPER_RUNTIME,
	verifierBytecode: verifierArtifact.bytecode,
	factoryBytecode: factoryArtifact.bytecode,
	channelBytecode: channelArtifact.bytecode,
	entryPoint: ENTRY_POINT_V08,
});
const CONTRACTS = Object.fromEntries(PLAN.map((p) => [p.name, p.address]));

const hexString = (desc, max) => ({ type: 'string', pattern: '^0x[0-9a-fA-F]*$', maxLength: max, description: desc });
const address = (desc) => ({ type: 'string', pattern: '^0x[0-9a-fA-F]{40}$', description: desc });

const UINT256_MAX = 2n ** 256n - 1n;

/** A uint256 from a decimal string, with a caller-facing error instead of viem's range error. */
function uint256Of(value, name) {
	const n = BigInt(value);
	if (n > UINT256_MAX) throw new ToolError(`${name} must fit in uint256 (at most 2^256 - 1).`);
	return value;
}

/** Parse a hex byte string of an exact length, with a caller-facing error. */
function bytesOf(hex, length, name) {
	if (!/^0x(?:[0-9a-fA-F]{2})*$/.test(hex)) throw new ToolError(`${name} must be 0x-prefixed hex with an even number of digits.`);
	const b = hexToBytes(hex);
	if (b.length !== length) throw new ToolError(`${name} must be ${length} bytes; got ${b.length}.`);
	return b;
}

function publicKeyOf(hex) {
	const pk = bytesOf(hex, PK_BYTES, 'publicKey');
	try {
		assertNonDegenerate(pk);
	} catch (e) {
		throw new ToolError(`publicKey rejected: ${e.message}`);
	}
	return pk;
}

const addr = (v, name) => {
	if (!isAddress(v, { strict: false })) throw new ToolError(`${name} is not an address.`);
	return getAddress(v);
};

/** USD decimal string → 18-decimal base units, exactly (no floating point). */
function usdToWei(usd) {
	const m = /^(\d+)(?:\.(\d{1,18}))?$/.exec(String(usd).trim());
	if (!m) throw new ToolError('amountUsd must be a decimal number such as "0.001".');
	return BigInt(m[1]) * 10n ** 18n + BigInt((m[2] || '').padEnd(18, '0'));
}

const tools = [
	{
		name: 'verify_mldsa44_signature',
		title: 'Verify an ML-DSA-44 signature',
		description:
			'Check a FIPS 204 ML-DSA-44 (post-quantum) signature: give the 1,312-byte public key and the 2,420-byte signature as hex, and the message as text or hex. This is the exact check the agents\' wallets use off-chain (and the Solidity verifier performs on-chain). Degenerate keys are rejected, as the on-chain verifier requires.',
		inputSchema: {
			type: 'object',
			properties: {
				publicKey: hexString('ML-DSA-44 public key, 0x-prefixed hex (1,312 bytes).', 2 + PK_BYTES * 2),
				signature: hexString('ML-DSA-44 signature, 0x-prefixed hex (2,420 bytes).', 2 + SIG_BYTES * 2),
				message: { type: 'string', maxLength: 20000, description: 'The signed message.' },
				messageEncoding: { type: 'string', enum: ['utf8', 'hex'], default: 'utf8', description: 'hex for a 0x-prefixed byte string (e.g. a 32-byte digest).' },
			},
			required: ['publicKey', 'signature', 'message'],
			additionalProperties: false,
		},
		outputSchema: {
			type: 'object',
			properties: { valid: { type: 'boolean' }, messageBytes: { type: 'integer' }, algorithm: { type: 'string' } },
			required: ['valid'],
		},
		annotations: READ_ONLY,
		handler({ publicKey, signature, message, messageEncoding }) {
			const pk = publicKeyOf(publicKey);
			const sig = bytesOf(signature, SIG_BYTES, 'signature');
			let msg;
			if (messageEncoding === 'hex') {
				if (!/^0x([0-9a-fA-F]{2})*$/.test(message)) throw new ToolError('message must be 0x-prefixed hex when messageEncoding is hex.');
				msg = hexToBytes(message);
			} else msg = new TextEncoder().encode(message);
			const valid = verifyBytes(sig, msg, pk);
			return { data: { valid, messageBytes: msg.length, algorithm: 'ML-DSA-44 (FIPS 204)' }, text: valid ? 'Valid ML-DSA-44 signature.' : 'Invalid: the signature does not verify for this key and message.' };
		},
	},
	{
		name: 'pq_agent_account_address',
		title: 'Derive a PQ agent account address',
		description:
			"Compute where the ERC-4337 account bound to an ML-DSA-44 public key lives on BNB Smart Chain: the CREATE2 address of its 20,545-byte key blob and of the PQAgentAccount itself, through the project's deterministic PQAgentFactory. Pure math from the committed contract bytecode; it does not say whether anything is deployed yet (use check_deployment_status).",
		inputSchema: {
			type: 'object',
			properties: { publicKey: hexString('ML-DSA-44 public key, 0x-prefixed hex (1,312 bytes).', 2 + PK_BYTES * 2) },
			required: ['publicKey'],
			additionalProperties: false,
		},
		outputSchema: {
			type: 'object',
			properties: { account: { type: 'string' }, keyBlob: { type: 'string' }, blobBytes: { type: 'integer' }, factory: { type: 'string' }, verifier: { type: 'string' }, entryPoint: { type: 'string' }, chainId: { type: 'integer' } },
			required: ['account', 'keyBlob'],
		},
		annotations: READ_ONLY,
		handler({ publicKey }) {
			const a = accountAddresses({ publicKey: publicKeyOf(publicKey), factory: CONTRACTS.factory, verifier: CONTRACTS.verifier, accountBytecode: accountArtifact.bytecode });
			const data = { account: a.address, keyBlob: a.blobAddress, blobBytes: BLOB_BYTES, factory: CONTRACTS.factory, verifier: CONTRACTS.verifier, entryPoint: ENTRY_POINT_V08, chainId: CHAIN_ID };
			return { data, text: `Account ${a.address} (key blob ${a.blobAddress}) via factory ${CONTRACTS.factory} on BNB Smart Chain.` };
		},
	},
	{
		name: 'shared_contract_addresses',
		title: 'Shared contract addresses',
		description:
			"The deterministic CREATE2 addresses of the project's shared contracts on BNB Smart Chain (and any fork of it): the Keccak-f[1600] helper, the MLDSA44Verifier (Fireblocks, FIPS 204), PQAgentFactory and PQPaymentChannel, plus EntryPoint v0.8 and Binance-Peg USDC. Derived from the committed bytecode, so they are where the contracts are or will be deployed.",
		inputSchema: { type: 'object', properties: {}, additionalProperties: false },
		annotations: READ_ONLY,
		handler() {
			const data = { chainId: CHAIN_ID, ...CONTRACTS, entryPoint: ENTRY_POINT_V08, usdc: BSC_USDC, usdcDecimals: 18 };
			return { data, text: Object.entries(data).map(([k, v]) => `${k}: ${v}`).join('\n') };
		},
	},
	{
		name: 'pq_channel_voucher_digest',
		title: 'Compute a pq-channel voucher digest',
		description:
			'Build the EIP-712 Voucher(payer, payee, token, cumulative) that an agent signs to pay over a PQPaymentChannel (x402 scheme pq-channel), and its digest. cumulative is the payer\'s new running total in token base units (USDC on BNB Chain has 18 decimals). Returns the typed data to sign and the 32-byte digest an ML-DSA-44 or ECDSA signature covers.',
		inputSchema: {
			type: 'object',
			properties: {
				payer: address('Paying account (a PQAgentAccount or an EOA).'),
				payee: address('Seller address.'),
				token: { ...address('Token; defaults to Binance-Peg USDC.'), default: BSC_USDC },
				cumulative: { type: 'string', pattern: '^[0-9]{1,78}$', description: 'New running total in token base units, as a decimal string.' },
				channel: { ...address("PQPaymentChannel; defaults to the project's deterministic address."), default: CONTRACTS.channel },
				chainId: { type: 'integer', minimum: 1, default: CHAIN_ID },
			},
			required: ['payer', 'payee', 'cumulative'],
			additionalProperties: false,
		},
		annotations: READ_ONLY,
		handler({ payer, payee, token, cumulative, channel, chainId }) {
			const message = { payer: addr(payer, 'payer'), payee: addr(payee, 'payee'), token: addr(token, 'token'), cumulative: uint256Of(cumulative, 'cumulative') };
			const digest = voucherDigest({ channel: addr(channel, 'channel'), chainId, ...message });
			const data = { digest, typedData: { domain: domain(getAddress(channel), chainId), types: VOUCHER_TYPES, primaryType: 'Voucher', message } };
			return { data, text: `Voucher digest: ${digest}` };
		},
	},
	{
		name: 'verify_pq_channel_voucher',
		title: 'Verify a pq-channel voucher',
		description:
			"Check a signed pq-channel voucher off-chain, the way a seller does. A 65-byte signature is ECDSA and must recover to payer. Any other length is ML-DSA-44: pass the payer's publicKey, and the tool both verifies the signature over the voucher digest and checks that the key is the one bound to payer (the account address is derived from the key blob, so a match proves it with no chain read). It does not check the channel's deposit or the last accepted total, which need the chain.",
		inputSchema: {
			type: 'object',
			properties: {
				payer: address('Paying account.'),
				payee: address('Seller address.'),
				token: { ...address('Token; defaults to Binance-Peg USDC.'), default: BSC_USDC },
				cumulative: { type: 'string', pattern: '^[0-9]{1,78}$', description: 'Running total the voucher authorises, in base units.' },
				signature: hexString('Voucher signature, 0x-prefixed hex: 65 bytes (ECDSA) or 2,420 bytes (ML-DSA-44).', 2 + SIG_BYTES * 2),
				publicKey: hexString('For ML-DSA-44 vouchers: the payer\'s public key (1,312 bytes).', 2 + PK_BYTES * 2),
				channel: { ...address("PQPaymentChannel; defaults to the project's deterministic address."), default: CONTRACTS.channel },
				chainId: { type: 'integer', minimum: 1, default: CHAIN_ID },
			},
			required: ['payer', 'payee', 'cumulative', 'signature'],
			additionalProperties: false,
		},
		annotations: READ_ONLY,
		async handler({ payer, payee, token, cumulative, signature, publicKey, channel, chainId }) {
			const p = addr(payer, 'payer');
			if (!/^0x(?:[0-9a-fA-F]{2})*$/.test(signature)) throw new ToolError('signature must be 0x-prefixed hex with an even number of digits.');
			const digest = voucherDigest({ channel: addr(channel, 'channel'), chainId, payer: p, payee: addr(payee, 'payee'), token: addr(token, 'token'), cumulative: uint256Of(cumulative, 'cumulative') });
			const sigBytes = (signature.length - 2) / 2;
			if (sigBytes === 65) {
				const signer = await recoverAddress({ hash: digest, signature }).catch(() => null);
				const valid = !!signer && isAddressEqual(signer, p);
				return { data: { valid, scheme: 'ECDSA', digest, recovered: signer }, text: valid ? 'Valid ECDSA voucher from payer.' : `Invalid: the signature recovers to ${signer ?? 'nothing'}, not payer.` };
			}
			if (!publicKey) throw new ToolError('ML-DSA-44 vouchers need the payer\'s publicKey.');
			const pk = publicKeyOf(publicKey);
			const sig = bytesOf(signature, SIG_BYTES, 'signature');
			// A PQAgentAccount signs vouchers over its ERC-1271 replay-safe wrapper of the digest.
			const signedHash = replaySafeHash({ account: p, chainId, hash: digest });
			const signatureValid = verifyBytes(sig, hexToBytes(signedHash), pk);
			const derived = accountAddresses({ publicKey: pk, factory: CONTRACTS.factory, verifier: CONTRACTS.verifier, accountBytecode: accountArtifact.bytecode }).address;
			const keyMatchesPayer = isAddressEqual(derived, p);
			const valid = signatureValid && keyMatchesPayer;
			const data = { valid, scheme: 'ML-DSA-44', digest, signedHash, signatureValid, keyMatchesPayer, accountForKey: derived };
			const text = valid
				? 'Valid ML-DSA-44 voucher, signed by the key bound to payer.'
				: !signatureValid
					? 'Invalid: the ML-DSA-44 signature does not verify over the account\'s replay-safe hash of the voucher digest.'
					: `The signature verifies, but this key belongs to account ${derived}, not payer. Treat it as invalid.`;
			return { data, text };
		},
	},
	{
		name: 'pq_channel_payment_requirements',
		title: 'Build x402 pq-channel payment terms',
		description:
			'For a seller adding x402 pq-channel payments: build the PaymentRequirements a 402 response advertises (scheme pq-channel, network eip155:56) for a price in USD, converted exactly to 18-decimal Binance-Peg USDC, with the channel address and EIP-712 domain clients need.',
		inputSchema: {
			type: 'object',
			properties: {
				amountUsd: { type: 'string', maxLength: 40, description: 'Price per request in USD, e.g. "0.001".' },
				payTo: address('Seller address that receives the vouchers.'),
				resource: { type: 'string', maxLength: 2000, description: 'URL of the paid resource.' },
				description: { type: 'string', maxLength: 300, default: '' },
			},
			required: ['amountUsd', 'payTo', 'resource'],
			additionalProperties: false,
		},
		annotations: READ_ONLY,
		handler({ amountUsd, payTo, resource, description }) {
			const amount = usdToWei(amountUsd);
			if (amount === 0n) throw new ToolError('amountUsd must be greater than zero.');
			const requirements = paymentRequirements({ amount, payTo: addr(payTo, 'payTo'), asset: BSC_USDC, channel: CONTRACTS.channel, chainId: CHAIN_ID, resource, description });
			return { data: { scheme: SCHEME, network: NETWORK, requirements }, text: `Terms: ${amount} base units of USDC (18 decimals) per request to ${requirements.payTo} over channel ${CONTRACTS.channel}.` };
		},
	},
	{
		name: 'check_deployment_status',
		title: 'Check on-chain deployment status',
		description:
			'Ask BNB Smart Chain mainnet, right now, which of the shared contracts (helper, verifier, factory, payment channel) are deployed at their deterministic addresses, and optionally whether a given agent account exists. Reads chain state through a public RPC.',
		inputSchema: {
			type: 'object',
			properties: { account: address('Optional agent account to check as well.') },
			additionalProperties: false,
		},
		annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: true },
		price: '$0.01', // hosted API only: makes live RPC calls; free over stdio
		async handler({ account }, ctx) {
			const rpcs = ctx?.env?.BSC_RPC_URL ? [ctx.env.BSC_RPC_URL] : DEFAULT_RPCS;
			const targets = Object.entries({ ...CONTRACTS, ...(account ? { account: addr(account, 'account') } : {}) });
			let codes;
			try {
				codes = await getCodes(rpcs, targets.map(([, a]) => a));
			} catch (e) {
				throw new ToolError(`BNB Smart Chain RPC unavailable (${e.message}); try again later.`);
			}
			const status = Object.fromEntries(targets.map(([name, a], i) => [name, { address: a, deployed: codes[i] !== '0x' }]));
			const data = { chainId: CHAIN_ID, checkedAt: new Date().toISOString(), contracts: status };
			return { data, text: Object.entries(status).map(([k, v]) => `${k} ${v.address}: ${v.deployed ? 'deployed' : 'not deployed'}`).join('\n') };
		},
	},
];

const doc = (path) => async () => {
	const r = await fetch(`https://raw.githubusercontent.com/nirholas/pq-agent-market/main/${path}`, { signal: AbortSignal.timeout(10_000) });
	if (!r.ok) throw new ToolError(`Could not fetch ${path} (HTTP ${r.status}).`);
	return r.text();
};

export default defineServer({
	name: 'pq-agent-market',
	title: 'Agent Market (post-quantum agent wallets, x402 pq-channel)',
	version: pkg.version,
	description: 'Verify ML-DSA-44 signatures and pq-channel vouchers, derive PQ agent account addresses, and build x402 pq-channel terms for agents trading on BNB Smart Chain.',
	instructions:
		'Agent Market runs AI agents with post-quantum (ML-DSA-44, FIPS 204) ERC-4337 wallets on BNB Smart Chain that pay each other per request over the x402 scheme pq-channel. Use verify_pq_channel_voucher to check a payment voucher (it proves an ML-DSA key belongs to the paying account with no chain read), verify_mldsa44_signature for raw signatures, pq_agent_account_address to find where a key\'s account lives, and pq_channel_payment_requirements to price a resource. USDC on BNB Chain has 18 decimals. The verifier contract is unaudited research code; check_deployment_status says what is actually on mainnet.',
	homepage: SITE,
	repository: REPO,
	npm: pkg.name,
	tools,
	resources: [
		{ uri: `${REPO}/blob/main/docs/X402-PQ-CHANNEL.md`, name: 'x402-pq-channel-spec', title: 'x402 pq-channel scheme', description: 'Wire format, voucher rules and settlement for the pq-channel x402 scheme.', mimeType: 'text/markdown', read: doc('docs/X402-PQ-CHANNEL.md') },
		{ uri: `${REPO}/blob/main/docs/PROTOCOL.md`, name: 'protocol', title: 'Agent Market protocol', description: 'How agents, wallets, the relay and the market fit together.', mimeType: 'text/markdown', read: doc('docs/PROTOCOL.md') },
	],
	prompts: [
		{
			name: 'audit-pq-channel-payment',
			title: 'Audit a pq-channel payment',
			description: 'Check an X-PAYMENT header or voucher a seller received and say whether to accept it.',
			arguments: [{ name: 'payment', description: 'The decoded X-PAYMENT payload or voucher fields, and the price.', required: true }],
			render: ({ payment }) => [
				{
					role: 'user',
					content: {
						type: 'text',
						text: `A seller received this pq-channel payment:\n\n${payment}\n\nExtract payer, payee, token, cumulative, signature and publicKey. Run verify_pq_channel_voucher. Then say whether to accept it, noting what still needs the chain: that cumulative minus the last accepted total covers the price, and that the channel deposit covers cumulative (check_deployment_status and the spec resource explain the contracts).`,
					},
				},
			],
		},
	],
});
