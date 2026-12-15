// An agent's post-quantum ERC-4337 wallet: address derivation, UserOperations
// signed with ML-DSA-44, and the relay that submits them to EntryPoint v0.8.
//
// We run our own relay instead of a public bundler: public bundlers trace
// validation against ERC-7562 and refuse a 1.2M-gas Solidity signature check,
// and the agents' first operation carries a 20 KB key blob.

import {
	encodeFunctionData,
	encodeAbiParameters,
	concat,
	keccak256,
	parseEventLogs,
	toHex,
	pad,
	size,
	decodeErrorResult,
	BaseError,
	ContractFunctionRevertedError,
} from 'viem';
import { generateKey, prepareBlob, signBytes, bytesToHex, hexToBytes } from './pq.js';
import { replaySafeHash } from './replay-safe.js';
import { accountAddresses, rawCodeInitCode, ZERO_SALT } from './address.js';
import { ENTRY_POINT_ABI, gasPriceOf } from './chain.js';
import { artifact } from '../scripts/lib/artifacts.js';

const ACCOUNT = artifact('PQAgentAccount');
const FACTORY = artifact('PQAgentFactory');

const packGas = (hi, lo) => pad(toHex((BigInt(hi) << 128n) | BigInt(lo)), { size: 32 });

/** Init code the factory uses to deploy a key blob (raw-code loader + blob). */
export const blobInitCode = rawCodeInitCode;

export class AgentWallet {
	/**
	 * @param {object} o
	 * @param {Uint8Array} o.seed      32-byte secret; regenerates the ML-DSA-44 key
	 * @param {object} o.cfg           from loadConfig()
	 * @param {object} o.clients       from makeClients()
	 * @param {Relay}  [o.relay]
	 */
	constructor({ seed, cfg, clients, relay }) {
		this.cfg = cfg;
		this.pub = clients.pub;
		this.relay = relay;
		const key = generateKey(seed);
		this.publicKey = key.publicKey;
		this.secretKey = key.secretKey;
		this.salt = ZERO_SALT;
		const { factory, verifier } = cfg.contracts;
		if (factory) {
			const a = accountAddresses({ publicKey: key.publicKey, factory, verifier, accountBytecode: ACCOUNT.bytecode, entryPoint: cfg.entryPoint, salt: this.salt });
			this.blob = a.blob;
			this.blobAddress = a.blobAddress;
			this.address = a.address;
		} else {
			this.blob = bytesToHex(prepareBlob(key.publicKey));
			// dry mode: a stable pseudo-address derived from the key, never on-chain
			this.blobAddress = null;
			this.address = '0x' + keccak256(this.publicKey).slice(-40);
		}
		this._deployed = false;
	}

	/** Raw ML-DSA-44 signature over a 32-byte digest (what the verifier checks). */
	signDigest(digestHex) {
		return bytesToHex(signBytes(hexToBytes(digestHex), this.secretKey));
	}

	/** An ERC-1271 signature for this account: over PQAgentAccount.replaySafeHash(hash). */
	signErc1271(hashHex, chainId = this.cfg?.chainId ?? 56) {
		return this.signDigest(replaySafeHash({ account: this.address, chainId, hash: hashHex }));
	}

	async isDeployed() {
		if (this._deployed) return true;
		if (!this.pub) return false;
		const code = await this.pub.getCode({ address: this.address });
		this._deployed = !!code && code !== '0x';
		return this._deployed;
	}

	/** Sanity check against the factory on-chain: our derivation must match its getAddress. */
	async assertAddressMatchesFactory() {
		const onchain = await this.pub.readContract({
			address: this.cfg.contracts.factory,
			abi: FACTORY.abi,
			functionName: 'getAddress',
			args: [this.blobAddress, this.salt],
		});
		if (onchain.toLowerCase() !== this.address.toLowerCase()) {
			throw new Error(`address derivation mismatch: local ${this.address}, factory ${onchain}`);
		}
	}

	encodeCalls(calls) {
		if (calls.length === 1) {
			const c = calls[0];
			return encodeFunctionData({ abi: ACCOUNT.abi, functionName: 'execute', args: [c.to, c.value ?? 0n, c.data ?? '0x'] });
		}
		return encodeFunctionData({
			abi: ACCOUNT.abi,
			functionName: 'executeBatch',
			args: [calls.map((c) => ({ target: c.to, value: c.value ?? 0n, data: c.data ?? '0x' }))],
		});
	}

	/**
	 * Build, sign and relay one UserOperation running `calls` from this wallet.
	 * The first operation also deploys the key blob and the account (initCode).
	 * @returns {Promise<{userOpHash, txHash, gasUsed, actualGasCost, receipt}>}
	 */
	async execute(calls) {
		if (!this.relay) throw new Error('no relay configured');
		const deployed = await this.isDeployed();
		const initCode = deployed
			? '0x'
			: concat([
					this.cfg.contracts.factory,
					encodeFunctionData({ abi: FACTORY.abi, functionName: 'createAccount', args: [this.blob, this.salt] }),
				]);
		const callData = this.encodeCalls(calls);
		const nonce = await this.pub.readContract({
			address: this.cfg.entryPoint,
			abi: ENTRY_POINT_ABI,
			functionName: 'getNonce',
			args: [this.address, 0n],
		});
		const gasPrice = await this.relay.gasPrice();
		const callGas = deployed ? await this.estimateCallGas(callData) : 250_000n + 200_000n * BigInt(calls.length);
		const verificationGas = deployed ? 1_700_000n : 7_400_000n;
		const op = {
			sender: this.address,
			nonce,
			initCode,
			callData,
			accountGasLimits: packGas(verificationGas, callGas),
			preVerificationGas: 0n,
			gasFees: packGas(gasPrice, gasPrice),
			paymasterAndData: '0x',
			signature: '0x' + '00'.repeat(2420),
		};
		// preVerificationGas pays the relay back for calldata (16 gas/byte, with
		// headroom for the EIP-7623 floor on data-heavy transactions).
		const opBytes = size(encodeAbiParameters(ENTRY_POINT_ABI.find((x) => x.name === 'getUserOpHash').inputs, [op]));
		op.preVerificationGas = 30_000n + BigInt(opBytes) * 24n;
		const userOpHash = await this.pub.readContract({
			address: this.cfg.entryPoint,
			abi: ENTRY_POINT_ABI,
			functionName: 'getUserOpHash',
			args: [op],
		});
		op.signature = this.signDigest(userOpHash);
		const result = await this.relay.submit(op, userOpHash);
		this._deployed = true;
		return { userOpHash, ...result };
	}

	async estimateCallGas(callData) {
		try {
			const g = await this.pub.estimateGas({ account: this.cfg.entryPoint, to: this.address, data: callData, gasPrice: 0n });
			return (g * 13n) / 10n + 20_000n;
		} catch {
			return 600_000n;
		}
	}
}

/** Submits UserOperations to EntryPoint v0.8 from our relayer EOA, one at a time. */
export class Relay {
	constructor({ cfg, clients }) {
		this.cfg = cfg;
		this.pub = clients.pub;
		this.wallet = clients.wallet;
		this.account = clients.relayer;
		this.sendLocked = clients.sendLocked;
		this.queue = Promise.resolve();
	}

	gasPrice() {
		return gasPriceOf(this.cfg, this.pub);
	}

	submit(op, userOpHash) {
		const run = () => this._submit(op, userOpHash);
		const next = this.queue.then(run, run);
		this.queue = next.catch(() => {});
		return next;
	}

	async _submit(op, userOpHash) {
		const args = [[op], this.account.address];
		let gas;
		const gasPrice = await this.gasPrice();
		try {
			gas = await this.pub.estimateContractGas({
				gasPrice,
				address: this.cfg.entryPoint,
				abi: ENTRY_POINT_ABI,
				functionName: 'handleOps',
				args,
				account: this.account,
			});
		} catch (e) {
			throw new Error(`UserOperation rejected in simulation: ${explain(e)}`);
		}
		const txHash = await this.sendLocked(() =>
			this.wallet.writeContract({
				address: this.cfg.entryPoint,
				abi: ENTRY_POINT_ABI,
				functionName: 'handleOps',
				args,
				gas: (gas * 12n) / 10n,
				gasPrice,
				type: 'legacy',
			}),
		);
		const receipt = await this.pub.waitForTransactionReceipt({ hash: txHash, timeout: 120_000 });
		const events = parseEventLogs({ abi: ENTRY_POINT_ABI, logs: receipt.logs });
		const ev = events.find((e) => e.eventName === 'UserOperationEvent' && e.args.userOpHash === userOpHash);
		if (receipt.status !== 'success' || !ev) throw new Error(`handleOps failed (tx ${txHash})`);
		if (!ev.args.success) {
			const r = events.find((e) => e.eventName === 'UserOperationRevertReason' && e.args.userOpHash === userOpHash);
			throw new Error(`UserOperation executed but its call reverted (tx ${txHash}) ${r ? r.args.revertReason : ''}`);
		}
		return { txHash, receipt, gasUsed: receipt.gasUsed, actualGasCost: ev.args.actualGasCost };
	}
}

export function explain(e) {
	if (e instanceof BaseError) {
		const revert = e.walk((x) => x instanceof ContractFunctionRevertedError);
		if (revert?.data) return `${revert.data.errorName}(${(revert.data.args || []).join(', ')})`;
		const raw = e.walk((x) => x?.data && typeof x.data === 'string');
		if (raw?.data) {
			try {
				const d = decodeErrorResult({ abi: ENTRY_POINT_ABI, data: raw.data });
				return `${d.errorName}(${d.args.join(', ')})`;
			} catch {}
		}
		return e.shortMessage || e.message;
	}
	return String(e?.message || e);
}
