#!/usr/bin/env node
// social-edit preview: lint + draft frames, so you can look before rendering.
//
//   node preview.mjs <project-dir> [--at 1.2,3.4]
//
// Picks the frames by itself (hook, behind-text, every moment, two cuts) unless --at is given.
// Writes <project>/snaps/contact-sheet*.jpg (one file, or several when there are many frames) and prints their paths. Exits 2 on lint errors (fix them before rendering).

import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { npxSpawn } from "./npx.mjs";

const P = resolve(process.argv[2] || ".");
const opt = (k) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : null; };
const rd = (f) => JSON.parse(readFileSync(join(P, f), "utf8"));

const lint = npxSpawn(["hyperframes", "lint"], { cwd: P, encoding: "utf8" });
const errors = ((lint.stdout || "") + (lint.stderr || "")).split("\n").filter((l) => /✗/.test(l));
if (lint.error) { console.error(String(lint.error)); process.exit(2); }
if (errors.length || lint.status !== 0) { console.error(errors.join("\n")); console.error("Lint errors: fix edit.json and build again."); process.exit(2); }

let times = opt("--at");
if (!times) {
  const info = rd("work/info.json"), E = rd("edit.json"), DUR = info.duration, ts = new Set();
  const add = (t) => { if (t > 0.05 && t < DUR - 0.05) ts.add(Math.round(t * 100) / 100); };
  if (E.hook) add((E.hook.start + E.hook.end) / 2);
  for (const b of E.behind || []) add(b.start + 0.45);
  for (const m of E.moments || []) add(m.at + Math.min(0.5, (m.dur || 1.2) / 2));
  for (const c of (info.cut_points || []).slice(0, 2)) add(c + 0.3);
  times = [...ts].sort((a, b) => a - b).slice(0, 16).join(",");
}
rmSync(join(P, "snaps"), { recursive: true, force: true });
const snap = npxSpawn(["hyperframes", "snapshot", "--at", times, "--no-end", "-o", "snaps"], { cwd: P, encoding: "utf8" });
if (snap.status !== 0) { console.error(snap.stderr || snap.stdout); process.exit(3); }
// HyperFrames writes contact-sheet.jpg, or contact-sheet-1.jpg, -2.jpg... when there are many frames
const sheets = readdirSync(join(P, "snaps")).filter((f) => /^contact-sheet.*\.jpg$/.test(f)).sort().map((f) => join(P, "snaps", f));
if (!sheets.length) { console.error("No contact sheet was written. Look in " + join(P, "snaps")); process.exit(3); }
console.log(JSON.stringify({ sheets, times: times.split(",").map(Number), note: "look at every sheet, frames run left to right in time order" }));
