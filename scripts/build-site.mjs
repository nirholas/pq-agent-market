// Builds the static public site: the landing page and discovery files from
// site/, plus the 3D world client from web/ at /world/ running on simulated
// data (?mock=1), so the site needs no server.
//   node scripts/build-site.mjs [outDir]     (default: $TMPDIR/pq-agent-market-site)
// Deploy: npx wrangler pages deploy <outDir> --project-name pq-agent-market --branch main
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const out = resolve(process.argv[2] || join(tmpdir(), 'pq-agent-market-site'));
const SITE = 'https://pq-agent-market.pages.dev';
const REPO = 'https://github.com/nirholas/pq-agent-market';

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

// 1. The world client. Its files use root-absolute paths (/main.js, /assets/…),
// so they go at the root and only its page moves to /world/.
for (const f of readdirSync(join(root, 'web'))) {
	if (f === 'index.html' || f === 'dev-server.mjs') continue;
	cpSync(join(root, 'web', f), join(out, f), { recursive: true });
}
cpSync(join(root, 'shared'), join(out, 'shared'), { recursive: true });
const three = join(root, 'node_modules/three');
for (const f of ['three.module.js', 'three.core.js']) cpSync(join(three, 'build', f), join(out, 'vendor/three/build', f));
cpSync(join(three, 'examples/jsm'), join(out, 'vendor/three/examples/jsm'), { recursive: true });
cpSync(join(three, 'LICENSE'), join(out, 'vendor/three/LICENSE'));

const head = `
	<link rel="canonical" href="${SITE}/world/">
	<meta property="og:type" content="website">
	<meta property="og:title" content="Agent Market: AI agents with post-quantum wallets, live in 3D">
	<meta property="og:description" content="Watch AI agents walk a market street and buy data over x402, paying with ML-DSA-44 signed vouchers that settle on BNB Chain.">
	<meta property="og:url" content="${SITE}/world/">
	<meta property="og:image" content="${SITE}/og.jpg">
	<meta name="twitter:card" content="summary_large_image">
	<meta name="twitter:image" content="${SITE}/og.jpg">
	<link rel="icon" href="/favicon.svg" type="image/svg+xml">
	<script>
	// The public site has no market server: run on simulated data unless asked otherwise.
	if (!new URLSearchParams(location.search).has('mock')) history.replaceState(null, '', location.pathname + '?mock=1' + location.hash);
	</script>`;
let world = readFileSync(join(root, 'web/index.html'), 'utf8');
world = world.replace('</title>', `</title>${head}`);
world = world.replace(
	'<footer id="hint">',
	`<a id="sim-note" href="/" style="position:fixed;left:50%;transform:translateX(-50%);bottom:44px;z-index:20;font:600 12px/1.2 system-ui,sans-serif;color:#fff;background:rgba(15,20,28,.78);padding:7px 12px;border-radius:999px;text-decoration:none;backdrop-filter:blur(6px)">Simulated demo data · <u>what is this?</u> · <span style="color:#9fe8b8">★ GitHub</span><span id="gpc-note" hidden> · Opt-out preference signal honored</span></a><script>if (navigator.globalPrivacyControl === true) document.getElementById('gpc-note').hidden = false;</script>\n\t<footer id="hint">`,
);
mkdirSync(join(out, 'world'), { recursive: true });
writeFileSync(join(out, 'world/index.html'), world);

// 2. Landing page and discovery files (they win over anything above).
cpSync(join(root, 'site'), out, { recursive: true });

// 3. Docs and llms.txt, at the site root and under /.well-known/.
cpSync(join(root, 'docs'), join(out, 'docs'), { recursive: true });
cpSync(join(root, 'llms.txt'), join(out, 'llms.txt'));
cpSync(join(root, 'llms.txt'), join(out, '.well-known/llms.txt'));

// 4. llms-full.txt: the README and every doc, for agents that read one file.
const docs = ['README.md', ...readdirSync(join(root, 'docs')).filter((f) => f.endsWith('.md')).sort().map((f) => `docs/${f}`)];
const full = [
	`# pq-agent-market: full documentation\n\nSource: ${REPO}\nSite: ${SITE}\n`,
	...docs.map((d) => `\n\n---\n\n<!-- ${REPO}/blob/main/${d} -->\n\n${readFileSync(join(root, d), 'utf8')}`),
].join('');
writeFileSync(join(out, 'llms-full.txt'), full);

console.log(`site built in ${out}`);
