// What a PQAgentAccount's key signs for ERC-1271 (PQAgentAccount.replaySafeHash): the
// hash wrapped in EIP-712 with the account's address and chain id, so one key's signature
// can never be replayed on another account that shares the key. No fs, no network:
// shared by the wallet, the x402 seller and the MCP/API worker.
import { hashTypedData } from 'viem';

export function replaySafeHash({ account, chainId = 56, hash }) {
	return hashTypedData({
		domain: { name: 'PQAgentAccount', version: '1', chainId, verifyingContract: account },
		types: { PQAgentAccountMessage: [{ name: 'hash', type: 'bytes32' }] },
		primaryType: 'PQAgentAccountMessage',
		message: { hash },
	});
}
