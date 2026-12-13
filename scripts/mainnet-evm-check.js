#!/usr/bin/env node
// Proves the Solidity ML-DSA-44 verifier executes correctly under BSC MAINNET's
// real EVM rules without spending anything: the verifier, its Keccak helper and
// a fresh key's blob are injected with eth_call state overrides against a live
// mainnet RPC, then a real signature (and a tampered one) is checked.
//
//   node scripts/mainnet-evm-check.js [rpcUrl]
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createPublicClient, createWalletClient, http, encodeFunctionData, decodeFunctionResult, parseAbi } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { foundry } from 'viem/chains';
import { generateKey, prepareBlob, signBytes, bytesToHex } from '../lib/pq.js';
import { artifact, ANVIL_KEY } from './lib/artifacts.js';

const RPC = process.argv[2] || process.env.BSC_RPC_URL || 'https://bsc-dataseed.bnbchain.org';
const HELPER = '0x00000000000000000000000000000000000f1600';
const VERIFIER = '0x00000000000000000000000000000000000fe7f1';
const BLOB = '0x00000000000000000000000000000000000b10b0';
const abi = parseAbi(['function verify(address pkBlob, bytes message, bytes signature) view returns (bool)']);

async function verifierRuntime() {
	const port = 18545 + Math.floor(Math.random() * 1000);
	const anvil = spawn(process.env.ANVIL || 'anvil', ['--port', String(port), '--silent', '--code-size-limit', '30000'], { stdio: 'ignore' });
	try {
		const transport = http(`http://127.0.0.1:${port}`);
		const pub = createPublicClient({ chain: foundry, transport });
		for (let i = 0; i < 50; i++) {
			try {
				await pub.getBlockNumber();
				break;
			} catch {
				await new Promise((r) => setTimeout(r, 100));
			}
		}
		await pub.request({ method: 'anvil_setCode', params: [HELPER, helperCode()] });
		const wallet = createWalletClient({ chain: foundry, transport, account: privateKeyToAccount(ANVIL_KEY) });
		const v = artifact('MLDSA44Verifier');
		const hash = await wallet.deployContract({ abi: v.abi, bytecode: v.bytecode, args: [HELPER] });
		const { contractAddress } = await pub.waitForTransactionReceipt({ hash });
		return await pub.getCode({ address: contractAddress });
	} finally {
		anvil.kill();
	}
}

function helperCode() {
	return '0x' + readFileSync(new URL('../contracts/vendor/fireblocks-mldsa/f1600_170.hex', import.meta.url), 'utf8').trim();
}

const runtime = await verifierRuntime();
const key = generateKey();
const blob = bytesToHex(prepareBlob(key.publicKey));
const msg = new Uint8Array(32).map((_, i) => i);
const sig = signBytes(msg, key.secretKey);
const bad = sig.slice();
bad[100] ^= 1;

const client = createPublicClient({ transport: http(RPC) });
const chainId = await client.getChainId();
const block = await client.getBlockNumber();
const overrides = { [HELPER]: { code: helperCode() }, [VERIFIER]: { code: runtime }, [BLOB]: { code: blob } };

async function check(signature) {
	const data = encodeFunctionData({ abi, functionName: 'verify', args: [BLOB, bytesToHex(msg), bytesToHex(signature)] });
	const params = [{ to: VERIFIER, data, gas: '0x1c9c380' }, 'latest', overrides];
	const raw = await client.request({ method: 'eth_call', params });
	const gas = await client.request({ method: 'eth_estimateGas', params: [{ to: VERIFIER, data }, 'latest', overrides] }).catch((e) => `n/a (${e.shortMessage || e.message})`);
	return { ok: decodeFunctionResult({ abi, functionName: 'verify', data: raw }), gas: typeof gas === 'string' && gas.startsWith('0x') ? Number(gas) : gas };
}

const good = await check(sig);
const tampered = await check(bad);
console.log(JSON.stringify({ rpc: RPC, chainId, block: Number(block), validSignature: good, tamperedSignature: tampered }, null, 2));
if (good.ok !== true || tampered.ok !== false) process.exit(1);
