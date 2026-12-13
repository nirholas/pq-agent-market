#!/usr/bin/env node
// Copies abi + creation bytecode of the deployable contracts from contracts/out
// (forge build) into contracts/artifacts, which is committed.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
const names = {
	MLDSA44Verifier: 'MLDSA44Verifier.sol/MLDSA44Verifier.json',
	PQAgentAccount: 'PQAgentAccount.sol/PQAgentAccount.json',
	PQAgentFactory: 'PQAgentFactory.sol/PQAgentFactory.json',
	PQPaymentChannel: 'PQPaymentChannel.sol/PQPaymentChannel.json',
};
const dir = new URL('../contracts/artifacts/', import.meta.url);
mkdirSync(dir, { recursive: true });
for (const [name, file] of Object.entries(names)) {
	const j = JSON.parse(readFileSync(new URL(`../contracts/out/${file}`, import.meta.url), 'utf8'));
	writeFileSync(new URL(`${name}.json`, dir), JSON.stringify({ abi: j.abi, bytecode: j.bytecode.object }) + '\n');
	console.log(name, (j.bytecode.object.length - 2) / 2, 'bytes creation code,', (j.deployedBytecode.object.length - 2) / 2, 'runtime');
}
