// Loads Foundry build artifacts (contracts/out) as { abi, bytecode }.
import { readFileSync, existsSync } from 'node:fs';

const FILES = {
	MLDSA44Verifier: 'MLDSA44Verifier.sol/MLDSA44Verifier.json',
	PQAgentAccount: 'PQAgentAccount.sol/PQAgentAccount.json',
	PQAgentFactory: 'PQAgentFactory.sol/PQAgentFactory.json',
	PQPaymentChannel: 'PQPaymentChannel.sol/PQPaymentChannel.json',
};

export function artifact(name) {
	const file = FILES[name];
	if (!file) throw new Error(`unknown artifact ${name}`);
	// Committed copies (contracts/artifacts) so the server runs without Foundry; the
	// bytecode pins every CREATE2 address. Regenerate with scripts/export-artifacts.js.
	const committed = new URL(`../../contracts/artifacts/${name}.json`, import.meta.url);
	if (existsSync(committed)) return JSON.parse(readFileSync(committed, 'utf8'));
	const json = JSON.parse(readFileSync(new URL(`../../contracts/out/${file}`, import.meta.url), 'utf8'));
	return { abi: json.abi, bytecode: json.bytecode.object };
}

// anvil's dev key 0, for a fresh local (non-fork) anvil only. Never use it on a BSC fork:
// on mainnet its address carries an EIP-7702 delegation that the fork inherits.
export const ANVIL_KEY = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';
