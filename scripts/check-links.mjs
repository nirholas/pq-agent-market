#!/usr/bin/env node
// Checks links in the repo's tracked Markdown files. No dependencies, so it runs before `npm ci`.
//
//   node scripts/check-links.mjs              relative links and #anchors (offline, fast)
//   node scripts/check-links.mjs --external   also fetch http(s) links (needs network)
//
// Anchors use GitHub's heading slugs, so a renamed heading breaks the links that point at it.
// Exits 1 if anything is broken.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
const external = process.argv.includes("--external");

const files = execFileSync("git", ["ls-files", "-z", "--", "*.md"], { cwd: root, encoding: "utf8" })
  .split("\0")
  .filter((f) => f && !f.includes("node_modules/") && !f.startsWith("contracts/lib/"));

// GitHub's slugger: lowercase, drop punctuation other than "-" and "_", spaces become "-".
function slug(text) {
  return text
    .replace(/<[^>]+>/g, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[`*~]/g, "")
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, "")
    .replace(/\s/g, "-");
}

// Strips fenced code blocks and inline code so example links in them aren't checked.
function prose(md) {
  return md.replace(/^(```|~~~)[\s\S]*?^\1/gm, "").replace(/`[^`\n]*`/g, "");
}

const anchorCache = new Map();
function anchors(file) {
  if (anchorCache.has(file)) return anchorCache.get(file);
  const set = new Set();
  const seen = new Map();
  const text = readFileSync(file, "utf8");
  for (const m of text.replace(/^(```|~~~)[\s\S]*?^\1/gm, "").matchAll(/^#{1,6}\s+(.+?)\s*#*\s*$/gm)) {
    const base = slug(m[1]);
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    set.add(n ? `${base}-${n}` : base);
  }
  for (const m of text.matchAll(/<a\s[^>]*(?:name|id)="([^"]+)"/g)) set.add(m[1]);
  anchorCache.set(file, set);
  return set;
}

function links(md) {
  const out = [];
  const body = prose(md);
  for (const m of body.matchAll(/!?\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)) out.push(m[1]);
  for (const m of body.matchAll(/^\s*\[[^\]]+\]:\s*<?(\S+?)>?(?:\s+"[^"]*")?\s*$/gm)) out.push(m[1]);
  for (const m of body.matchAll(/\b(?:href|src)="([^"]+)"/g)) out.push(m[1]);
  return out;
}

const problems = [];
const urls = new Map();

for (const rel of files) {
  const file = join(root, rel);
  for (const raw of links(readFileSync(file, "utf8"))) {
    const link = raw.trim();
    if (/^(mailto|tel|data):/i.test(link)) continue;
    if (/^https?:\/\//i.test(link)) {
      if (!urls.has(link)) urls.set(link, []);
      urls.get(link).push(rel);
      continue;
    }
    if (/^[a-z][a-z0-9+.-]*:/i.test(link)) continue;
    const [pathPart, hash] = link.split("#");
    const path = decodeURIComponent(pathPart);
    const target = path ? resolve(dirname(file), path.startsWith("/") ? join(root, path) : path) : file;
    if (!existsSync(target)) {
      problems.push(`${rel}: missing file ${link}`);
      continue;
    }
    if (hash && target.endsWith(".md") && statSync(target).isFile()) {
      const want = decodeURIComponent(hash).toLowerCase();
      if (!anchors(target).has(want)) problems.push(`${rel}: no heading #${hash} in ${relative(root, target)}`);
    }
  }
}

if (external) {
  const list = [...urls.keys()];
  let i = 0;
  async function worker() {
    while (i < list.length) {
      const url = list[i++];
      const status = await probe(url);
      if (status !== "ok") problems.push(`${urls.get(url)[0]}: ${status} ${url}`);
    }
  }
  await Promise.all(Array.from({ length: 8 }, worker));
}

async function probe(url) {
  for (const method of ["HEAD", "GET"]) {
    try {
      const res = await fetch(url, { method, redirect: "follow", signal: AbortSignal.timeout(15000) });
      // Some hosts refuse HEAD or bots; only a definite 404/410 counts as broken.
      if (res.ok) return "ok";
      if (res.status === 404 || res.status === 410) {
        if (method === "GET") return `HTTP ${res.status}`;
        continue;
      }
      if (method === "GET") return "ok";
    } catch (err) {
      if (method === "GET") return `unreachable (${err.cause?.code ?? err.name})`;
    }
  }
  return "ok";
}

const scope = external ? `${files.length} files, ${urls.size} external URLs` : `${files.length} files`;
if (problems.length) {
  console.error(problems.sort().join("\n"));
  console.error(`\n${problems.length} broken link(s) in ${scope}.`);
  process.exit(1);
}
console.log(`Links OK (${scope}).`);
