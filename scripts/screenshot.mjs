#!/usr/bin/env node
// Screenshots of the 3D client, plus a check for CSP violations, page errors, failed requests
// and the mock-data label. Playwright is not a dependency: install it once anywhere and point at it.
//
//   npm i --prefix /tmp/pw playwright && npx --prefix /tmp/pw playwright install chromium
//   PLAYWRIGHT=/tmp/pw/node_modules/playwright/index.mjs node scripts/screenshot.mjs [url] [out] [waitMs]
//
//   url    default: start web/dev-server.mjs on a free port and open /?mock=1 (no server, no
//          chain). Pass http://localhost:8787/?mock=1 to check the page under the market
//          server's real CSP; the dev server sends none.
//   out    a directory gets overview.png, street.png and mobile.png; a path ending in .png
//          gets the overview only. Default: $TMPDIR/agent-market-screenshots/
//   waitMs how long agents walk and trade before each shot (default 10000)
//
// PLAYWRIGHT may also name a package (playwright or playwright-core); CHROME overrides the
// browser binary. Headless Chromium draws WebGL in software (SwiftShader), which is slow on a
// busy machine: raise waitMs and STEP_TIMEOUT_MS (default 120000) there.
// Exit 1 on a CSP violation, console error, uncaught error, failed request, a mock page
// without its "MOCK DATA" badge, or a shot that times out. Exit 2 if Playwright is missing.

import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
// An empty argument means "default", so `'' out/ 20000` keeps the mock dev server.
const [urlArg, outArg, waitArg] = process.argv.slice(2).map((a) => a || undefined);
const out = outArg ?? join(tmpdir(), 'agent-market-screenshots');
const waitMs = Number(waitArg ?? 10_000);
const stepTimeout = Number(process.env.STEP_TIMEOUT_MS || 120_000);

// Fixed views. `view` is [camera position, look-at target]; no view keeps the default camera.
const SHOTS = [
	{ name: 'overview', viewport: { width: 1280, height: 760 } },
	{ name: 'street', viewport: { width: 1280, height: 760 }, view: [[6, 2.2, 22], [0, 1.4, -6]] },
	{ name: 'mobile', viewport: { width: 390, height: 844 }, scale: 2 },
];

async function loadChromium() {
	const names = process.env.PLAYWRIGHT ? [process.env.PLAYWRIGHT] : ['playwright', 'playwright-core'];
	for (const name of names) {
		try {
			return (await import(name.startsWith('/') ? pathToFileURL(name).href : name)).chromium;
		} catch {}
	}
	console.error(`Playwright not found (${names.join(', ')}). Install it as described at the top of scripts/screenshot.mjs.`);
	process.exit(2);
}

function freePort() {
	return new Promise((ok, fail) => {
		const s = createServer().listen(0, '127.0.0.1', () => {
			const { port } = s.address();
			s.close(() => ok(port));
		});
		s.on('error', fail);
	});
}

async function startDevServer() {
	const port = await freePort();
	const child = spawn(process.execPath, [join(ROOT, 'web/dev-server.mjs'), String(port)], { stdio: ['ignore', 'ignore', 'inherit'] });
	const base = `http://127.0.0.1:${port}`;
	for (let i = 0; i < 100; i++) {
		try {
			if ((await fetch(base + '/')).ok) return { child, url: `${base}/?mock=1` };
		} catch {}
		await new Promise((r) => setTimeout(r, 100));
	}
	child.kill();
	throw new Error('web/dev-server.mjs did not start');
}

const chromium = await loadChromium();
const server = urlArg ? null : await startDevServer();
const url = urlArg || server.url;
const single = out.endsWith('.png');
const shots = single ? SHOTS.slice(0, 1) : SHOTS;
mkdirSync(single ? dirname(out) : out, { recursive: true });

const browser = await chromium.launch({
	executablePath: process.env.CHROME || undefined,
	args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});
const issues = [];
const results = [];
try {
	for (const shot of shots) {
		const tag = (s) => issues.push(`${shot.name}: ${s}`);
		const page = await browser.newPage({ viewport: shot.viewport, deviceScaleFactor: shot.scale ?? 1 });
		page.setDefaultTimeout(stepTimeout);
		page.on('console', (m) => {
			if (m.type() === 'error' || /Content Security Policy/i.test(m.text())) tag(`[console] ${m.text().slice(0, 240)}`);
		});
		page.on('pageerror', (e) => tag(`[pageerror] ${e.message.slice(0, 240)}`));
		page.on('requestfailed', (r) => tag(`[failed] ${r.url().slice(0, 140)} ${r.failure()?.errorText}`));
		try {
			await page.goto(url, { waitUntil: 'domcontentloaded' });
			await page.waitForFunction(() => window.__market && Number(document.querySelector('#stat-agents')?.textContent) > 0);
			await page.waitForTimeout(waitMs);
			// Park the camera, let frames run so the HTML labels follow it, then stop rendering
			// so the screenshot can't catch a half-drawn frame.
			if (shot.view) await page.evaluate((v) => window.__market.view(v[0], v[1]), shot.view);
			await page.waitForTimeout(1000);
			const state = await page.evaluate(() => {
				window.__market.freeze(true);
				return {
					badge: document.querySelector('#mode-badge')?.textContent ?? null,
					status: document.querySelector('#top')?.innerText.split('\n').slice(0, 3).join(' · ') ?? null,
					feedItems: document.querySelectorAll('#feed li').length,
					agents: window.__market.agents?.size ?? null,
				};
			});
			// Simulated data must say so on screen (AGENTS.md); a live page shows its own mode.
			if (url.includes('mock=1') && !/MOCK DATA/.test(state.badge ?? '')) tag(`mode badge reads "${state.badge}", expected MOCK DATA`);
			const file = single ? out : join(out, `${shot.name}.png`);
			await page.screenshot({ path: file });
			results.push({ shot: shot.name, file, ...state });
		} catch (e) {
			tag(`[timeout] ${e.message.split('\n')[0]}`);
		}
		await page.close();
	}
} finally {
	await browser.close();
	server?.child.kill();
}

console.log(JSON.stringify({ url, results }, null, 2));
if (issues.length) {
	console.log(issues.join('\n'));
	process.exit(1);
}
console.log('no CSP violations, page errors or failed requests; mock data labelled');
