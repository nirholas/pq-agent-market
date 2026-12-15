#!/usr/bin/env node
// Screenshots of the 3D client, plus a check for CSP violations, page errors and failed
// requests. Playwright is not a dependency: install it once anywhere and point at it.
//
//   npm i --prefix /tmp/pw playwright && npx --prefix /tmp/pw playwright install chromium
//   PLAYWRIGHT=/tmp/pw/node_modules/playwright/index.mjs \
//     node scripts/screenshot.mjs [url=http://localhost:8787/?mock=1] [out=/tmp/agent-market.png] [waitMs=30000]
//
// Software WebGL (no GPU) is slow; on a busy machine give it a long wait. Exit code 1 if the
// page reported a CSP violation, an uncaught error or a failed request.
import { pathToFileURL } from 'node:url';

const [url = 'http://localhost:8787/?mock=1', out = '/tmp/agent-market.png', waitMs = '30000'] = process.argv.slice(2);
const mod = process.env.PLAYWRIGHT || 'playwright';
let chromium;
try {
	({ chromium } = await import(mod.startsWith('/') ? pathToFileURL(mod).href : mod));
} catch {
	console.error(`Playwright not found (${mod}). Install it as described at the top of scripts/screenshot.mjs.`);
	process.exit(2);
}

const browser = await chromium.launch({
	executablePath: process.env.CHROME || undefined,
	args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 760 } });
const issues = [];
page.on('console', (m) => {
	if (m.type() === 'error' || /Content Security Policy/i.test(m.text())) issues.push(`[console] ${m.text().slice(0, 240)}`);
});
page.on('pageerror', (e) => issues.push(`[pageerror] ${e.message.slice(0, 240)}`));
page.on('requestfailed', (r) => issues.push(`[failed] ${r.url().slice(0, 140)} ${r.failure()?.errorText}`));

await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 120_000 });
await page.waitForTimeout(Number(waitMs));
const state = await page.evaluate(() => ({
	status: document.querySelector('#top')?.innerText.split('\n').slice(0, 3).join(' · ') ?? null,
	feedItems: document.querySelectorAll('#feed li').length,
	agents: window.__market?.agents?.size ?? null,
}));
await page.screenshot({ path: out, timeout: 180_000 }).catch((e) => issues.push(`[screenshot] ${e.message.split('\n')[0]}`));
await browser.close();

console.log(JSON.stringify({ url, out, ...state }, null, 2));
if (issues.length) {
	console.log(issues.join('\n'));
	process.exit(1);
}
console.log('no CSP violations, page errors or failed requests');
