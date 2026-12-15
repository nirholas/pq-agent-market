#!/usr/bin/env node
// Assembles the npm package @nirholas/pq-agent-market in dist-npm/ from the
// repository's own files, so the MCP server ships without the market app's
// dependencies (three.js, the server, the 3D client).
//
//   node scripts/pack-mcp.js && npm publish ./dist-npm
//
// The layout inside dist-npm mirrors the repository, so every relative import
// in mcp/server.js resolves the same way in both places. The package's
// dependency versions are checked against the root package.json, so the two
// can never drift apart.
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const out = new URL('../dist-npm/', import.meta.url);
const FILES = [
	'bin/mcp.js',
	'mcp/server.js',
	'mcp/helper-runtime.js',
	'mcp/package.json',
	'lib/pq.js',
	'lib/address.js',
	'lib/x402-pq.js',
	'lib/replay-safe.js',
	'contracts/artifacts/MLDSA44Verifier.json',
	'contracts/artifacts/PQAgentAccount.json',
	'contracts/artifacts/PQAgentFactory.json',
	'contracts/artifacts/PQPaymentChannel.json',
];

const manifest = JSON.parse(readFileSync(new URL('mcp/package.json', root), 'utf8'));
const rootPkg = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'));
for (const [dep, version] of Object.entries(manifest.dependencies)) {
	const pinned = rootPkg.dependencies?.[dep] ?? rootPkg.devDependencies?.[dep];
	if (pinned !== version) throw new Error(`mcp/package.json pins ${dep}@${version}, root package.json has ${pinned}`);
}

rmSync(out, { recursive: true, force: true });
for (const f of FILES) {
	mkdirSync(new URL(f.slice(0, f.lastIndexOf('/') + 1), out), { recursive: true });
	cpSync(new URL(f, root), new URL(f, out));
}
writeFileSync(new URL('package.json', out), `${JSON.stringify({ ...manifest, files: FILES.filter((f) => f !== 'mcp/package.json').concat('mcp/package.json', 'README.md', 'LICENSE') }, null, 2)}\n`);
cpSync(new URL('mcp/README.md', root), new URL('README.md', out));
cpSync(new URL('LICENSE', root), new URL('LICENSE', out));
console.log(`dist-npm/: ${manifest.name}@${manifest.version}, ${FILES.length + 3} files`);
