#!/usr/bin/env node
// social-edit fetch-logo: get a brand logo (SVG) from svgl.app, a free open-source logo library.
//
//   node fetch-logo.mjs <project-dir> "<brand>" [--pick N] [--wordmark]
//   (the older form  node fetch-logo.mjs "<brand>" --out <project-dir>  still works)
//
// Saves <project>/assets/media/<slug>.svg and prints the path to use in edit.json ("src").
// Several matches: prints the list; run again with --pick N. --wordmark takes the logo with the name, when there is one.
// Logos are trademarks of their owners: fine for talking about a product (editorial use), not to imply a partnership.

import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d; };
const pos = argv.filter((a, i) => !a.startsWith("--") && !["--out", "--pick"].includes(argv[i - 1]));
const isDir = (p) => existsSync(p) && statSync(p).isDirectory();
let OUT = opt("--out", null), q;
if (!OUT && pos.length >= 2 && isDir(pos[0])) { OUT = pos[0]; q = pos.slice(1).join(" "); } else { q = pos.join(" "); }
OUT = resolve(OUT || ".");
if (!q) { console.error('usage: node fetch-logo.mjs <project-dir> "<brand>" [--pick N] [--wordmark]'); process.exit(2); }

// svgl answers 404 when nothing matches, and 429 when asked too fast: wait and try again
let list = [];
for (let attempt = 0; attempt < 4; attempt++) {
  const res = await fetch(`https://api.svgl.app?search=${encodeURIComponent(q)}`);
  if (res.status === 429) { await new Promise((r) => setTimeout(r, 2500 * (attempt + 1))); continue; }
  if (res.status === 404) break;
  if (!res.ok) { console.error(`svgl.app answered HTTP ${res.status}. Ask the user for the logo file instead.`); process.exit(3); }
  list = await res.json(); break;
}
if (!Array.isArray(list) || !list.length) { console.error(`No logo found for "${q}". Try the brand's English name (one word), or ask the user for a PNG/SVG file.`); process.exit(4); }

const exact = list.findIndex((x) => x.title.toLowerCase() === q.toLowerCase());
const pickArg = opt("--pick", null);
if (pickArg == null && exact < 0 && list.length > 1) {
  console.log(JSON.stringify({ query: q, choose_one: list.slice(0, 10).map((x, i) => ({ pick: i, title: x.title })) }, null, 1));
  console.error("Several logos match. Run again with --pick N.");
  process.exit(5);
}
const item = list[pickArg != null ? Number(pickArg) : Math.max(0, exact)];
const pickRoute = (r) => (typeof r === "string" ? r : r?.light || r?.dark);
const url = (argv.includes("--wordmark") && pickRoute(item.wordmark)) || pickRoute(item.route);
const svg = await (await fetch(url)).text();
if (!svg.includes("<svg")) { console.error(`Download failed for ${url}`); process.exit(6); }
const slug = item.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "logo";
mkdirSync(join(OUT, "assets", "media"), { recursive: true });
writeFileSync(join(OUT, "assets", "media", `${slug}.svg`), svg);
console.log(JSON.stringify({ title: item.title, src: `assets/media/${slug}.svg`, source: url }));
