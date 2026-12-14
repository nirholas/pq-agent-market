// Static dev server for the world client alone (no market server needed with
// ?mock=1). Serves web/ at /, shared/ at /shared/, node_modules/three at
// /vendor/three/. Usage: node web/dev-server.mjs [port]
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = resolve(fileURLToPath(new URL('.', import.meta.url)));
const root = resolve(here, '..');
const MOUNTS = [
	['/vendor/three/', join(root, 'node_modules/three')],
	['/shared/', join(root, 'shared')],
	['/', here],
];
const TYPES = {
	'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
	'.css': 'text/css; charset=utf-8', '.json': 'application/json', '.jpg': 'image/jpeg', '.png': 'image/png',
	'.hdr': 'application/octet-stream', '.wasm': 'application/wasm', '.md': 'text/plain; charset=utf-8',
};

const port = Number(process.argv[2] || process.env.PORT || 5173);
// Local by default; set HOST=0.0.0.0 to show it to other devices on the network.
const host = process.env.HOST || '127.0.0.1';
createServer(async (req, res) => {
	const url = new URL(req.url, 'http://x');
	let p;
	try {
		p = decodeURIComponent(url.pathname);
	} catch {
		// A malformed %-escape would otherwise be an unhandled rejection, which exits Node.
		res.writeHead(400, { 'content-type': 'text/plain' });
		return res.end('bad path');
	}
	if (p === '/') p = '/index.html';
	for (const [prefix, dir] of MOUNTS) {
		if (!p.startsWith(prefix)) continue;
		const file = normalize(join(dir, p.slice(prefix.length)));
		if (!file.startsWith(dir + sep) && file !== dir) break;
		try {
			const s = await stat(file);
			if (!s.isFile()) break;
			res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
			res.end(await readFile(file));
			return;
		} catch {
			break;
		}
	}
	res.writeHead(404, { 'content-type': 'text/plain' });
	res.end('not found');
}).listen(port, host, () => console.log(`world client on http://${host === '0.0.0.0' ? 'localhost' : host}:${port}/?mock=1`));
