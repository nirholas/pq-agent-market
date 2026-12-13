// Deterministic addresses: where the shared contracts and each agent's account
// live. Pure functions over viem, no file system or network, so the CLI scripts,
// the server and the MCP/API worker all compute exactly the same addresses.
//
//   shared contracts  CREATE2 through the Arachnid deployer, salt 0 (scripts/deploy.js)
//   key blob          CREATE2 through PQAgentFactory, salt 0, raw-code loader + blob
//   agent account     CREATE2 through PQAgentFactory, PQAgentAccount(entryPoint, verifier, blob)

import { concat, encodeAbiParameters, getContractAddress } from 'viem';
import { prepareBlob, bytesToHex } from './pq.js';

/** Arachnid deterministic deployer, the same address on every EVM chain. */
export const CREATE2_DEPLOYER = '0x4e59b44847b379578588920cA78FbF26c0B4956C';
/** Canonical EntryPoint v0.8. */
export const ENTRY_POINT_V08 = '0x4337084D9E255Ff0702461CF8895CE9E3b5Ff108';
export const ZERO_SALT = '0x' + '00'.repeat(32);

const LOADER = (len) => '0x61' + len.toString(16).padStart(4, '0') + '80600c6000396000f3';
const enc = (types, values) => encodeAbiParameters(types.map((type) => ({ type })), values);

/** Init code that deploys `runtimeHex` verbatim (the factory uses the same loader for key blobs). */
export function rawCodeInitCode(runtimeHex) {
	const len = (runtimeHex.length - 2) / 2;
	return concat([LOADER(len), runtimeHex]);
}

/** CREATE2 address of `initCode` through the Arachnid deployer. */
export function deterministicAddress(initCode, salt = ZERO_SALT) {
	return getContractAddress({ opcode: 'CREATE2', from: CREATE2_DEPLOYER, salt, bytecode: initCode });
}

/**
 * The four shared contracts and their deterministic addresses, in deploy order.
 * @param {object} o  helperRuntime (hex), bytecode of MLDSA44Verifier, PQAgentFactory, PQPaymentChannel
 */
export function deploymentPlan({ helperRuntime, verifierBytecode, factoryBytecode, channelBytecode, entryPoint = ENTRY_POINT_V08, closeDelay = 86_400n }) {
	const helperInit = rawCodeInitCode(helperRuntime);
	const helper = deterministicAddress(helperInit);
	const verifierInit = concat([verifierBytecode, enc(['address'], [helper])]);
	const verifier = deterministicAddress(verifierInit);
	const factoryInit = concat([factoryBytecode, enc(['address', 'address'], [entryPoint, verifier])]);
	const factory = deterministicAddress(factoryInit);
	const channelInit = concat([channelBytecode, enc(['uint64'], [BigInt(closeDelay)])]);
	const channel = deterministicAddress(channelInit);
	return [
		{ name: 'f1600Helper', initCode: helperInit, address: helper },
		{ name: 'verifier', initCode: verifierInit, address: verifier },
		{ name: 'factory', initCode: factoryInit, address: factory },
		{ name: 'channel', initCode: channelInit, address: channel },
	];
}

/**
 * Counterfactual addresses of the agent account bound to an ML-DSA-44 public key.
 * @param {object} o  publicKey (Uint8Array, 1312 bytes), factory, verifier, accountBytecode, entryPoint, salt
 * @returns {{ blob: string, blobAddress: string, address: string }}
 */
export function accountAddresses({ publicKey, factory, verifier, accountBytecode, entryPoint = ENTRY_POINT_V08, salt = ZERO_SALT }) {
	const blob = bytesToHex(prepareBlob(publicKey));
	const blobAddress = getContractAddress({ opcode: 'CREATE2', from: factory, salt: ZERO_SALT, bytecode: rawCodeInitCode(blob) });
	const accountInit = concat([accountBytecode, enc(['address', 'address', 'address'], [entryPoint, verifier, blobAddress])]);
	const address = getContractAddress({ opcode: 'CREATE2', from: factory, salt, bytecode: accountInit });
	return { blob, blobAddress, address };
}
